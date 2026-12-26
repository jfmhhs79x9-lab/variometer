// A single web page with the findings, charts and playable clips. Opens anywhere, needs no connection.
import { L, lang } from './i18n.js';
const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const dataUrl = blob => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = () => no(r.error); r.readAsDataURL(blob); });

/** d: {name, meta, facts:[[label, value]], together, blind, overview, items:[{when, what, note, explained, image, clip}], rows:[[when, what, note]]} */
export async function buildReport(d) {
  const items = [];
  for (const i of d.items) items.push(`<article><h3>${esc(i.when)} <span>${esc(i.what)}</span></h3>${i.note ? `<p>${esc(i.note)}</p>` : ''}<img src="${i.image}" alt="Close-up of sound and field at ${esc(i.when)}">${i.loud ? `<p>${L`Amplified`}</p><audio controls src="${await dataUrl(i.loud)}"></audio><p>${L`Original`}</p>` : ''}${i.clip ? `<audio controls src="${await dataUrl(i.clip)}"></audio>` : ''}</article>`);
  const html = `<!DOCTYPE html><html lang="${lang}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(d.name)}</title><style>
body{margin:0;background:#cfd8d8;color:#182326;font:16px/1.5 "Fira Sans",system-ui,sans-serif;font-variant-numeric:tabular-nums}main{max-width:820px;margin:auto;padding:24px 16px 60px}
h1{font-size:34px;line-height:1.1;margin:0 0 6px}h2{font-size:22px;margin:36px 0 8px}h3{font-size:18px;margin:0 0 6px}h3 span{font-weight:400}p{max-width:68ch;margin:6px 0}.soft{color:#46565a}
dl{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:12px;margin:20px 0}dt{color:#46565a;font-size:14.5px}dd{margin:0;font-size:26px}
img{width:100%;display:block;background:#fff}article{border-top:1px solid #9fb0b1;padding:16px 0}audio{width:100%;margin-top:8px}table{width:100%;border-collapse:collapse}td{border-top:1px solid #9fb0b1;padding:7px 10px 7px 0;vertical-align:top}td:first-child{white-space:nowrap}
@media print{body{background:#fff}audio{display:none}article{break-inside:avoid}}</style><main>
<h1>${esc(d.name)}</h1><p class="soft">${esc(d.meta)}</p><dl>${d.facts.map(([a, b]) => `<div><dt>${esc(a)}</dt><dd>${esc(b)}</dd></div>`).join('')}</dl>
${d.together ? `<p>${esc(d.together)}</p>` : ''}${d.blind ? `<p>${esc(L`Blind check: ${d.blind}`)}</p>` : ''}
<h2>${L`Whole session`}</h2><img src="${d.overview}" alt="Sound level and field over the whole session">
${items.length ? `<h2>${L`What stood out`}</h2>${items.join('')}` : ''}
<h2>${L`Every flag`}</h2>${d.rows.length ? `<table>${d.rows.map(r => `<tr>${r.map(c => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</table>` : `<p>${L`Nothing stood out.`}</p>`}
<h2>${L`Reading this report`}</h2><p>${L`A flag means something rose above the background. It doesn’t say what caused it. Field readings come from the phone’s own magnetometer. Sound clips are cut from the original recording with no processing, except those marked Amplified, which are only made louder. Amplifying also raises hiss, and people easily hear words in hiss.`}</p>
<p class="soft">${L`Made with Variometer.`}</p></main></html>`;
  return new Blob([html], { type: 'text/html' });
}
