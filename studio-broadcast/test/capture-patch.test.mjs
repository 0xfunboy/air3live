import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { EventEmitter } from 'node:events';
import * as stream from 'node:stream';
import * as path from 'node:path';

// Execute the installed vendor code with fake browser/socket surfaces. A thrown
// setup step must not lock the next session or retain a connection listener.
const source = await readFile(new URL('../node_modules/puppeteer-stream/dist/PuppeteerStream.js', import.meta.url), 'utf8');
function runtime(listenerError) {
  class FakeServer extends EventEmitter {
    constructor() {
      super();
      queueMicrotask(() => listenerError
        ? this.emit('error', Object.assign(new Error('fixture'), { code: listenerError }))
        : this.emit('listening'));
    }
  }
  const ws = { WebSocketServer: FakeServer, CLOSED: 3 };
  const context = { exports: {}, process: { platform: 'linux' }, URL, setTimeout, clearTimeout,
    require(name) {
      const mocks = { 'puppeteer-core': {}, path, stream, ws };
      if (!(name in mocks)) throw new Error('Unexpected vendor dependency');
      return mocks[name];
    } };
  vm.runInNewContext(source, context, { filename: 'patched-capture-fixture.js' });
  return context.exports;
}

async function bounded(promise) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Capture mutex did not unlock')), 1000);
    })]);
  } finally { clearTimeout(timer); }
}

for (const failurePosition of [1, 2]) {
  test(`capture lock ${failurePosition} releases after a thrown setup step and the next session starts`, async () => {
    const capture = runtime();
    const server = await capture.wss;
    let fronts = 0;
    const browser = { waitForTarget: async () => ({ page: async () => extension }), isConnected: () => true };
    const extension = { isClosed: () => false, browser: () => browser,
      evaluate: async (fn) => fn.toString().includes('chrome.tabs.query') ? [{ id: 1 }] : true };
    const page = { browser: () => browser,
      bringToFront: async () => { if (++fronts === failurePosition) throw new Error('Injected capture fault'); },
      keyboard: { down: async () => {}, up: async () => {}, press: async () => {} } };
    await assert.rejects(bounded(capture.getStream(page, { audio: true, video: true })), /Injected capture fault/);
    assert.equal(server.listenerCount('connection'), 0, 'Failed setup must remove its connection listener');
    const result = await bounded(capture.getStream(page, { audio: true, video: true }));
    assert.ok(result instanceof stream.Transform);
    result.destroy();
  });
}

test('capture listener errors other than an occupied port reject startup', async () => {
  await assert.rejects(runtime('EACCES').wss, { code: 'EACCES' });
});

async function captureFixture(beforeReturn) {
  const capture = runtime(), server = await capture.wss;
  const socket = Object.assign(new EventEmitter(), {
    readyState: 1,
    close(code = 1000) { this.readyState = 3; this.emit('close', code); },
    terminate() { this.close(1006); },
  });
  const browser = { waitForTarget: async () => ({ page: async () => extension }), isConnected: () => true };
  const extension = {
    isClosed: () => false, browser: () => browser,
    async evaluate(fn, options) {
      if (fn.toString().includes('chrome.tabs.query')) return [{ id: 1 }];
      if (fn.toString().includes('START_RECORDING(settings)')) {
        server.emit('connection', socket, { url: '/?index=' + options.index });
        await beforeReturn?.(socket);
      }
      return true;
    },
  };
  const page = Object.assign(new EventEmitter(), {
    browser: () => browser, bringToFront: async () => {},
    keyboard: { down: async () => {}, up: async () => {}, press: async () => {} },
  });
  const media = await capture.getStream(page, { video: true, streamConfig: { maxBufferedBytes: 8 } });
  return { media, socket, server };
}

test('capture delivers the complete stream through EOF when the consumer keeps up', async () => {
  const { media, socket } = await captureFixture();
  for (let i = 0; i < 10; i++) {
    const chunk = Buffer.alloc(8, i);
    socket.emit('message', chunk);
    assert.deepEqual(media.read(), chunk);
  }
  const ended = new Promise(resolve => media.once('end', resolve));
  socket.close();
  media.resume();
  await bounded(ended);
  assert.equal(media.errored, null);
});

test('capture rejects the first message over budget without enqueuing any excess', async () => {
  const { media, socket, server } = await captureFixture();
  const error = new Promise(resolve => media.once('error', resolve));
  socket.emit('message', Buffer.alloc(8));
  for (let i = 0; i < 10; i++) socket.emit('message', Buffer.alloc(1));
  assert.equal(media.readableLength, 8);
  assert.equal(socket.readyState, 3);
  assert.equal((await bounded(error)).code, 'AIR3_CAPTURE_BUFFER_LIMIT');
  assert.equal(server.listenerCount('connection'), 0);
});

test('an oversized first chunk leaves the error available at startup handoff', async () => {
  const { media, socket } = await captureFixture(async socket => {
    socket.emit('message', Buffer.alloc(9));
    await new Promise(resolve => setImmediate(resolve));
  });
  assert.equal(media.errored?.code, 'AIR3_CAPTURE_BUFFER_LIMIT');
  assert.equal(media.readableLength, 0);
  assert.equal(socket.readyState, 3);
});

test('recorder and connection failures reach the stream during startup and capture', async () => {
  const early = await captureFixture(socket => socket.close(4009));
  assert.equal(early.media.errored?.code, 'AIR3_CAPTURE_BUFFER_LIMIT');
  for (const code of [4010, 1006]) {
    const { media, socket } = await captureFixture();
    const error = new Promise(resolve => media.once('error', resolve));
    socket.close(code);
    assert.equal((await bounded(error)).code, 'AIR3_CAPTURE_REMOTE_FAILURE');
  }
  const { media, socket } = await captureFixture();
  const error = new Promise(resolve => media.once('error', resolve));
  socket.emit('error', new Error('fixture network error'));
  assert.equal((await bounded(error)).code, 'AIR3_CAPTURE_REMOTE_FAILURE');
});
