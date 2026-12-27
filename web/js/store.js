// Sessions live only on this phone, in IndexedDB. Audio and field data are written every two
// seconds while recording, so a crash or a dead battery loses at most the last moments.

let dbp;
const open = () => dbp ??= new Promise((ok, no) => {
  const r = indexedDB.open('variometer', 1);
  r.onupgradeneeded = () => { r.result.createObjectStore('sessions', { keyPath: 'id' }); r.result.createObjectStore('chunks'); };
  r.onsuccess = () => ok(r.result); r.onerror = () => { dbp = null; no(r.error); };
});
const tx = async (stores, mode, fn) => {
  const t = (await open()).transaction(stores, mode), q = fn(t);
  return new Promise((ok, no) => { t.oncomplete = () => ok(q?.result); t.onerror = t.onabort = () => no(t.error || new Error('Storage failed')); });
};
const range = (id, kind) => IDBKeyRange.bound([id, kind, 0], [id, kind, Infinity]);

// On the computer page the sessions are on the phone, and `far` (remote.js) fetches them from there.
let far = null;
export const useRemote = r => { far = r; };
export const isRemote = () => !!far;

/** `rev` counts edits, so a computer can't write over something changed on the phone since it looked. */
export const putSession = s => { if (far) return far.save(s); s.rev = (s.rev || 0) + 1; return tx('sessions', 'readwrite', t => t.objectStore('sessions').put(s)); };
export const getSession = id => tx('sessions', 'readonly', t => t.objectStore('sessions').get(id));
export const listSessions = async () => far ? far.list() : (await tx('sessions', 'readonly', t => t.objectStore('sessions').getAll())).sort((a, b) => b.start - a.start);
/** Saves a chunk and the session record together, so they never disagree. */
export const putChunk = (session, kind, index, data) => tx(['sessions', 'chunks'], 'readwrite', t => {
  t.objectStore('chunks').put(data, [session.id, kind, index]); t.objectStore('sessions').put(session);
});
export const getChunk = (id, kind, i) => far ? far.chunk(id, i) : tx('chunks', 'readonly', t => t.objectStore('chunks').get([id, kind, i]));
export const getChunks = (id, kind) => far ? far.chunks(id, kind) : tx('chunks', 'readonly', t => t.objectStore('chunks').getAll(range(id, kind)));
/** Up to `n` chunks in order, starting at number `from`. */
export const getSome = (id, kind, from, n) => tx('chunks', 'readonly', t => t.objectStore('chunks').getAll(IDBKeyRange.bound([id, kind, from], [id, kind, Infinity]), n));
/** All the sound of a session. progress(share) returns false to give up. */
export const getSound = (s, progress) => far ? far.sound(s, progress) : getChunks(s.id, 'audio');
export const deleteSession = id => tx(['sessions', 'chunks'], 'readwrite', t => {
  t.objectStore('sessions').delete(id);
  for (const k of ['audio', 'field', 'peaks', 'raw']) t.objectStore('chunks').delete(range(id, k));
});
export const usage = async () => { try { return (await navigator.storage.estimate()); } catch { return {}; } };
export const persist = () => navigator.storage?.persist?.().catch(() => false);
