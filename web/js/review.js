// Playback, close listening and export for one saved session.
import { L, tr, count, LOC } from './i18n.js';
import { native, saveNative } from './native.js';
import * as store from './store.js';
import { describe, fmt } from './words.js';
import { SoundAnalyser, from24, floatTo24, wavHeader, amplify, autoGain, MAX_DB } from './dsp.js';
import { drawDetail, drawOverview, picture } from './draw.js';
import { together, togetherText, blindClips, blindText, fieldFlags, soundFlags, LEN } from './analysis.js';
import { zip } from './zip.js';
import { buildReport } from './report.js';
import { CHUNK, PEAK, ROW } from './recorder.js';

const $ = id => document.getElementById(id);
let player = null; // found in initReview, because the computer page adds this screen after loading
let S, pts, peaks, view, sel, cols, wave, head = 0, url, gain, actx, cache = new Map(), job = 0, raf = 0, flagRow, zoom = 8, blobs = [], area = null, plain = false, done = new Map();

const rate = () => S.audio.rate, dur = () => Math.max(0.1, S.dur);

export async function openReview(session, makeRow) {
  const here = () => S === session;
  closeReview(); S = session; flagRow = makeRow; head = 0; sel = null; view = { a: 0, b: Math.min(zoom, dur()) };
  $('rvName').value = S.name; $('rvBoost').value = '0'; $('rvSpeed').value = '1';
  const rows = await store.getChunks(S.id, 'field'); if (!here()) return; pts = [];
  for (const a of rows) for (let i = 0; i < a.length; i += ROW) pts.push({ t: a[i], x: a[i + 1], y: a[i + 2], z: a[i + 3], total: a[i + 4], dx: a[i + 5], dy: a[i + 6], dz: a[i + 7], dT: NaN, st: a[i + 8] });
  // Total change is measured from the median, because each zero can sit at a slightly different level.
  const ok = pts.filter(p => p.st === 2).map(p => p.total).sort((a, b) => a - b), med = ok[ok.length >> 1];
  for (const p of pts) if (p.st === 2) p.dT = p.total - med;
  const has = S.audio?.frames > 0;
  if (has) {
    const pk = await store.getChunks(S.id, 'peaks'); if (!here()) return; peaks = new Int16Array(pk.reduce((n, a) => n + a.length, 0)); let o = 0; for (const a of pk) { peaks.set(a, o); o += a.length; }
    S.areas ??= []; if (!store.isRemote()) { blobs = await store.getChunks(S.id, 'audio'); await tuneIn(); }
  } else { peaks = null; S.areas ??= []; }
  area = null; plain = false; listAreas();
  $('rvMeta').textContent = meta();
  const far = has && store.isRemote(); for (const id of ['rvPlay', 'rvSpeed', 'rvBoost', 'exWav']) $(id).disabled = !has || far; $('exportBtn').disabled = far; $('rvLoad').hidden = true;
  $('exField').disabled = !pts.length; $('exFlags').disabled = !S.flags.length; $('rvPrev').disabled = $('rvNext').disabled = !S.flags.length;
  qi = -1; zoom = +$('rvZoom').value; listQuestions(); listFlags(); facts();
  showSel(); const first = load(); if (!far) return first;
  // On a computer the charts come first and the sound follows, since it is by far the biggest part.
  const say = k => { if (!here()) return false; $('rvLoad').textContent = L`Copying the sound from the phone, ${Math.round(k * 100)}%`; }; $('rvLoad').hidden = false; say(0);
  let got; try { got = await store.getSound(S, say); } catch (e) { if (here()) $('rvLoad').textContent = L`The sound didn’t arrive (${e.message}). Go back and open the session again.`; return; }
  if (!here() || !got) return; blobs = got; await tuneIn(); if (!here()) return;
  $('rvLoad').hidden = true; for (const id of ['rvPlay', 'rvSpeed', 'rvBoost', 'exWav', 'exportBtn']) $(id).disabled = false; showSel(); facts(); $('qvAmp').disabled = false;
}
export function closeReview() {
  if (!S) return; player.pause(); cancelAnimationFrame(raf); raf = 0; job++; if (url) { player.removeAttribute('src'); URL.revokeObjectURL(url); url = null; } cache.clear(); done.clear(); blobs = []; area = null; S = null; $('rvPlay').textContent = L`Play`;
}
export const reviewing = () => S;

