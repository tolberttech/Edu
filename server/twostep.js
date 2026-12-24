import { createHmac, randomBytes } from 'node:crypto';
import { hashToken } from './auth.js';
import { code } from './util.js';

/** Two-step login with an authenticator app (TOTP, RFC 6238: SHA-1, 6 digits, 30 seconds). */
const STEP = 30e3, B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export const usesTwoStep = (role) => role === 'admin' || role === 'supervisor';
export const needsTwoStep = (u) => usesTwoStep(u.role) && !u.totp_secret;

export function newSecret() {
  const bits = [...randomBytes(20)].map((b) => b.toString(2).padStart(8, '0')).join('');
  return bits.match(/.{5}/g).map((x) => B32[parseInt(x, 2)]).join('');
}
export function codeAt(secret, step) {
  const bits = [...secret].map((c) => B32.indexOf(c).toString(2).padStart(5, '0')).join('');
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(step));
  const mac = createHmac('sha1', Buffer.from(bits.match(/.{8}/g).map((x) => parseInt(x, 2)))).update(msg).digest();
  return String((mac.readUInt32BE(mac[19] & 15) & 0x7fffffff) % 1e6).padStart(6, '0');
}
export const stepNow = () => Math.floor(Date.now() / STEP);
/** Returns the matching time step, or null. One step either side allows for a phone clock that is a little wrong. */
export function matchStep(secret, input) {
  const now = stepNow();
  return [now, now - 1, now + 1].find((s) => codeAt(secret, s) === input) ?? null;
}
const tidy = (v) => (typeof v === 'string' ? v.slice(0, 40).toUpperCase().replace(/[^A-Z0-9]/g, '') : '');
export const otpauth = (secret, username) => `otpauth://totp/Liberia%20Learns:${encodeURIComponent(username)}?secret=${secret}&issuer=Liberia%20Learns`;

export function newBackupCodes() {
  const plain = Array.from({ length: 8 }, () => code(10));
  return { plain: plain.map((c) => `${c.slice(0, 5)}-${c.slice(5)}`), stored: JSON.stringify(plain.map(hashToken)) };
}
/** Accepts an app code or a backup code. Each works once. Returns 'app', 'backup' or null. */
export function useCode(db, user, input) {
  const v = tidy(input);
  if (/^\d{6}$/.test(v)) {
    const step = matchStep(user.totp_secret, v);
    return step !== null && db.run('UPDATE users SET totp_last = ? WHERE id = ? AND totp_last < ?', step, user.id, step).changes ? 'app' : null;
  }
  const stored = db.get('SELECT backup_codes b FROM users WHERE id = ?', user.id).b, left = JSON.parse(stored ?? '[]').filter((x) => x !== hashToken(v));
  if (!stored || left.length === JSON.parse(stored).length) return null;
  db.run('UPDATE users SET backup_codes = ? WHERE id = ?', JSON.stringify(left), user.id);
  return 'backup';
}
export const clearTwoStep = (db, id) => db.run('UPDATE users SET totp_secret = NULL, totp_pending = NULL, totp_last = 0, backup_codes = NULL WHERE id = ?', id);
