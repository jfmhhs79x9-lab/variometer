// All canvas drawing. Colours come from the stylesheet so both looks share one code path.
import { L } from './i18n.js';
import { BANDS } from './dsp.js';

let C = {};
export function readColours() {
  const s = getComputedStyle(document.documentElement);
  for (const k of ['paper', 'grid', 'grid2', 'ink', 'soft', 'line', 'x', 'y', 'z', 't', 'rec', 'shade', 'mark', 'case']) C[k] = s.getPropertyValue('--' + k).trim();
}
/** Draws onto a hidden canvas in the daylight look and returns a picture, for reports. fn must not wait on anything. */
export function picture(w, h, fn) {
  const root = document.documentElement, was = root.dataset.theme, cv = Object.assign(document.createElement('canvas'), { W: w, H: h });
  root.dataset.theme = 'paper'; readColours();
  try { fn(cv); const g = cv.getContext('2d'); g.globalCompositeOperation = 'destination-over'; g.fillStyle = C.paper; g.fillRect(0, 0, w, h); return cv.toDataURL('image/jpeg', 0.85); }
  finally { if (was) root.dataset.theme = was; else delete root.dataset.theme; readColours(); }
}
/** Small strip for the session list: loudness on top, field change below. */
export function drawThumb(cv, th) {
  const [g, w, h] = prep(cv), n = Math.max(th.a.length, th.f.length), bar = (list, y, dir, col, min) => {
    const m = Math.max(min, ...list); g.fillStyle = col;
    for (let i = 0; i < w; i += 3) { let v = 0; for (let k = Math.floor((i / w) * n), e = Math.max(k + 1, Math.floor(((i + 3) / w) * n)); k < e; k++) v = Math.max(v, list[k] || 0); const q = Math.max(1, (v / m) * (h / 2 - 2)); g.fillRect(i, dir < 0 ? y - q : y, 2, q); }
  };
  bar(th.a, h / 2 - 1, -1, C.ink, 0.01); bar(th.f, h / 2 + 1, 1, C.rec, 1);
}
const rgb = h => [1, 3, 5].map(i => parseInt(h.length === 4 ? h[(i + 1) / 2].repeat(2) : h.slice(i, i + 2), 16));
const FONT = '13px Fira,system-ui,sans-serif';

export function prep(cv) {
  const w = cv.clientWidth || cv.W, h = cv.clientHeight || cv.H, r = cv.W ? 2 : Math.min(2, devicePixelRatio || 1); // 2 is plenty on a phone and saves battery
  if (cv.width !== Math.round(w * r) || cv.height !== Math.round(h * r)) { cv.width = Math.round(w * r); cv.height = Math.round(h * r); }
  const g = cv.getContext('2d'); g.setTransform(r, 0, 0, r, 0, 0); g.clearRect(0, 0, w, h); g.font = FONT; g.textBaseline = 'alphabetic'; g.textAlign = 'left';
  return [g, w, h];
}
/** Next 1-2-5 step at or above v. */
export const nice = v => { const p = 10 ** Math.floor(Math.log10(v)), m = v / p; return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p; };
const text = (g, s, x, y, col, align = 'left') => { // a paper-coloured edge keeps labels readable over traces
  g.textAlign = align; g.lineWidth = 4; g.lineJoin = 'round'; g.strokeStyle = C.paper; g.strokeText(s, x, y); g.fillStyle = col; g.fillText(s, x, y);
};
const clock = s => new Date(s * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });

function trace(g, pts, x, val, y0, half, range, col, width = 1.6) {
  g.strokeStyle = col; g.lineWidth = width; g.lineJoin = 'round'; g.beginPath();
  let pen = false, last = 0;
  for (const p of pts) {
    const v = val(p);
    if (v === null || Number.isNaN(v)) { pen = false; continue; }
    const px = x(p.t), py = y0 - Math.max(-1, Math.min(1, v / range)) * half;
    if (pen && p.t - last < 1.5) g.lineTo(px, py); else g.moveTo(px, py);
    pen = true; last = p.t;
  }
  g.stroke();
}
const peakOf = (pts, f) => pts.reduce((m, p) => { const v = f(p); return v === null || Number.isNaN(v) ? m : Math.max(m, Math.abs(v)); }, 0);

