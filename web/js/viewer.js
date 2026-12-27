// Computer side of the live view. Draws what the phone sends, using the phone app's own charts.
import { L, LOC, lang, page } from './i18n.js';
import { drawRoll, drawGlyph, readColours } from './draw.js';
import { describe, fmt } from './words.js';
import { flagRow, sessionRows, thumbs } from './rows.js';
import { initReview, openReview, closeReview, reviewing, paint } from './review.js';
import { remoteStore } from './remote.js';
import * as store from './store.js';

page();
const $ = id => document.getElementById(id), root = document.documentElement;
let code = '', es = null, pts = [], sound = [], marks = [], st = null, off = null, trail = [], span = 30, heard = 0, theme = null;
try { theme = localStorage.vmTheme || null; code = sessionStorage.vmCode || ''; } catch { /* private window */ }
const put = (id, t) => { const e = $(id); t = String(t); if (e.textContent !== t) e.textContent = t; };
const STATES = ['zeroing', 'moving', 'ready'], bands = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const toPoint = a => ({ t: a[0], total: a[1], dx: a[2], dy: a[3], dz: a[4], dT: a[5], state: STATES[a[6]] });
const now = () => Date.now() / 1000 + (off ?? 0);
const clock = t => new Date((t - (off ?? 0)) * 1000).toLocaleTimeString(LOC, { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });

/* ---------- Connecting ---------- */
async function join(c) {
  put('pairMsg', L`Connecting`);
  let r; try { r = await fetch(`/check?code=${encodeURIComponent(c)}`); } catch { return put('pairMsg', L`The phone didn’t answer. Check that the computer view is still on.`); }
  if (r.status === 429) return put('pairMsg', L`Too many wrong codes. Stop and start the computer view on the phone to get a new one.`);
  if (!r.ok) { try { delete sessionStorage.vmCode; } catch { /* same */ } return put('pairMsg', L`That code isn’t right. Look at the phone again.`); }
  code = c; try { sessionStorage.vmCode = c; } catch { /* same */ }
  $('pair').hidden = true; $('tabs').hidden = false; tab('live'); open(); fill().catch(() => {});
}
$('pairForm').onsubmit = e => { e.preventDefault(); const c = $('code').value.replace(/\D/g, ''); if (c.length === 6) join(c); else put('pairMsg', L`The code has 6 digits.`); };
function open() {
  es?.close(); es = new EventSource(`/events?code=${code}`); const on = (n, f) => es.addEventListener(n, e => { heard = Date.now(); f(JSON.parse(e.data)); });
  on('snap', d => { pts = d.p.map(toPoint); sound = d.s.map(c => ({ t: c[0], bands: bands(c[1]) })); marks = d.f; list(); });
  on('points', d => { pts.push(...d.map(toPoint)); if (pts.length > 7000) pts.splice(0, 1000); });
  on('sound', d => { for (const c of d) sound.push({ t: c[0], bands: bands(c[1]) }); });
  on('flag', f => { marks.push(f); if (marks.length > 300) marks.shift(); list(); });
  on('state', s => { const o = s.now - Date.now() / 1000; off = off === null || Math.abs(o - off) > 1 ? o : Math.max(o, off - 0.001); if (st?.status === 'rec' && s.status !== 'rec' && where === 'saved' && !reviewing()) setTimeout(listSaved, 800); st = s; if (s.d) { trail.push(s.d); if (trail.length > 20) trail.shift(); } else trail = []; words(); });
}

