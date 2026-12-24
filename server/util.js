import { randomBytes, randomInt, randomUUID } from 'node:crypto';

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
export const fail = (status, message) => { throw new HttpError(status, message); };
export const uuid = () => randomUUID();
export const token = () => randomBytes(32).toString('base64url');

// No 0/O, 1/I/L: these codes are read aloud and copied by hand.
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export const code = (n) => Array.from({ length: n }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');

export const COUNTIES = ['Bomi', 'Bong', 'Gbarpolu', 'Grand Bassa', 'Grand Cape Mount', 'Grand Gedeh', 'Grand Kru', 'Lofa',
  'Margibi', 'Maryland', 'Montserrado', 'Nimba', 'River Cess', 'River Gee', 'Sinoe'];

export function str(v, label, max, { required = true } = {}) {
  if (v === undefined || v === null || v === '') {
    if (required) fail(400, `Please fill in: ${label}.`);
    return '';
  }
  if (typeof v !== 'string') fail(400, `${label} is not valid.`);
  const s = v.replace(/\r\n/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim();
  if (required && !s) fail(400, `Please fill in: ${label}.`);
  if (s.length > max) fail(400, `${label} is too long (${max} letters at most).`);
  return s;
}
export function int(v, label, min, max) {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  if (!Number.isInteger(n) || n < min || n > max) fail(400, `${label} must be a whole number from ${min} to ${max}.`);
  return n;
}
export function oneOf(v, label, list) {
  if (!list.includes(v)) fail(400, `Please choose: ${label}.`);
  return v;
}
export function date(v, label, { required = true } = {}) {
  if (!v && !required) return null;
  if (typeof v !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(v)) fail(400, `${label} is not a valid date.`);
  const d = new Date(v + 'T00:00:00Z');
  if (Number.isNaN(+d) || d.toISOString().slice(0, 10) !== v) fail(400, `${label} is not a valid date.`);
  return v;
}

const MAX_IMAGE = 500 * 1024;
export function image(b64) {
  if (typeof b64 !== 'string' || b64.length > MAX_IMAGE * 1.4) fail(413, 'That photo is too big. Please take it again.');
  const buf = Buffer.from(b64, 'base64');
  if (buf.length > MAX_IMAGE) fail(413, 'That photo is too big. Please take it again.');
  // Trust the bytes, never the name or type the browser claims.
  const mime = buf.subarray(0, 3).toString('hex') === 'ffd8ff' ? 'image/jpeg'
    : buf.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' ? 'image/png'
    : buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP' ? 'image/webp'
    : fail(400, 'Only photos can be added.');
  return { buf, mime };
}
