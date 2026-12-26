// Minimal ZIP writer. Files are stored, not compressed, so long recordings are never held in memory whole.
const T = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? (n >>> 1) ^ 0xEDB88320 : n >>> 1; return n; });
async function crc(blob, tick) {
  let c = -1;
  for (let o = 0; o < blob.size; o += 4194304) { const a = new Uint8Array(await blob.slice(o, o + 4194304).arrayBuffer()); for (let i = 0; i < a.length; i++) c = T[(c ^ a[i]) & 255] ^ (c >>> 8); tick?.(a.length); }
  return (c ^ -1) >>> 0;
}
/** files: [[name, Blob], ...]. progress is called with 0..1. */
export async function zip(files, progress) {
  const total = files.reduce((n, f) => n + f[1].size, 0) || 1, now = new Date(), out = [], dir = []; let done = 0, off = 0;
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1), date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const rec = (sig, central, name, c, size, at) => {
    const v = new DataView(new ArrayBuffer(central ? 46 : 30)); let o = 0; const w = (n, b) => { b === 4 ? v.setUint32(o, n, true) : v.setUint16(o, n, true); o += b; };
    w(sig, 4); if (central) w(20, 2); w(20, 2); w(0x800, 2); w(0, 2); w(time, 2); w(date, 2); w(c, 4); w(size, 4); w(size, 4); w(name.length, 2); w(0, 2);
    if (central) { w(0, 2); w(0, 2); w(0, 2); w(0, 4); w(at, 4); }
    return v.buffer;
  };
  for (const [n, blob] of files) {
    const name = new TextEncoder().encode(n), c = await crc(blob, k => progress?.((done += k) / total));
    out.push(rec(0x04034b50, false, name, c, blob.size), name, blob); dir.push(rec(0x02014b50, true, name, c, blob.size, off), name); off += 30 + name.length + blob.size;
  }
  const size = dir.reduce((n, b) => n + b.byteLength, 0), e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true); e.setUint32(12, size, true); e.setUint32(16, off, true);
  return new Blob([...out, ...dir, e.buffer], { type: 'application/zip' });
}
