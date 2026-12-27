// Phone side of the computer view: gathers what is on screen and hands it to the small server inside the Android app.
import { L } from './i18n.js';
import { native } from './native.js';
import * as store from './store.js';

const $ = id => document.getElementById(id), r = (v, n = 3) => v === null || !Number.isFinite(v) ? null : +v.toFixed(n);
const STATES = ['zeroing', 'moving', 'ready'], b64 = a => btoa(String.fromCharCode(...a));
let on = false, src, pts = [], cols = [], turn = 0;
const point = p => [r(p.t + src.wall), r(p.total, 2), r(p.dx), r(p.dy), r(p.dz), r(p.dT), STATES.indexOf(p.state)];
const flag = f => ({ ...f, t: r(f.t + src.wall), end: f.end ? r(f.end + src.wall) : undefined, d: undefined });
const send = (event, data) => native.linkSend(event, JSON.stringify(data));

export const link = {
  point(p) { if (on) pts.push(point(p)); },
  column(t, bands) { if (on) cols.push([r(t + src.wall), b64(bands)]); },
  flag(f) { if (on) send('flag', flag(f)); },
};
/** Everything a computer needs when it joins late. */
function snapshot() {
  const now = performance.now() / 1000;
  send('snap', { p: src.points().filter(p => p.t > now - 610).map(point), s: src.sound().filter(c => c.t > now - 130).map(c => [r(c.t + src.wall), b64(c.bands)]), f: src.marks().slice(-100).map(flag) });
  state();
}
function state() { const s = src.state(); send('state', { ...s, now: r(performance.now() / 1000 + src.wall), d: s.d?.map(v => r(v)) ?? null, change: r(s.change), dTotal: r(s.dTotal), total: r(s.total, 2), noise: r(s.noise), slew: r(s.slew, 1) }); }

/* ---------- Saved sessions, read and edited from the computer ---------- */
const text = o => new Blob([JSON.stringify(o)]), whole = b => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result.slice(r.result.indexOf(',') + 1)); r.onerror = () => no(r.error); r.readAsDataURL(b); });
async function answer(c) {
  if (c.op === 'list') return text((await store.listSessions()).filter(s => !s.open));
  if (c.op === 'sound') return store.getChunk(c.id, 'audio', c.from);
  if (c.op === 'rows' && ['field', 'raw', 'peaks'].includes(c.kind)) return new Blob(await store.getSome(c.id, c.kind, c.from, 500));
  if (c.op === 'save') return text(await edit(JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(c.body), x => x.charCodeAt(0))))));
  return null;
}
/** Copies only the editable parts, each checked, into the phone's own record. */
async function edit(b) {
  const s = await store.getSession(b.id); if (!s || s.open || (s.rev || 0) !== b.rev || b.flags?.length !== s.flags.length) return {};
  const words = (v, n) => String(v ?? '').slice(0, n), num = v => typeof v === 'number' && Number.isFinite(v);
  s.name = words(b.name, 80) || s.name; s.flags.forEach((f, i) => { f.note = words(b.flags[i].note, 200); f.explained = b.flags[i].explained === true; });
  s.areas = (Array.isArray(b.areas) ? b.areas : []).filter(x => num(x.a) && num(x.b) && num(x.db) && x.a >= 0 && x.b > x.a && x.b <= s.dur + 1).slice(0, 200).map(x => ({ a: x.a, b: x.b, db: Math.max(0, Math.min(60, x.db)) }));
  if (b.blind && ['n', 'real', 'plain'].every(k => num(b.blind[k]))) s.blind = { n: b.blind.n, real: b.blind.real, plain: b.blind.plain };
  await store.putSession(s); src.changed(s.id); return { rev: s.rev };
}
async function reply(c) { let b = null; try { b = await answer(c); } catch (e) { console.warn('Computer view:', e.message); } native.linkReply(c.n, b ? (b.size ? await whole(b) : '') : null); }

export function initLink(source) {
  src = source; if (!native?.link) return;
  $('linkBox').hidden = false;
  $('linkBtn').onclick = () => {
    const info = native.link(!on); on = !!info; pts = []; cols = [];
    $('linkOn').hidden = !on; $('linkBtn').textContent = on ? L`Stop computer view` : L`Start computer view`;
    if (on) { const i = JSON.parse(info); $('linkUrl').textContent = i.url; $('linkCode').textContent = i.code.replace(/(...)/, '$1 '); $('linkCount').textContent = L`Waiting for a computer`; }
    else if (info === '' && $('linkBtn').dataset.was !== 'on') { $('linkOn').hidden = false; $('linkUrl').textContent = $('linkCode').textContent = '–'; $('linkCount').textContent = L`Connect the phone to Wi-Fi first, or turn on its hotspot and join it from the computer.`; }
    $('linkBtn').dataset.was = on ? 'on' : '';
  };
  window.VN.linkViewers = n => { if (on) $('linkCount').textContent = n === 1 ? L`1 computer connected` : n ? L`${n} computers connected` : L`Waiting for a computer`; };
  window.VN.linkCommand = json => { let c, m; try { m = JSON.parse(json); c = m.do; } catch { return; } if (!on) return; if (c === 'read') return void reply(m); if (c === 'hello') snapshot(); else if (Object.hasOwn?.(source.commands, c) ?? c in source.commands) { source.commands[c](); state(); } };
  setInterval(() => { if (!on) return; if (pts.length) { send('points', pts); pts = []; } if (cols.length) { send('sound', cols); cols = []; } if (++turn % 2 === 0) state(); }, 150);
}
