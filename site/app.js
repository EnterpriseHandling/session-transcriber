// Session Transcriber: page logic.
// Privacy rules for this file: nothing about the recording or transcript is ever sent
// over the network. It lives in memory until the tab closes, with two exceptions that
// Frances chooses: recordings made in the app (recorder.js) and college forms she starts
// (drafts.js). Both are encrypted on this device and kept until she deletes them.

import { Recorder, listKept, loadKept, deleteKept, fileName } from './recorder.js';
import { Transcript, clock } from './transcript.js';
import { CollegeForm } from './form.js';
import { listDrafts, saveDraft, loadDraft, deleteDraft } from './drafts.js';

const SR = 16000;
const TARGET_SECONDS = 10 * 60; // training sessions are 10 minutes
const $ = (id) => document.getElementById(id);
const el = {
  boot: $('boot'), stepFile: $('step-file'), stepRun: $('step-run'), stepOut: $('step-out'),
  file: $('file'), fileInfo: $('file-info'), player: $('player'),
  models: $('models'), times: $('times'), start: $('start'), cancel: $('cancel'),
  wrap: $('progress-wrap'), bar: $('bar'), status: $('status'), error: $('error'),
  undo: $('undo'), redo: $('redo'),
  savePdf: $('save-pdf'), pdfName: $('pdf-name'),
  audioOpen: $('audio-open'), audioPanel: $('audio-panel'), audioClose: $('audio-close'), setOut: $('set-out'), setOutTest: $('set-out-test'),
  setMic: $('set-mic'), setMicTest: $('set-mic-test'), setLevel: $('set-level'), setNote: $('set-note'),
  turns: $('turns'), who: $('who'), peopleList: $('people-list'), personAdd: $('person-add'), save: $('save'), copy: $('copy'), clear: $('clear'), saved: $('saved'), build: $('build'),
  kept: $('kept'), keptList: $('kept-list'), sourceButtons: $('source-buttons'),
  recOpen: $('rec-open'), recPanel: $('rec-panel'), mic: $('mic'), recDot: $('rec-dot'), recTime: $('rec-time'),
  level: $('level'), recState: $('rec-state'), recStart: $('rec-start'), recPause: $('rec-pause'),
  recStop: $('rec-stop'), recCancel: $('rec-cancel'), recActions: $('rec-actions'), recSave: $('rec-save'), recDelete: $('rec-delete'),
  drafts: $('drafts'), draftsList: $('drafts-list'),
  stepForm: $('step-form'), formStart: $('form-start'), formBegin: $('form-begin'), formBody: $('form-body'), formRows: $('form-rows'),
  formCount: $('form-count'), formPdf: $('form-pdf'), formDocx: $('form-docx'), formDelete: $('form-delete'), formStatus: $('form-status'),
  fTitle: $('f-title'), fName: $('f-name'), fTutor: $('f-tutor'), fDate: $('f-date'), fDateNote: $('f-date-note'),
};
const DEFAULT_TITLE = 'CSK – L2 Recorded Skills Transcript';

const state = {
  models: [], model: null, loadedId: null, loadWaiters: [],
  file: null, url: null, running: false, dirty: false,
  startedAt: 0, duration: 0, wakeLock: null, slowMode: false,
  session: null, recorder: null, preview: null,
  people: ['Helper', 'Helpee'], canLabel: false,
  micId: '', outId: '', micTest: null,
  draft: null, saveTimer: null, saving: Promise.resolve(),
};

// play() is defined with the player bar further down.
const transcript = new Transcript({
  root: el.turns,
  whoRoot: el.who,
  onChange: () => { state.dirty = true; el.saved.textContent = ''; formChanged(); },
  onHistory: () => { el.undo.disabled = !transcript.canUndo; el.redo.disabled = !transcript.canRedo; },
  onPlay: play,
});
const form = new CollegeForm({ root: el.formRows, transcript, onPlay: play, onChange: () => formChanged() });
const hasTranscript = () => !transcript.empty;
const peopleNames = () => state.people.map((n, i) => n.trim() || `Person ${i + 1}`);

let worker = null;

boot().catch((err) => {
  el.boot.textContent = `Could not start: ${err.message || err}. Check the internet connection and reload the page.`;
  el.boot.classList.add('bad');
});

async function boot() {
  if ('serviceWorker' in navigator) {
    el.boot.textContent = 'Getting ready… the first time takes a minute or two.';
    const hadController = !!navigator.serviceWorker.controller;
    await navigator.serviceWorker.register('sw.js');
    await navigator.serviceWorker.ready;
    if (hadController) navigator.serviceWorker.addEventListener('controllerchange', onUpdate);
    if (!navigator.serviceWorker.controller || !self.crossOriginIsolated) {
      let tried = false;
      try { tried = sessionStorage.getItem('st-reloaded') === '1'; sessionStorage.setItem('st-reloaded', '1'); } catch (_) { tried = true; }
      if (!tried) { location.reload(); return; }
    }
  }
  state.slowMode = !self.crossOriginIsolated;
  try { await navigator.storage?.persist?.(); } catch (_) {}

  const manifest = await (await fetch('models/manifest.json')).json();
  state.models = manifest.models;
  state.canLabel = !!manifest.speakers;
  el.build.textContent = `Version ${manifest.build}`;
  renderModels();
  renderPeople();

  worker = new Worker('worker.js', { type: 'module' });
  worker.onmessage = onWorker;
  worker.onerror = (e) => showError(`The speech engine stopped: ${e.message || 'unknown error'}`);

  await refreshKept();
  await refreshDrafts();
  loadAudioChoices();
  el.boot.hidden = true;
  el.stepFile.hidden = false;
  el.stepRun.hidden = false;
  selectModel(state.models.find((m) => m.default) || state.models[0]);
}

function renderModels() {
  el.models.textContent = '';
  for (const m of state.models) {
    const label = document.createElement('label');
    label.className = 'model';
    const input = document.createElement('input');
    input.type = 'radio';
    input.name = 'model';
    input.value = m.id;
    input.checked = !!m.default;
    input.addEventListener('change', () => selectModel(m));
    const text = document.createElement('span');
    text.textContent = m.label;
    const small = document.createElement('small');
    small.textContent = m.note;
    small.dataset.note = m.id;
    text.append(small);
    label.append(input, text);
    el.models.append(label);
  }
}

function selectModel(model) {
  state.model = model;
  if (state.loadedId !== model.id) worker.postMessage({ type: 'load', model });
}

function whenLoaded(id) {
  if (state.loadedId === id) return Promise.resolve();
  return new Promise((resolve, reject) => state.loadWaiters.push({ id, resolve, reject }));
}

function setNote(id, text) {
  const node = el.models.querySelector(`small[data-note="${CSS.escape(id)}"]`);
  const model = state.models.find((m) => m.id === id);
  if (node && model) node.textContent = text ? `${model.note} · ${text}` : model.note;
}

