import { L, tr, count, LOC, lang, page } from './i18n.js';
import { native, nativeInfo } from './native.js';
import { FieldSensor, MotionGate, newCapture, hasMagnetometer, isIOS, isAndroid } from './sensors.js';
import { FieldTracker, SoundAnalyser, SoundFlagger, fieldSpectrum } from './dsp.js';
import { Recorder } from './recorder.js';
import { drawThumb, drawRoll, drawGlyph, drawSpectrum, readColours } from './draw.js';
import { initReview, openReview, closeReview, reviewing, paint } from './review.js';
import { describe, fmt } from './words.js';
import { detectPhone, profile, PROFILES, tuneFrom } from './phone.js';
import { initLink, link } from './link.js';
import * as store from './store.js';

const $ = id => document.getElementById(id);
page();
const cfg = { lang: 'auto', theme: 'auto', span: 30, mode: 'placed', sigma: 6, soundDb: 10, drift: true, sound: true, phone: null, phoneSet: false, tuned: null };
try { Object.assign(cfg, JSON.parse(localStorage.variometer || '{}')); } catch { /* storage blocked: defaults are fine */ }
const save = () => { try { localStorage.variometer = JSON.stringify(cfg); } catch { /* same */ } };

const wall = Date.now() / 1000 - performance.now() / 1000;
const clock = t => new Date((wall + t) * 1000).toLocaleTimeString(LOC, { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
let pts = [], sound = [], marks = [], trail = [], latest = null, problem = null, view = 'monitor', slew = 0, lastPt = null, busy = false, rec = null, tuning = null;

/* ---------- Field ---------- */
const tracker = new FieldTracker({ mode: cfg.mode, sigma: cfg.sigma, followDrift: cfg.drift });
const fast = { t: [], b: [] }; // every reading, for the spectrum
const gate = new MotionGate(); gate.start();
const sensor = new FieldSensor((t, x, y, z) => {
  if (problem) { problem = null; showNotice(); }
  if (!lock && !document.hidden) wake();
  const r = latest = tracker.push(t, x, y, z, gate.moving, gate.upIfNoGyro), p = { t, total: r.total, raw: [x, y, z], dx: null, dy: null, dz: null, dT: r.dTotal, state: r.state };
  if (r.d) { [p.dx, p.dy, p.dz] = r.d; trail.push(r.d); if (trail.length > 20) trail.shift(); } else trail = [];
  if (lastPt && r.d && lastPt.dx !== null && t - lastPt.t < 1.5) slew = Math.max(slew, Math.hypot(p.dx - lastPt.dx, p.dy - lastPt.dy, p.dz - lastPt.dz) / Math.max(0.05, t - lastPt.t));
  if (r.state !== 'ready') slew = 0;
  lastPt = p; pts.push(p); if (pts.length > 7000) pts.splice(0, 1000);
  tuning?.field.push([t, x, y, z]);
  rec?.field(t, r, x, y, z); link.point(p);
  if (r.event) { rec?.fieldFlag(r.event); addFlag(r.event); }
}, (why, detail) => { problem = why; console.warn('Magnetometer:', why, detail || ''); showNotice(); }, (t, x, y, z) => {
  if (tracker.state !== 'ready') fast.t.length = fast.b.length = 0;
  fast.t.push(t); fast.b.push(Math.hypot(x, y, z)); if (fast.t.length > 4000) { fast.t.splice(0, 2000); fast.b.splice(0, 2000); }
  rec?.raw(t, x, y, z);
});
const startSensor = () => { sensor.start(); setTimeout(() => { if (!problem && !sensor.live && !document.hidden) { problem = 'silent'; showNotice(); } }, 4000); };

/* ---------- Messages when the sensor is not available ---------- */
const FLAG = 'chrome://flags/#enable-experimental-web-platform-features';
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
function showNotice() {
  const n = $('notice'); n.hidden = !problem; $('readout').hidden = !!problem; n.replaceChildren(); if (!problem) return checks();
  const say = (h, ...body) => n.append(el('h2', { textContent: h }), ...body.map(b => typeof b === 'string' ? el('p', { textContent: b }) : b));
  const also = L`Sound recording works without it.`;
  if (problem === 'missing' && isIOS()) say(L`iPhone keeps its magnetometer private`, L`Apple doesn't let any web page read it, in any browser. To see the field, open this page in Chrome on an Android phone. ${also}`);
  else if (problem === 'missing' && isAndroid()) {
    const copy = el('button', { textContent: L`Copy address`, className: 'primary' });
    copy.onclick = async () => { try { await navigator.clipboard.writeText(FLAG); toast(L`Address copied`); } catch { toast(L`Press and hold the address to copy it`); } };
    say(L`Turn on the magnetometer in Chrome`, L`Chrome keeps it behind a switch that also turns on other unfinished web features, so turn it off again if other sites misbehave.`, el('ol', {},
      el('li', {}, L`Copy this address.`, el('code', { textContent: FLAG }), copy), el('li', { textContent: L`Paste it into the address bar of a new Chrome tab.` }),
      el('li', { textContent: L`Next to “Experimental Web Platform features”, change Default to Enabled, then tap Relaunch.` }), el('li', { textContent: L`Come back to this page.` })), also);
  } else if (problem === 'missing') say(L`No magnetometer here`, L`Open this page in Chrome on an Android phone. ${also}`);
  else if (problem === 'insecure') say(L`This page needs a secure address`, L`Browsers only share sensors and the microphone with pages that start with https.`);
  else if (problem === 'blocked') say(L`Motion sensors are blocked for this page`, L`In Chrome, tap the icon left of the address, open Permissions, allow Motion sensors, then reload. ${also}`);
  else if (problem === 'nohardware') native ? say(L`Android reports no magnetometer`, L`This phone doesn’t offer one to apps. ${also}`) : say(L`Chrome can’t reach the magnetometer`, L`Restart the phone and try once more. If your compass works but this doesn’t, use the Variometer Android app, which reads the sensor directly. ${also}`);
  else { const b = el('button', { textContent: L`Try again`, className: 'primary' }); b.onclick = () => { problem = null; showNotice(); startSensor(); }; say(L`The magnetometer isn’t answering`, L`Close other apps that use the compass, then try again.`, b); }
  checks();
}

/* ---------- Flags ---------- */
function flagRow(f, when, go, changed, amp) {
  if (!f) return el('li', { className: 'empty' }, el('div', { textContent: L`Nothing stood out in this session.` }));
  const text = el('span', { textContent: describe(f) }), main = el(go ? 'button' : 'div', go ? { onclick: go } : {}, el('span', { textContent: when }), text), li = el('li', {}, main);
  const show = () => { li.className = f.moved || f.explained ? 'moved' : ''; text.textContent = describe(f); if (f.explained || f.note) text.append(el('i', { textContent: [f.explained ? L`Explained.` : '', f.note].filter(Boolean).join(' ') })); };
  if (changed) {
    const note = el('button', { textContent: L`Note`, className: 'note' }), box = el('div', { className: 'noteBox', hidden: true });
    const input = el('input', { value: f.note || '', maxLength: 200, placeholder: L`What did you hear or find?`, ariaLabel: L`Note for ${when}` }), tick = el('input', { type: 'checkbox', checked: !!f.explained });
    input.onchange = () => { f.note = input.value.trim(); show(); changed(); }; tick.onchange = () => { f.explained = tick.checked; show(); changed(); };
    input.onkeydown = e => { if (e.key === 'Enter') { input.blur(); note.click(); } };
    note.onclick = () => { box.hidden = !box.hidden; note.setAttribute('aria-expanded', String(!box.hidden)); if (!box.hidden) input.focus(); };
    box.append(input, el('label', {}, tick, L`Explained`)); if (amp) box.append(el('button', { textContent: L`Amplify`, onclick: amp })); li.append(note, box);
  }
  show(); return li;
}
function addFlag(f) { marks.push(f); link.flag(f); if (marks.length > 200) marks.shift(); listFlags(); }
function listFlags() {
  const l = marks.slice(-12).reverse();
  $('flags').replaceChildren(...(l.length ? l.map(f => flagRow(f, clock(f.t))) : [el('li', { className: 'empty' }, el('div', { textContent: L`Changes that stand out from the background appear here.` }))]));
}

/* ---------- Live screen ---------- */
const sign = v => (v < 0 ? '−' : '+') + Math.abs(v).toFixed(2);
let lastDraw = 0, lastText = 0;
function frame(ms) {
  requestAnimationFrame(frame);
  if (ms - lastText > 200) { lastText = ms; words(); }
  if (view !== 'monitor' || ms - lastDraw < (cfg.span > 60 ? 100 : 45)) return; lastDraw = ms;
  const now = ms / 1000;
  while (sound.length && sound[0].t < now - 610) sound.splice(0, 200);
  drawRoll($('roll'), { pts, sound, now, span: cfg.span, wall, marks, soundNote: rec ? (rec.s?.audio ? '' : L`Sound is off for this recording`) : cfg.sound ? L`Sound appears here while recording` : L`Sound is off in Setup` });
  if (!problem) drawGlyph($('glyph'), latest?.d, trail, !!tracker.ev);
}
const put = (id, t) => { const e = $(id); t = String(t); if (e.textContent !== t) e.textContent = t; }; // touching unchanged text wakes the screen reader and costs battery
function words() {
  const r = latest, fresh = lastPt && performance.now() / 1000 - lastPt.t < 2, hand = cfg.mode === 'handheld';
  $('readout').classList.toggle('hit', !!tracker.ev);
  if (r) {
    put('bigCap', hand ? L`Change in total field` : L`Change from resting field`);
    const zeroing = r.state === 'zeroing'; put('bigUnit', zeroing ? '%' : 'µT');
    put('big', zeroing ? Math.round(tracker.progress * 100) : r.change === null ? '…' : hand ? sign(r.dTotal) : r.change.toFixed(2));
    put('bigSub', !fresh ? L`Readings stopped` : r.state === 'zeroing' ? L`Setting zero, ${hand ? L`turn the phone slowly` : L`keep still`}` : r.state === 'moving' ? L`Phone is moving` : tracker.ev ? L`Something changed the field` : L`Steady`);
    put('stTotal', `${r.total.toFixed(1)} µT`);
    put('stNoise', tracker.base ? `${(hand ? tracker.base.sTotal : Math.max(...tracker.base.s)).toFixed(2)} µT` : '–');
    const k = pts.slice(-30); put('stRate', fresh && native ? L`${Math.round(sensor.rate)} a second` : fresh && k.length > 5 ? L`${((k.length - 1) / (k.at(-1).t - k[0].t)).toFixed(1)} a second` : '–');
    put('stSlew', slew ? `${slew.toFixed(1)} µT/s` : '–');
  }
  put('status', rec?.on ? L`Recording` : problem ? L`Sound only` : fresh ? L`Live` : L`Waiting for sensor`);
  if (rec?.on) put('recTime', fmt(rec.time));
}
setInterval(() => { if (view === 'monitor' && !document.hidden) { if (native) return drawSpectrum($('spec'), fieldSpectrum(fast.t, fast.b, 1024), Math.round(1024 / Math.max(10, sensor.rate))); const l = pts.slice(-300).filter(p => p.state === 'ready'); drawSpectrum($('spec'), fieldSpectrum(l.map(p => p.t), l.map(p => p.total)), 25); } }, 1000);

/* ---------- Recording ---------- */
let lastLevel = null, lock; const wake = async () => { try { if (!document.hidden) { lock = true; lock = await navigator.wakeLock?.request('screen'); lock?.addEventListener('release', () => { lock = null; }); } } catch { /* battery saver can refuse */ } };
async function record() {
  if (busy) return; if (tuning) return toast(L`Tuning is still running.`); if (!cfg.sound && problem) return toast(L`Nothing to record. Turn on Record sound in Setup.`);
  busy = true; $('recBtn').disabled = true; $('recBtn').textContent = L`Starting`;
  const r = new Recorder({ column: (t, bands) => { sound.push({ t, bands }); link.column(t, bands); }, flag: f => addFlag({ ...f, t: f.t + r.t0, end: f.end + r.t0 }),
    level: l => { lastLevel = l; put('recLevel', l.clips ? L`Too loud at times` : `${Math.round(l.db)} dB`); $('recMeter').style.transform = `scaleX(${Math.max(0, Math.min(1, (l.db + 70) / 70))})`; }, stopped: why => stop(why) });
  try {
    await r.start({ sound: cfg.sound, soundDb: cfg.soundDb || cfg.tuned?.soundDb || 10, mode: cfg.mode });
  } catch (e) {
    const why = { NotAllowedError: L`Microphone access is blocked. Allow it in the page permissions`, NotFoundError: L`No microphone was found`, NotReadableError: L`Another app is using the microphone. Close it`, SilentError: e.message }[e.name] || L`Sound could not start (${tr(e.message)})`;
    toast(`${tr(why).replace(/\.$/, '')}${cfg.sound && !problem ? L`, or turn off Record sound in Setup.` : '.'}`, 7000);
    busy = false; $('recBtn').disabled = false; $('recBtn').textContent = L`Record`; return;
  }
  rec = r; busy = false; $('recBtn').hidden = true; $('recBtn').disabled = false; $('recBtn').textContent = L`Record`; $('stopBtn').hidden = false; $('recLive').hidden = false; $('recMeter').parentNode.hidden = !r.s.audio;
  if (!r.s.audio) $('recLevel').textContent = L`Field only`;
  const on = r.s.audio && Object.entries({ echoCancellation: L`echo cancelling`, noiseSuppression: L`noise reduction`, autoGainControl: L`automatic gain` }).filter(([k]) => r.s.audio[k] === true).map(a => a[1]);
  if (on?.length) toast(L`This phone refuses to turn off ${on.join(L` and `)}. The recording will include it.`, 7000);
  wake();
}
async function stop(why) {
  const r = rec; if (!r?.on) return;
  $('stopBtn').disabled = true; if (tracker.ev) { const e = tracker.close(tracker.ev.end); r.fieldFlag(e); addFlag(e); }
  await r.stop(); rec = null; $('stopBtn').disabled = false; $('stopBtn').hidden = $('recLive').hidden = true; $('recBtn').hidden = false;
  toast(why ? L`${tr(why)} Recording stopped and saved.` : L`Saved in Sessions`); if (view === 'sessions' && !reviewing()) listAll(); checks();
}
$('recBtn').onclick = record; $('stopBtn').onclick = () => stop();
for (const [id, kind] of [['mkQ', 'question'], ['mkN', 'noise']]) $(id).onclick = () => mark(kind);
function mark(kind) { rec?.mark(kind); addFlag({ kind, t: performance.now() / 1000 }); if (kind === 'question') toast(L`Stay quiet for 10 seconds`); }

/* ---------- Sessions ---------- */
async function listAll() {
  $('review').hidden = true; $('listWrap').hidden = false;
  let l; try { l = (await store.listSessions()).filter(s => s.id !== rec?.s?.id); } catch { $('usage').textContent = L`This browser is blocking storage, so sessions can’t be saved. Private tabs often do this.`; return; }
  const u = await store.usage(); $('usage').textContent = L`Kept only on this phone${u.usage ? L`, using ${(u.usage / 1e6).toFixed(0)} MB` : ''}. Sound takes about 9 MB a minute.`;
  $('sessions').replaceChildren(...(l.length ? l.map(s => {
    const q = k => s.flags.filter(f => f.kind === k && !f.moved).length, n = (c, w) => c ? [count(c, w)] : [];
    return el('li', {}, el('button', { onclick: () => show(s) }, ...(s.thumb ? [Object.assign(el('canvas'), { s, ariaHidden: 'true' })] : []), el('b', { textContent: s.name }), el('span', { textContent: [fmt(s.dur), ...n(q('field'), 'field change'), ...n(q('sound'), 'sound'), ...n(q('question'), 'question')].join(', ') })));
  }) : [el('li', { className: 'empty', textContent: L`No sessions yet. Tap Record to make one.` })]));
  thumbs();
}
const thumbs = () => document.querySelectorAll('#sessions canvas').forEach(c => drawThumb(c, c.s.thumb));
async function show(s) { $('listWrap').hidden = true; $('review').hidden = false; scrollTo(0, 0); await openReview(s, flagRow); }
initReview({ onBack: listAll, onDelete: () => { listAll(); toast(L`Session deleted`); } });
async function recover() { // finish sessions cut short by a crash or a closed tab
  for (const s of await store.listSessions()) if (s.open && s.id !== rec?.s?.id) { s.open = false; if (s.audio?.frames) s.dur = s.audio.frames / s.audio.rate; if (s.audio?.frames || s.fieldRows) { s.name = L`${s.name || L`Session`} (recovered)`; await store.putSession(s); } else await store.deleteSession(s.id); }
}

/* ---------- Shell ---------- */
setInterval(() => { if (view === 'setup' && !document.hidden) status(); }, 1000);
let tt; function toast(m, ms = 3500) { $('toast').textContent = m; clearTimeout(tt); tt = setTimeout(() => { $('toast').textContent = ''; }, ms); }
function go(v) {
  view = v; for (const s of ['monitor', 'sessions', 'setup']) $('view-' + s).hidden = s !== v;
  document.querySelectorAll('nav [data-view]').forEach(b => b.dataset.view === v ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current'));
  closeReview(); if (v === 'sessions') listAll(); if (v === 'setup') checks(); scrollTo(0, 0);
}
document.querySelectorAll('nav [data-view]').forEach(b => { b.onclick = () => go(b.dataset.view); });
function seg(id, key, fn) {
  const all = [...$(id).children], mark = () => all.forEach(b => b.setAttribute('aria-pressed', String(cfg[key]) === b.dataset.v));
  all.forEach(b => { b.onclick = () => { cfg[key] = key === 'span' ? +b.dataset.v : b.dataset.v; save(); mark(); fn?.(); }; }); mark();
}
const modeHint = () => { $('modeHint').textContent = cfg.mode === 'placed' ? L`Leave the phone still. Watches all three axes, and restarts the zero if the phone is nudged.` : L`Walk around with the phone. Watches total strength only, since turning the phone swings the axes.`; };
seg('spanSeg', 'span'); seg('modeSeg', 'mode', () => { tracker.set({ mode: cfg.mode }); modeHint(); }); modeHint();
$('zeroBtn').onclick = () => { if (tracker.ev) { const e = tracker.close(tracker.ev.end); rec?.fieldFlag(e); addFlag(e); } tracker.zero(); slew = 0; };
for (const [id, key, fn] of [['setSigma', 'sigma', v => tracker.set({ sigma: v })], ['setSound', 'soundDb'], ['setDrift', 'drift', v => tracker.set({ followDrift: v })], ['setSoundOn', 'sound']]) {
  const e = $(id), box = e.type === 'checkbox'; box ? e.checked = cfg[key] : e.value = cfg[key];
  e.onchange = () => { cfg[key] = box ? e.checked : +e.value; save(); fn?.(cfg[key]); };
}
$('setLang').value = cfg.lang; $('setLang').onchange = e => { if (rec || busy || tuning) { e.target.value = cfg.lang; return toast(L`Stop the recording first.`); } cfg.lang = e.target.value; save(); location.reload(); };
const dark = matchMedia('(prefers-color-scheme:dark)'), isRed = () => cfg.theme === 'auto' ? dark.matches : cfg.theme === 'red';
function theme() {
  if (cfg.theme === 'auto') delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = cfg.theme;
  $('themeBtn').textContent = isRed() ? L`Daylight` : L`Red light`; readColours(); native?.bars(isRed()); document.querySelector('meta[name=theme-color]').content = isRed() ? '#1a0405' : '#cfd8d8'; paint(); thumbs();
}
$('themeBtn').onclick = () => { cfg.theme = isRed() ? 'paper' : 'red'; save(); theme(); }; dark.onchange = theme; theme();

/* ---------- This phone: profile and tuning ---------- */
const TUNE_SEC = 30;
function applyPhone() {
  const p = profile(cfg.phone), t = cfg.tuned;
  tracker.set({ minUT: t?.minUT ?? (p && !native ? p.step * 3 : 0.3) }); gate.limit = t?.accel ?? p?.accelLimit ?? 0.35; gate.useGyro = !p?.noGyro; if (p?.noGyro) gate.gyro = false;
  const s = $('setSound'), had = s.querySelector('[value="0"]');
  if (t?.soundDb) { if (!had) s.prepend(el('option', { value: '0' })); s.options[0].textContent = L`Tuned`; } else { had?.remove(); if (!cfg.soundDb) cfg.soundDb = 10; }
  s.value = cfg.soundDb;
}
async function drawPhone() {
  const p = profile(cfg.phone), t = cfg.tuned;
  $('phTitle').textContent = p ? L`${p.name} setup` : L`Tune to this phone`; $('phFacts').textContent = (native && nativeInfo.mag ? L`Reading ${nativeInfo.magName} directly from Android. ` : '') + (p?.facts ?? L`Measures your sensor and microphone in the place you’ll use them, then sets the flag limits to match.`);
  $('phPick').value = cfg.phoneSet ? cfg.phone || 'other' : 'auto';
  let list = p?.prepare ?? [];
  if (native) list = list.filter(s => !s.web);
  if (p) { let b; try { b = await navigator.getBattery(); } catch { /* not offered */ } if (b?.charging) list = [{ title: L`Unplug the charger now`, text: L`The phone says it is charging. The current through the battery makes a field of its own.` }, ...list]; }
  $('phSteps').replaceChildren(...list.map(s => el('li', {}, el('b', { textContent: s.title }), el('span', { textContent: s.text }))));
  $('phResult').textContent = !t ? L`Not tuned yet. Until then, standard limits are used.`
    : L`Tuned ${new Date(t.at).toLocaleString(LOC, { dateStyle: 'medium', timeStyle: 'short' })}. Sensor noise ${t.noise.toFixed(2)} µT. Flags field changes from ${t.minUT.toFixed(2)} µT${t.accel ? L`, movement from ${t.accel.toFixed(2)} m/s²` : ''}${t.soundDb ? L`, and sounds ${t.soundDb} dB above background` : L`. Sound was not measured`}.`
      + (t.busy ? L` This spot is magnetically busy. Move away from electronics and steel, then tune again.` : '') + (t.interrupted ? L` A loud sound interrupted the sound check. Tune again somewhere quieter for a better limit.` : '');
  $('phReset').hidden = !t; $('tuneBtn').disabled = !!problem && !tuning; if (!tuning) $('tuneBtn').textContent = t ? L`Tune again` : L`Tune this phone`;
  $('phBanner').hidden = !p || !!t || !!problem; if (p) $('phBannerText').textContent = L`${p.name} detected. A half-minute tuning sets it up for your phone.`;
}
async function tune() {
  if (tuning) { tuning.cancel = true; return; }
  if (rec?.on || busy) return toast(L`Stop the recording first.`);
  const job = tuning = { field: [] }, btn = $('tuneBtn'), wait = ms => new Promise(r => { setTimeout(r, ms); });
  btn.textContent = L`Opening microphone`; let cap = null, loud = null, frames = 0;
  try {
    cap = newCapture(); let an, fl; // listens only; nothing is saved
    const info = await cap.start(p => { if (!an) return; fl.push(frames / an.rate, p.length / an.rate, an.analyse(p).speech); frames += p.length; if (frames / an.rate > 5 && job.on) loud = Math.max(loud ?? 0, fl.over ?? 0); }, () => {});
    an = new SoundAnalyser(info.rate); fl = new SoundFlagger(99);
  } catch { cap = null; }
  wake(); let fail = '';
  for (let i = 4; i > 0 && !job.cancel; i--) { btn.textContent = L`Put it down, starting in ${i}`; await wait(1000); }
  const began = performance.now(), was = gate.limit; let t0 = began, bumps = 0; gate.limit = 0.6; // only a real bump counts while measuring the noise itself
  job.field = []; job.on = true; gate.log = [];
  while (!job.cancel) {
    const k = (performance.now() - t0) / 1000 / TUNE_SEC; if (k >= 1) break;
    btn.textContent = L`Keep still and quiet, ${Math.round(k * 100)}%. Tap to cancel`;
    if (gate.moving) { // start the half minute again by itself; give up only if it never settles
      if (performance.now() - began > 120000) { fail = L`The phone never settled. It felt ${gate.dev.toFixed(2)} m/s² of movement. Try a steadier surface.`; break; }
      bumps++; btn.textContent = L`Felt a bump, starting over. Tap to cancel`; await wait(1000); job.field = []; gate.log = []; loud = null; t0 = performance.now(); continue;
    }
    if (document.hidden) { fail = L`Keep this page on screen while tuning.`; break; }
    await wait(200);
  }
  gate.limit = was; await cap?.stop(); const p = profile(cfg.phone), r = !fail && !job.cancel && tuneFrom(job.field, gate.seen ? gate.log : null, loud, native ? 0 : p?.step, native ? 0.15 : 0.3);
  tuning = null;
  if (r) { cfg.tuned = { ...r, at: Date.now() }; if (r.soundDb) cfg.soundDb = 0; save(); applyPhone(); tracker.zero(); toast(L`Tuned to this phone`); }
  else toast(job.cancel ? L`Tuning cancelled` : fail || L`Too few readings arrived. Check the magnetometer, then try again.`, 5000);
  drawPhone();
}
$('tuneBtn').onclick = tune;
$('phReset').onclick = () => { cfg.tuned = null; if (!cfg.soundDb) cfg.soundDb = 10; save(); applyPhone(); drawPhone(); };
$('phPick').append(...PROFILES.map(p => el('option', { value: p.id, textContent: p.name })), el('option', { value: 'other', textContent: L`Another phone` }));
$('phPick').onchange = async e => {
  const v = e.target.value, was = cfg.phone; cfg.phoneSet = v !== 'auto'; cfg.phone = v === 'auto' ? (await detectPhone())?.id ?? null : v === 'other' ? null : v;
  if (cfg.phone !== was) { cfg.tuned = null; if (!cfg.soundDb) cfg.soundDb = 10; } save(); applyPhone(); drawPhone();
};
$('phGo').onclick = () => go('setup');
detectPhone().then(p => { if (p && !cfg.phoneSet && cfg.phone !== p.id) { cfg.phone = p.id; cfg.tuned = null; save(); } applyPhone(); drawPhone(); });

/* ---------- Following along on a computer ---------- */
initLink({
  wall, points: () => pts, sound: () => sound, marks: () => marks,
  state: () => ({ status: rec?.on ? 'rec' : problem ? 'nosensor' : lastPt && performance.now() / 1000 - lastPt.t < 2 ? 'live' : 'wait', field: latest?.state ?? null, progress: tracker.progress, hit: !!tracker.ev, mode: cfg.mode,
    change: latest?.change ?? null, dTotal: latest?.dTotal ?? null, total: latest?.total ?? null, d: latest?.d ?? null, noise: tracker.base ? (cfg.mode === 'handheld' ? tracker.base.sTotal : Math.max(...tracker.base.s)) : null,
    rate: native ? Math.round(sensor.rate) : null, slew, time: rec?.on ? rec.time : null, level: rec?.on ? lastLevel : null, audio: !!rec?.s?.audio, phone: nativeInfo?.model ?? '', busy }),
  commands: { question: () => mark('question'), noise: () => mark('noise'), zero: () => $('zeroBtn').click(), record: () => { if (!rec) record(); }, stop: () => stop() },
});

function checks() {
  drawPhone(); status();
}
let shown = '';
function status() {
  const rows = [[L`Magnetometer`, problem ? L`Not available` : sensor.live ? L`Live` : hasMagnetometer() ? L`Starting` : L`Not available`], [L`Movement check`, gate.gyro ? L`Gyroscope and accelerometer` : gate.seen ? L`Accelerometer, feels ${gate.dev.toFixed(2)}, limit ${gate.level.toFixed(2)} m/s²` : L`No motion sensor, so nudges can look like field changes`],
    [L`Microphone`, native || navigator.mediaDevices?.getUserMedia ? L`Asked for when you record` : L`Not available`], [L`Works offline`, native || navigator.serviceWorker?.controller ? L`Yes` : L`After the next visit`]];
  const now = JSON.stringify(rows); if (now === shown) return; shown = now;
  $('checks').replaceChildren(...rows.map(([a, b]) => el('div', {}, el('dt', { textContent: a }), el('dd', { textContent: b }))));
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { if (rec?.on) rec.away = performance.now(); return; }
  if (!hasMagnetometer()) { /* nothing to restart */ } else if (!problem || problem === 'silent') { problem = null; startSensor(); }
  if (rec?.on) { wake(); if (rec.away && performance.now() - rec.away > 1500) toast(L`The field isn’t measured while this page is hidden. Keep it on screen.`, 6000); }
});
addEventListener('beforeunload', e => { if (rec?.on) e.preventDefault(); });
addEventListener('resize', () => paint());
listFlags(); go('monitor'); startSensor(); recover().catch(() => {}); requestAnimationFrame(frame);
if (native) {
  $('specHint').textContent = L`How strongly the total field repeats at each rate, from the last ten seconds or so.`;
  $('limitRate').textContent = L`This app reads every value the sensor offers, usually up to 100 a second, and averages them ten times a second for the chart. That catches magnets, steel, vehicles, lifts, motors starting and direct current. The 50 Hz hum of mains wiring is at the very edge of what it can sample, so it may show falsely or not at all.`;
  $('limitAndroid').textContent = L`Android removes the phone’s own magnetism first. When it updates that correction, all axes can jump at once with nothing nearby.`;
  $('limitSound').textContent = L`Sound comes from the least processed microphone source Android offers, with echo cancelling, noise reduction and automatic gain switched off. Each session lists what the phone confirmed. Filtering built into the microphone hardware can’t be undone.`;
  window.VN.back = () => { const d = document.querySelector('dialog[open]'); if (d) { d.close(); return true; } if (reviewing()) { $('backBtn').click(); return true; } if (view !== 'monitor') { go('monitor'); return true; } return false; };
} else if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
