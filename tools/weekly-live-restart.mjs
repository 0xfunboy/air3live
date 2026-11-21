import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, parseEnv, promisify } from 'node:util';
import { publicLiveSettings } from '../studio-broadcast/src/live-settings.mjs';
import { productionApproved, readProductionApproval } from './production-approval.mjs';

const exec = promisify(execFile);
const unit = 'air3-live.service';
const resume = fileURLToPath(new URL('./resume-airewardrop-production.mjs', import.meta.url));
const tts = 'http://127.0.0.1:8882';

export function inWeeklyWindow(time) {
  const date = new Date(time);
  return date.getUTCDay() === 0 && date.getUTCHours() === 4 && date.getUTCMinutes() === 0;
}

async function systemctl(...args) {
  return (await exec('systemctl', ['--user', ...args], { timeout: 5000 })).stdout;
}

async function unitState() {
  const output = await systemctl('show', unit,
    '-p', 'ActiveState', '-p', 'InvocationID', '-p', 'ExecStartPost', '-p', 'Job', '-p', 'NeedDaemonReload');
  const data = Object.fromEntries(output.trimEnd().split('\n').map(line => {
    const index = line.indexOf('=');
    return [line.slice(0, index), line.slice(index + 1)];
  }));
  return {
    active: data.ActiveState === 'active', id: data.InvocationID, pending: !!data.Job,
    recoveryHook: data.ExecStartPost?.includes(' ' + resume + ' ;') && data.NeedDaemonReload === 'no'
  };
}

async function getJson(url, token) {
  const response = await fetch(url, {
    headers: token ? { Authorization: 'Bearer ' + token } : {},
    redirect: 'error', signal: AbortSignal.timeout(3000)
  });
  if (!response.ok) throw new Error('CHECK_HTTP_' + response.status);
  return response.json();
}

async function observables() {
  const file = new URL('../studio-broadcast/.env', import.meta.url);
  const token = parseEnv(await readFile(file, 'utf8')).AIR3_OPERATOR_TOKEN;
  if (!token) throw new Error('OPERATOR_AUTH_MISSING');
  return {
    unitState, approval: readProductionApproval,
    status: () => getJson('http://127.0.0.1:5890/api/live/status', token),
    health: async () => {
      const [gateway, voice] = await Promise.all([
        getJson('http://127.0.0.1:5890/api/health'), getJson(tts + '/health')
      ]);
      if (gateway.ok !== true || gateway.service !== 'air3-studio' || voice.status !== 'ok'
          || voice.service !== 'air3-tts-v2' || !voice.editorial || !voice.languages?.includes('it')) {
        throw new Error('PRODUCTION_DEPENDENCIES_NOT_READY');
      }
    },
    // A stopped unit stays stopped. A queued manual job takes precedence.
    restart: () => systemctl('--job-mode=fail', '--no-block', 'try-restart', unit),
    clock: Date.now, monotonic: () => performance.now(), wait: delay
  };
}

async function observe(io) {
  const service = await io.unitState();
  if (!service.active || service.pending) return { skip: 'UNIT_INACTIVE_OR_BUSY' };
  if (!service.recoveryHook || !service.id) throw new Error('PRODUCTION_RECOVERY_HOOK_MISSING');
  const approval = await io.approval();
  const status = await io.status();
  const { settings, broadcast } = status;
  if (broadcast.phase !== 'running' || broadcast.mode !== 'live') return { skip: 'NO_RUNNING_LIVE' };
  if (settings.stream.autoRecovery !== true || approval.settings.stream.autoRecovery !== true) {
    return { skip: 'AUTO_RECOVERY_OFF' };
  }
  if (!productionApproved(approval)) return { skip: 'BROADCAST_UNAPPROVED' };
  if (settings.twitch.channel !== 'airewardrop' || settings.twitch.enabled !== false
      || settings.tts.baseUrl !== tts + '/v1/editorial/audio/speech'
      || !isDeepStrictEqual(settings.stream, publicLiveSettings(approval.settings).stream)) {
    throw new Error('RUNNING_SETTINGS_DIFFER');
  }
  if (!Number.isSafeInteger(broadcast.startedAt) || !Number.isSafeInteger(broadcast.frame)
      || broadcast.frame <= 0) return { skip: 'NO_ENCODER_PROGRESS' };
  return { id: service.id, start: broadcast.startedAt, frame: broadcast.frame,
    hash: approval.policy.streamHash, approvedAt: approval.policy.broadcastApprovedAt };
}

function sameSession(a, b) {
  return a.id === b.id && a.start === b.start && a.hash === b.hash && a.approvedAt === b.approvedAt;
}

export async function weeklyRestart(mode, io) {
  if (!['--scheduled', '--check'].includes(mode)) throw new Error('USE_CHECK_OR_SCHEDULED');
  const scheduled = mode === '--scheduled';
  if (scheduled && !inWeeklyWindow(io.clock())) return { skip: 'OUTSIDE_WINDOW' };
  const before = await observe(io);
  if (before.skip) return before;
  await io.health();
  // FFmpeg publishes progress every two seconds. Recheck operator intent and
  // the exact service/broadcast instance immediately before queuing the job.
  await io.wait(3000);
  const latest = await observe(io);
  if (latest.skip) return latest;
  if (!sameSession(before, latest) || latest.frame <= before.frame) return { skip: 'SESSION_CHANGED_OR_STALLED' };
  if (!scheduled) return { eligible: true, inWindow: inWeeklyWindow(io.clock()), frame: latest.frame };
  if (!inWeeklyWindow(io.clock())) return { skip: 'OUTSIDE_WINDOW' };
  await io.restart();

  const deadline = io.monotonic() + 210_000;
  let first;
  while (io.monotonic() < deadline) {
    await io.wait(3000);
    // The service manager runs the existing production ExecStartPost. This
    // helper only observes its recovery, including when an operator stops it.
    let next;
    try { next = await observe(io); } catch { first = undefined; continue; }
    if (next.skip || next.id === latest.id || next.start === latest.start) { first = undefined; continue; }
    if (next.hash !== latest.hash || next.approvedAt !== latest.approvedAt) throw new Error('RECOVERY_APPROVAL_CHANGED');
    if (first && sameSession(first, next) && next.frame > first.frame) {
      await io.health();
      return { restarted: true, firstFrame: first.frame, frame: next.frame };
    }
    first = next;
  }
  throw new Error('RECOVERY_NOT_VERIFIED');
}

if (import.meta.main) {
  try {
    console.log(JSON.stringify(await weeklyRestart(process.argv[2], await observables())));
  } catch (error) {
    // Exceptions from systemctl and JSON parsers may include local data.
    const reason = /^[A-Z][A-Z0-9_]+$/.test(error.message) ? error.message : 'INSPECTION_OR_RESTART_FAILED';
    console.error(JSON.stringify({ error: reason }));
    process.exitCode = 1;
  }
}
