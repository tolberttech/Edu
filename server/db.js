import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS institutions(
  id TEXT PRIMARY KEY, name TEXT NOT NULL, type TEXT NOT NULL, county TEXT NOT NULL, created_at INTEGER NOT NULL);

CREATE TABLE IF NOT EXISTS users(
  id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('student','teacher','trainer','admin','supervisor')),
  institution_id TEXT REFERENCES institutions(id), county TEXT, phone TEXT,
  password_hash TEXT NOT NULL, must_change INTEGER NOT NULL DEFAULT 1, active INTEGER NOT NULL DEFAULT 1,
  privacy_at INTEGER, last_seen INTEGER, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS users_inst ON users(institution_id, role);

CREATE TABLE IF NOT EXISTS sessions(
  token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS courses(
  id TEXT PRIMARY KEY, title TEXT NOT NULL, summary TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL CHECK(kind IN ('school','training')),
  institution_id TEXT NOT NULL REFERENCES institutions(id), owner_id TEXT NOT NULL REFERENCES users(id),
  join_code TEXT NOT NULL UNIQUE, status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','published','archived')),
  pass_mark INTEGER NOT NULL DEFAULT 60, min_attendance INTEGER NOT NULL DEFAULT 0,
  pattern INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS courses_owner ON courses(owner_id);
CREATE INDEX IF NOT EXISTS courses_inst ON courses(institution_id);

CREATE TABLE IF NOT EXISTS enrolments(
  course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL, PRIMARY KEY(course_id, user_id)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS enrol_user ON enrolments(user_id);

CREATE TABLE IF NOT EXISTS files(
  id TEXT PRIMARY KEY, course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL REFERENCES users(id), kind TEXT NOT NULL CHECK(kind IN ('lesson','work')),
  mime TEXT NOT NULL, bytes INTEGER NOT NULL, data BLOB NOT NULL);

CREATE TABLE IF NOT EXISTS items(
  id TEXT PRIMARY KEY, course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  position INTEGER NOT NULL, type TEXT NOT NULL CHECK(type IN ('lesson','quiz','assignment')),
  title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '', questions TEXT, max_attempts INTEGER NOT NULL DEFAULT 3,
  due_date TEXT, file_id TEXT REFERENCES files(id) ON DELETE SET NULL, version INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS items_course ON items(course_id, position);

-- done_at is when the learner did the work (device clock, corrected); received_at is when the server got it.
CREATE TABLE IF NOT EXISTS completions(
  item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id),
  done_at INTEGER NOT NULL, received_at INTEGER NOT NULL, PRIMARY KEY(item_id, user_id)) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS attempts(
  id TEXT PRIMARY KEY, item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id), answers TEXT NOT NULL, score INTEGER NOT NULL, total INTEGER NOT NULL,
  done_at INTEGER NOT NULL, received_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS attempts_item ON attempts(item_id, user_id);

CREATE TABLE IF NOT EXISTS submissions(
  item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id),
  text TEXT NOT NULL, file_id TEXT REFERENCES files(id) ON DELETE SET NULL,
  done_at INTEGER NOT NULL, received_at INTEGER NOT NULL,
  score INTEGER, feedback TEXT, graded_by TEXT, graded_at INTEGER, PRIMARY KEY(item_id, user_id));

CREATE TABLE IF NOT EXISTS attendance(
  course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE, date TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id), status TEXT NOT NULL CHECK(status IN ('present','late','absent','excused')),
  marked_by TEXT NOT NULL, marked_at INTEGER NOT NULL, PRIMARY KEY(course_id, date, user_id)) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS certificates(
  code TEXT PRIMARY KEY, course_id TEXT NOT NULL REFERENCES courses(id), user_id TEXT NOT NULL REFERENCES users(id),
  name TEXT NOT NULL, course_title TEXT NOT NULL, institution TEXT NOT NULL, county TEXT NOT NULL,
  issued_by TEXT NOT NULL, issued_at INTEGER NOT NULL, revoked_at INTEGER);
CREATE UNIQUE INDEX IF NOT EXISTS cert_once ON certificates(course_id, user_id) WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS sync_ops(
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, type TEXT NOT NULL, result TEXT NOT NULL, received_at INTEGER NOT NULL);

CREATE TABLE IF NOT EXISTS audit(
  id INTEGER PRIMARY KEY, at INTEGER NOT NULL, actor_id TEXT, actor TEXT, institution_id TEXT,
  action TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '', ip TEXT);
CREATE INDEX IF NOT EXISTS audit_inst ON audit(institution_id, id);

CREATE INDEX IF NOT EXISTS completions_user ON completions(user_id);
CREATE INDEX IF NOT EXISTS attempts_user ON attempts(user_id);
CREATE INDEX IF NOT EXISTS submissions_user ON submissions(user_id);

-- The single definition of "this learner has finished this item". Everything else counts from here.
DROP VIEW IF EXISTS item_done;
CREATE VIEW item_done AS
  SELECT i.course_id, i.id AS item_id, c.user_id FROM completions c JOIN items i ON i.id = c.item_id
  UNION ALL
  SELECT DISTINCT i.course_id, i.id, a.user_id FROM attempts a JOIN items i ON i.id = a.item_id
    JOIN courses co ON co.id = i.course_id WHERE a.score * 100 >= co.pass_mark * a.total
  UNION ALL
  SELECT i.course_id, i.id, s.user_id FROM submissions s JOIN items i ON i.id = s.item_id
    JOIN courses co ON co.id = i.course_id WHERE s.score >= co.pass_mark;
`;

export function openDb(file) {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const raw = new DatabaseSync(file);
  raw.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA secure_delete=ON;');
  raw.exec(SCHEMA);
  // Columns added after the first release. Existing databases get them on the next start.
  const have = new Set(raw.prepare('PRAGMA table_info(users)').all().map((c) => c.name));
  for (const [name, type] of [['totp_secret', 'TEXT'], ['totp_pending', 'TEXT'], ['totp_last', 'INTEGER NOT NULL DEFAULT 0'], ['backup_codes', 'TEXT']]) {
    if (!have.has(name)) raw.exec(`ALTER TABLE users ADD COLUMN ${name} ${type}`);
  }
  const cache = new Map();
  const prep = (sql) => cache.get(sql) ?? (cache.set(sql, raw.prepare(sql)), cache.get(sql));
  return {
    raw,
    get: (sql, ...p) => prep(sql).get(...p),
    all: (sql, ...p) => prep(sql).all(...p),
    run: (sql, ...p) => prep(sql).run(...p),
    tx(fn) {
      raw.exec('BEGIN IMMEDIATE');
      try { const r = fn(); raw.exec('COMMIT'); return r; }
      catch (e) { raw.exec('ROLLBACK'); throw e; }
    },
    close: () => raw.close(),
  };
}
