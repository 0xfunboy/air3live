import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

export async function readProductionApproval() {
  const directory = join(homedir(), '.local/state/air3live-airewardrop-production');
  const read = async name => JSON.parse(await readFile(join(directory, name), 'utf8'));
  const [policy, settings] = await Promise.all([read('autorun.json'), read('live-settings.json')]);
  return { policy, settings };
}

export function productionApproved({ policy, settings }) {
  const streamHash = createHash('sha256').update(JSON.stringify(settings.stream)).digest('hex');
  if (policy.channel !== 'airewardrop' || policy.channelId !== '1276896937'
      || settings.twitch.channel !== 'airewardrop' || settings.twitch.enabled
      || streamHash !== policy.streamHash) {
    throw new Error('PRODUCTION_AUTORUN_SCOPE_CHANGED');
  }
  return Number.isSafeInteger(policy.broadcastApprovedAt) && policy.broadcastApprovedAt > 0;
}