function meta() {
  const out = [new Date(S.start).toLocaleString(LOC, { dateStyle: 'medium', timeStyle: 'medium' }) + L`, ${fmt(dur())} long.`];
  if (S.audio) {
    const a = S.audio, names = { echoCancellation: L`echo cancelling`, noiseSuppression: L`noise reduction`, autoGainControl: L`automatic gain`, voiceIsolation: L`voice isolation` };
    const by = v => Object.keys(names).filter(k => a[k] === v).map(k => names[k]);
    out.push(L`Sound: ${a.rate / 1000} kHz, no clean-up added${a.source ? L`, from Android’s ${tr(a.source)} microphone source` : ''}.`);
    if (by(false).length) out.push(L`Phone confirmed off: ${by(false).join(', ')}.`);
    if (by(true).length) out.push(L`The phone kept this on: ${by(true).join(', ')}.`);
    const unk = by(null).filter(n => n !== L`voice isolation`); if (unk.length) out.push(L`Not reported by the browser: ${unk.join(', ')}.`);
    if (a.micRate && a.micRate !== a.rate) out.push(L`Resampled from ${a.micRate / 1000} kHz.`);
    if (S.clips) out.push(L`${S.clips} samples hit the top of the range, so the loudest parts may be distorted.`);
  } else out.push(L`No sound.`);
  out.push(S.fieldRows ? L`Field: ${S.rawRows || S.fieldRows} readings, ${S.mode === 'placed' ? L`placed` : L`in hand`}.` : L`No field readings.`);
  return out.join(' ');
}

