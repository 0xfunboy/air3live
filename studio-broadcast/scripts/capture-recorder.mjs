// Entry point for the puppeteer-stream 3.0.23 Chrome extension options page.
const recorders = new Map();

globalThis.START_RECORDING = async function (options) {
  const { index, tabId, audio, video, audioConstraints, videoConstraints, frameSize, delay,
    audioBitsPerSecond, videoBitsPerSecond, bitsPerSecond, mimeType } = options;
  const budget = options.streamConfig?.maxBufferedBytes;
  const socket = new WebSocket(`ws://localhost:${location.hash.slice(1)}/?index=${index}`);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = socket.onclose = () => reject(new Error('Capture socket could not open'));
  });

  let input, recorder, finished = false;
  function stop() {
    if (recorder && recorder.state !== 'inactive') recorder.stop();
  }
  function releaseTracks() {
    if (input) for (const track of input.getTracks()) track.stop();
    input = null;
  }
  function finish(code) {
    if (finished) return;
    finished = true;
    recorders.delete(index);
    if (socket.readyState === WebSocket.OPEN) socket.close(code);
    try { stop(); } finally { releaseTracks(); }
  }
  socket.onerror = socket.onclose = () => finish(4010);
  try {
    input = await new Promise((resolve, reject) => {
      chrome.tabCapture.capture({ audio, video, audioConstraints, videoConstraints }, captured => {
        if (chrome.runtime.lastError || !captured) reject(new Error(chrome.runtime.lastError?.message || 'Tab capture failed'));
        else resolve(captured);
      });
    });
    if (delay) await new Promise(resolve => setTimeout(resolve, delay));
    // The capture callback may supply tracks after the transport already closed.
    if (finished) { releaseTracks(); throw new Error('Capture socket closed during startup'); }
    recorder = new MediaRecorder(input, { audioBitsPerSecond, videoBitsPerSecond, bitsPerSecond, mimeType });
    recorder.ondataavailable = ({ data }) => {
      if (finished || !data.size) return;
      if (socket.readyState !== WebSocket.OPEN) { finish(4010); return; }
      if (Number.isSafeInteger(budget) && socket.bufferedAmount + data.size > budget) { finish(4009); return; }
      // WebSocket queues Blobs in call order. close() sends earlier queued data
      // before the closing handshake, including MediaRecorder's final dataavailable.
      try { socket.send(data); } catch { finish(4010); }
    };
    recorder.onerror = () => finish(4010);
    recorder.onstop = () => finish(1000);
    input.onremovetrack = stop;
    recorders.set(index, stop);
    recorder.start(frameSize);
  } catch (error) {
    finish(4010);
    throw error;
  }
};

globalThis.STOP_RECORDING = async index => { recorders.get(index)?.(); };
