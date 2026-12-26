// Copies microphone samples exactly as the browser delivers them. No gain, filter or gate.
class Capture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = new Float32Array(2048); this.n = 0; this.on = true;
    this.port.onmessage = () => { this.on = false; this.port.postMessage({ last: true, pcm: this.buf.slice(0, this.n) }); };
  }
  process(inputs) {
    const ch = inputs[0][0];
    if (!this.on) return false;
    if (ch) {
      let i = 0;
      while (i < ch.length) {
        const k = Math.min(ch.length - i, 2048 - this.n);
        this.buf.set(ch.subarray(i, i + k), this.n); this.n += k; i += k;
        if (this.n === 2048) { this.port.postMessage({ pcm: this.buf }, [this.buf.buffer]); this.buf = new Float32Array(2048); this.n = 0; }
      }
    }
    return true;
  }
}
registerProcessor('capture', Capture);