async function pcm(a, b) { // frames [a, b)
  const out = new Float32Array(Math.max(0, b - a));
  for (let c = Math.floor(a / CHUNK); c <= Math.floor((b - 1) / CHUNK); c++) {
    if (!cache.has(c)) { const bl = await store.getChunk(S.id, 'audio', c); if (!bl) continue; cache.set(c, from24(new Uint8Array(await bl.arrayBuffer()))); if (cache.size > 16) cache.delete(cache.keys().next().value); }
    const d = cache.get(c), s = Math.max(a, c * CHUNK), e = Math.min(b, c * CHUNK + d.length); if (e > s) out.set(d.subarray(s - c * CHUNK, e - c * CHUNK), s - a);
  }
  return out;
}
/* ---------- Amplified parts. The recording itself is never changed: a second copy is made for listening. ---------- */
const LONGEST = 60, asWav = parts => { const n = parts.reduce((t, b) => t + b.size, 0); return new Blob([wavHeader(rate(), n), ...parts, ...(n & 1 ? [new Uint8Array(1)] : [])], { type: 'audio/wav' }); };
async function loud(x) { // one amplified stretch, kept so that it is only worked out once per setting
  const key = `${x.a}/${x.b}/${x.db}`; if (done.has(key)) return done.get(key);
  const from = Math.round(x.a * rate()), r = { from, pcm: amplify(await pcm(from, Math.min(S.audio.frames, Math.round(x.b * rate()))), x.db, rate()) };
  done.set(key, r); if (done.size > 6) done.delete(done.keys().next().value); return r;
}
async function heard(a, b) { // like pcm(), but as it sounds with the amplified parts
  const out = await pcm(a, b); if (plain) return out;
  for (const x of S.areas) { if (x.b * rate() <= a || x.a * rate() >= b) continue; const l = await loud(x), s = Math.max(a, l.from), e = Math.min(b, l.from + l.pcm.length); if (e > s) out.set(l.pcm.subarray(s - l.from, e - l.from), s - a); }
  return out;
}
let turn = 0;
/** Gives the player the right copy and carries on from the same moment. */
async function tuneIn() {
  if (!blobs.length) return; // still on its way from the phone
  const my = ++turn, me = S, parts = blobs.slice();
  if (!plain) for (const c of new Set(S.areas.flatMap(x => { const o = []; for (let i = Math.floor(x.a * rate() / CHUNK); i <= Math.floor((x.b * rate() - 1) / CHUNK); i++) o.push(i); return o; }))) {
    if (!parts[c]) continue; const d = await heard(c * CHUNK, c * CHUNK + parts[c].size / 3); if (S !== me || my !== turn) return; parts[c] = new Blob([floatTo24(d)]);
  }
  const on = !player.paused, old = url; url = URL.createObjectURL(asWav(parts)); player.src = url; player.currentTime = head; if (old) URL.revokeObjectURL(old);
  if (on) { player.playbackRate = +$('rvSpeed').value; await player.play().catch(() => {}); }
}
async function refresh() { store.putSession(S); listAreas(); await tuneIn(); if (S) await load(); }
export async function addArea(a, b) {
  a = Math.max(0, a); b = Math.min(dur(), b, a + LONGEST); const f = Math.round(a * rate());
  const x = { a, b, db: autoGain(await pcm(f, Math.round(b * rate()))) };
  S.areas = [...S.areas.filter(y => y.b <= a || y.a >= b), x].sort((p, q) => p.a - q.a); plain = false; await openArea(x, true);
}
async function openArea(x, fresh) { area = x; sel = { a: x.a, b: x.b }; showSel(); if (fresh) await refresh(); else listAreas(); setView(x.a - Math.max(0, zoom - (x.b - x.a)) / 2); seek(x.a); play(); $('rvOver').scrollIntoView({ block: 'nearest' }); }
function listAreas() {
  const mk = (t, p, ...k) => { const e = Object.assign(document.createElement(t), p); e.append(...k); return e; };
  $('ampBox').hidden = !area; if (area) { $('ampGain').value = area.db; $('ampText').textContent = `+${area.db} dB`; }
  $('ampPlain').textContent = plain ? L`Hear amplified` : L`Hear original`; $('ampListWrap').hidden = !S.areas.length;
  $('ampList').replaceChildren(...S.areas.map(x => mk('li', {}, mk('button', { onclick: () => openArea(x) }, mk('span', { textContent: fmt(x.a) }), mk('span', { textContent: L`${(x.b - x.a).toFixed(1)} s, amplified +${x.db} dB` })))));
}
/* ---------- Question view: one question at a time, with only the seconds after it ---------- */
let qi = -1;
const questions = () => S.flags.filter(f => f.kind === 'question');
const after = i => { const q = questions(), t = q[i].t; return { a: t, b: Math.max(Math.min(t + 0.5, dur()), Math.min(dur(), t + +$('qvLen').value, q[i + 1]?.t ?? Infinity)) }; };
function listQuestions() { const n = questions().length; $('qvOpen').hidden = !n || qi >= 0; $('qvOpen').textContent = n === 1 ? L`Question view, 1 question` : L`Question view, ${n} questions`; $('qvBox').hidden = qi < 0; }
function askAt(i) {
  const q = questions(); qi = Math.max(0, Math.min(q.length - 1, i)); const f = q[qi], w = after(qi), inside = k => S.flags.filter(x => x.kind === k && !x.explained && !x.moved && x.end > w.a && x.t < w.b);
  const s = inside('sound'), m = inside('field'); listQuestions();
  $('qvTitle').textContent = L`Question ${qi + 1} of ${q.length}, at ${fmt(f.t)}`; $('qvText').value = f.note || ''; $('qvPrev').disabled = qi === 0; $('qvNext').disabled = qi === q.length - 1;
  $('qvFound').textContent = s.length ? L`Sounds flagged in this stretch: ${s.length}, the first after ${Math.max(0, s[0].t - w.a).toFixed(1)} s. The first is often your own voice.` : L`No sound was flagged in this stretch.`;
  if (m.length) $('qvFound').textContent += ' ' + L`Field changes: ${m.length}.`;
  $('qvAmp').disabled = !url; area = null; listAreas(); sel = w; showSel(); zoom = Math.max(2, w.b - w.a + 1); setView(w.a - 0.5); seek(w.a); if (url) play();
}
function leaveQuestions() { if (qi < 0) return; qi = -1; zoom = +$('rvZoom').value; listQuestions(); }