/* ---------- Showing ---------- */
const sign = v => (v < 0 ? '−' : '+') + Math.abs(v).toFixed(2);
function words() {
  const s = st, hand = s.mode === 'handheld', z = s.field === 'zeroing';
  $('readout').classList.toggle('hit', s.hit);
  put('bigCap', hand ? L`Change in total field` : L`Change from resting field`); put('bigUnit', z ? '%' : 'µT');
  put('big', z ? Math.round(s.progress * 100) : s.change === null ? '…' : hand ? sign(s.dTotal) : s.change.toFixed(2));
  put('bigSub', s.status === 'wait' ? L`Readings stopped` : z ? L`Setting zero` : s.field === 'moving' ? L`Phone is moving` : s.hit ? L`Something changed the field` : L`Steady`);
  put('stTotal', s.total === null ? '–' : `${s.total.toFixed(1)} µT`); put('stNoise', s.noise === null ? '–' : `${s.noise.toFixed(2)} µT`);
  put('stRate', s.rate ? L`${s.rate} a second` : '–'); put('stSlew', s.slew ? `${s.slew.toFixed(1)} µT/s` : '–');
  const on = s.status === 'rec'; put('clock', on ? `${fmt(s.time)}${s.level ? `   ${Math.round(s.level.db)} dB` : ''}` : '');
  put('recBtn', on ? L`Stop` : s.busy ? L`Starting` : L`Record`); $('recBtn').disabled = s.busy; for (const id of ['mkQ', 'mkN']) $(id).disabled = !on;
}
const li = (when, what) => { const l = document.createElement('li'), d = document.createElement('div'); for (const t of [when, what]) d.append(Object.assign(document.createElement('span'), { textContent: t })); l.append(d); return l; };
function list() {
  $('flags').replaceChildren(...(marks.length ? marks.slice(-60).reverse().map(f => { const l = li(clock(f.t), describe(f)); if (f.moved) l.className = 'moved'; return l; }) : [Object.assign(document.createElement('li'), { className: 'empty', textContent: L`Changes that stand out from the background appear here.` })]));
}
function frame() {
  requestAnimationFrame(frame); if (!st) return;
  const lost = Date.now() - heard > 4000; $('gone').hidden = !lost; if (lost) put('gone', L`Nothing is arriving from the phone. Keep Variometer open on its screen and both devices on the same Wi-Fi.`);
  put('status', lost ? L`Not connected` : { rec: L`Recording`, live: L`Live`, nosensor: L`Sound only`, wait: L`Waiting for sensor` }[st.status]);
  if (where !== 'live') return;
  const t = now() - 0.25; while (sound.length && sound[0].t < t - 610) sound.splice(0, 200);
  drawRoll($('roll'), { pts, sound, now: t, span, wall: -(off ?? 0), marks, soundNote: st.status === 'rec' ? (st.audio ? '' : L`Sound is off for this recording`) : L`Sound appears here while recording` });
  drawGlyph($('glyph'), st.d, trail, st.hit);
}

/* ---------- Controls ---------- */
const cmd = c => fetch(`/cmd?code=${code}`, { method: 'POST', headers: { 'X-Variometer': '1' }, body: JSON.stringify({ do: c }) }).catch(() => {});
$('recBtn').onclick = () => { $('recBtn').disabled = true; cmd(st?.status === 'rec' ? 'stop' : 'record'); };
$('mkQ').onclick = () => cmd('question'); $('mkN').onclick = () => cmd('noise'); $('zeroBtn').onclick = () => cmd('zero');
const segs = [...$('spanSeg').children], pick = () => segs.forEach(b => b.setAttribute('aria-pressed', String(+b.dataset.v === span)));
segs.forEach(b => { b.onclick = () => { span = +b.dataset.v; pick(); }; }); pick();
const dark = matchMedia('(prefers-color-scheme:dark)'), isRed = () => theme ? theme === 'red' : dark.matches;
const look = () => { if (theme) root.dataset.theme = theme; else delete root.dataset.theme; put('themeBtn', isRed() ? L`Daylight` : L`Red light`); readColours(); paint(); thumbs(); };
$('themeBtn').onclick = () => { theme = isRed() ? 'paper' : 'red'; try { localStorage.vmTheme = theme; } catch { /* same */ } look(); }; dark.onchange = look; look();