function onWorker(event) {
  const msg = event.data;
  if (msg.type === 'load-progress') {
    const pct = Math.round((msg.loaded / msg.total) * 100);
    setNote(msg.id, `loading ${pct}%`);
    if (state.running && !state.duration) { el.bar.value = msg.loaded / msg.total; el.status.textContent = `Loading the speech engine… ${pct}%`; }
  } else if (msg.type === 'loaded') {
    state.loadedId = msg.id;
    setNote(msg.id, 'ready');
    state.loadWaiters = state.loadWaiters.filter((w) => { if (w.id === msg.id) { w.resolve(); return false; } return true; });
  } else if (msg.type === 'voices') {
    if (msg.stage === 'loading') el.status.textContent = 'Getting ready to tell the voices apart…';
    else if (msg.stage === 'listening') el.status.textContent = `Working out who is speaking… ${Math.round((msg.progress || 0) * 100)}%`;
    else if (msg.stage === 'done' && msg.found < 2) transcript.setNote('Only one voice was picked out, so every line has the same name. If two people spoke, press Enter inside a line to split it, then choose who spoke.');
    else if (msg.stage === 'failed') transcript.setNote(`The voices could not be told apart this time (${msg.message}). You can still set who spoke on each line.`);
  } else if (msg.type === 'plan') {
    state.duration = msg.duration;
    state.startedAt = performance.now();
    el.bar.value = 0;
  } else if (msg.type === 'block') {
    addSegments(msg.segments);
    const frac = msg.end / state.duration;
    el.bar.value = frac;
    const elapsed = (performance.now() - state.startedAt) / 1000;
    const left = msg.index >= 1 && frac > 0 ? elapsed * (1 - frac) / frac : null;
    el.status.textContent = `Transcribed ${clock(msg.end)} of ${clock(state.duration)}` + (left !== null && frac < 1 ? ` · ${left < 50 ? 'under a minute' : 'about ' + roughly(left)} left` : '');
  } else if (msg.type === 'done') {
    finish(msg.cancelled ? 'Stopped. The part already transcribed is below.' : `Finished in ${roughly((performance.now() - state.startedAt) / 1000)}.`);
  } else if (msg.type === 'error') {
    state.loadWaiters.forEach((w) => w.reject(new Error(msg.message)));
    state.loadWaiters = [];
    showError(msg.where === 'load'
      ? `The speech engine could not be loaded (${msg.message}). If this is the first use, connect to the internet and reload.`
      : `Something went wrong while transcribing (${msg.message}).`);
    if (state.running) finish('');
  }
}

// ---------- choosing a file ----------

el.file.addEventListener('change', () => { if (el.file.files[0]) chooseFile(el.file.files[0]); });

document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', (e) => {
  e.preventDefault();
  const f = e.dataTransfer?.files?.[0];
  if (f && !state.running && !state.recorder) chooseFile(f);
});

// A file chosen from the dictaphone is read from the USB drive whenever it is played.
// If the dictaphone is unplugged, or the device sleeps and remounts it, playback quietly
// stops working. So a copy is held in memory (never stored) and used instead.
async function chooseFile(file, session = null) {
  if (!session) {
    el.fileInfo.textContent = `Reading ${file.name}…`;
    try { file = new File([await file.arrayBuffer()], file.name, { type: file.type, lastModified: file.lastModified }); }
    catch (_) {
      const m = 'That file could not be read. Check the recorder is still plugged in, then choose the file again.';
      showError(m); dock.msg.textContent = m; el.fileInfo.textContent = ''; return;
    }
  }
  state.file = file;
  state.session = session;
  el.recActions.hidden = !session;
  el.recActions.querySelector('.hint').textContent = 'This recording is kept on this device, encrypted, until you delete it.';
  if (state.url) URL.revokeObjectURL(state.url);
  state.url = URL.createObjectURL(file);
  el.player.src = state.url;
  if (session) fixPlayerLength();
  el.fileInfo.textContent = session
    ? `Recording made ${new Date(session.started).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })} (${clock(session.duration)})`
    : `${file.name} (${(file.size / 1048576).toFixed(1)} MB)`;
  el.start.disabled = !!state.running;
  el.error.hidden = true;
  updateDock();
}

// ---------- transcribing ----------

el.start.addEventListener('click', start);
el.cancel.addEventListener('click', () => { worker.postMessage({ type: 'cancel' }); el.status.textContent = 'Stopping after this section…'; el.cancel.disabled = true; });

async function start() {
  if (!state.file || state.running) return;
  if (state.draft) {
    if (!window.confirm('This starts a new transcript. Your assessor feedback form stays saved on this device and can be opened again from step 1. Continue?')) return;
  } else if (hasTranscript() && state.dirty && !window.confirm('This replaces the transcript below, which has not been saved. Continue?')) return;
  const closing = closeForm();
  el.stepForm.hidden = true;
  leaveFormPage();
  state.running = true;
  state.duration = 0;
  el.error.hidden = true;
  const names = peopleNames();
  const people = state.canLabel ? names.length : 1;
  transcript.reset({ names, labelled: names.length >= 2 });
  transcript.showTimes(el.times.checked);
  el.saved.textContent = '';
  state.dirty = false;
  setBusy(true);
  try {
    el.status.textContent = 'Reading the recording…';
    el.bar.removeAttribute('value');
    await closing;
    const audio = await decode(state.file);
    if (audio.length < SR / 2) throw new Error('That recording is empty or too short.');
    el.status.textContent = 'Loading the speech engine…';
    await whenLoaded(state.model.id);
    el.status.textContent = state.slowMode ? 'Transcribing (slower mode)…' : 'Transcribing…';
    el.stepOut.hidden = false;
    await holdAwake();
    worker.postMessage({ type: 'run', audio, people }, [audio.buffer]);
  } catch (err) {
    showError(friendly(err));
    finish('');
  }
}

// Turn the chosen file into what Whisper expects: one channel at 16,000 samples a second.
async function decode(file) {
  const bytes = await file.arrayBuffer();
  const ctx = new OfflineAudioContext(1, 1, SR);
  const buf = await ctx.decodeAudioData(bytes);
  const n = buf.length;
  const mono = new Float32Array(n);
  const channels = buf.numberOfChannels;
  for (let c = 0; c < channels; c++) {
    const data = buf.getChannelData(c);
    for (let i = 0; i < n; i++) mono[i] += data[i];
  }
  if (channels > 1) for (let i = 0; i < n; i++) mono[i] /= channels;
  return mono;
}

function friendly(err) {
  const m = String(err?.message || err);
  if (err?.name === 'EncodingError' || /decod/i.test(m)) return 'That file could not be read as audio. Use a WAV or MP3 file from the recorder.';
  if (/memory|allocation/i.test(m)) return 'The recording is too large for this device to open. Try recording in MP3 mode, or split the file.';
  return m;
}

