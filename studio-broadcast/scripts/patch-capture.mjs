import { createHash, randomUUID } from 'node:crypto';
import { readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { serviceRoot } from '../src/config.mjs';

// Version-specific, idempotent corrections to the installed capture transport.
// Reject upstream drift rather than exposing a listener or retaining a locked mutex.
const root = resolve(serviceRoot, 'node_modules/puppeteer-stream');
const pkg = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'));
if (pkg.version !== '3.0.23') throw new Error('Re-review the capture transport before upgrading puppeteer-stream');
const file = resolve(root, 'dist/PuppeteerStream.js');
const originalSource = await readFile(file, 'utf8');
let source = originalSource;
function patch(name, before, after) {
  const oldCount = source.split(before).length - 1;
  const newCount = source.split(after).length - 1;
  if (newCount === 1 && oldCount === 0) return;
  if (oldCount !== 1 || newCount !== 0) throw new Error(`Unexpected capture source: ${name} patch cannot be applied safely`);
  source = source.replace(before, after);
}

patch('loopback listener',
  'new ws_1.WebSocketServer({ port: i })',
  'new ws_1.WebSocketServer({ host: "127.0.0.1", port: i })');

patch('listener errors', `            new Promise((resolve) => {
                ws.on("error", (e) => {
                    resolve(!e.message.includes("EADDRINUSE"));
                });
            }),`, `            new Promise((resolve, reject) => {
                ws.on("error", (e) => {
                    if (e.code === "EADDRINUSE") resolve(false);
                    else reject(e);
                });
            }),`);

patch('tab-selection mutex', `    await lock();
    await page.bringToFront();
    const [tab] = await extension.evaluate(async (x) => {
        // @ts-ignore
        return chrome.tabs.query(x);
    }, opts.tabQuery || {
        active: true,
    });
    unlock();`, `    let tab;
    await lock();
    try {
        await page.bringToFront();
        [tab] = await extension.evaluate(async (x) => {
            // @ts-ignore
            return chrome.tabs.query(x);
        }, opts.tabQuery || {
            active: true,
        });
    } finally {
        // AIR3 capture mutex cleanup: tab selection.
        unlock();
    }`);

patch('capture-start mutex', `    (await exports.wss).on("connection", onConnection);
    await lock();
    await page.bringToFront();
    await assertExtensionLoaded(extension, retryPolicy);
    // Invoke extension via keyboard command to grant activeTab (Ctrl/Command+Shift+Y)
    const isMac = process.platform === 'darwin';
    await page.keyboard.down(isMac ? 'Meta' : 'Control');
    await page.keyboard.down('Shift');
    await page.keyboard.press('KeyY');
    await page.keyboard.up('Shift');
    await page.keyboard.up(isMac ? 'Meta' : 'Control');
    // Small delay to let Chrome register the invocation
    await new Promise((r) => setTimeout(r, 100));
    await extension.evaluate(
    // @ts-ignore
    (settings) => START_RECORDING(settings), Object.assign(Object.assign({}, opts), { index, tabId: tab.id }));
    unlock();`, `    const captureServer = await exports.wss;
    captureServer.on("connection", onConnection);
    await lock();
    try {
        await page.bringToFront();
        await assertExtensionLoaded(extension, retryPolicy);
        // Invoke extension via keyboard command to grant activeTab (Ctrl/Command+Shift+Y)
        const isMac = process.platform === 'darwin';
        await page.keyboard.down(isMac ? 'Meta' : 'Control');
        await page.keyboard.down('Shift');
        await page.keyboard.press('KeyY');
        await page.keyboard.up('Shift');
        await page.keyboard.up(isMac ? 'Meta' : 'Control');
        // Small delay to let Chrome register the invocation
        await new Promise((r) => setTimeout(r, 100));
        await extension.evaluate(
        // @ts-ignore
        (settings) => START_RECORDING(settings), Object.assign(Object.assign({}, opts), { index, tabId: tab.id }));
    } catch (error) {
        captureServer.off("connection", onConnection);
        stream.destroy();
        throw error;
    } finally {
        // AIR3 capture mutex cleanup: capture startup.
        unlock();
    }`);

patch('capture queue limit', `        ws.on("message", (data) => {
            if (!stream.destroyed && !stream.writableEnded) {
                stream.write(data);
            }
        });`, `        const maxBufferedBytes = opts.streamConfig?.maxBufferedBytes;
        ws.on("message", (data) => {
            if (stream.destroyed || stream.writableEnded) return;
            const queued = stream.readableLength + stream.writableLength;
            if (Number.isSafeInteger(maxBufferedBytes) && queued + data.byteLength > maxBufferedBytes) {
                const error = new Error("Capture backpressure exceeded the bounded buffer limit");
                error.code = "AIR3_CAPTURE_BUFFER_LIMIT";
                // The extension may send media before getStream() hands the stream to the caller.
                // destroy(error) also records stream.errored for the caller at handoff.
                if (stream.listenerCount("error") === 0) stream.once("error", () => {});
                stream.destroy(error);
                ws.terminate();
                return;
            }
            stream.write(data);
        });`);

patch('recorder close signal', '        ws.on("close", close);', `        function recorderFailed(code) {
            if (code !== 1000 && code !== 1005 && !stream.destroyed) {
                const overflow = code === 4009;
                const error = new Error(overflow ? "Capture backpressure exceeded the bounded buffer limit" : "Capture recorder disconnected");
                error.code = overflow ? "AIR3_CAPTURE_BUFFER_LIMIT" : "AIR3_CAPTURE_REMOTE_FAILURE";
                if (stream.listenerCount("error") === 0) stream.once("error", () => {});
                stream.destroy(error);
            }
        }
        ws.on("error", () => recorderFailed(4010));
        ws.on("close", code => {
            recorderFailed(code);
            void close();
        });`);

const recorderFile = resolve(root, 'extension/options.js');
const originalRecorder = await readFile(recorderFile, 'utf8');
const recorder = await readFile(new URL('./capture-recorder.mjs', import.meta.url), 'utf8');
const upstreamRecorderHash = '243d332ecb333a9db13dc184cd97660b74f20186c172ce6b171c1db457f81ebf';
if (originalRecorder !== recorder && createHash('sha256').update(originalRecorder).digest('hex') !== upstreamRecorderHash) {
  throw new Error('Unexpected capture recorder source; review before applying the patch');
}

async function replaceFile(path, content) {
  const temporary = path + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temporary, content, { flag: 'wx', mode: (await stat(path)).mode });
    await rename(temporary, path);
  } finally { await rm(temporary, { force: true }); }
}
// Validate both inputs first, then install the compatible receiver before the sender.
if (source !== originalSource) await replaceFile(file, source);
if (recorder !== originalRecorder) await replaceFile(recorderFile, recorder);
console.log('Capture transport patched: loopback, listener failures, mutex cleanup and queue limit');
