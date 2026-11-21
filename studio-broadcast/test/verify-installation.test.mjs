import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verifyFrontend } from '../scripts/verify-installation.mjs';

test('the restart preflight detects changed frontend content and paths outside the public tree', async t => {
  const root = await mkdtemp(join(tmpdir(), 'air3-manifest-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const build = join(root, 'public/build');
  await mkdir(build, { recursive: true });
  const text = 'module';
  const row = { path: 'public/build/app.js', bytes: text.length, sha256: createHash('sha256').update(text).digest('hex') };
  const manifest = { schema: 'air3.frontend-build.v1', inputs: [row], outputs: [row], assets: [row] };
  await writeFile(join(build, 'manifest.json'), JSON.stringify(manifest));
  await writeFile(join(build, 'app.js'), text);
  assert.equal(await verifyFrontend(root), 3);
  await writeFile(join(build, 'app.js'), 'Module');
  await assert.rejects(verifyFrontend(root), /integrity check failed/);
  await writeFile(join(root, 'elsewhere'), text);
  manifest.inputs = [{ ...row, path: 'elsewhere' }];
  await writeFile(join(build, 'manifest.json'), JSON.stringify(manifest));
  await assert.rejects(verifyFrontend(root), /outside public directory/);
});
