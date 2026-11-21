import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, realpath } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { serviceRoot } from '../src/config.mjs';
import { verifyCaptureTransport } from '../src/capture-transport.mjs';

export async function verifyFrontend(root) {
  const assetsRoot = await realpath(resolve(root, 'public'));
  const manifest = JSON.parse(await readFile(resolve(assetsRoot, 'build/manifest.json'), 'utf8'));
  if (manifest.schema !== 'air3.frontend-build.v1') throw new Error('Unknown frontend manifest');
  let files = 0;
  for (const group of ['inputs', 'outputs', 'assets']) {
    if (!Array.isArray(manifest[group]) || !manifest[group].length) throw new Error('Incomplete frontend manifest');
    for (const row of manifest[group]) {
      const path = await realpath(resolve(root, row.path));
      if (!path.startsWith(assetsRoot + sep)) throw new Error('Manifest path outside public directory');
      const digest = createHash('sha256');
      let bytes = 0;
      for await (const chunk of createReadStream(path)) {
        digest.update(chunk);
        bytes += chunk.length;
      }
      if (bytes !== row.bytes || digest.digest('hex') !== row.sha256) {
        throw new Error('Frontend integrity check failed for ' + row.path);
      }
      files++;
    }
  }
  return files;
}

if (import.meta.main) {
  await verifyCaptureTransport();
  const files = await verifyFrontend(serviceRoot);
  console.log(JSON.stringify({ captureTransportVerified: true, frontendFilesVerified: files }));
}
