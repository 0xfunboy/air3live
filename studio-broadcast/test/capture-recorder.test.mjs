import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import { verifyCaptureTransport } from '../src/capture-transport.mjs';

const source = await readFile(new URL('../node_modules/puppeteer-stream/extension/options.js', import.meta.url), 'utf8');

function fixture({ handshakeFails = false, onCapture, sendFails = false } = {}) {
  let socket, recorder, releases = 0;
  const sent = [], closes = [];
  const input = { getTracks: () => [{ stop: () => { releases++; } }] };
  const final = new Blob(['!']);
  class Socket {
    static OPEN = 1;
    readyState = 0;
    bufferedAmount = 0;
    constructor() {
      socket = this;
      queueMicrotask(() => {
        if (handshakeFails) { this.readyState = 3; this.onerror(); }
        else { this.readyState = 1; this.onopen(); }
      });
    }
    send(blob) {
      if (sendFails) throw new Error('send failed');
      sent.push(blob);
      this.bufferedAmount += blob.size;
    }
    close(code) { closes.push(code); this.readyState = 3; this.onclose(); }
  }
  class Recorder {
    state = 'inactive';
    constructor() { recorder = this; }
    start() { this.state = 'recording'; }
    stop() {
      this.state = 'inactive';
      queueMicrotask(() => { this.ondataavailable({ data: final }); this.onstop(); });
    }
  }
  const context = vm.createContext({
    WebSocket: Socket, MediaRecorder: Recorder, location: { hash: '#55201' }, setTimeout,
    chrome: { runtime: {}, tabCapture: { capture: (_, cb) => { if (onCapture) onCapture(socket, cb, input); else cb(input); } } },
  });
  vm.runInContext(source, context);
  return {
    start: () => context.START_RECORDING({ index: 1, streamConfig: { maxBufferedBytes: 8 } }),
    stop: () => context.STOP_RECORDING(1), emit: data => recorder.ondataavailable({ data }),
    state: () => ({ active: vm.runInContext('recorders.size', context), releases, sent, closes }),
    final,
  };
}

test('installed transport and Chrome recorder match the reviewed capture patches', verifyCaptureTransport);

test('browser sends original Blobs in arrival order including the final chunk before close', async () => {
  const f = fixture(), first = new Blob(['one']), second = new Blob(['two']);
  await f.start();
  f.emit(first); f.emit(new Blob([])); f.emit(second);
  await f.stop();
  const { sent, active, releases, closes } = f.state();
  assert.equal(sent.length, 3);
  assert.equal(sent[0], first); assert.equal(sent[1], second); assert.equal(sent[2], f.final);
  assert.deepEqual(closes, [1000]); assert.equal(active, 0); assert.equal(releases, 1);
});

for (const sizes of [[9], [7, 2], [8, 1]]) {
  test('browser bounds queued bytes with chunks ' + sizes.join(', '), async () => {
    const f = fixture();
    await f.start();
    for (const size of sizes) f.emit(new Blob([new Uint8Array(size)]));
    await f.stop();
    const { active, sent, closes, releases } = f.state();
    assert.deepEqual(sent.map(b => b.size), sizes.slice(0, -1));
    assert.deepEqual(closes, [4009]); assert.equal(active, 0); assert.equal(releases, 1);
  });
}

test('socket, send and late capture failures release the recorder and all acquired tracks', async () => {
  const rejected = fixture({ handshakeFails: true });
  await assert.rejects(rejected.start(), /could not open/);
  assert.equal(rejected.state().active, 0);
  const late = fixture({ onCapture(socket, cb, input) { socket.close(4010); cb(input); } });
  await assert.rejects(late.start(), /closed during startup/);
  assert.equal(late.state().releases, 1);
  const failed = fixture({ sendFails: true });
  await failed.start(); failed.emit(new Blob(['x'])); await failed.stop();
  assert.deepEqual(failed.state(), { active: 0, releases: 1, sent: [], closes: [4010] });
});
