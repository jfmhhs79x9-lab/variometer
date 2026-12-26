// Fills the few gaps in older Android WebViews (from about version 88), so the app doesn't depend on updates.
for (const C of [Array, Int16Array, Float32Array]) if (!C.prototype.at) Object.defineProperty(C.prototype, 'at', { value(i) { return this[i < 0 ? this.length + i : i]; }, writable: true, configurable: true });
if (!window.structuredClone) window.structuredClone = v => JSON.parse(JSON.stringify(v)); // only used on plain session records
