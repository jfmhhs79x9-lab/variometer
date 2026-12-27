// Rows shared by the phone app and the computer page: flags with their notes, and the list of sessions.
import { L, count } from './i18n.js';
import { describe, fmt } from './words.js';
import { drawThumb } from './draw.js';

export const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };

export function flagRow(f, when, go, changed, amp) {
  if (!f) return el('li', { className: 'empty' }, el('div', { textContent: L`Nothing stood out in this session.` }));
  const text = el('span', { textContent: describe(f) }), main = el(go ? 'button' : 'div', go ? { onclick: go } : {}, el('span', { textContent: when }), text), li = el('li', {}, main);
  const show = () => { li.className = f.moved || f.explained ? 'moved' : ''; text.textContent = describe(f); if (f.explained || f.note) text.append(el('i', { textContent: [f.explained ? L`Explained.` : '', f.note].filter(Boolean).join(' ') })); };
  if (changed) {
    const note = el('button', { textContent: L`Note`, className: 'note' }), box = el('div', { className: 'noteBox', hidden: true });
    const input = el('input', { value: f.note || '', maxLength: 200, placeholder: L`What did you hear or find?`, ariaLabel: L`Note for ${when}` }), tick = el('input', { type: 'checkbox', checked: !!f.explained });
    input.onchange = () => { f.note = input.value.trim(); show(); changed(); }; tick.onchange = () => { f.explained = tick.checked; show(); changed(); };
    input.onkeydown = e => { if (e.key === 'Enter') { input.blur(); note.click(); } };
    note.onclick = () => { box.hidden = !box.hidden; note.setAttribute('aria-expanded', String(!box.hidden)); if (!box.hidden) input.focus(); };
    box.append(input, el('label', {}, tick, L`Explained`)); if (amp) box.append(el('button', { textContent: L`Amplify`, onclick: amp })); li.append(note, box);
  }
  show(); return li;
}
export const sessionRows = (list, open, none) => list.length ? list.map(s => {
  const q = k => s.flags.filter(f => f.kind === k && !f.moved).length, n = (c, w) => c ? [count(c, w)] : [];
  return el('li', {}, el('button', { onclick: () => open(s) }, ...(s.thumb ? [Object.assign(el('canvas'), { s, ariaHidden: 'true' })] : []), el('b', { textContent: s.name }), el('span', { textContent: [fmt(s.dur), ...n(q('field'), 'field change'), ...n(q('sound'), 'sound'), ...n(q('question'), 'question')].join(', ') })));
}) : [el('li', { className: 'empty', textContent: none })];
export const thumbs = () => document.querySelectorAll('#sessions canvas').forEach(c => drawThumb(c, c.s.thumb));
