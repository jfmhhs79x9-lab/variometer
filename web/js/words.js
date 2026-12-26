// Wording shared by the phone app and the computer view.
import { L } from './i18n.js';
export const fmt = s => { s = Math.max(0, s); const m = Math.floor(s / 60), h = Math.floor(m / 60), q = String(Math.floor(s % 60)).padStart(2, '0'); return h ? `${h}:${String(m % 60).padStart(2, '0')}:${q}` : `${m}:${q}`; };
export function describe(f) {
  if (f.kind === 'question') return L`Question asked`; if (f.kind === 'noise') return L`Known noise`;
  const len = `${Math.max(0.1, f.end - f.t).toFixed(1)} s`;
  if (f.kind === 'sound') return L`Sound ${Math.round(f.peak)} dB above background, ${len}`;
  return L`Field changed ${f.peak.toFixed(2)} µT, ${len}${f.moved ? L`. Phone moved, so ignore it` : f.turn ? L`. Could be the phone turning on the table` : f.lasting ? L`. It stayed, so zero was reset` : ''}`;
}