function listFlags() { $('rvFlags').replaceChildren(...(S.flags.length ? S.flags.map(f => flagRow(f, fmt(f.t), () => jump(f), () => { store.putSession(S); facts(); }, f.end && S.audio?.frames ? () => addArea(f.t - 0.4, f.end + 0.6) : null)) : [flagRow(null)])); }
function facts() {
  const t = together(S); $('rvFacts').textContent = L`${count(soundFlags(S).length, 'sound')} and ${count(fieldFlags(S).length, 'field change')} with no explanation yet.${t ? ` ${togetherText(t)}` : ''}`;
  const n = soundFlags(S).length; $('blindBtn').disabled = !blindClips(S) || !url;
  $('blindText').textContent = S.blind ? blindText(S.blind) : n < 2 ? L`Needs at least two flagged sounds and some quiet stretches.` : L`Plays flagged sounds mixed with ordinary stretches, without saying which is which. People often hear voices in plain noise, and this shows whether your clips do better.`;
}
async function load() { const my = ++job, r = await close(view); if (my === job && S) { ({ cols, wave } = r); paint(); } }
async function close(v, asHeard = true) { // sound picture and waveform for one stretch
  let cols = null, wave = null;
  if (S.audio?.frames) {
    const a = Math.round(v.a * rate()), b = Math.round(v.b * rate()), d = await (asHeard ? heard : pcm)(a, b);
    const W = Math.min(480, Math.round($('rvDetail').clientWidth) || 360), an = new SoundAnalyser(rate()), per = d.length / W;
    cols = Array.from({ length: W }, (_, i) => an.analyse(d, Math.max(0, Math.min(d.length - 2048, Math.round(i * per - 1024 + per / 2)))).bands);
    wave = new Float32Array(W * 2); for (let i = 0; i < W; i++) { let lo = 0, hi = 0; for (let k = Math.floor(i * per); k < (i + 1) * per && k < d.length; k++) { if (d[k] < lo) lo = d[k]; if (d[k] > hi) hi = d[k]; } wave[2 * i] = lo; wave[2 * i + 1] = hi; }
  }
  return { cols, wave };
}
export function paint() {
  if (!S) return;
  const o = { peaks, pts, dur: dur(), view, head, marks: S.flags, cols, wave, sel, areas: S.areas, wall: S.start / 1000, hasSound: !!S.audio?.frames };
  drawOverview($('rvOver'), o); drawDetail($('rvDetail'), o);
}
function setView(a) { const w = Math.min(zoom, dur()); a = Math.max(0, Math.min(dur() - w, a)); view = { a, b: a + w }; load(); }
function seek(t) { head = Math.max(0, Math.min(dur(), t)); if (url) player.currentTime = head; if (head < view.a || head > view.b) setView(head - zoom * 0.15); else paint(); }
function jump(f) { leaveQuestions(); sel = area = null; listAreas(); showSel(); setView(f.t - zoom * 0.25); seek(Math.max(0, f.t - 1)); if (url) play(); $('rvOver').scrollIntoView({ block: 'nearest' }); }
function showSel() {
  $('exClip').disabled = !sel || !url; $('exLoud').disabled = !area; $('ampAdd').hidden = !sel || !url || !!area;
  $('rvSel').textContent = sel ? L`Looping ${(sel.b - sel.a).toFixed(1)} s from ${fmt(sel.a)}. Tap the close-up to clear.` : L`Drag across the close-up to pick a part. You can loop it or amplify it.`;
}