function addSegments(segments) {
  if (!segments.length) return;
  const page = document.scrollingElement;
  const atEnd = page.scrollTop + window.innerHeight >= page.scrollHeight - 160;
  transcript.append(segments);
  if (atEnd) el.turns.lastElementChild?.scrollIntoView({ block: 'nearest' });
  state.dirty = true;
}

function finish(message) {
  state.running = false;
  setBusy(false);
  el.bar.value = message.startsWith('Finished') ? 1 : el.bar.value;
  el.status.textContent = message;
  releaseAwake();
  if (hasTranscript()) { el.stepOut.hidden = false; el.stepForm.hidden = false; }
}

function setBusy(busy) {
  el.start.disabled = busy || !state.file;
  el.cancel.hidden = !busy;
  el.cancel.disabled = false;
  el.wrap.hidden = false;
  el.file.disabled = busy;
  el.recOpen.disabled = busy;
  el.recDelete.disabled = busy;
  el.keptList.querySelectorAll('button').forEach((b) => { b.disabled = busy; });
  el.peopleList.querySelectorAll('input, button').forEach((i) => { i.disabled = busy; });
  el.personAdd.disabled = busy;
  el.clear.disabled = busy;
  el.models.querySelectorAll('input').forEach((i) => { i.disabled = busy; });
  el.draftsList.querySelectorAll('button').forEach((b) => { b.disabled = busy; });
}

function showError(text) {
  el.error.textContent = text;
  el.error.hidden = false;
}

// ---------- saving ----------

el.times.addEventListener('change', () => transcript.showTimes(el.times.checked));
el.undo.addEventListener('click', () => transcript.undo());
el.redo.addEventListener('click', () => transcript.redo());
const transcriptText = () => transcript.text({ times: el.times.checked });

el.save.addEventListener('click', () => {
  const stem = (state.file?.name || 'recording').replace(/\.[^.]+$/, '');
  const header = [
    'CONFIDENTIAL - Session transcript',
    `Recording: ${el.fileInfo.textContent || stem}`,
    `Transcribed: ${new Date().toLocaleString('en-GB', { dateStyle: 'long', timeStyle: 'short' })}`,
    'Machine transcription on this device. Check against the recording before relying on it.',
    '----------------------------------------------------------------',
    '',
  ].join('\n');
  const blob = new Blob([(header + transcriptText()).replace(/\r?\n/g, '\r\n')], { type: 'text/plain;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${stem} transcript.txt`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  state.dirty = false;
  el.saved.textContent = 'Saved to this device. Keep it out of shared or online folders.';
});

// Her name is remembered between visits (on this device only). It is typed in step 3 or
// as "Name of candidate" in step 4; the two boxes are the same setting.
try { el.pdfName.value = el.fName.value = localStorage.getItem('st-pdf-name') || ''; } catch (_) {}
for (const box of [el.pdfName, el.fName]) {
  box.addEventListener('input', () => { el.pdfName.value = el.fName.value = box.value; });
  box.addEventListener('change', () => remember('st-pdf-name', box.value.trim()));
}

el.savePdf.addEventListener('click', async () => {
  if (!hasTranscript()) return;
  el.savePdf.disabled = true;
  el.saved.textContent = 'Making the PDF…';
  try {
    const { makePdf } = await import('./pdf.js');
    const bytes = await makePdf({
      lines: transcript.lines(),
      labelled: transcript.labelled,
      names: transcript.names,
      showTimes: el.times.checked,
      recording: el.fileInfo.textContent,
      footerName: el.pdfName.value.trim(),
    });
    const stem = (state.file?.name || 'recording').replace(/\.[^.]+$/, '');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
    a.download = `${stem} transcript.pdf`;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    state.dirty = false;
    el.saved.textContent = 'PDF saved to this device. Keep it out of shared or online folders.';
  } catch (err) {
    el.saved.textContent = '';
    showError(`The PDF could not be made (${err.message || err}). Save as text file still works.`);
  } finally {
    el.savePdf.disabled = false;
  }
});

el.copy.addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(transcriptText()); el.saved.textContent = 'Copied.'; }
  catch (_) { el.saved.textContent = 'Copying was blocked. Use Save as text file instead.'; }
});

el.clear.addEventListener('click', async () => {
  const also = [];
  if (state.session) also.push('the recording kept on this device');
  if (state.draft) also.push('the assessor feedback form and your commentary');
  if (also.length) {
    if (!window.confirm(`This also deletes ${also.join(' and ')}. Save as files first if you need them. Delete everything?`)) return;
    if (state.session) await deleteKept(state.session.id);
    if (state.draft) { await dropDraft(); }
    await refreshKept();
  } else if (state.dirty && hasTranscript() && !window.confirm('Clear the recording and the unsaved transcript from this page?')) return;
  await closeForm();
  el.stepForm.hidden = true;
  leaveFormPage();
  if (state.running) worker.postMessage({ type: 'cancel' });
  if (state.url) URL.revokeObjectURL(state.url);
  Object.assign(state, { file: null, url: null, dirty: false, session: null });
  el.recActions.hidden = true;
  refreshKept();
  el.player.removeAttribute('src');
  el.player.load();
  updateDock();
  el.file.value = '';
  el.fileInfo.textContent = '';
  transcript.reset({ names: peopleNames(), labelled: false });
  el.saved.textContent = '';
  el.status.textContent = '';
  el.wrap.hidden = true;
  el.stepOut.hidden = true;
  el.start.disabled = true;
});

window.addEventListener('beforeunload', (e) => {
  // An open college form is saved as you type, so only warn if a save is still waiting.
  const unsaved = state.draft ? !!state.saveTimer : state.dirty && hasTranscript();
  if (state.recorder || state.running || unsaved) { e.preventDefault(); e.returnValue = ''; }
});

document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState === 'visible' && needAwake() && !state.wakeLock) await holdAwake();
});

// Stop the screen (and so the Chromebook) going to sleep while the app is working:
// during transcription, and while the recorder is open or recording.
function needAwake() { return state.running || !!state.recorder || !el.recPanel.hidden; }
function releaseAwake() {
  if (needAwake()) return;
  try { state.wakeLock?.release(); } catch (_) {}
  state.wakeLock = null;
}
async function holdAwake() {
  if (state.wakeLock) return;
  try {
    const lock = await navigator.wakeLock?.request('screen');
    if (!lock) return;
    state.wakeLock = lock;
    lock.addEventListener('release', () => { if (state.wakeLock === lock) state.wakeLock = null; });
  } catch (_) {}
}

// ---------- small helpers ----------

function roughly(seconds) {
  if (seconds < 50) return 'under a minute';
  const m = Math.round(seconds / 60);
  return m === 1 ? '1 minute' : `${m} minutes`;
}

// ---------- recording on this device ----------

