import { scrypt as scryptCb, randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { fail, token, code } from './util.js';

const scrypt = promisify(scryptCb);
const N = 2 ** 15, R = 8, P = 3;
export const SESSION_DAYS = 14;
const DAY = 86400e3;

export async function hashPassword(pw) {
  const salt = randomBytes(16);
  const key = await scrypt(pw.normalize('NFKC'), salt, 32, { N, r: R, p: P, maxmem: 64 * 1024 * 1024 });
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64')}$${key.toString('base64')}`;
}
export async function checkPassword(pw, stored) {
  const [, n, r, p, salt, key] = stored.split('$');
  const want = Buffer.from(key, 'base64');
  const got = await scrypt(pw.normalize('NFKC'), Buffer.from(salt, 'base64'), want.length, { N: +n, r: +r, p: +p, maxmem: 64 * 1024 * 1024 });
  return timingSafeEqual(got, want);
}
// Checked when the username does not exist, so a wrong name takes as long as a wrong password.
export const DUMMY_HASH = await hashPassword(token());

export const tempPassword = () => `${code(5)}-${code(5)}`.toLowerCase();

const COMMON = new Set(['password', 'password1', '12345678', '123456789', '1234567890', 'qwertyuiop', 'liberia1', 'liberia123', 'monrovia', 'student1', 'teacher1', 'iloveyou', '11111111', '00000000']);
export function checkNewPassword(pw, username) {
  if (typeof pw !== 'string' || pw.length < 8) fail(400, 'Your password needs at least 8 letters or numbers.');
  if (pw.length > 128) fail(400, 'That password is too long.');
  const low = pw.toLowerCase();
  if (COMMON.has(low) || low.includes(username) || /^(.)\1+$/.test(low)) fail(400, 'That password is too easy to guess. Try three words you will remember.');
  return pw;
}

export const hashToken = (t) => createHash('sha256').update(t).digest('hex');

export function startSession(db, userId) {
  const t = token(), now = Date.now();
  db.run('DELETE FROM sessions WHERE expires_at < ?', now);
  db.run('INSERT INTO sessions VALUES(?,?,?,?)', hashToken(t), userId, now, now + SESSION_DAYS * DAY);
  return t;
}
export function readSession(db, t) {
  if (!t) return null;
  const now = Date.now(), h = hashToken(t);
  const u = db.get(`SELECT u.*, s.expires_at, i.name AS institution, i.county AS inst_county FROM sessions s JOIN users u ON u.id = s.user_id
    LEFT JOIN institutions i ON i.id = u.institution_id WHERE s.token_hash = ? AND s.expires_at > ? AND u.active = 1`, h, now);
  if (!u) return null;
  let renewed = false;
  if (now - (u.last_seen ?? 0) > 3600e3) db.run('UPDATE users SET last_seen = ? WHERE id = ?', now, u.id);
  if (u.expires_at - now < (SESSION_DAYS - 1) * DAY) {
    db.run('UPDATE sessions SET expires_at = ? WHERE token_hash = ?', now + SESSION_DAYS * DAY, h);
    renewed = true;
  }
  return { ...u, tokenHash: h, renewed };
}

/** Sliding-window counter kept in memory. */
export class Limiter {
  constructor(max, windowMs) { this.max = max; this.windowMs = windowMs; this.hits = new Map(); }
  recent(key) {
    const cut = Date.now() - this.windowMs;
    const list = (this.hits.get(key) ?? []).filter((t) => t > cut);
    if (list.length) this.hits.set(key, list); else this.hits.delete(key);
    return list;
  }
  blocked(key) { return this.recent(key).length >= this.max; }
  add(key) {
    if (this.hits.size > 50000) for (const k of [...this.hits.keys()]) this.recent(k);
    this.hits.set(key, [...this.recent(key), Date.now()]);
  }
  clear(key) { this.hits.delete(key); }
}
