import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { openDb } from './db.js';
import { hashPassword, tempPassword } from './auth.js';
import { uuid } from './util.js';
import { clearTwoStep } from './twostep.js';
import { seedDemo, DEMO_PASSWORD, DEMO_USERS } from './demo.js';

const [cmd, ...args] = process.argv.slice(2);
const DB_FILE = process.env.DB_FILE ?? 'data/edu.db';

if (cmd === 'admin') {
  const [username, name] = args;
  if (!/^[a-z0-9][a-z0-9._-]{2,29}$/.test(username ?? '') || !name) {
    console.error('Usage: npm run admin -- <username> "<Full Name>"   (username: small letters and numbers)');
    process.exit(1);
  }
  const db = openDb(DB_FILE), password = tempPassword(), hash = await hashPassword(password);
  const old = db.get('SELECT * FROM users WHERE username = ?', username);
  if (old && (old.role !== 'admin' || old.institution_id)) { console.error('That username belongs to someone who is not a platform admin.'); process.exit(1); }
  if (old) {
    db.run('UPDATE users SET password_hash = ?, must_change = 1, active = 1 WHERE id = ?', hash, old.id);
    clearTwoStep(db, old.id);
    db.run('DELETE FROM sessions WHERE user_id = ?', old.id);
  } else db.run("INSERT INTO users(id,username,name,role,password_hash,created_at) VALUES(?,?,?,'admin',?,?)", uuid(), username, name, hash, Date.now());
  console.log(`${old ? 'Password and two-step login reset' : 'Admin created'}.\n  Username: ${username}\n  Temporary password: ${password}\nYou will choose a new password when you log in.`);
} else if (cmd === 'backup') {
  if (!existsSync(DB_FILE)) { console.error(`No database at ${DB_FILE}`); process.exit(1); }
  mkdirSync('backups', { recursive: true, mode: 0o700 });
  const out = `backups/edu-${new Date().toISOString().replace(/[:.]/g, '-')}.db`;
  openDb(DB_FILE).raw.prepare('VACUUM INTO ?').run(out);
  console.log(`Saved ${out}. It holds personal data: keep it somewhere safe, off this computer.`);
} else if (cmd === 'demo') {
  if (process.env.NODE_ENV === 'production') { console.error('Demo accounts use a public password and are blocked in production.'); process.exit(1); }
  for (const s of ['', '-wal', '-shm']) rmSync('data/demo.db' + s, { force: true });
  await seedDemo(openDb('data/demo.db'));
  console.log(`Demo data is ready. Password for every demo account: ${DEMO_PASSWORD}`);
  for (const [u, , role] of DEMO_USERS.slice(0, 7)) console.log(`  ${u.padEnd(12)} ${role}`);
} else {
  console.error('Commands: admin, backup, demo');
  process.exit(1);
}
