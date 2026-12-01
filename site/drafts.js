// College forms in progress, kept on this device so commentary can be written over
// several sittings.
//
// Safety design (same as the recorder):
//  - Each draft (transcript + commentary) is encrypted with AES-GCM 256-bit using the
//    browser's non-extractable key. Only the date and a plain label are stored unencrypted,
//    so the list can be shown without unlocking anything. The label never contains text
//    from the transcript.
//  - Nothing is deleted silently. Drafts stay until Frances deletes them.
//  - Nothing is sent anywhere: this is browser storage on this device only.

import { DB, openDb, getKey, promisify, done } from './recorder.js';

const enc = new TextEncoder();
const dec = new TextDecoder();

/** Drafts on this device, newest first: [{ id, created, updated, label }]. Creates no storage. */
export async function listDrafts() {
  try {
    if (indexedDB.databases) {
      const names = (await indexedDB.databases()).map((d) => d.name);
      if (!names.includes(DB)) return [];
    }
    const db = await openDb();
    const all = await promisify(db.transaction('drafts').objectStore('drafts').getAll());
    return all.map(({ id, created, updated, label }) => ({ id, created, updated, label })).sort((a, b) => b.updated - a.updated);
  } catch (_) {
    return [];
  }
}

/** Save (or replace) a draft. `content` is any JSON-able object; it is stored encrypted. */
export async function saveDraft({ id, created, label }, content) {
  const key = await getKey();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(content)));
  const db = await openDb();
  const tx = db.transaction('drafts', 'readwrite');
  tx.objectStore('drafts').put({ id, created, updated: Date.now(), label, iv, data });
  await done(tx);
}

export async function loadDraft(id) {
  const db = await openDb();
  const row = await promisify(db.transaction('drafts').objectStore('drafts').get(id));
  if (!row) throw new Error('That assessor feedback form is no longer on this device.');
  const key = await getKey();
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: row.iv }, key, row.data);
  return { meta: { id: row.id, created: row.created, updated: row.updated, label: row.label }, content: JSON.parse(dec.decode(plain)) };
}

export async function deleteDraft(id) {
  const db = await openDb();
  const tx = db.transaction('drafts', 'readwrite');
  tx.objectStore('drafts').delete(id);
  await done(tx);
}
