/** Builds a DOM node. Text is always added as text, never as HTML, so typed content cannot run code. */
export function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value' || k === 'checked' || k === 'selected') el[k] = v;
    else el.setAttribute(k === 'cls' ? 'class' : k, v === true ? '' : v);
  }
  el.append(...kids.flat(5).filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}
const ICONS = {
  home: 'M3 11l9-8 9 8M5 10v10h14V10M10 20v-6h4v6', award: 'M12 14a5 5 0 100-10 5 5 0 000 10M9 13l-1 8 4-2 4 2-1-8', user: 'M12 12a4 4 0 100-8 4 4 0 000 8M4 21c0-4 4-6 8-6s8 2 8 6',
  chart: 'M4 20V10M10 20V4M16 20v-7M21 20H3', people: 'M9 11a3.5 3.5 0 100-7 3.5 3.5 0 000 7M2 20c0-4 3-6 7-6s7 2 7 6M16 4.500a3.500 3.500 0 010 6M18 14c3 .6 4 2.600 4 6', place: 'M12 21s7-6 7-11a7 7 0 10-14 0c0 5 7 11 7 11M12 12a2 2 0 100-4 2 2 0 000 4',
  check: 'M5 13l4 4L19 7', clock: 'M12 21a9 9 0 100-18 9 9 0 000 18M12 7v5l3 2', lesson: 'M12 6c-3-2-6-2-9-1v14c3-1 6-1 9 1 3-2 6-2 9-1V5c-3-1-6-1-9 1zM12 6v14',
  quiz: 'M9 9a3 3 0 114 3c-1 .5-1 1-1 2M12 17.500v.1M12 21a9 9 0 100-18 9 9 0 000 18', assignment: 'M4 20l1-5L16 4l4 4L9 19zM13 7l4 4', back: 'M15 5l-7 7 7 7', go: 'M9 5l7 7-7 7', up: 'M5 15l7-7 7 7', down: 'M5 9l7 7 7-7',
  list: 'M8 6h13M8 12h13M8 18h13M3 6h.1M3 12h.1M3 18h.1', camera: 'M4 8h4l2-3h4l2 3h4v11H4zM12 16a3 3 0 100-6 3 3 0 000 6',
};
export function icon(name) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), p = document.createElementNS(s.namespaceURI, 'path');
  s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('class', 'i'); s.setAttribute('aria-hidden', 'true');
  p.setAttribute('d', ICONS[name]); s.append(p);
  return s;
}
export const plural = (n, one, many = one + 's') => `${n.toLocaleString('en')} ${n === 1 ? one : many}`;
export const pct = (a, b) => (b ? Math.round((a * 100) / b) : 0);

/** Progress as cloth on a loom. */
export function loom(done, total, pattern = 0) {
  const p = pct(done, total), i = h('i', { cls: p ? `p${pattern}` : 'none' });
  i.style.width = p + '%';
  return h('div', { cls: 'loom', role: 'img', 'aria-label': `${p}% finished` }, i);
}
export const band = (p) => h('div', { cls: `band p${p}`, 'aria-hidden': 'true' });

export const btn = (label, onclick, cls = '', attrs = {}) => h('button', { type: 'button', cls: `btn ${cls}`, onclick, ...attrs }, label);
export const field = (label, input, hint) => h('label', { cls: 'f' }, label, hint && h('span', { cls: 'hint' }, hint), input);
export const select = (attrs, options, value) => h('select', attrs, options.map(([v, t]) => h('option', { value: v, selected: v === value }, t)));
export const tag = (text, tone = '') => h('span', { cls: `tag ${tone}` }, text);
export const back = (href, text) => h('a', { cls: 'back noprint', href }, icon('back'), text);
export const empty = (title, text, ...actions) => h('div', { cls: 'card stack tight' }, h('h2', null, title), h('p', { cls: 'soft' }, text), actions.length ? h('div', { cls: 'row' }, actions) : null);

let toastTimer;
export function toast(text) {
  const t = document.getElementById('toast');
  t.replaceChildren(h('p', null, text));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.replaceChildren(), 2500 + text.length * 30);
}
/** A form that disables its button while working and shows errors in plain words. */
export function form({ onsubmit, submitLabel, busy = 'Saving…', cls = '', extra }, ...kids) {
  const err = h('p', { cls: 'err', role: 'alert' }), b = h('button', { cls: `btn ${cls}` }, submitLabel);
  const f = h('form', { cls: 'stack', novalidate: true }, kids, err, h('div', { cls: 'row' }, b, extra));
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (b.disabled) return;
    err.textContent = ''; b.disabled = true; b.textContent = busy;
    try { await onsubmit(Object.fromEntries(new FormData(f)), f); }
    catch (x) { err.textContent = x.message; }
    finally { b.disabled = false; b.textContent = submitLabel; }
  });
  return f;
}
export function dialog(build) {
  return new Promise((res) => {
    const d = h('dialog', { cls: 'noprint' });
    const close = (v) => { d.close(); d.remove(); res(v); };
    d.addEventListener('cancel', (e) => { e.preventDefault(); close(null); });
    d.append(build(close));
    document.body.append(d);
    d.showModal();
  });
}
export const ask = (title, text, yes, tone = '') => dialog((close) => h('div', { cls: 'stack' },
  h('h2', null, title), h('p', null, text), h('div', { cls: 'row' }, btn(yes, () => close(true), tone), btn('Cancel', () => close(false), 'text'))));

