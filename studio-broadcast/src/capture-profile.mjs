import { lstat, mkdir, mkdtemp, readFile, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

// Scope only Puppeteer's disposable profiles. Chrome's Unix sockets still use
// its normal (short) temporary path, and Puppeteer owns normal profile removal.
export async function createCaptureProfileRoot(home = homedir()) {
  const cache = join(home, '.cache');
  await mkdir(cache, { recursive: true, mode: 0o700 });
  if (await realpath(cache) !== cache) throw new Error('Managed capture cache path contains a symlink');
  const boot = (await readFile('/proc/sys/kernel/random/boot_id', 'utf8')).trim();
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(boot)) throw new Error('Invalid Linux boot ID');
  let parent = cache;
  for (const component of ['air3live', 'capture-tmp', boot]) {
    parent = join(parent, component);
    try { await mkdir(parent, { mode: 0o700 }); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    const info = await lstat(parent);
    if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o077)) {
      throw new Error('Managed capture directory must be private and owned by the broadcaster');
    }
  }
  return mkdtemp(join(parent, process.pid + '-'));
}