async function refreshKept() {
  const hide = new Set([state.recorder?.session?.id, state.session?.id].filter(Boolean));
  const sessions = (await listKept()).filter((k) => !hide.has(k.id));
  el.keptList.textContent = '';
  for (const session of sessions) {
    const li = document.createElement('li');
    const label = document.createElement('span');
    const when = new Date(session.started).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
    label.textContent = `${when} · ${clock(session.duration)}`;
    const open = document.createElement('button');
    open.className = 'btn';
    open.textContent = 'Open';
    open.addEventListener('click', async () => {
      try { chooseFile(await loadKept(session), session); await refreshKept(); }
      catch (err) { showError(`That recording could not be opened: ${err.message}`); }
    });
    const del = document.createElement('button');
    del.className = 'btn danger';
    del.textContent = 'Delete';
    del.addEventListener('click', async () => {
      if (!window.confirm(`Delete the recording from ${when}? This cannot be undone.`)) return;
      await deleteKept(session.id);
      if (state.session?.id === session.id) el.clear.click();
      await refreshKept();
    });
    const buttons = document.createElement('span');
    buttons.className = 'row';
    buttons.style.margin = '0';
    buttons.append(open, del);
    li.append(label, buttons);
    el.keptList.append(li);
  }
  el.kept.hidden = sessions.length === 0;
}

el.recOpen.addEventListener('click', async () => {
  if (state.running) return;
  el.recPanel.hidden = false;
  el.sourceButtons.hidden = true;
  el.error.hidden = true;
  await holdAwake();
  await startPreview();
});

el.recCancel.addEventListener('click', () => {
  stopPreview();
  releaseAwake();
  el.recPanel.hidden = true;
  el.sourceButtons.hidden = false;
});

el.mic.addEventListener('change', () => { setMic(el.mic.value); startPreview(); });

// Before recording: open the microphone so the level bar shows it is working.
async function openMeter(levelEl) {
  const meter = new Recorder({ onLevel: (v) => { levelEl.style.width = `${Math.round(v * 100)}%`; } });
  const open = (id) => navigator.mediaDevices.getUserMedia({ audio: { deviceId: id ? { exact: id } : undefined } });
  try {
    meter.stream = await open(state.micId);
  } catch (err) {
    if (!state.micId || !['OverconstrainedError', 'NotFoundError'].includes(err?.name)) throw err;
    setMic(''); // the chosen microphone has gone (unplugged): use the default one
    meter.stream = await open('');
  }
  meter.state = 'recording';
  meter.startMeter();
  await fillDevices();
  return meter;
}

async function startPreview() {
  stopPreview();
  stopMicTest();
  try {
    state.preview = await openMeter(el.level);
    el.recStart.disabled = false;
  } catch (err) {
    el.recStart.disabled = true;
    el.recState.textContent = micProblem(err);
  }
}

function stopPreview() {
  if (!state.preview) return;
  state.preview.cleanUp();
  state.preview = null;
  el.level.style.width = '0';
}

function micProblem(err) {
  if (err?.name === 'NotAllowedError') return 'Microphone access is blocked. Click the microphone icon at the right of the address bar, choose Allow, then press Record here again.';
  if (err?.name === 'NotFoundError' || err?.name === 'OverconstrainedError') return 'No microphone was found. Check one is connected.';
  return `The microphone could not be opened (${err?.message || err}).`;
}

el.recStart.addEventListener('click', async () => {
  if (state.recorder) return;
  if (state.dirty && hasTranscript() && !window.confirm('The transcript below has not been saved and will be cleared when the new recording is ready. Continue?')) return;
  stopPreview();
  const rec = new Recorder({
    onLevel: (v) => { el.level.style.width = `${Math.round(v * 100)}%`; },
    onTick: (t) => {
      el.recTime.textContent = clock(t);
      const over = t >= TARGET_SECONDS;
      if (over !== el.recTime.classList.contains('over')) {
        el.recTime.classList.toggle('over', over);
        if (over && rec.state === 'recording') el.recState.textContent = '10 minutes reached. Stop when you are ready; nothing is cut off.';
      }
    },
    onError: (err, fatal) => { showError(err.message); if (fatal) finishRecording(); },
  });
  try {
    await rec.start(state.micId);
  } catch (err) {
    rec.cleanUp();
    el.recState.textContent = micProblem(err);
    return;
  }
  state.recorder = rec;
  await holdAwake();
  setRecordingUi('recording');
  await refreshKept();
});

el.recPause.addEventListener('click', () => {
  const rec = state.recorder;
  if (!rec) return;
  if (rec.state === 'recording') { rec.pause(); setRecordingUi('paused'); }
  else if (rec.state === 'paused') { rec.resume(); setRecordingUi('recording'); }
});

el.recStop.addEventListener('click', () => finishRecording());

async function finishRecording() {
  const rec = state.recorder;
  if (!rec || rec.state === 'stopping') return;
  el.recStop.disabled = true;
  el.recState.textContent = 'Finishing…';
  try {
    const result = await rec.stop();
    state.recorder = null;
    setRecordingUi('idle');
    el.recPanel.hidden = true;
    el.sourceButtons.hidden = false;
    releaseAwake();
    if (result) {
      await closeForm();
      el.stepForm.hidden = true;
      leaveFormPage();
      transcript.reset({ names: peopleNames(), labelled: false });
      el.stepOut.hidden = true;
      state.dirty = false;
      chooseFile(result.file, result.session);
      el.saved.textContent = '';
    }
  } catch (err) {
    showError(`The recording could not be finished: ${err.message}. It is still kept on this device.`);
    state.recorder = null;
    setRecordingUi('idle');
  }
  await refreshKept();
}

function setRecordingUi(mode) {
  const on = mode !== 'idle';
  el.recStart.hidden = on;
  el.recCancel.hidden = on;
  el.recPause.hidden = !on;
  el.recStop.hidden = !on;
  el.recStop.disabled = false;
  el.mic.disabled = on;
  el.setMic.disabled = on;
  el.setMicTest.disabled = on;
  el.start.disabled = on || !state.file;
  el.file.disabled = on;
  el.keptList.querySelectorAll('button').forEach((b) => { b.disabled = on; });
  el.recPause.textContent = mode === 'paused' ? 'Resume' : 'Pause';
  el.recDot.className = `rec-dot${mode === 'recording' ? ' on' : mode === 'paused' ? ' paused' : ''}`;
  el.recState.textContent = mode === 'recording' ? (el.recTime.classList.contains('over') ? '10 minutes reached. Stop when you are ready; nothing is cut off.' : 'Recording. Saved every few seconds. You will see a reminder at 10 minutes.')
    : mode === 'paused' ? 'Paused. Press Resume to carry on in the same recording.'
    : 'Check the green bar moves when you speak, then press Start.';
  if (!on) { el.recTime.textContent = '00:00'; el.recTime.classList.remove('over'); el.level.style.width = '0'; }
}