/** "Whole session louder" pauses inside an amplified part, which already has its own level. */
function level() { const t = player.currentTime, inside = !plain && S?.areas.some(x => t >= x.a - 0.03 && t < x.b); if (gain) gain.gain.setTargetAtTime(inside ? 1 : 10 ** ($('rvBoost').value / 20), actx.currentTime, 0.005); }
async function ready() {
  if (!gain) { actx = new AudioContext(); gain = actx.createGain(); actx.createMediaElementSource(player).connect(gain).connect(actx.destination); }
  level(); await actx.resume();
}
async function play() {
  if (!url) return;
  await ready();
  if (sel && (head < sel.a || head >= sel.b)) player.currentTime = sel.a; else if (head >= dur() - 0.05) player.currentTime = 0;
  player.playbackRate = +$('rvSpeed').value; await player.play().catch(() => {}); $('rvPlay').textContent = L`Pause`; cancelAnimationFrame(raf); tick();
}
function tick() {
  if (!S || player.paused) { $('rvPlay').textContent = L`Play`; return; }
  if (sel && player.currentTime >= sel.b) player.currentTime = sel.a;
  level(); head = player.currentTime; if (head > view.b || head < view.a) setView(head); else paint();
  raf = requestAnimationFrame(tick);
}

const SAVED = native ? L`Saved in Downloads, in the Variometer folder.` : L`Saved to your downloads.`;
async function download(blob, name) { if (native) { await saveNative(blob, name); $('exStatus').textContent = SAVED; return; } const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); }
const stem = () => { const d = new Date(S.start), p = n => String(n).padStart(2, '0'); return `variometer-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`; };
const iso = t => new Date(S.start + t * 1000).toISOString(), num = (v, n = 3) => Number.isFinite(v) ? v.toFixed(n) : '';

