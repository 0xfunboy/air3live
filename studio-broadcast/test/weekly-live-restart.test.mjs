import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { weeklyRestart } from '../../tools/weekly-live-restart.mjs';
import { publicLiveSettings } from '../src/live-settings.mjs';

function fixture() {
  let time = Date.parse('2026-11-22T04:00:00Z');
  const settings = {
    stream: { key: 'test', autoRecovery: true },
    twitch: { enabled: false, channel: 'airewardrop' },
    tts: { baseUrl: 'http://127.0.0.1:8882/v1/editorial/audio/speech' }, market: {}
  };
  const approval = { settings, policy: {
    channel: 'airewardrop', channelId: '1276896937', broadcastApprovedAt: 42,
    streamHash: createHash('sha256').update(JSON.stringify(settings.stream)).digest('hex')
  } };
  const live = { settings: publicLiveSettings(settings),
    broadcast: { phase: 'running', mode: 'live', startedAt: 1, frame: 2 } };
  const service = { active: true, recoveryHook: true, id: 'old', pending: false };
  let restarts = 0;
  const io = {
    unitState: async () => service, approval: async () => approval, status: async () => live,
    clock: () => time, monotonic: () => time, health: async () => {},
    wait: async ms => { time += ms; live.broadcast.frame++; },
    restart: async () => { restarts++; service.id = 'new'; live.broadcast.startedAt++; live.broadcast.frame = 0; }
  };
  return { io, live, service, approval, restarts: () => restarts };
}

test('dry run exercises production checks at any hour and never queues a job', async () => {
  const f = fixture(); f.io.clock = () => Date.parse('2026-11-21T13:42:00Z');
  assert.deepEqual(await weeklyRestart('--check', f.io), { eligible: true, inWindow: false, frame: 3 });
  assert.deepEqual(await weeklyRestart('--scheduled', f.io), { skip: 'OUTSIDE_WINDOW' });
  assert.equal(f.restarts(), 0);
});

test('scheduled restart verifies frames on a new, approved and healthy invocation', async () => {
  const f = fixture(); let healthChecks = 0; f.io.health = async () => { healthChecks++; };
  assert.deepEqual(await weeklyRestart('--scheduled', f.io), { restarted: true, firstFrame: 1, frame: 2 });
  assert.equal(f.restarts(), 1);
  assert.equal(healthChecks, 2);
});

test('skips inactive services, recording, manual stops, revoked approval and auto-recovery off', async () => {
  for (const change of [f => { f.service.active = false; }, f => { f.service.pending = true; },
    f => { f.live.broadcast.mode = 'record'; }, f => { f.live.broadcast.phase = 'stopping'; },
    f => { f.approval.policy.broadcastApprovedAt = null; }, f => { f.live.settings.stream.autoRecovery = false; }]) {
    const f = fixture(); change(f);
    assert.ok((await weeklyRestart('--scheduled', f.io)).skip);
    assert.equal(f.restarts(), 0);
  }
});

test('rejects scope changes, absent recovery hook and unavailable TTS before restart', async () => {
  for (const change of [f => { f.approval.policy.streamHash = 'other'; },
    f => { f.approval.policy.channel = 'other'; }, f => { f.live.settings.stream.provider = 'other'; },
    f => { f.service.recoveryHook = false; }, f => { f.io.health = async () => { throw new Error('offline'); }; }]) {
    const f = fixture(); change(f);
    await assert.rejects(weeklyRestart('--scheduled', f.io)); assert.equal(f.restarts(), 0);
  }
});

test('operator action or suspend between preflight checks cancels the scheduled job', async () => {
  for (const change of [f => { f.service.id = 'manual-restart'; }, f => { f.live.broadcast.phase = 'stopped'; },
    f => { f.approval.policy.broadcastApprovedAt = null; }, f => { f.io.clock = () => Date.parse('2026-11-22T04:01:00Z'); }]) {
    const f = fixture(); const advance = f.io.wait;
    f.io.wait = async ms => { await advance(ms); change(f); };
    assert.ok((await weeklyRestart('--scheduled', f.io)).skip); assert.equal(f.restarts(), 0);
  }
});

test('failure to recover raises an error without queuing another restart', async () => {
  const f = fixture(); const restart = f.io.restart;
  f.io.restart = async () => { await restart(); f.service.active = false; };
  await assert.rejects(weeklyRestart('--scheduled', f.io), /RECOVERY_NOT_VERIFIED/);
  assert.equal(f.restarts(), 1);
});
