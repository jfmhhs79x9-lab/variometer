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

export const putSession = s => tx('sessions', 'readwrite', t => t.objectStore('sessions').put(s));
export const getSession = id => tx('sessions', 'readonly', t => t.objectStore('sessions').get(id));
export const listSessions = async () => (await tx('sessions', 'readonly', t => t.objectStore('sessions').getAll())).sort((a, b) => b.start - a.start);
/** Saves a chunk and the session record together, so they never disagree. */
export const putChunk = (session, kind, index, data) => tx(['sessions', 'chunks'], 'readwrite', t => {
  t.objectStore('chunks').put(data, [session.id, kind, index]); t.objectStore('sessions').put(session);
});
export const getChunk = (id, kind, i) => tx('chunks', 'readonly', t => t.objectStore('chunks').get([id, kind, i]));
export const getChunks = (id, kind) => tx('chunks', 'readonly', t => t.objectStore('chunks').getAll(range(id, kind)));
export const deleteSession = id => tx(['sessions', 'chunks'], 'readwrite', t => {
  t.objectStore('sessions').delete(id);
  for (const k of ['audio', 'field', 'peaks', 'raw']) t.objectStore('chunks').delete(range(id, k));
});
export const usage = async () => { try { return (await navigator.storage.estimate()); } catch { return {}; } };
export const persist = () => navigator.storage?.persist?.().catch(() => false);