const off = document.createElement('canvas');
/** Paints sound columns. at(px) returns the 64-band column for that pixel, or null. */
function sonogram(g, at, x, y, w, h) {
  const W = Math.max(1, Math.round(w)); off.width = W; off.height = BANDS;
  const o = off.getContext('2d'), im = o.createImageData(W, BANDS), cols = Array.from({ length: W }, (_, i) => at(i));
  // Stretch contrast between background and loudest band so quiet voices stay visible.
  const hist = new Uint32Array(256); let n = 0;
  for (const c of cols) if (c) for (const b of c) { hist[b]++; n++; }
  if (!n) return false;
  const q = f => { let s = 0; for (let i = 0; i < 256; i++) if ((s += hist[i]) >= n * f) return i; return 255; };
  const lo = q(0.35), hi = Math.max(lo + 50, q(0.998)), a = rgb(C.paper), b = rgb(C.ink);
  for (let i = 0; i < W; i++) {
    const c = cols[i]; if (!c) continue;
    for (let k = 0; k < BANDS; k++) {
      const m = Math.max(0, Math.min(1, (c[k] - lo) / (hi - lo))), p = ((BANDS - 1 - k) * W + i) * 4;
      for (let j = 0; j < 3; j++) im.data[p + j] = a[j] + (b[j] - a[j]) * m;
      im.data[p + 3] = 255;
    }
  }
  o.putImageData(im, 0, 0); g.imageSmoothingEnabled = true; g.drawImage(off, x, y, w, h);
  return true;
}

function markers(g, marks, x, w, h) {
  for (const m of marks) {
    const px = x(m.t); if (px < -80 || px > w) continue;
    if (m.kind === 'field' || m.kind === 'sound') {
      g.globalAlpha = m.moved ? 0.35 : 1; g.fillStyle = m.kind === 'field' ? C.rec : C.y;
      g.fillRect(px, 0, Math.max(3, x(m.end) - px), 4); g.globalAlpha = 1;
    } else {
      g.strokeStyle = C.mark; g.lineWidth = 1.5; g.setLineDash(m.kind === 'question' ? [] : [4, 4]);
      g.beginPath(); g.moveTo(px, 0); g.lineTo(px, h); g.stroke(); g.setLineDash([]);
      text(g, m.kind === 'question' ? L`Question` : L`Noise`, px + 4, 38, C.mark);
    }
  }
}

/** The live chart: every lane shares one time axis, and the grid travels with the paper. */
export function drawRoll(cv, { pts, sound, now, span, wall, marks, soundNote }) {
  const [g, w, h] = prep(cv), foot = 22, soundH = 92, laneH = (h - foot - soundH - 8) / 4, R = w - 2;
  const x = t => R - ((now - t) / span) * R, t0 = now - span;
  pts = pts.filter(p => p.t > t0 - 1);
  const step = span / 6;
  for (let k = Math.ceil((t0 + wall) / (step / 5)); k * step / 5 < now + wall; k++) {
    const T = k * step / 5, px = x(T - wall), major = k % 5 === 0;
    g.strokeStyle = major ? C.grid2 : C.grid; g.lineWidth = 1; g.beginPath(); g.moveTo(px, 0); g.lineTo(px, h - foot); g.stroke();
    if (major && k % 10 === 0 && px > 30 && px < w - 30) text(g, clock(T), px, h - 6, C.soft, 'center');
  }
  // Stretches with no valid comparison are shaded, so a blank lane is never mistaken for a quiet field.
  let s = null;
  const shade = (a, b, st) => { g.fillStyle = C.shade; g.fillRect(x(a), 0, x(b) - x(a), laneH * 4); if (x(b) - x(a) > 56) text(g, st === 'moving' ? L`Moved` : L`Zeroing`, Math.max(4, x(a)) + 4, laneH * 4 - 8, C.soft); };
  for (const p of pts) {
    if (s && (p.state !== s.st || p.t - s.b > 1.5)) { if (s.st !== 'ready') shade(s.a, s.b, s.st); s = null; }
    s ? (s.b = p.t) : (s = { a: p.t, b: p.t, st: p.state });
  }
  if (s && s.st !== 'ready') shade(s.a, s.b, s.st);

  const rXYZ = nice(Math.max(0.5, peakOf(pts, p => p.dx), peakOf(pts, p => p.dy), peakOf(pts, p => p.dz)) * 1.05);
  const rT = nice(Math.max(0.5, peakOf(pts, p => p.dT)) * 1.05), last = pts.at(-1);
  [['X', 'dx', C.x, rXYZ], ['Y', 'dy', C.y, rXYZ], ['Z', 'dz', C.z, rXYZ], [L`Total`, 'dT', C.t, rT]].forEach(([name, key, col, range], i) => {
    const top = i * laneH, y0 = top + laneH / 2, half = laneH / 2 - 5;
    g.strokeStyle = C.grid2; g.lineWidth = 1; g.beginPath(); g.moveTo(0, y0); g.lineTo(w, y0); g.stroke();
    g.strokeStyle = C.line; g.beginPath(); g.moveTo(0, top + laneH); g.lineTo(w, top + laneH); g.stroke();
    trace(g, pts, x, p => p[key], y0, half, range, col);
    text(g, `${name}  ±${range} µT`, 8, top + 17, col);
    if (last && last[key] !== null) text(g, (last[key] < 0 ? '−' : '+') + Math.abs(last[key]).toFixed(2), w - 8, top + 17, col, 'right');
  });

  const sy = laneH * 4 + 8; let j = 0;
  const any = sound.length && sonogram(g, i => {
    const t = t0 + ((i + 0.5) / R) * span;
    while (j < sound.length - 1 && sound[j + 1].t <= t) j++;
    return sound[j].t <= t && t - sound[j].t < Math.max(0.15, span / R * 2) ? sound[j].bands : null;
  }, 0, sy, R, soundH);
  text(g, any ? L`Sound  100 Hz to 8 kHz` : soundNote, 8, sy + 17, any ? C.ink : C.soft);
  markers(g, marks, x, w, h - foot);
}