export function initReview({ onBack, onDelete }) {
  player = $('player');
  $('rvPlay').onclick = () => { if (player.paused) play(); else player.pause(); };
  $('rvSpeed').onchange = e => { player.playbackRate = +e.target.value; };
  $('rvBoost').onchange = level;
  $('ampAdd').onclick = () => { const s = sel; addArea(s.a, s.b); };
  $('ampGain').max = MAX_DB; $('ampGain').oninput = e => { $('ampText').textContent = `+${e.target.value} dB`; };
  $('ampGain').onchange = e => { area.db = +e.target.value; plain = false; refresh(); };
  $('ampAuto').onclick = async () => { const x = area; x.db = autoGain(await pcm(Math.round(x.a * rate()), Math.round(x.b * rate()))); plain = false; refresh(); };
  $('ampPlain').onclick = async () => { plain = !plain; listAreas(); await tuneIn(); load(); };
  $('ampRemove').onclick = () => { S.areas = S.areas.filter(x => x !== area); area = null; showSel(); refresh(); };
  $('qvOpen').onclick = () => askAt(0); $('qvPrev').onclick = () => askAt(qi - 1); $('qvNext').onclick = () => askAt(qi + 1); $('qvLen').onchange = () => askAt(qi);
  $('qvClose').onclick = () => { player.pause(); leaveQuestions(); sel = null; showSel(); setView(head - zoom * 0.2); };
  $('qvText').onchange = e => { questions()[qi].note = e.target.value.trim(); store.putSession(S); listFlags(); };
  $('qvAmp').onclick = () => { const w = after(qi); addArea(w.a, w.b); };
  $('rvZoom').onchange = e => { zoom = +e.target.value; setView(head - zoom * 0.3); };
  const step = dir => { const l = dir > 0 ? S.flags.filter(f => f.t > head + 1.05) : S.flags.filter(f => f.t < head - 0.2); const f = dir > 0 ? l[0] : l.at(-1); if (f) jump(f); };
  $('rvNext').onclick = () => step(1); $('rvPrev').onclick = () => step(-1);
  $('rvName').onchange = e => { S.name = e.target.value.trim() || S.name; e.target.value = S.name; store.putSession(S); };
  $('backBtn').onclick = () => { closeReview(); onBack(); };
  let arm; $('rvDelete').onclick = async e => {
    if (!arm) { e.target.textContent = L`Tap again to delete for good`; arm = setTimeout(() => { arm = null; e.target.textContent = L`Delete session`; }, 4000); return; }
    clearTimeout(arm); arm = null; e.target.textContent = L`Delete session`; const id = S.id; closeReview(); await store.deleteSession(id); onDelete();
  };
  const at = (cv, e) => Math.max(0, Math.min(1, (e.clientX - cv.getBoundingClientRect().left) / cv.clientWidth));
  const ov = $('rvOver'), dt = $('rvDetail');
  const go = e => { const t = at(ov, e) * dur(); head = t; if (url) player.currentTime = t; setView(t - zoom / 2); };
  ov.onpointerdown = e => { ov.setPointerCapture(e.pointerId); go(e); }; ov.onpointermove = e => { if (ov.hasPointerCapture(e.pointerId)) go(e); };
  let from = null; const tm = e => view.a + at(dt, e) * (view.b - view.a);
  dt.onpointerdown = e => { dt.setPointerCapture(e.pointerId); from = tm(e); };
  dt.onpointermove = e => { if (from === null) return; const t = tm(e); if (Math.abs(t - from) > 0.12) { if (area) { area = null; listAreas(); } sel = { a: Math.min(t, from), b: Math.max(t, from) }; paint(); } };
  dt.onpointerup = e => { if (from === null) return; const t = tm(e); if (Math.abs(t - from) <= 0.12) { const hit = S.areas.find(x => t >= x.a && t <= x.b && x !== area); from = null; if (hit) return openArea(hit); sel = area = null; listAreas(); seek(t); } else seek(sel.a); from = null; showSel(); };
  dt.onpointercancel = () => { from = null; showSel(); paint(); };
  const sheet = $('exportSheet'), say = t => { $('exStatus').textContent = t; };
  $('exportBtn').onclick = () => { ready1 = null; $('exShare').textContent = L`Share or upload`; $('exShare').hidden = $('exShare').nextElementSibling.hidden = !native && !navigator.canShare; say(''); sheet.showModal(); };
  sheet.onclick = e => { if (e.target === sheet) sheet.close(); }; $('exClose').onclick = () => sheet.close();
  const run = (id, fn) => { $(id).onclick = async () => {
    const all = [...sheet.querySelectorAll('button')].filter(b => !b.disabled); all.forEach(b => { b.disabled = true; });
    try { await fn(); } catch (e) { say(L`That didn’t work (${tr(e.message)}). Try one file at a time.`); }
    all.forEach(b => { b.disabled = false; });
  }; };
  run('exAll', async () => {
    say(L`Building the report`); const files = [[`${stem()}/report.html`, await report()], [`${stem()}/flags.csv`, flagsCsv()], [`${stem()}/session.json`, new Blob([JSON.stringify(S, null, 1)], { type: 'application/json' })]];
    if (pts.length) files.push([`${stem()}/field.csv`, fieldCsv()]); if (url) files.push([`${stem()}/sound.wav`, await wav()]);
    for (const x of S.areas) files.push([`${stem()}/amplified-${x.a.toFixed(1)}s-plus${x.db}dB.wav`, await loudWav(x)]);
    if (S.rawRows) files.push([`${stem()}/field-every-reading.csv`, await rawCsv()]);
    await download(await zip(files, k => say(L`Packing ${Math.round(k * 100)}%`)), `${stem()}.zip`); say(SAVED);
  });
  run('exReport', async () => { say(L`Building the report`); await download(await report(), `${stem()}-report.html`); say(SAVED); });
  run('exShare', async () => {
    if (!ready1) { // building can outlast the tap that allows sharing, so sharing is a second tap
      say(L`Preparing files`); const f = (b, n) => new File([b], `${stem()}-${n}`, { type: b.type });
      let list = [f(await report(), 'report.html'), f(flagsCsv(), 'flags.csv')]; if (pts.length) list.push(f(fieldCsv(), 'field.csv'));
      const size = list.reduce((n, x) => n + x.size, 0), w = url && await wav(), fits = w && (native || size + w.size < 45e6); if (fits) list.push(f(w, 'sound.wav'));
      if (native) { const ids = []; for (const x of list) { say(L`Saving ${x.name}`); ids.push(await saveNative(x, x.name)); } native.share(JSON.stringify(ids), S.name); return say(L`Choose where to send it. ${SAVED}`); }
      if (!navigator.canShare({ files: list })) list = list.slice(0, 1);
      if (!navigator.canShare({ files: list })) return say(L`This browser can’t share files. Use the ZIP, then upload it from your Files app.`);
      ready1 = list; $('exShare').textContent = L`Choose where to send it`; say(L`Ready: ${list.length} files, ${(list.reduce((n, x) => n + x.size, 0) / 1e6).toFixed(1)} MB.${w && !fits ? L` The full recording is too big to share this way. The report still has its clips.` : ''}`); return;
    }
    try { await navigator.share({ files: ready1, title: S.name }); say(L`Sent.`); } catch (e) { if (e.name !== 'AbortError') throw e; say(L`Not sent.`); }
  });
  run('exWav', async () => { await download(await wav(), stem() + '.wav'); });
  run('exClip', async () => { await download(await clip(sel.a, sel.b), `${stem()}-clip-${sel.a.toFixed(1)}s.wav`); });
  run('exLoud', async () => { await download(await loudWav(area), `${stem()}-amplified-${area.a.toFixed(1)}s-plus${area.db}dB.wav`); });
  run('exField', () => download(fieldCsv(), stem() + '-field.csv'));
  run('exFlags', () => download(flagsCsv(), stem() + '-flags.csv'));

  /* Blind check */
  const bs = $('blindSheet'); let q, at1, stopAt;
  const step1 = () => { $('blindStep').textContent = L`Clip ${at1 + 1} of ${q.length}`; $('blindAsk').hidden = false; $('blindDone').hidden = true; hear(); };
  const hear = async () => { clearTimeout(stopAt); player.pause(); await ready(); player.playbackRate = 1; player.currentTime = q[at1].t; await player.play().catch(() => {}); stopAt = setTimeout(() => player.pause(), LEN * 1000); };
  $('blindBtn').onclick = async () => { q = blindClips(S); if (!q) return; at1 = 0; plain = true; listAreas(); await tuneIn(); // amplified parts would give the answer away
     $('blindResult').textContent = ''; $('blindClose').textContent = L`Stop`; bs.showModal(); step1(); };
  $('blindPlay').onclick = hear; bs.onclose = async () => { clearTimeout(stopAt); player.pause(); plain = false; if (S) { listAreas(); await tuneIn(); load(); } };
  const answer = yes => () => {
    q[at1].yes = yes; if (++at1 < q.length) return step1();
    clearTimeout(stopAt); player.pause(); S.blind = { n: q.length / 2, real: q.filter(c => c.real && c.yes).length, plain: q.filter(c => !c.real && c.yes).length };
    store.putSession(S); $('blindStep').textContent = L`Result`; $('blindAsk').hidden = true; $('blindDone').hidden = false; $('blindResult').textContent = blindText(S.blind); $('blindClose').textContent = L`Close`; facts();
  };
  $('blindYes').onclick = answer(true); $('blindNo').onclick = answer(false); $('blindClose').onclick = () => bs.close();
}