// Saves the recording as an MP3 (made on this device), which plays almost anywhere.
el.recSave.addEventListener('click', async () => {
  if (!state.file || !state.session || el.recSave.disabled) return;
  const hint = el.recActions.querySelector('.hint');
  const file = state.file;
  const session = state.session;
  el.recSave.disabled = true;
  hint.textContent = 'Making the MP3…';
  try {
    const { toMp3 } = await import('./mp3.js');
    const mp3 = await toMp3(file, (v) => { hint.textContent = `Making the MP3… ${Math.round(v * 100)}%`; });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(mp3);
    a.download = fileName(session, 'mp3');
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    hint.textContent = 'Recording saved as an MP3 in your Downloads folder. The saved file is not encrypted: move it somewhere safe and keep it off Google Drive and other online folders. It is also still kept here until you delete it.';
  } catch (err) {
    hint.textContent = `The MP3 could not be made (${err.message || err}). The recording is still kept here.`;
  } finally {
    el.recSave.disabled = false;
  }
});

el.recDelete.addEventListener('click', async () => {
  if (!state.session) return;
  if (!window.confirm('Delete this recording from this device? This cannot be undone. Any saved copies are not affected.')) return;
  const id = state.session.id;
  await deleteKept(id);
  state.session = null;
  if (state.url) URL.revokeObjectURL(state.url);
  Object.assign(state, { file: null, url: null });
  el.player.removeAttribute('src');
  el.player.load();
  updateDock();
  el.fileInfo.textContent = 'Recording deleted.';
  el.recActions.hidden = true;
  el.start.disabled = true;
  await refreshKept();
});

// Chrome does not know the length of a fresh recording until it has scanned it.
// Jumping to the end once makes it work it out, so the player's slider works.
function fixPlayerLength() {
  const p = el.player;
  const onMeta = () => {
    if (p.duration !== Infinity) return;
    const back = () => { p.removeEventListener('timeupdate', back); p.currentTime = 0; };
    p.addEventListener('timeupdate', back);
    p.currentTime = 1e101;
  };
  p.addEventListener('loadedmetadata', onMeta, { once: true });
}

// ---------- player bar ----------
// One player for both pages, fixed at the bottom of the window. It can be hidden to a
// small button; the ▶ buttons and times in the transcript keep working either way.

const dock = {
  bar: $('dock'), controls: $('dock-controls'), none: $('dock-none'), msg: $('dock-msg'),
  play: $('dock-play'), back: $('dock-back'), fwd: $('dock-fwd'), time: $('dock-time'), seek: $('dock-seek'),
  speed: $('dock-speed'), hide: $('dock-hide'), hide2: $('dock-hide2'), show: $('dock-show'), choose: $('dock-choose'),
  seeking: false, lit: [],
};
const hasAudio = () => !!state.url;
let dockHidden = stored('st-dock-hidden') === '1';

function updateDock() {
  // Only once there is a transcript to listen to, so it never hides the step 1-2 buttons.
  const wanted = !el.stepOut.hidden;
  dock.controls.hidden = !hasAudio();
  dock.none.hidden = hasAudio();
  dock.bar.hidden = !wanted || dockHidden;
  dock.show.hidden = !wanted || !dockHidden;
  document.body.classList.toggle('has-dock', wanted && !dockHidden);
  if (!hasAudio()) { dock.msg.textContent = ''; light(null); }
  paintDock();
}

function paintDock() {
  const p = el.player;
  const len = Number.isFinite(p.duration) ? p.duration : (state.session?.duration || state.duration || 0);
  dock.seek.max = String(len || 0);
  if (!dock.seeking) dock.seek.value = String(p.currentTime || 0);
  dock.time.textContent = `${clock(p.currentTime || 0)} / ${clock(len || 0)}`;
  const playing = !p.paused && !p.ended;
  dock.play.textContent = playing ? '❚❚ Pause' : '▶ Play';
  dock.play.setAttribute('aria-label', playing ? 'Pause' : 'Play');
  dock.show.textContent = playing ? '❚❚ Playing · show player' : '▶ Show player';
}

function setDockHidden(hide) {
  dockHidden = hide;
  try { localStorage.setItem('st-dock-hidden', hide ? '1' : '0'); } catch (_) {}
  updateDock();
  (hide ? dock.show : (hasAudio() ? dock.play : dock.choose)).focus({ preventScroll: true });
}

// If the player has got into a bad state, start it afresh from the copy in memory.
function reloadAudio() {
  const p = el.player;
  p.src = state.url;
  p.load();
}

async function play(t) {
  const p = el.player;
  if (!hasAudio()) {
    if (dockHidden) setDockHidden(false);
    dock.none.querySelector('span').textContent = 'No recording loaded, so the ▶ buttons can’t play anything yet.';
    dock.choose.focus({ preventScroll: true });
    return;
  }
  dock.msg.textContent = '';
  if (p.error) reloadAudio();
  for (let tryNo = 0; tryNo < 2; tryNo++) {
    try {
      if (t !== undefined) p.currentTime = Math.max(0, t - 0.3);
      await p.play();
      return;
    } catch (err) {
      if (err?.name === 'AbortError') return; // another ▶ was pressed straight after
      if (err?.name === 'NotAllowedError') { dock.msg.textContent = 'The browser blocked playback. Press ▶ Play in the player bar.'; return; }
      if (tryNo === 0) { reloadAudio(); continue; }
      dock.msg.textContent = `The recording could not be played (${err?.message || err}). Try choosing the file again.`;
    }
  }
}

dock.play.addEventListener('click', () => {
  const p = el.player;
  if (!p.paused && !p.ended) p.pause();
  else play(p.ended ? 0 : undefined);
});
dock.back.addEventListener('click', () => { el.player.currentTime = Math.max(0, el.player.currentTime - 5); paintDock(); });
dock.fwd.addEventListener('click', () => {
  const p = el.player;
  const len = Number.isFinite(p.duration) ? p.duration : Infinity;
  p.currentTime = Math.min(len, p.currentTime + 5);
  paintDock();
});
dock.seek.addEventListener('input', () => { dock.seeking = true; dock.time.textContent = `${clock(Number(dock.seek.value))} / ${clock(Number(dock.seek.max))}`; });
dock.seek.addEventListener('change', () => { el.player.currentTime = Number(dock.seek.value); dock.seeking = false; paintDock(); });
dock.speed.addEventListener('change', () => { el.player.playbackRate = Number(dock.speed.value); });
dock.hide.addEventListener('click', () => setDockHidden(true));
dock.hide2.addEventListener('click', () => setDockHidden(true));
dock.show.addEventListener('click', () => setDockHidden(false));
dock.choose.addEventListener('click', () => el.file.click());

for (const ev of ['play', 'pause', 'ended', 'loadedmetadata', 'durationchange', 'seeked', 'emptied']) el.player.addEventListener(ev, paintDock);
el.player.addEventListener('ratechange', () => { if (Number(dock.speed.value) !== el.player.playbackRate) el.player.playbackRate = Number(dock.speed.value); });
el.player.addEventListener('loadedmetadata', () => { el.player.playbackRate = Number(dock.speed.value); });
el.player.addEventListener('timeupdate', () => { paintDock(); light(el.player.currentTime); });
el.player.addEventListener('error', () => {
  if (!hasAudio()) return;
  dock.msg.textContent = 'Playback stopped unexpectedly. Press ▶ again: the app will reload the recording from memory.';
});

