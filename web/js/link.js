// Phone side of the computer view: gathers what is on screen and hands it to the small server inside the Android app.
import { L } from './i18n.js';
import { native } from './native.js';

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
  window.VN.linkCommand = json => { let c; try { c = JSON.parse(json).do; } catch { return; } if (!on) return; if (c === 'hello') snapshot(); else if (Object.hasOwn?.(source.commands, c) ?? c in source.commands) { source.commands[c](); state(); } };
  setInterval(() => { if (!on) return; if (pts.length) { send('points', pts); pts = []; } if (cols.length) { send('sound', cols); cols = []; } if (++turn % 2 === 0) state(); }, 150);
}