/* ---------- Files ---------- */
let ready1 = null;
const wav = async () => asWav(blobs); // always the untouched recording
const loudWav = async x => asWav([new Blob([floatTo24((await loud(x)).pcm)])]);
async function clip(from, to) { // copies the stored bytes, so the clip is identical to the original
  const a = Math.round(from * rate()), b = Math.min(S.audio.frames, Math.round(to * rate())), parts = [];
  for (let c = Math.floor(a / CHUNK); c * CHUNK < b; c++) { const bl = await store.getChunk(S.id, 'audio', c); parts.push(bl.slice(Math.max(0, a - c * CHUNK) * 3, (b - c * CHUNK) * 3)); }
  const n = (b - a) * 3; return new Blob([wavHeader(rate(), n), ...parts, ...(n & 1 ? [new Uint8Array(1)] : [])], { type: 'audio/wav' });
}
const fieldCsv = () => new Blob(['time_utc,seconds,x_uT,y_uT,z_uT,total_uT,change_x_uT,change_y_uT,change_z_uT,state\n', pts.map(p => [iso(p.t), num(p.t), num(p.x), num(p.y), num(p.z), num(p.total), num(p.dx), num(p.dy), num(p.dz), ['zeroing', 'moved', 'ready'][p.st]].join()).join('\n'), '\n'], { type: 'text/csv' });
const rawCsv = async () => new Blob(['seconds,x_uT,y_uT,z_uT\n', ...(await store.getChunks(S.id, 'raw')).map(a => { let o = ''; for (let i = 0; i < a.length; i += 4) o += `${a[i].toFixed(4)},${num(a[i + 1])},${num(a[i + 2])},${num(a[i + 3])}\n`; return o; })], { type: 'text/csv' });
const cell = s => `"${(/^[=+\-@\t]/.test(s) ? "'" : '') + s.replace(/"/g, '""')}"`; // the apostrophe stops a spreadsheet running a note as a formula
const flagsCsv = () => new Blob(['time_utc,seconds,length_s,kind,peak,unit,phone_moved,maybe_turned,explained,note\n', S.flags.map(f => [iso(f.t), num(f.t), f.end ? num(f.end - f.t) : '', f.kind, num(f.peak, 2), f.kind === 'field' ? 'uT' : f.kind === 'sound' ? 'dB over background' : '', f.kind === 'field' ? !!f.moved : '', f.kind === 'field' ? !!f.turn : '', !!f.explained, f.note ? cell(f.note) : ''].join()).join('\n'), '\n'], { type: 'text/csv' });

