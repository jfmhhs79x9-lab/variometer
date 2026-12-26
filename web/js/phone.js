// Phone profiles, and the tuning step that measures the phone actually in your hand.
import { L } from './i18n.js';

import { nativeInfo } from './native.js';

// Settings names are the Spanish ones, as these phones show them.
const MIUI = [
  { title: L`Silence vibration`, text: L`Turn on No molestar. A buzz from the vibration motor moves the phone and its magnet.` },
  { title: L`Quiet the radios`, text: L`Turn on Modo avión, with Bluetooth off too. Leave Wi-Fi on only if you follow along on a computer.` },
  { title: L`Let Chrome run`, web: true, text: L`Ajustes, Aplicaciones, Administrar aplicaciones, Chrome, Ahorro de batería, Sin restricciones. Turn off the phone’s own Ahorro de batería as well.` },
  { title: L`Hold brightness steady`, text: L`Turn off Brillo automático. Screen current makes a small field of its own.` },
  { title: L`Wake the compass`, text: L`Take off any metal or magnetic case, then trace a figure of eight in the air a few times.` },
  { title: L`Lay it down`, text: L`Screen up on wood, unplugged, at least a metre from chargers, speakers and laptops. Leave the bottom edge clear for the microphone.` },
];
export const PROFILES = [{
  id: 'redmi9', name: 'Redmi 9',
  // Global Redmi 9 (codename lancelot). The Indian "Redmi 9", M2004C3MI, is different hardware with no compass.
  match: m => /^M2004J19/i.test(m) || /^Redmi 9$/i.test(m),
  noGyro: true,      // any gyroscope Android reports here is imitated from the compass, so it is ignored
  step: 0.15,        // µT per count of its AK09918 magnetometer
  accelLimit: 0.2,   // m/s²; stricter than usual because there is no gyroscope to help
  facts: L`Magnetometer: AKM AK09918, which counts in steps of 0.15 µT. There is no gyroscope, so movement is judged by the accelerometer. That can’t feel a slow turn on a flat table, so the app checks the shape of each change and marks the ones that look like a turn.`,
  prepare: MIUI,
}, {
  id: 'pocox3nfc', name: 'Poco X3 NFC',
  // Codename surya. The Poco X3 Pro (M2102J20SG) is a different phone.
  match: m => /^M2007J20C[GT]$/i.test(m) || /^POCO X3 NFC$/i.test(m),
  step: 0.15, accelLimit: 0.3,
  facts: L`Magnetometer: AKM AK0991x, which counts in steps of about 0.15 µT. This phone has a real gyroscope, so nudges and slow turns on the table are caught directly. It has two loudspeakers, one at each end, and both hold magnets, so keep it silent while you measure.`,
  prepare: MIUI,
}];

export async function detectPhone() {
  let model = nativeInfo?.model || '';
  if (!model) try { model = (await navigator.userAgentData.getHighEntropyValues(['model'])).model || ''; } catch { /* not offered by this browser */ }
  if (!model) model = navigator.userAgent.match(/Android [^;]+; ([^;)]+?)(?: Build|\))/)?.[1] || '';
  return PROFILES.find(p => p.match(model.trim())) || null;
}
export const profile = id => PROFILES.find(p => p.id === id) || null;

const pct = (a, f) => { const s = [...a].sort((p, q) => p - q); return s[Math.min(s.length - 1, Math.floor(s.length * f))]; };
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/**
 * Works out settings from half a minute of quiet.
 * field: [[t, x, y, z], ...]   accel: every wobble measured, in m/s²   sound: largest rise over background in dB, or null
 */
export function tuneFrom(field, accel, sound, step = 0, floor = 0.3) {
  const n = field.length; if (n < 100) return null;
  const tm = field.reduce((s, r) => s + r[0], 0) / n, tt = field.reduce((s, r) => s + (r[0] - tm) ** 2, 0);
  const left = [1, 2, 3].map(i => { // remove the average and any steady drift, keep the noise
    const m = field.reduce((s, r) => s + r[i], 0) / n, k = field.reduce((s, r) => s + (r[0] - tm) * (r[i] - m), 0) / tt;
    return field.map(r => r[i] - m - k * (r[0] - tm));
  });
  const noise = Math.max(...left.map(a => Math.sqrt(a.reduce((s, v) => s + v * v, 0) / (n - 1))));
  const worst = Math.max(...field.map((_, i) => Math.hypot(left[0][i], left[1][i], left[2][i])));
  return {
    noise, worst, minUT: clamp(worst * 1.25, Math.max(floor, step * 3), 5),
    accel: accel?.length ? clamp(Math.max(pct(accel, 0.995) * 1.8, pct(accel, 1) * 1.1), 0.08, 0.6) : null,
    soundDb: sound === null ? null : Math.round(clamp(sound + 3, 8, 12)),
    interrupted: sound !== null && sound > 12,
    busy: noise > 0.8 || worst > 3, // well above what a phone magnetometer shows in a quiet place
  };
}