// Highlight the line being played, in the transcript and in the form.
function light(now) {
  for (const n of dock.lit) n.classList.remove('playing-line');
  dock.lit = [];
  if (now === null || el.player.paused) return;
  // The latest line that has started (▶ starts 0.3 s early), so gaps between lines stay lit.
  let turn = null;
  for (const x of transcript.turns) if (x.t <= now + 0.35 && (!turn || x.t >= turn.t)) turn = x;
  if (!turn) return;
  if (turn.row) dock.lit.push(turn.row);
  dock.lit.push(...el.formRows.querySelectorAll(`.fline[data-turn="${turn.id}"]`));
  for (const n of dock.lit) n.classList.add('playing-line');
}
el.player.addEventListener('pause', () => light(null));
// Show or hide the bar whenever the transcript section appears or goes.
new MutationObserver(updateDock).observe(el.stepOut, { attributes: true, attributeFilter: ['hidden'] });
updateDock();

// ---------- updates ----------

// A new version has been downloaded in the background. Switch to it straight away
// if nothing is in progress; otherwise offer a button so no work is ever lost.
function onUpdate() {
  const busy = state.running || state.recorder || state.draft || (state.dirty && hasTranscript()) || !el.recPanel.hidden;
  if (!busy) { location.reload(); return; }
  if (document.getElementById('update-note')) return;
  const note = document.createElement('p');
  note.id = 'update-note';
  note.className = 'notice';
  note.textContent = 'An update is ready. Finish and save what you are doing, then ';
  const btn = document.createElement('button');
  btn.className = 'btn';
  btn.style.marginLeft = '0.4rem';
  btn.textContent = 'Update now';
  btn.addEventListener('click', () => {
    if (state.running || state.recorder) { showError('Finish recording or transcribing first.'); return; }
    location.reload();
  });
  note.append(btn);
  document.querySelector('main').prepend(note);
}

// ---------- who's in the room ----------

function renderPeople() {
  el.peopleList.textContent = '';
  state.people.forEach((name, i) => {
    const row = document.createElement('div');
    row.className = `person sp-${i}`;
    const input = document.createElement('input');
    input.type = 'text';
    input.value = name;
    input.maxLength = 24;
    input.autocomplete = 'off';
    input.setAttribute('aria-label', `Person ${i + 1}`);
    input.addEventListener('input', () => {
      state.people[i] = input.value;
      transcript.setNames(peopleNames());
      formChanged();
    });
    row.append(input);
    if (state.people.length > 1) {
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'person-remove';
      remove.textContent = 'Remove';
      remove.setAttribute('aria-label', `Remove ${name || `person ${i + 1}`}`);
      remove.addEventListener('click', () => { state.people.splice(i, 1); renderPeople(); });
      row.append(remove);
    }
    el.peopleList.append(row);
  });
  el.personAdd.hidden = state.people.length >= 3;
}

el.personAdd.addEventListener('click', () => {
  if (state.people.length >= 3) return;
  state.people.push(['Helper', 'Helpee', 'Observer'].find((n) => !state.people.includes(n)) || '');
  renderPeople();
});

// ---------- audio settings ----------

const canPickOutput = 'setSinkId' in HTMLMediaElement.prototype;

function loadAudioChoices() {
  try {
    state.micId = localStorage.getItem('st-mic') || '';
    state.outId = localStorage.getItem('st-out') || '';
  } catch (_) {}
  fillDevices().then(applyOutput);
  navigator.mediaDevices?.addEventListener?.('devicechange', () => fillDevices().then(applyOutput));
}

function remember(key, value) {
  try { if (value) localStorage.setItem(key, value); else localStorage.removeItem(key); } catch (_) {}
}

function setMic(id) {
  state.micId = id;
  remember('st-mic', id);
  el.mic.value = id;
  el.setMic.value = id;
}

async function fillDevices() {
  let devices = [];
  try { devices = await navigator.mediaDevices.enumerateDevices(); } catch (_) {}
  const list = (kind) => devices.filter((d) => d.kind === kind && d.deviceId && d.deviceId !== 'communications');
  const fill = (select, items, chosen, fallback) => {
    select.textContent = '';
    const hasDefault = items.some((d) => d.deviceId === 'default');
    if (!hasDefault) select.append(new Option(fallback, ''));
    for (const d of items) select.append(new Option(d.label || fallback, d.deviceId === 'default' ? '' : d.deviceId));
    select.value = chosen;
    if (select.selectedIndex < 0) select.selectedIndex = 0;
    return select.value;
  };
  const mics = list('audioinput');
  const outs = list('audiooutput');
  // Browsers only reveal device names once the microphone has been allowed.
  const named = devices.some((d) => d.label);
  const mic = fill(el.setMic, mics, state.micId, 'Default microphone');
  fill(el.mic, mics, state.micId, 'Default microphone');
  const out = fill(el.setOut, outs, state.outId, 'Default speakers or headphones');
  if (named) { // a remembered device that is no longer plugged in falls back to the default
    if (mic !== state.micId) setMic(mic);
    if (out !== state.outId) { state.outId = out; remember('st-out', out); }
  }
  el.setOut.disabled = !canPickOutput;
  return named;
}

async function applyOutput() {
  if (!canPickOutput) return;
  try { await el.player.setSinkId(state.outId || ''); }
  catch (_) { state.outId = ''; try { await el.player.setSinkId(''); } catch (_) {} }
}

el.audioOpen.addEventListener('click', async () => {
  const opening = el.audioPanel.hidden;
  el.audioPanel.hidden = !opening;
  el.audioOpen.setAttribute('aria-expanded', String(opening));
  if (!opening) { stopMicTest(); return; }
  el.setNote.textContent = canPickOutput ? '' : 'This browser chooses the speakers or headphones itself. Use the sound settings on the device.';
  if (!(await fillDevices()) && !state.recorder) {
    // Ask for the microphone once so the lists can show real names.
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((t) => t.stop());
      await fillDevices();
      await applyOutput();
    } catch (err) {
      el.setNote.textContent = `${micProblem(err)} Until then only the default devices are listed.`;
    }
  }
  el.audioPanel.scrollIntoView({ block: 'nearest' });
});

el.audioClose.addEventListener('click', () => {
  stopMicTest();
  el.audioPanel.hidden = true;
  el.audioOpen.setAttribute('aria-expanded', 'false');
  el.audioOpen.focus();
});

el.setOut.addEventListener('change', async () => {
  state.outId = el.setOut.value;
  remember('st-out', state.outId);
  await applyOutput();
});

el.setMic.addEventListener('change', () => {
  setMic(el.setMic.value);
  if (state.micTest) startMicTest();
  else if (!el.recPanel.hidden && !state.recorder) startPreview();
});