async function report() {
  const base = { peaks, pts, dur: dur(), marks: S.flags, sel: null, wall: S.start / 1000, hasSound: !!S.audio?.frames }, items = [];
  // Flags with a note come first, then the strongest unexplained ones.
  const pick = S.flags.filter(f => f.end && !f.moved).sort((a, b) => !!b.note - !!a.note || !!a.explained - !!b.explained || b.peak * (b.kind === 'field' ? 4 : 1) - a.peak * (a.kind === 'field' ? 4 : 1)).slice(0, 10).sort((a, b) => a.t - b.t);
  for (const f of pick) {
    const w = Math.min(dur(), Math.max(4, f.end - f.t + 2)), a = Math.max(0, Math.min(dur() - w, f.t - 1)), v = { a, b: a + w }, c = await close(v, false);
    items.push({ when: fmt(f.t), what: describe(f), note: [f.explained ? L`Explained.` : '', f.note].filter(Boolean).join(' '), image: picture(760, 340, cv => drawDetail(cv, { ...base, ...c, view: v, head: -9 })), clip: S.audio?.frames ? await clip(a, Math.min(a + Math.min(w, 8), dur())) : null });
  }
  for (const [i, f] of questions().slice(0, 6).entries()) {
    const w = after(i), c = await close(w, false);
    items.push({ when: fmt(f.t), what: L`Question ${i + 1}, and the ${(w.b - w.a).toFixed(0)} s after it`, note: f.note || '', image: picture(760, 340, cv => drawDetail(cv, { ...base, ...c, view: w, head: -9 })), clip: S.audio?.frames ? await clip(w.a, w.b) : null });
  }
  for (const x of S.areas.slice(0, 8)) {
    const v = { a: x.a, b: Math.max(x.b, x.a + 0.2) }, was = plain; plain = false; const c = await close(v); plain = was;
    items.push({ when: fmt(x.a), what: L`Amplified +${x.db} dB, ${(x.b - x.a).toFixed(1)} s. Nothing else was changed`, image: picture(760, 340, cv => drawDetail(cv, { ...base, ...c, view: v, head: -9 })), loud: await loudWav({ ...x, b: Math.min(x.b, x.a + 20) }), clip: await clip(x.a, Math.min(x.b, x.a + 20)) });
  }
  const ok = pts.filter(p => p.st === 2).map(p => p.total);
  return buildReport({
    name: S.name, meta: meta(), overview: picture(760, 120, cv => drawOverview(cv, { ...base, view: { a: -9, b: -9 }, head: -9 })), items,
    facts: [[L`Length`, fmt(dur())], [L`Unexplained sounds`, soundFlags(S).length], [L`Unexplained field changes`, fieldFlags(S).length], ...(ok.length ? [[L`Average total field`, `${(ok.reduce((a, b) => a + b, 0) / ok.length).toFixed(1)} µT`]] : [])],
    together: togetherText(together(S)), blind: S.blind ? blindText(S.blind) : '', rows: S.flags.map(f => [fmt(f.t), describe(f), [f.explained ? L`Explained.` : '', f.note].filter(Boolean).join(' ')]),
  });
}