/** The change drawn as an arrow leaving a phone that lies flat. x right, y toward the top edge, z up out of the screen. */
export function drawGlyph(cv, d, trail, hit) {
  const [g, w, h] = prep(cv), cx = w / 2, cy = h * 0.62;
  const P = (a, b, c) => [cx + a * 0.95 + b * 0.42, cy - c - b * 0.5 + a * 0.12];
  const path = q => { g.beginPath(); q.forEach((p, i) => g[i ? 'lineTo' : 'moveTo'](...P(...p))); };
  path([[-22, -44, 0], [22, -44, 0], [22, 44, 0], [-22, 44, 0]]); g.closePath(); g.fillStyle = C.paper; g.fill(); g.strokeStyle = C.soft; g.lineWidth = 1.5; g.stroke();
  path([[-6, 39, 0], [6, 39, 0]]); g.stroke();
  if (!d) return;
  const grow = v => { const m = Math.hypot(...v), L = Math.min(56, 20 * Math.log10(1 + m * 8)); return m ? v.map(q => (q / m) * L) : [0, 0, 0]; };
  g.fillStyle = C.soft;
  trail.forEach((v, i) => { const [a, b] = P(...grow(v)); g.globalAlpha = (i + 1) / trail.length / 2; g.beginPath(); g.arc(a, b, 2, 0, 7); g.fill(); });
  g.globalAlpha = 1;
  const o = P(0, 0, 0), e = P(...grow(d)), a = Math.atan2(e[1] - o[1], e[0] - o[0]);
  g.strokeStyle = g.fillStyle = hit ? C.rec : C.ink; g.lineWidth = 3; g.lineCap = 'round'; g.beginPath(); g.moveTo(...o); g.lineTo(...e); g.stroke(); g.lineCap = 'butt';
  g.beginPath(); for (const [r, q] of [[7, 0], [6, 2.4], [6, -2.4]]) g.lineTo(e[0] + r * Math.cos(a + q), e[1] + r * Math.sin(a + q)); g.fill();
}

export function drawSpectrum(cv, sp, wait) {
  const [g, w, h] = prep(cv), base = h - 22;
  g.strokeStyle = C.line; g.beginPath(); g.moveTo(0, base); g.lineTo(w, base); g.stroke();
  if (!sp) { g.fillStyle = C.soft; g.fillText(L`Needs about ${wait} seconds of steady readings.`, 0, 20); return; }
  const top = sp.hz.at(-1), max = nice(Math.max(0.05, ...sp.ut)), bw = w / sp.hz.length;
  g.fillStyle = C.t; sp.ut.forEach((v, i) => { const q = (v / max) * (base - 20); g.fillRect(i * bw, base - q, Math.max(1, bw - 1), q); });
  g.fillStyle = C.soft; g.fillText(L`Top of scale ${max} µT`, 0, 13);
  const step = top > 20 ? 10 : top > 8 ? 5 : 1; for (let f = 0; f <= top + step * 0.1; f += step) { g.textAlign = f ? (f > top - step * 0.3 ? 'right' : 'center') : 'left'; g.fillText(`${f} Hz`, Math.min(w, (f / top) * w), h - 5); }
}

/* ---------- Review ---------- */