// A short two-note chime, made here so nothing has to be downloaded.
function chime() {
  const rate = 22050;
  const n = Math.round(rate * 0.9);
  const view = new DataView(new ArrayBuffer(44 + n * 2));
  const text = (o, t) => [...t].forEach((ch, i) => view.setUint8(o + i, ch.charCodeAt(0)));
  text(0, 'RIFF'); view.setUint32(4, 36 + n * 2, true); text(8, 'WAVEfmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  text(36, 'data'); view.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    const note = t < 0.4 ? 523.25 : 659.25;
    const local = t < 0.4 ? t : t - 0.4;
    const env = Math.min(1, local / 0.02) * Math.exp(-local * 5);
    view.setInt16(44 + i * 2, Math.sin(2 * Math.PI * note * t) * env * 0.35 * 32767, true);
  }
  return new Blob([view], { type: 'audio/wav' });
}

el.setOutTest.addEventListener('click', async () => {
  const url = URL.createObjectURL(chime());
  const sound = new Audio(url);
  try {
    if (canPickOutput && state.outId) await sound.setSinkId(state.outId);
    await sound.play();
    el.setNote.textContent = 'Playing a test sound. If you cannot hear it, check the volume and the list above.';
  } catch (err) {
    el.setNote.textContent = `The test sound could not be played (${err.message || err}).`;
  }
  sound.addEventListener('ended', () => URL.revokeObjectURL(url), { once: true });
});

async function startMicTest() {
  stopMicTest();
  if (state.recorder) return;
  stopPreview();
  try {
    const meter = await openMeter(el.setLevel);
    state.micTest = meter;
    el.setMicTest.textContent = 'Stop test';
    el.setNote.textContent = 'Speak normally. The green bar should move.';
    meter.timer = setTimeout(stopMicTest, 15000);
  } catch (err) {
    el.setNote.textContent = micProblem(err);
  }
}

function stopMicTest() {
  if (!state.micTest) return;
  clearTimeout(state.micTest.timer);
  state.micTest.cleanUp();
  state.micTest = null;
  el.setLevel.style.width = '0';
  el.setMicTest.textContent = 'Test microphone';
  if (!el.recPanel.hidden && !state.recorder) startPreview();
}

el.setMicTest.addEventListener('click', () => (state.micTest ? stopMicTest() : startMicTest()));

// ---------- college form ----------

function formChanged() {
  if (!form.active) return;
  cancelAnimationFrame(formChanged.raf);
  formChanged.raf = requestAnimationFrame(() => { form.refresh(); showCount(); });
  queueSave();
}

function showCount() {
  const { rows, done } = form.counts;
  el.formCount.textContent = rows ? `${done} of ${rows} commentary boxes filled in` : '';
}

function showForm() {
  el.stepForm.hidden = false;
  el.formStart.hidden = true;
  el.formBody.hidden = false;
  form.sig = '';
  form.refresh();
  form.regrow();
  showCount();
}

// Close the form on screen (it stays saved). The screen changes straight away; the
// returned promise finishes once the last save is written.
async function closeForm() {
  const saving = state.draft ? saveNow() : null; // takes its copy of the transcript right now
  state.draft = null;
  form.clear();
  el.formBody.hidden = true;
  el.formStart.hidden = false;
  el.formStatus.textContent = '';
  el.formCount.textContent = '';
  if (saving) await saving;
  await refreshDrafts();
}

const when = (ms) => new Date(ms).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });

// Steps 1-3 and step 4 are two pages. The browser's Back button returns to the transcript.
const mainEl = document.querySelector('main');
function showPage(onForm, { push = true } = {}) {
  if (onForm && el.stepForm.hidden) onForm = false;
  const was = mainEl.classList.contains('on-form');
  mainEl.classList.toggle('on-form', onForm);
  if (push && onForm && !was) history.pushState({ page: 'form' }, '', '#form');
  if (push && !onForm && was && history.state?.page === 'form') { history.back(); return; }
  window.scrollTo({ top: 0 });
  if (onForm) form.regrow();
  if (onForm) (form.active ? el.formRows.querySelector('textarea') : el.formBegin)?.focus({ preventScroll: true });
}
window.addEventListener('popstate', () => {
  const onForm = history.state?.page === 'form';
  mainEl.classList.toggle('on-form', onForm && !el.stepForm.hidden);
  if (onForm) form.regrow();
  window.scrollTo({ top: 0 });
});
if (location.hash === '#form') history.replaceState(null, '', location.pathname + location.search);
$('go-form').addEventListener('click', () => showPage(true));
$('back-form').addEventListener('click', () => showPage(false));

el.formBegin.addEventListener('click', async () => {
  if (!hasTranscript() || state.running) return;
  form.generate();
  el.fDate.value = ddmmyyyy(new Date(state.session?.started || state.file?.lastModified || Date.now()));
  el.fDateNote.textContent = '';
  // The label is shown in the list without unlocking anything, so it holds only a date.
  state.draft = { id: crypto.randomUUID(), created: Date.now(), label: `Started ${when(Date.now())}` };
  showForm();
  await saveNow();
  el.formRows.querySelector('textarea')?.focus();
});

function queueSave() {
  if (!state.draft) return;
  clearTimeout(state.saveTimer);
  state.saveTimer = setTimeout(() => { saveNow(); }, 800);
}

function saveNow() {
  clearTimeout(state.saveTimer);
  state.saveTimer = null;
  const draft = state.draft;
  if (!draft) return state.saving;
  const content = {
    version: 1,
    people: state.people.slice(),
    names: transcript.names.slice(),
    labelled: transcript.labelled,
    turns: transcript.snapshot(),
    form: form.data(),
    title: el.fTitle.value.trim() || DEFAULT_TITLE,
    date: el.fDate.value.trim(),
    recording: el.fileInfo.textContent,
    sessionId: state.session?.id || null,
  };
  state.saving = state.saving.then(() => saveDraft(draft, content)).then(() => {
    if (state.draft === draft) el.formStatus.textContent = `Saved on this device, encrypted, at ${new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}.`;
  }).catch((err) => {
    el.formStatus.textContent = `Saving on this device failed (${err.message || err}). The storage may be full. Save the PDF now so nothing is lost.`;
  });
  return state.saving;
}

async function dropDraft() {
  const draft = state.draft;
  clearTimeout(state.saveTimer);
  state.saveTimer = null;
  await state.saving;
  state.draft = null;
  if (draft) await deleteDraft(draft.id);
}

el.formDelete.addEventListener('click', async () => {
  if (!state.draft) return;
  if (!window.confirm('Delete this assessor feedback form and all your commentary from this device? This cannot be undone. Any PDF you saved is not affected. The transcript stays on screen.')) return;
  await dropDraft();
  await closeForm();
});