/* ---------- Saved sessions. The screen is the phone app's own, taken from its page, so both always match. ---------- */
let where = 'live';
store.useRemote(remoteStore({ code: () => code, gentle: () => st?.status === 'rec', said: t => put('saveNote', t) }));
let filling = null;
const fill = () => filling ??= build().catch(e => { filling = null; throw e; });
async function build() {
  const d = new DOMParser().parseFromString(await (await fetch('index.html')).text(), 'text/html'); page(d); const get = id => document.adoptNode(d.getElementById(id));
  $('saved').append(get('listWrap'), get('review')); document.body.append(get('exportSheet'), get('blindSheet'), get('player'));
  const side = document.createElement('aside'), main = document.createElement('div'), r = $('review'), flags = $('rvFlags');
  for (const e of [$('ampListWrap'), flags.previousElementSibling, flags, $('blindText').previousElementSibling, $('blindText'), $('blindBtn').parentNode]) side.append(e);
  $('rvDelete').parentNode.hidden = true; main.append(Object.assign(document.createElement('p'), { id: 'saveNote', role: 'status' }), ...r.childNodes); r.append(main, side); // deleting stays on the phone
  initReview({ onBack: listSaved, onDelete: listSaved });
}
async function listSaved() {
  $('review').hidden = true; $('listWrap').hidden = false; put('usage', L`Getting the list from the phone`);
  try { $('sessions').replaceChildren(...sessionRows(await store.listSessions(), show, L`No sessions yet.`)); } catch (e) { return put('usage', L`The list didn’t arrive (${e.message}).`); }
  put('usage', L`These stay on the phone. Opening one copies it here over your Wi-Fi, and your changes are saved on the phone.${st?.status === 'rec' ? L` The phone is recording now, so use headphones.` : ''}`); thumbs();
}
async function show(s) {
  $('listWrap').hidden = true; $('review').hidden = false; scrollTo(0, 0);
  put('saveNote', ''); try { await openReview(s, flagRow); } catch (e) { closeReview(); await listSaved(); put('usage', L`That session didn’t open (${e.message}).`); }
}
async function tab(v) {
  if (v === 'saved') try { await fill(); } catch { return; }
  where = v; for (const b of $('tabs').children) b.setAttribute('aria-pressed', String(b.dataset.v === v));
  $('live').hidden = v !== 'live'; $('saved').hidden = v !== 'saved'; if (v === 'saved') { closeReview(); listSaved(); } else if (reviewing()) closeReview();
}
for (const b of $('tabs').children) b.onclick = () => tab(b.dataset.v);
addEventListener('resize', () => { paint(); thumbs(); });

/* ---------- Listening live ---------- */
$('langBtn').textContent = lang === 'es' ? 'English' : 'Español'; $('langBtn').onclick = () => { try { localStorage.vmLang = lang === 'es' ? 'en' : 'es'; } catch { /* same */ } location.reload(); };
let ctx = null, ears = null, gain, at = 0;
$('listenBtn').onclick = async () => {
  if (ears) { ears.close(); ears = null; await ctx.close(); ctx = null; $('volBox').hidden = true; return put('listenBtn', L`Listen live`); }
  ctx = new AudioContext(); gain = ctx.createGain(); at = 0;
  const guard = new DynamicsCompressorNode(ctx, { threshold: -12, knee: 6, ratio: 20, attack: 0.002, release: 0.15 }); // keeps a sudden bang from hurting
  gain.connect(guard).connect(ctx.destination); level(); await ctx.resume();
  ears = new EventSource(`/events?code=${code}&audio=1`); $('volBox').hidden = false; put('listenBtn', L`Stop listening`);
  ears.addEventListener('pcm', e => {
    if (!ctx) return; const { r, d } = JSON.parse(e.data), s = atob(d), n = s.length >> 1, b = ctx.createBuffer(1, n, r), c = b.getChannelData(0);
    for (let i = 0; i < n; i++) c[i] = ((s.charCodeAt(2 * i) | (s.charCodeAt(2 * i + 1) << 8)) << 16 >> 16) / 32768;
    const t = ctx.currentTime; if (at < t + 0.02 || at > t + 1.2) at = t + 0.25; // a quarter second of slack for the Wi-Fi
    const src = new AudioBufferSourceNode(ctx, { buffer: b }); src.connect(gain); src.start(at); at += n / r;
  });
};
const level = () => { if (gain) gain.gain.value = 10 ** ($('vol').value / 20); }; $('vol').oninput = level;

requestAnimationFrame(frame); if (code) join(code); else $('code').focus();