/** Runs an action from a button, showing any error as a message. */
export const act = (fn) => async (e) => {
  const b = e.currentTarget; b.disabled = true;
  try { await fn(); } catch (x) { toast(x.message); } finally { b.disabled = false; }
};

const D = { day: 'numeric', month: 'short', year: 'numeric' };
export const fmtDate = (v) => (typeof v === 'string' ? new Date(v + 'T00:00:00Z').toLocaleDateString('en-GB', { ...D, timeZone: 'UTC' }) : new Date(v).toLocaleDateString('en-GB', D));
export const fmtTime = (v) => `${fmtDate(v)}, ${new Date(v).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;
export const today = () => new Date().toISOString().slice(0, 10); // Liberia is on GMT all year
export const kb = (n) => `${Math.max(1, Math.round(n / 1024))} KB`;

/** Simple writing marks: # heading, - list, 1. list, **bold**. */
export function prose(src) {
  const inline = (s) => s.split(/(\*\*[^*]+\*\*)/).map((x) => (/^\*\*.+\*\*$/.test(x) ? h('strong', null, x.slice(2, -2)) : x));
  const out = []; let list = null, para = [];
  const endPara = () => { if (para.length) out.push(h('p', null, para.flatMap((l, i) => [i ? h('br') : null, ...inline(l)]))); para = []; };
  for (const line of src.split('\n')) {
    const m = /^\s*(?:([-*])|\d+[.)])\s+(.*)/.exec(line), t = /^#+\s+(.*)/.exec(line);
    if (m) {
      endPara();
      const kind = m[1] ? 'ul' : 'ol';
      if (list?.tagName.toLowerCase() !== kind) out.push((list = h(kind)));
      list.append(h('li', null, inline(m[2])));
      continue;
    }
    list = null;
    if (t) { endPara(); out.push(h('h2', null, t[1])); } else if (line.trim()) para.push(line); else endPara();
  }
  endPara();
  return h('div', { cls: 'text' }, out);
}
export function photo(id, alt) {
  const img = h('img', { src: `/api/files/${id}`, alt, loading: 'lazy', onerror: () => img.replaceWith(h('p', { cls: 'note warn' }, 'This photo is not saved on this device. Connect to the internet to see it.')) });
  return img;
}

/** Photo button. Pictures are made small on the phone before sending, which also removes the GPS location. */
export function photoInput(label, onchange) {
  const show = h('div'), input = h('input', { type: 'file', accept: 'image/*', hidden: true });
  const pick = btn([icon('camera'), label], () => input.click(), 'line'), box = h('div', { cls: 'stack tight' }, h('div', { cls: 'row' }, pick, input), show);
  box.value = null;
  box.show = (b64) => {
    box.value = b64;
    show.replaceChildren(...(b64 ? [h('div', { cls: 'stack tight' }, h('img', { src: 'data:image/jpeg;base64,' + b64, alt: 'Your photo' }), h('p', { cls: 'soft small' }, `Photo size: ${kb(b64.length * 0.75)}`))] : []));
  };
  input.addEventListener('change', async () => {
    const file = input.files[0]; input.value = '';
    if (!file) return;
    try { box.show(await shrink(file)); onchange?.(box.value); } catch { toast('That photo could not be opened. Please try another one.'); }
  });
  return box;
}
async function shrink(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
    for (const [side, q] of [[1400, 0.6], [1200, 0.5], [900, 0.4]]) {
      const k = Math.min(1, side / Math.max(img.width, img.height)), c = h('canvas', { width: Math.round(img.width * k), height: Math.round(img.height * k) });
      const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(img, 0, 0, c.width, c.height);
      const b64 = c.toDataURL('image/jpeg', q).split(',')[1];
      if (b64.length < 330000 || side === 900) return b64;
    }
  } finally { URL.revokeObjectURL(url); }
}

export function downloadFile(name, type, text) {
  const a = h('a', { href: URL.createObjectURL(new Blob([text], { type })), download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
export function csv(name, head, rows) {
  // A leading = + - @ could run as a formula in Excel, so those cells are turned into plain text.
  const cell = (v) => { const s = String(v ?? ''); return `"${(typeof v !== 'number' && /^[=+\-@\t\r]/.test(s) ? "'" + s : s).replaceAll('"', '""')}"`; };
  downloadFile(name.replace(/[^\w-]+/g, '-') + '.csv', 'text/csv', '\ufeff' + [head, ...rows].map((r) => r.map(cell).join(',')).join('\r\n'));
}
export function table(head, rows) {
  return h('div', { cls: 'scroll', tabindex: '0', role: 'region', 'aria-label': 'Table' }, h('table', null,
    h('thead', null, h('tr', null, head.map((x) => (x?.n ? h('th', { cls: 'n', scope: 'col' }, x.n) : h('th', { scope: 'col' }, x))))),
    h('tbody', null, rows.map((r) => h('tr', null, r.map((c, i) => (i === 0 ? h('th', { scope: 'row' }, c) : h('td', { cls: head[i]?.n ? 'n' : null }, c))))))));
}
export const facts = (list) => h('dl', { cls: 'facts' }, list.map(([k, v]) => h('div', null, h('dt', null, k), h('dd', null, v))));
