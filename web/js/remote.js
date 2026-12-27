// Computer side of saved sessions: the same calls as store.js, answered by the phone over Wi-Fi.
import { L } from './i18n.js';
import { CHUNK } from './recorder.js';

const TYPES = { field: Float32Array, raw: Float32Array, peaks: Int16Array }, STEP = 500;

/** code() gives the 6-digit code, gentle() is true while the phone is busy recording, said() shows a message about saving. */
export function remoteStore({ code, gentle, said }) {
  const sounds = new Map(); let saving = Promise.resolve(), keep = null;
  async function read(q) {
    let r; try { r = await fetch(`/read?code=${code()}&${new URLSearchParams(q)}`); } catch { r = null; }
    if (r?.ok) return r.arrayBuffer();
    throw new Error(r?.status === 404 ? L`that session is no longer on the phone` : L`the phone didn’t answer`);
  }
  /** One session's sound is kept in memory at a time, so going back and forth doesn't copy it again. */
  function chunk(id, i) {
    if (keep !== id) { sounds.clear(); keep = id; }
    if (!sounds.has(i)) { const p = read({ op: 'sound', id, from: i }).then(b => new Blob([b])); p.catch(() => sounds.delete(i)); sounds.set(i, p); }
    return sounds.get(i);
  }
  return {
    chunk,
    list: async () => JSON.parse(new TextDecoder().decode(await read({ op: 'list' }))),
    async chunks(id, kind) { const out = []; for (let from = 0; ; from += STEP) { const b = await read({ op: 'rows', id, kind, from }); if (!b.byteLength) return out; out.push(new TYPES[kind](b)); } },
    async sound(s, progress) {
      const n = Math.ceil(s.audio.frames / CHUNK), out = []; let next = 0, done = 0, quit = false;
      const work = async () => { while (next < n && !quit) { const i = next++; out[i] = await chunk(s.id, i); if (progress(++done / n) === false) quit = true; } };
      try { await Promise.all(Array.from({ length: gentle() ? 1 : 3 }, work)); } finally { quit = true; }
      return done === n ? out : null;
    },
    /** Sends only what can be edited. The phone puts it into its own copy. */
    save(s) {
      return saving = saving.then(async () => {
        const body = JSON.stringify({ id: s.id, rev: s.rev || 0, name: s.name, flags: s.flags.map(f => ({ note: f.note || '', explained: !!f.explained })), areas: s.areas || [], blind: s.blind || null });
        let r; try { r = await fetch(`/save?code=${code()}`, { method: 'POST', headers: { 'X-Variometer': '1' }, body }); if (!r.ok) throw 0; r = await r.json(); } catch { return said(L`Not saved. The phone didn’t answer.`); }
        if (r.rev) { s.rev = r.rev; said(''); } else said(L`Not saved. This session was changed on the phone, so go back and open it again.`);
      });
    },
  };
}
