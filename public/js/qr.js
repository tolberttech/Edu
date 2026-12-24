import { h } from './ui.js';
/** Small QR maker: text up to 230 bytes, error level L, versions 1 to 9, mask 0. Enough for a two-step login key. */
const EC = [7, 10, 15, 20, 26, 18, 20, 24, 30], ALL = [26, 44, 70, 100, 134, 172, 196, 242, 292], MID = [0, 18, 22, 26, 30, 34, 22, 24, 26];
const EXP = [1], LOG = [];
for (let i = 0; i < 255; i++) { LOG[EXP[i]] = i; const x = EXP[i] << 1; EXP[i + 1] = x > 255 ? x ^ 285 : x; }
const mul = (a, b) => (a && b ? EXP[(LOG[a] + LOG[b]) % 255] : 0);

function check(data, n) {
  let gen = [1];
  for (let i = 0; i < n; i++) { const next = [...gen, 0]; gen.forEach((g, j) => { next[j + 1] ^= mul(g, EXP[i]); }); gen = next; }
  const rem = [...data, ...Array(n).fill(0)];
  data.forEach((_, i) => { const k = rem[i]; gen.forEach((g, j) => { rem[i + j] ^= mul(g, k); }); });
  return rem.slice(-n);
}
export function matrix(text) {
  const bytes = [...new TextEncoder().encode(text)], blocks = (v) => (v > 5 ? 2 : 1), room = (v) => ALL[v - 1] - EC[v - 1] * blocks(v);
  let v = 1; while (v <= 9 && room(v) < bytes.length + 2) v++;
  if (v > 9) throw new Error('Text is too long for a QR code.');
  const bin = (n, len) => n.toString(2).padStart(len, '0');
  const bits = '0100' + bin(bytes.length, 8) + bytes.map((b) => bin(b, 8)).join('') + '0000';
  const data = bits.match(/.{8}/g).map((b) => parseInt(b, 2));
  for (let i = 0; data.length < room(v); i++) data.push(i % 2 ? 17 : 236);
  const per = room(v) / blocks(v), parts = Array.from({ length: blocks(v) }, (_, i) => data.slice(i * per, (i + 1) * per)), ecc = parts.map((p) => check(p, EC[v - 1]));
  const mix = (list) => list[0].flatMap((_, i) => list.map((p) => p[i]));
  const stream = [...mix(parts), ...mix(ecc)].map((b) => bin(b, 8)).join('');

  const size = 17 + v * 4, m = Array.from({ length: size }, () => Array(size).fill(null));
  const set = (r, c, on) => { if (r >= 0 && c >= 0 && r < size && c < size) m[r][c] = on ? 1 : 0; };
  for (const [r, c] of [[3, 3], [3, size - 4], [size - 4, 3]]) for (let y = -4; y <= 4; y++) for (let x = -4; x <= 4; x++) { const d = Math.max(Math.abs(x), Math.abs(y)); set(r + y, c + x, d !== 2 && d !== 4); }
  const at = v < 2 ? [] : v < 7 ? [6, MID[v - 1]] : [6, MID[v - 1], size - 7];
  for (const r of at) for (const c of at) if (m[r][c] === null) for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) set(r + y, c + x, Math.max(Math.abs(x), Math.abs(y)) !== 1);
  for (let i = 8; i < size - 8; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  const F = '111011111000100'; // level L, mask 0
  for (let i = 0; i < 15; i++) {
    const on = F[i] === '1';
    if (i < 6) set(8, i, on); else if (i < 8) set(8, i + 1, on); else if (i === 8) set(7, 8, on); else set(14 - i, 8, on);
    if (i < 7) set(size - 1 - i, 8, on); else set(8, size - 15 + i, on);
  }
  set(size - 8, 8, true);
  if (v >= 7) {
    let rem = v; for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >> 11) * 0x1f25);
    const info = (v << 12) | rem;
    for (let i = 0; i < 18; i++) { const on = (info >> i) & 1, a = Math.floor(i / 3), b = size - 11 + (i % 3); set(a, b, on); set(b, a, on); }
  }
  let k = 0, up = true;
  for (let c = size - 1; c > 0; c -= 2, up = !up) {
    if (c === 6) c--;
    for (let i = 0; i < size; i++) { const r = up ? size - 1 - i : i; for (const x of [c, c - 1]) if (m[r][x] === null) m[r][x] = (stream[k++] === '1' ? 1 : 0) ^ ((r + x) % 2 === 0 ? 1 : 0); }
  }
  return m;
}
export function qr(text, label) {
  const m = matrix(text), n = m.length + 8, c = h('canvas', { cls: 'qr', width: n * 6, height: n * 6, role: 'img', 'aria-label': label }), x = c.getContext('2d');
  x.fillStyle = '#fff'; x.fillRect(0, 0, n * 6, n * 6); x.fillStyle = '#000';
  m.forEach((row, r) => row.forEach((on, i) => on && x.fillRect((i + 4) * 6, (r + 4) * 6, 6, 6)));
  return c;
}
