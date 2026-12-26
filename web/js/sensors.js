// Real hardware only. If a sensor is missing this module says so; it never invents readings.
import { L } from './i18n.js';

import { native, nativeInfo, listen, NativeCapture } from './native.js';
const bus = { mag() {}, accel() {}, gyro() {} };
if (native) listen({ mag: (...a) => bus.mag(...a), accel: (...a) => bus.accel(...a), gyro: (...a) => bus.gyro(...a) });

export const hasMagnetometer = () => native ? nativeInfo.mag : L`Magnetometer` in window;
export const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
export const isAndroid = () => /Android/.test(navigator.userAgent);

/**
 * Streams the 3-axis magnetometer in µT. Chrome caps it at 10 readings a second. The Android app gets every
 * reading: `onFast` sees them all, and `onReading` gets tenth-of-a-second averages, which are also less noisy.
 */
export class FieldSensor {
  constructor(onReading, onError, onFast) { this.onReading = onReading; this.onError = onError; this.onFast = onFast; this.rate = 0; }
  start() {
    this.stop();
    if (native) {
      if (!nativeInfo.mag) return this.onError('nohardware');
      let n = 0, s = [0, 0, 0, 0], t0 = 0, last = 0;
      bus.mag = (t, x, y, z) => {
        if (t <= last) return; if (last && t - last < 1) this.rate += (1 / (t - last) - this.rate) * 0.02; else { n = 0; s = [0, 0, 0, 0]; }
        last = t; this.live = true; this.onFast?.(t, x, y, z);
        if (!n) t0 = t; n++; [t, x, y, z].forEach((v, i) => { s[i] += v; });
        if (t - t0 >= 0.085) { this.onReading(...s.map(v => v / n)); n = 0; s = [0, 0, 0, 0]; }
      };
      return;
    }
    if (!window.isSecureContext) return this.onError('insecure');
    if (!hasMagnetometer()) return this.onError('missing');
    try {
      const s = this.sensor = new Magnetometer({ frequency: 10, referenceFrame: 'device' });
      s.onreading = () => {
        if (s.x === null) return;
        this.live = true; this.onReading(s.timestamp / 1000, s.x, s.y, s.z);
      };
      s.onerror = e => this.onError({ NotAllowedError: 'blocked', NotReadableError: 'nohardware' }[e.error.name] || 'failed', e.error.message);
      s.start();
    } catch (e) { this.onError(e.name === 'SecurityError' ? 'blocked' : 'missing', e.message); }
  }
  stop() { this.live = false; bus.mag = () => {}; if (this.sensor) { this.sensor.onreading = this.sensor.onerror = null; this.sensor.stop(); this.sensor = null; } }
}

/** Uses gyroscope (where there is one) and accelerometer to tell a real field change from the phone being nudged. */
export class MotionGate {
  constructor() { this.until = 0; this.seen = this.gyro = false; this.g = this.v = null; this.limit = 0.35; this.dev = 0; this.log = []; this.quiet = []; this.win = [0, 0]; this.useGyro = true; }
  start() {
    if (native) { bus.accel = (t, x, y, z) => this.feed([x, y, z], null); bus.gyro = (t, x, y, z) => this.feed(null, Math.hypot(x, y, z) * 57.3); return; }
    addEventListener('devicemotion', e => {
      const r = e.rotationRate, a = e.accelerationIncludingGravity;
      this.feed(a && a.x !== null ? [a.x, a.y, a.z] : null, r && r.alpha !== null ? Math.hypot(r.alpha, r.beta, r.gamma) : null);
    });
  }
  /** q: acceleration in m/s² with gravity, or null. turn: turning speed in degrees per second, or null. */
  feed(q, turn) {
      let moved = false;
      if (turn !== null && this.useGyro) { this.seen = this.gyro = true; moved = turn > 4; }
      if (q) {
        this.seen = true; const mix = (o, n, k) => o.map((p, i) => p + (n[i] - p) * k);
        this.v = this.v ? mix(this.v, q, 0.3) : q; this.g ??= q;
        this.dev = Math.hypot(...this.v.map((p, i) => p - this.g[i])); this.log.push(this.dev); if (this.log.length > 6000) this.log.splice(0, 3000);
        this.learn(); const m = this.dev > this.level; moved ||= m;
        this.g = mix(this.g, this.v, m ? 0.1 : 0.01); // a slow reference, so a gentle tilt still shows
      }
      if (moved) this.until = performance.now() / 1000 + 0.8;
  }
  /** Remembers the wobble of the calmest recent 3 seconds: that is the accelerometer's own noise, not movement. */
  learn() {
    const now = performance.now() / 1000; this.win[1] = Math.max(this.win[1], this.dev);
    if (now - this.win[0] > 3) { if (this.win[0]) this.quiet.push(this.win[1]); if (this.quiet.length > 10) this.quiet.shift(); this.win = [now, 0]; }
  }
  /** The wobble that counts as movement. Never tighter than this phone's own noise allows. */
  get level() { return Math.max(this.limit, this.quiet.length > 1 ? Math.min(0.6, 1.5 * Math.min(...this.quiet)) : 0.3); }
  get moving() { return performance.now() / 1000 < this.until; }
  /** Direction of gravity, given only when there is no gyroscope to rule out a flat turn. */
  get upIfNoGyro() { return this.g && !this.gyro ? this.g : null; }
}

