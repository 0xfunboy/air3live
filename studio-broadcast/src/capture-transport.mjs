import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { serviceRoot } from './config.mjs';

/** Check installed code without importing puppeteer-stream, which would open a socket. */
export async function verifyCaptureTransport() {
  const root = resolve(serviceRoot, 'node_modules/puppeteer-stream');
  const [source, recorder, expected] = await Promise.all([
    readFile(resolve(root, 'dist/PuppeteerStream.js'), 'utf8'),
    readFile(resolve(root, 'extension/options.js'), 'utf8'),
    readFile(resolve(serviceRoot, 'scripts/capture-recorder.mjs'), 'utf8'),
  ]);
  if (!source.includes('new ws_1.WebSocketServer({ host: "127.0.0.1", port: i })')) throw new Error('Capture transport is not restricted to loopback; run npm run capture:patch');
  if (source.split('AIR3 capture mutex cleanup').length !== 3) throw new Error('Capture retry cleanup is missing; run npm run capture:patch');
  if (!source.includes('queued + data.byteLength > maxBufferedBytes') || !source.includes('AIR3_CAPTURE_REMOTE_FAILURE') || recorder !== expected) {
    throw new Error('Capture buffer protection is missing; run npm run capture:patch');
  }
}
