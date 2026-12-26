// Honest-evidence helpers. Pure functions, no browser code.
import { L, count } from './i18n.js';

export const LEN = 2.5; // seconds in a blind-check clip
const good = f => !f.explained && !f.moved && !f.turn;
export const fieldFlags = s => s.flags.filter(f => f.kind === 'field' && good(f));
export const soundFlags = s => s.flags.filter(f => f.kind === 'sound' && good(f));

/**
 * Counts sounds that came within `pad` seconds of a field change, then slides the sounds around the
 * session 1,000 times to see how many matches luck alone would give.
 */
export function together(session, pad = 1) {
  const F = fieldFlags(session), S = soundFlags(session), D = session.dur;
  if (!F.length || !S.length || D < 20) return null;
  const count = shift => S.reduce((n, s) => {
    const a = (s.t + shift) % D, b = a + (s.end - s.t);
    return n + F.some(f => [0, -D, D].some(w => a + w <= f.end + pad && b + w >= f.t - pad));
  }, 0);
  const hits = count(0); let sum = 0, asMany = 0;
  for (let i = 0; i < 1000; i++) { const c = count(((i + 0.5) / 1000) * D); sum += c; if (c >= hits) asMany++; }
  return { hits, sounds: S.length, fields: F.length, expected: sum / 1000, chance: asMany / 1000 };
}
export function togetherText(r) {
  if (!r) return '';
  const e = r.expected < 0.1 ? L`almost none` : L`about ${r.expected.toFixed(1)}`, one = r.sounds === 1;
  const head = L`${r.hits} of ${r.sounds} sound${one ? '' : 's'} came within a second of a field change. Luck alone would give ${e}.`;
  if (!r.hits) return head;
  return head + (r.chance <= 0.05 && r.hits > 1 ? L` That is more than luck usually gives. One cause, such as an appliance switching on, can make both.` : L` That is not enough to rule out luck.`);
}

/** Mixes flagged sounds with ordinary stretches of the same session. Returns null if there isn't enough of either. */
export function blindClips(session, rnd = Math.random, max = 6) {
  const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  const real = shuffle(soundFlags(session).slice()).map(f => ({ t: Math.max(0, Math.min(session.dur - LEN, f.t - 0.8)), real: true })), plain = [];
  const busy = [...session.flags.filter(f => f.kind !== 'field').map(f => [f.t - 0.3, (f.end ?? f.t + 2) + 0.3])];
  for (let i = 0; i < 400 && plain.length < max; i++) {
    const t = rnd() * (session.dur - LEN); if (t < 0) break;
    if (![...busy, ...plain.map(p => [p.t, p.t + LEN])].some(([a, b]) => t < b && t + LEN > a)) plain.push({ t, real: false });
  }
  const n = Math.min(real.length, plain.length, max);
  return n < 2 ? null : shuffle([...real.slice(0, n), ...plain.slice(0, n)]);
}
export function blindText(b) {
  const head = L`You heard a voice in ${b.real} of ${b.n} flagged clips and ${b.plain} of ${b.n} ordinary ones.`;
  return head + (b.real - b.plain >= 2 ? L` The flagged clips stood out. Have someone else take the check without telling them what you heard.` : L` The flagged clips did no better than ordinary background, so treat them as noise for now.`);
}
