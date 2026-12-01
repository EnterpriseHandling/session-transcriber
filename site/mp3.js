// Turns a recording made in the app into an MP3 file, on this device.
// The audio is decoded by the browser, then encoded in a background worker (so the page
// stays responsive). Nothing is uploaded.

const RATE = 44100; // MP3 standard rate
const KBPS = 96; // clear speech, about 7 MB per 10 minutes (mono)

/**
 * @param {Blob} blob the recording (WebM/Opus from the recorder)
 * @param {(fraction:number)=>void} [onProgress]
 * @returns {Promise<Blob>} an audio/mpeg file
 */
export async function toMp3(blob, onProgress = () => {}) {
  const ctx = new OfflineAudioContext(1, 1, RATE);
  const buf = await ctx.decodeAudioData(await blob.arrayBuffer());
  const n = buf.length;
  const mono = new Float32Array(n);
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const data = buf.getChannelData(c);
    for (let i = 0; i < n; i++) mono[i] += data[i] / buf.numberOfChannels;
  }
  const worker = new Worker(new URL('./mp3-worker.js', import.meta.url), { type: 'module' });
  try {
    return await new Promise((resolve, reject) => {
      worker.onmessage = (e) => {
        if (e.data.type === 'progress') onProgress(e.data.value);
        else if (e.data.type === 'done') resolve(new Blob(e.data.parts, { type: 'audio/mpeg' }));
        else if (e.data.type === 'error') reject(new Error(e.data.message));
      };
      worker.onerror = (e) => reject(new Error(e.message || 'The MP3 maker stopped'));
      worker.postMessage({ samples: mono, rate: buf.sampleRate, kbps: KBPS }, [mono.buffer]);
    });
  } finally {
    worker.terminate();
  }
}
