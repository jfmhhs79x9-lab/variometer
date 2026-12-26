// Languages. Every phrase is written in English in the code as L`...`, and es.js holds the Spanish for it.
import { ES, ES_COUNT } from './es.js';

let pick = 'auto';
try { pick = JSON.parse(localStorage.variometer || '{}').lang || localStorage.vmLang || 'auto'; } catch { /* storage blocked or not a browser */ }
export const lang = pick !== 'auto' ? pick : /^es\b/i.test(globalThis.navigator?.language || '') ? 'es' : 'en';
export const LOC = lang === 'es' ? 'es' : undefined;

/** Translates a finished phrase. */
export const tr = s => lang === 'es' ? ES[s] ?? s : s;
/** Translates a phrase with values in it. The Spanish may use {} in order, or {0}, {1} to move them around. */
export function L(parts, ...v) {
  let i = 0; const key = parts.join('{}');
  return tr(key).replace(/\{(\d*)\}/g, (_, n) => String(v[n === '' ? i++ : +n]));
}
/** "1 sound", "2 sounds" in the right language. */
export const count = (n, word) => lang === 'es' ? `${n} ${ES_COUNT[word][n === 1 ? 0 : 1]}` : `${n} ${word}${n === 1 ? '' : 's'}`;
/** Translates the words already in the page. */
export function page(root = document) {
  document.documentElement.lang = lang; if (lang === 'en') return;
  const w = document.createTreeWalker(root.body, NodeFilter.SHOW_TEXT);
  for (let n; (n = w.nextNode()); ) { const t = n.data.trim(); if (t && ES[t]) n.data = n.data.replace(t, ES[t]); }
  for (const a of ['aria-label', 'placeholder']) root.querySelectorAll(`[${a}]`).forEach(e => { e.setAttribute(a, tr(e.getAttribute(a))); });
  root.title = tr(root.title);
}