async function refreshDrafts() {
  const drafts = (await listDrafts()).filter((d) => d.id !== state.draft?.id);
  el.draftsList.textContent = '';
  for (const d of drafts) {
    const li = document.createElement('li');
    const label = document.createElement('span');
    label.textContent = `${d.label} · last changed ${when(d.updated)}`;
    const open = document.createElement('button');
    open.className = 'btn';
    open.textContent = 'Open';
    open.addEventListener('click', () => openDraft(d.id));
    const del = document.createElement('button');
    del.className = 'btn danger';
    del.textContent = 'Delete';
    del.addEventListener('click', async () => {
      if (!window.confirm(`Delete the assessor feedback form (${d.label.toLowerCase()}) and its commentary? This cannot be undone.`)) return;
      await deleteDraft(d.id);
      await refreshDrafts();
    });
    const buttons = document.createElement('span');
    buttons.className = 'row';
    buttons.style.margin = '0';
    buttons.append(open, del);
    li.append(label, buttons);
    el.draftsList.append(li);
  }
  el.drafts.hidden = drafts.length === 0;
}

async function openDraft(id) {
  if (state.running || state.recorder) return;
  if (!state.draft && state.dirty && hasTranscript() && !window.confirm('This replaces the transcript on screen, which has not been saved. Continue?')) return;
  let saved;
  try { saved = await loadDraft(id); } catch (err) { showError(`That assessor feedback form could not be opened: ${err.message || err}`); return; }
  await closeForm();
  const c = saved.content;
  state.people = (c.people && c.people.length ? c.people : c.names).slice();
  renderPeople();
  transcript.load({ names: c.names, labelled: c.labelled, turns: c.turns });
  transcript.showTimes(el.times.checked);
  form.load(c.form);
  if (c.title) el.fTitle.value = c.title;
  el.fDate.value = c.date || '';
  el.fDateNote.textContent = '';
  state.draft = saved.meta;
  state.dirty = false;
  el.error.hidden = true;
  el.status.textContent = '';
  el.wrap.hidden = true;
  el.saved.textContent = '';

  // Put the audio back if it was recorded here and is still kept; otherwise ask for the file.
  const session = c.sessionId ? (await listKept()).find((k) => k.id === c.sessionId) : null;
  if (session) {
    try { chooseFile(await loadKept(session), session); } catch (_) { /* carry on without audio */ }
  } else {
    if (state.url) URL.revokeObjectURL(state.url);
    Object.assign(state, { file: null, url: null, session: null });
    el.player.removeAttribute('src');
    el.player.load();
    updateDock();
    el.recActions.hidden = true;
    el.start.disabled = true;
    el.file.value = '';
    el.fileInfo.textContent = c.recording ? `${c.recording}. To hear it, choose the same recording file again.` : '';
  }
  el.stepOut.hidden = false;
  showForm();
  el.formStatus.textContent = `Opened. Last saved ${when(saved.meta.updated)}.`;
  await refreshDrafts();
  await refreshKept();
  showPage(true);
}

// ----- form details: title and tutor (remembered on this device only) -----

function stored(key) { try { return localStorage.getItem(key) || ''; } catch (_) { return ''; } }
el.fTitle.value = stored('st-form-title') || DEFAULT_TITLE;
el.fTutor.value = stored('st-tutor');
el.fTitle.addEventListener('change', () => {
  const v = el.fTitle.value.trim();
  if (!v) el.fTitle.value = DEFAULT_TITLE;
  remember('st-form-title', v && v !== DEFAULT_TITLE ? v : '');
});
el.fTutor.addEventListener('change', () => remember('st-tutor', el.fTutor.value.trim()));
el.fTitle.addEventListener('input', queueSave);

// Date of the session, always written DD.MM.YYYY (dots, so it can go in a file name).
const pad2 = (n) => String(n).padStart(2, '0');
function ddmmyyyy(d) { return `${pad2(d.getDate())}.${pad2(d.getMonth() + 1)}.${d.getFullYear()}`; }
// Accepts 5/12/2026, 05-12-26, 05.12.2026 and similar. Returns '' if it is not a real date.
function tidyDate(text) {
  const m = text.trim().match(/^(\d{1,2})\D+(\d{1,2})\D+(\d{2}|\d{4})$/) || text.trim().match(/^(\d{2})(\d{2})(\d{4})$/);
  if (!m) return '';
  const [d, mo] = [Number(m[1]), Number(m[2])];
  const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
  const date = new Date(y, mo - 1, d);
  return date.getDate() === d && date.getMonth() === mo - 1 ? ddmmyyyy(date) : '';
}
el.fDate.addEventListener('change', () => {
  const raw = el.fDate.value.trim();
  const tidy = raw ? tidyDate(raw) : '';
  if (raw && !tidy) {
    el.fDateNote.textContent = 'That is not a real date. Use day.month.year, for example 05.12.2026.';
  } else {
    el.fDate.value = tidy;
    el.fDateNote.textContent = '';
  }
  queueSave();
});

// File names cannot contain / \ : * ? " < > |, so those become dashes.
function safeName(text) {
  return text.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-').replace(/\s+/g, ' ').replace(/^[\s.]+|[\s.]+$/g, '').slice(0, 120) || 'Assessor feedback form';
}

// Logo pictures were tried and dropped (1 Dec): remove any left from testing.
remember('st-logo', '');
remember('st-foot', '');

// Save the form as a PDF or a Word document, both made on this device.
async function saveForm(kind) {
  if (!form.active) return;
  const word = kind === 'docx';
  el.formPdf.disabled = el.formDocx.disabled = true;
  el.formStatus.textContent = word ? 'Making the Word document…' : 'Making the PDF…';
  try {
    await saveNow();
    const data = {
      title: el.fTitle.value.trim() || DEFAULT_TITLE,
      candidate: el.fName.value.trim(),
      tutor: el.fTutor.value.trim(),
      date: el.fDateNote.textContent ? '' : el.fDate.value.trim(),
      rows: form.exportRows(),
    };
    const blob = word
      ? await (await import('./docx-form.js')).makeFormDocx(data)
      : new Blob([await (await import('./pdf.js')).makeFormPdf(data)], { type: 'application/pdf' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${safeName([data.title, data.date].filter(Boolean).join(' '))}.${word ? 'docx' : 'pdf'}`;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    el.formStatus.textContent = `${word ? 'Word document' : 'PDF'} saved to your Downloads folder. Keep it out of shared or online folders. Your draft is still saved here.`;
  } catch (err) {
    el.formStatus.textContent = `The ${word ? 'Word document' : 'PDF'} could not be made (${err.message || err}). Your commentary is still saved here.`;
  } finally {
    el.formPdf.disabled = el.formDocx.disabled = false;
  }
}
el.formPdf.addEventListener('click', () => saveForm('pdf'));
el.formDocx.addEventListener('click', () => saveForm('docx'));

// Step 4 has gone (new transcript, new recording or cleared): show steps 1-3 again.
function leaveFormPage() {
  document.querySelector('main').classList.remove('on-form');
  if (history.state?.page === 'form') history.replaceState(null, '', location.pathname + location.search);
}
