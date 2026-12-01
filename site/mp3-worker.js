// Background MP3 encoder (LAME, via lamejs). Receives mono samples, returns MP3 pieces.
import { Mp3Encoder } from './vendor/lamejs.js';

const BLOCK = 1152 * 20;

self.onmessage = (e) => {
  try {
    const { samples, rate, kbps } = e.data;
    const encoder = new Mp3Encoder(1, rate, kbps);
    const parts = [];
    const pcm = new Int16Array(BLOCK);
    let lastReport = 0;
    for (let start = 0; start < samples.length; start += BLOCK) {
      const end = Math.min(samples.length, start + BLOCK);
      const chunk = end - start === BLOCK ? pcm : new Int16Array(end - start);
      for (let i = start; i < end; i++) {
        const s = Math.max(-1, Math.min(1, samples[i]));
        chunk[i - start] = s < 0 ? s * 0x8000 : s * 0x7fff;
      }
      const out = encoder.encodeBuffer(chunk);
      if (out.length) parts.push(new Uint8Array(out));
      const done = end / samples.length;
      if (done - lastReport >= 0.02) { lastReport = done; self.postMessage({ type: 'progress', value: done }); }
    }
    const tail = encoder.flush();
    if (tail.length) parts.push(new Uint8Array(tail));
    self.postMessage({ type: 'done', parts });
  } catch (err) {
    self.postMessage({ type: 'error', message: String(err?.message || err) });
  }
};