/** Bands that show which parts are amplified. */
function bands(g, areas, x, h, w) {
  for (const a of areas || []) { const l = x(a.a), r = x(a.b); if (r < 0 || l > w) continue; g.fillStyle = C.shade; g.fillRect(l, 0, r - l, h); g.fillStyle = C.z; g.fillRect(l, h - 4, Math.max(3, r - l), 4); if (r - l > 60) text(g, `+${a.db} dB`, Math.max(l, 0) + 6, h - 10, C.z); }
}
export function drawOverview(cv, { peaks, pts, dur, view, head, marks, areas }) {
  const [g, w, h] = prep(cv), x = t => (t / dur) * w, mid = h * 0.36;
  g.fillStyle = C.paper; g.fillRect(0, 0, w, h);
  g.fillStyle = C.shade; g.fillRect(x(view.a), 0, Math.max(3, x(view.b) - x(view.a)), h);
  if (peaks?.length) {
    const n = peaks.length / 2; let max = 1; for (const p of peaks) max = Math.max(max, Math.abs(p));
    g.fillStyle = C.ink;
    for (let i = 0; i < w; i++) {
      let lo = 0, hi = 0;
      for (let k = Math.floor((i / w) * n), e = Math.max(k + 1, Math.floor(((i + 1) / w) * n)); k < e; k++) { lo = Math.min(lo, peaks[2 * k]); hi = Math.max(hi, peaks[2 * k + 1]); }
      const s = (mid - 6) / max; g.fillRect(i, mid - hi * s, 1, Math.max(1, (hi - lo) * s));
    }
  }
  bands(g, areas, x, h, w);
  const range = Math.max(0.5, peakOf(pts, p => p.dT)); trace(g, pts, x, p => p.dT, h * 0.84, h * 0.13, range, C.x, 1.2);
  markers(g, marks.filter(m => m.end), x, w, h);
  g.fillStyle = C.mark; for (const m of marks) if (!m.end) g.fillRect(x(m.t), 0, 1.5, h);
  g.strokeStyle = C.ink; g.lineWidth = 1.5; g.strokeRect(x(view.a) + 0.75, 0.75, Math.max(3, x(view.b) - x(view.a)) - 1.5, h - 1.5);
  g.fillStyle = C.rec; g.fillRect(x(head) - 1, 0, 2, h);
}

export function drawDetail(cv, { cols, wave, pts, view, head, marks, sel, wall, hasSound, areas }) {
  const [g, w, h] = prep(cv), span = view.b - view.a, x = t => ((t - view.a) / span) * w, foot = 22;
  const sH = 140, wH = 60, fY = sH + wH, fH = h - foot - fY;
  if (cols) sonogram(g, i => cols[Math.min(cols.length - 1, Math.floor((i / w) * cols.length))], 0, 0, w, sH);
  if (wave) {
    let max = 0.002; for (const v of wave) max = Math.max(max, Math.abs(v));
    g.fillStyle = C.ink; const n = wave.length / 2, k = (wH / 2 - 4) / max, y = sH + wH / 2;
    for (let i = 0; i < n; i++) g.fillRect((i / n) * w, y - wave[2 * i + 1] * k, Math.max(1, w / n), Math.max(1, (wave[2 * i + 1] - wave[2 * i]) * k));
  }
  const step = span <= 3 ? 0.5 : span <= 8 ? 1 : 4;
  for (let t = Math.ceil(view.a / step) * step; t < view.b; t += step) {
    g.strokeStyle = C.grid2; g.lineWidth = 1; g.beginPath(); g.moveTo(x(t), fY); g.lineTo(x(t), h - foot); g.stroke();
    if (x(t) > 34 && x(t) < w - 34 && Math.round(t / step) % 2 === 0) text(g, clock(wall + t), x(t), h - 6, C.soft, 'center');
  }
  g.strokeStyle = C.line; for (const y of [sH, fY, h - foot]) { g.beginPath(); g.moveTo(0, y); g.lineTo(w, y); g.stroke(); }
  const near = pts.filter(p => p.t > view.a - 0.5 && p.t < view.b + 0.5);
  const r = nice(Math.max(0.5, ...['dx', 'dy', 'dz', 'dT'].map(k => peakOf(near, p => p[k]))) * 1.05);
  for (const [k, c] of [['dx', C.x], ['dy', C.y], ['dz', C.z], ['dT', C.t]]) trace(g, near, x, p => p[k], fY + fH / 2, fH / 2 - 5, r, c, k === 'dT' ? 2.2 : 1.4);
  text(g, hasSound ? L`Sound  100 Hz to 8 kHz` : L`No sound in this session`, 8, 22, C.ink);
  if (near.length) {
    text(g, L`Field  ±${r} µT`, 8, fY + 17, C.ink); let px = w - 8;
    for (const [s, c] of [[L`Total`, C.t], ['Z', C.z], ['Y', C.y], ['X', C.x]]) { text(g, s, px, fY + 17, c, 'right'); px -= g.measureText(s).width + 10; }
  } else text(g, L`No field readings here`, 8, fY + 17, C.soft);
  markers(g, marks, x, w, h - foot);
  bands(g, areas, x, sH + wH, w);
  if (sel) { g.fillStyle = C.shade; g.fillRect(x(sel.a), 0, x(sel.b) - x(sel.a), h - foot); g.fillStyle = C.y; g.fillRect(x(sel.a), 0, 2, h - foot); g.fillRect(x(sel.b) - 2, 0, 2, h - foot); }
  g.fillStyle = C.rec; g.fillRect(x(head) - 1, 0, 2, h - foot);
}