export const newCapture = () => native ? new NativeCapture() : new SoundCapture();

const OFF = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };

/** Opens the microphone with every built-in clean-up stage switched off and reads back what the phone really did. */
export class SoundCapture {
  async start(onPcm, onLost) {
    if (!navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error(L`No microphone access`), { name: 'NotFoundError' });
    const base = { channelCount: { ideal: 1 }, voiceIsolation: false };
    const exact = Object.fromEntries(Object.keys(OFF).map(k => [k, { exact: false }]));
    try { this.stream = await navigator.mediaDevices.getUserMedia({ audio: { ...base, ...exact } }); }
    catch (e) {
      if (e.name !== 'OverconstrainedError' && e.name !== 'TypeError') throw e;
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: { ...base, ...OFF } });
    }
    try {
      const track = this.stream.getAudioTracks()[0], s = track.getSettings();
      // Matching the microphone's own rate avoids a resampling step.
      try { this.ctx = new AudioContext(s.sampleRate ? { sampleRate: s.sampleRate } : {}); this.src = this.ctx.createMediaStreamSource(this.stream); }
      catch { await this.ctx?.close(); this.ctx = new AudioContext(); this.src = this.ctx.createMediaStreamSource(this.stream); }
      await this.ctx.audioWorklet.addModule('js/capture-worklet.js');
      this.node = new AudioWorkletNode(this.ctx, 'capture', { numberOfInputs: 1, numberOfOutputs: 0, channelCount: 1, channelCountMode: 'explicit' });
      this.node.port.onmessage = e => { if (e.data.pcm.length) onPcm(e.data.pcm); if (e.data.last) this.flushed?.(); };
      track.onended = () => onLost(L`The microphone was disconnected.`);
      this.ctx.onstatechange = () => { if (this.ctx.state === 'interrupted') onLost(L`Another app took the microphone.`); };
      this.src.connect(this.node); await this.ctx.resume();
      this.info = {
        rate: this.ctx.sampleRate, micRate: s.sampleRate ?? null, device: track.label || L`Microphone`,
        // true = still on, false = confirmed off, null = the browser does not say
        ...Object.fromEntries([...Object.keys(OFF), 'voiceIsolation'].map(k => [k, s[k] === undefined ? null : s[k] !== false && s[k] !== 'none'])),
      };
      return this.info;
    } catch (e) { this.release(); throw e; }
  }
  async stop() {
    if (this.node) { await new Promise(r => { this.flushed = r; this.node.port.postMessage('stop'); setTimeout(r, 500); }); }
    this.release();
  }
  release() {
    this.stream?.getTracks().forEach(t => { t.onended = null; t.stop(); });
    if (this.ctx) { this.ctx.onstatechange = null; this.ctx.close().catch(() => {}); }
    this.ctx = this.node = this.stream = null;
  }
}
