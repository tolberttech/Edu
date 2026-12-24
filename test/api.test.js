import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { start, PW } from './helpers.js';
import { codeAt, stepNow } from '../server/twostep.js';
import { matrix } from '../public/js/qr.js';
import { openDb } from '../server/db.js';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';

let t;
before(async () => { t = await start(); });
after(() => t.stop());
const JPEG = Buffer.concat([Buffer.from('ffd8ffe0', 'hex'), Buffer.alloc(200)]).toString('base64');

describe('login', () => {
  test('needs a login, rejects wrong passwords, hides which part was wrong', async () => {
    const c = t.client();
    assert.equal((await c.get('/home')).status, 401);
    const a = await c.post('/login', { username: 's8', password: 'wrong' }), b = await c.post('/login', { username: 'nobody', password: 'wrong' });
    assert.equal(a.status, 401); assert.deepEqual(a.data, b.data);
  });
  test('locks after 5 wrong tries, even when they are sent at once', async () => {
    const c = t.client();
    const r = await Promise.all(Array.from({ length: 10 }, () => c.post('/login', { username: 's7', password: 'wrong' })));
    assert.equal(r.filter((x) => x.status === 401).length, 5);
    assert.equal((await c.post('/login', { username: 's7', password: PW })).status, 429);
  });
  test('cookie is HttpOnly and SameSite; the raw token is not stored', async () => {
    const r = await t.client().post('/login', { username: 'student', password: PW });
    const cookie = r.headers.get('set-cookie');
    assert.match(cookie, /HttpOnly; SameSite=Strict/);
    assert.equal(t.db.get('SELECT 1 FROM sessions WHERE token_hash = ?', cookie.slice(4).split(';')[0]), undefined);
  });
  test('blocks requests from other websites', async () => {
    const c = await t.login('student');
    assert.equal((await c.post('/logout', {}, { 'x-edu': '' })).status, 403);
    assert.equal((await c.post('/logout', {}, { 'sec-fetch-site': 'cross-site' })).status, 403);
  });
  test('new people must change the password and accept the privacy notice first', async () => {
    const admin = await t.login('school');
    const { data: p } = await admin.post('/users', { name: 'Test Person', role: 'student' });
    assert.equal(p.username, 'test.person');
    const c = await t.login(p.username, p.password);
    assert.equal((await c.get('/home')).status, 403);
    assert.equal((await c.post('/me/password', { current: p.password, next: 'password' })).status, 400);
    assert.equal((await c.post('/me/password', { current: p.password, next: 'three big canoes' })).status, 200);
    assert.equal((await c.get('/home')).status, 403);
    await c.post('/me/privacy');
    assert.equal((await c.get('/home')).status, 200);
  });
});

describe('two-step login for admins and supervisors', () => {
  let x; before(async () => { x = await start(); }); after(() => x.stop());
  const row = (u) => x.db.get('SELECT * FROM users WHERE username = ?', u), codeFor = (u, d = 0) => codeAt(row(u).totp_secret, stepNow() + d);
  const again = (u) => x.db.run('UPDATE users SET totp_last = 0 WHERE username = ?', u);
  let backup;
  test('codes match the published standard (RFC 6238)', () => {
    const key = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
    assert.deepEqual([59, 1111111109, 20000000000].map((s) => codeAt(key, Math.floor(s / 30))), ['287082', '081804', '353130']);
  });
  test('an admin can do nothing until it is set up; other roles are not asked', async () => {
    const c = x.client(); await c.post('/login', { username: 'school', password: PW });
    for (const p of ['/users', '/reports', '/audit', '/me/export']) assert.equal((await c.get(p)).status, 403, p);
    const { secret } = (await c.post('/me/two-step/start')).data;
    assert.equal((await c.post('/me/two-step/confirm', { code: '000000' === codeAt(secret, stepNow()) ? '111111' : '000000' })).status, 400);
    assert.equal((await c.get('/users')).status, 403);
    const r = await c.post('/me/two-step/confirm', { code: codeAt(secret, stepNow()) });
    backup = r.data.backupCodes; assert.equal(backup.length, 8);
    assert.equal((await c.get('/users')).status, 200);
    assert.ok(!backup.some((b) => row('school').backup_codes.includes(b.replace('-', ''))));
    const s = await x.login('student'); assert.equal((await s.get('/home')).status, 200); assert.equal((await s.post('/me/two-step/start')).status, 403);
  });
  test('the password alone does not log in; a code works once', async () => {
    const c = x.client(), r = await c.post('/login', { username: 'school', password: PW });
    assert.deepEqual([r.data, r.headers.get('set-cookie')], [{ needCode: true }, null]);
    assert.equal((await c.get('/me')).status, 401);
    again('school'); const code = codeFor('school');
    assert.equal((await c.post('/login', { username: 'school', password: 'wrong', code })).status, 401);
    assert.equal((await c.post('/login', { username: 'school', password: PW, code })).data.ok, true);
    assert.equal((await x.client().post('/login', { username: 'school', password: PW, code })).status, 401);
  });
  test('a backup code works once', async () => {
    const go = () => x.client().post('/login', { username: 'school', password: PW, code: backup[0].toLowerCase() });
    assert.equal((await go()).data.ok, true); assert.equal((await go()).status, 401);
  });
  test('moving to a new phone needs the password; the old key works until the new one is proved', async () => {
    const c = await x.login('school'), old = row('school').totp_secret;
    assert.equal((await c.post('/me/two-step/start')).status, 400);
    const { secret } = (await c.post('/me/two-step/start', { password: PW })).data;
    assert.equal(row('school').totp_secret, old);
    await c.post('/me/two-step/confirm', { code: codeAt(secret, stepNow()) });
    assert.equal(row('school').totp_secret, secret);
  });
  test('guessing codes is blocked, even at once', async () => {
    again('school'); const right = codeFor('school'), bad = right === '123456' ? '654321' : '123456';
    const r = await Promise.all(Array.from({ length: 4 }, () => x.client().post('/login', { username: 'school', password: PW, code: bad })));
    assert.ok(r.every((y) => y.status === 401));
    await x.client().post('/login', { username: 'school', password: PW, code: bad });
    assert.equal((await x.client().post('/login', { username: 'school', password: PW, code: right })).status, 429);
  });
  test('a platform admin can reset it, a school admin cannot, and it must be set up again', async () => {
    const boss = await x.login('admin'), teacher = await x.login('teacher');
    assert.equal((await teacher.post(`/users/${x.ids.school}/two-step-reset`)).status, 403);
    assert.equal((await boss.post(`/users/${x.ids.school}/two-step-reset`)).status, 200);
    assert.equal(row('school').totp_secret, null);
    assert.ok(!JSON.stringify((await boss.get('/users')).data).includes(row('admin').totp_secret));
  });
  test('supervisors need it too, and a platform admin can reset it', async () => {
    const c = x.client(); await c.post('/login', { username: 'supervisor', password: PW });
    assert.equal((await c.get('/reports')).status, 403);
    const { secret } = (await c.post('/me/two-step/start')).data;
    assert.equal((await c.post('/me/two-step/confirm', { code: codeAt(secret, stepNow()) })).status, 200);
    assert.equal((await c.get('/reports')).status, 200);
    assert.deepEqual((await x.client().post('/login', { username: 'supervisor', password: PW })).data, { needCode: true });
    const boss = await x.login('admin'), id = x.ids.supervisor, edit = (role) => boss.patch(`/users/${id}`, { name: 'Comfort Gaye', role, county: 'Bong', institutionId: x.db.get('SELECT id FROM institutions').id });
    await edit('admin'); assert.equal(row('supervisor').totp_secret, secret);
    await edit('supervisor'); assert.equal(row('supervisor').totp_secret, secret);
    assert.equal((await boss.post(`/users/${id}/two-step-reset`)).status, 200);
    assert.equal((await c.get('/me')).status, 401);
    assert.equal(row('supervisor').totp_secret, null);
  });
  test('a database from the first release is upgraded', () => {
    const dir = mkdtempSync(join(tmpdir(), 'edu-')), f = join(dir, 'a.db');
    try {
      openDb(f).close();
      const raw = new DatabaseSync(f); for (const c of ['totp_secret', 'totp_pending', 'totp_last', 'backup_codes']) raw.exec(`ALTER TABLE users DROP COLUMN ${c}`);
      raw.exec("INSERT INTO users(id,username,name,role,password_hash,created_at) VALUES('1','a','A','admin','x',1)"); raw.close();
      const db = openDb(f); assert.deepEqual({ ...db.get('SELECT name, totp_last, totp_secret FROM users') }, { name: 'A', totp_last: 0, totp_secret: null }); db.close();
    } finally { rmSync(dir, { recursive: true }); }
  });
  test('the QR code has the right size and refuses text that is too long', () => {
    assert.equal(matrix('a'.repeat(150)).length, 45);
    assert.throws(() => matrix('a'.repeat(231)));
  });
});

describe('who can see what', () => {
  test('a learner cannot open courses they have not joined, or any staff page', async () => {
    const c = await t.login('student'), other = t.course('RECRD2').id, mine = t.course('MATH77').id;
    assert.equal((await c.get(`/courses/${other}`)).status, 404);
    for (const p of [`/courses/${mine}/book`, '/users', '/reports', '/audit', '/institutions']) assert.equal((await c.get(p)).status, 403, p);
    assert.equal((await c.patch(`/courses/${mine}`, { status: 'archived' })).status, 403);
  });
  test('a teacher cannot open or change another teacher\'s course', async () => {
    const c = await t.login('teacher'), other = t.course('RECRD2').id, item = t.items('RECRD2')[0].id;
    assert.equal((await c.get(`/courses/${other}/book`)).status, 404);
    assert.equal((await c.patch(`/items/${item}`, { title: 'x', body: 'y' })).status, 404);
    assert.equal((await c.op('attendance.mark', { courseId: other, date: '2026-01-05', marks: {} })).ok, false);
    assert.equal((await c.post(`/courses/${other}/certificates`)).status, 404);
  });
  test('a school admin only manages their own school and cannot make admins', async () => {
    const c = await t.login('school');
    const { users } = (await c.get('/users?q=')).data;
    assert.ok(users.every((u) => u.institution === 'Demo Community School, Gbarnga'));
    assert.equal((await c.post(`/users/${t.ids.trainee}/reset`)).status, 404);
    assert.equal((await c.post(`/users/${t.ids.admin}/reset`)).status, 404);
    assert.equal((await c.post('/users', { name: 'A B', role: 'admin' })).status, 400);
    assert.equal((await c.post('/institutions', { name: 'X', type: 'school', county: 'Bong' })).status, 403);
    const other = t.db.get("SELECT id FROM institutions WHERE county='Montserrado'").id;
    const { data } = await c.post('/users', { name: 'Scope Test', role: 'student', institutionId: other });
    assert.notEqual(t.db.get('SELECT institution_id i FROM users WHERE username=?', data.username).i, other);
  });
  test('a county supervisor sees totals for that county and no learner names', async () => {
    const c = await t.login('supervisor'), r = (await c.get('/reports')).data;
    assert.deepEqual(r.institutions.map((i) => i.county), ['Bong']);
    assert.ok(r.courses.length === 2 && !JSON.stringify(r).includes('Musu'));
    assert.equal((await c.get(`/courses/${t.course('MATH77').id}/book`)).status, 403);
  });
});

describe('learning', () => {
  test('quiz answers stay on the server until the quiz is passed; the server does the scoring', async () => {
    const c = await t.login('student'), id = t.course('MATH77').id, quiz = t.items('MATH77')[2];
    const find = async () => (await c.get(`/courses/${id}`)).data.items.find((i) => i.id === quiz.id);
    assert.ok((await find()).questions.every((q) => !('answer' in q)));
    const bad = await c.op('quiz.submit', { itemId: quiz.id, version: 1, answers: [0, 0, 0], score: 3 });
    assert.deepEqual([bad.score, bad.passed], [0, false]);
    assert.ok((await find()).questions.every((q) => !('answer' in q)));
    assert.equal((await c.op('quiz.submit', { itemId: quiz.id, version: 1, answers: [1, 1, 1] })).passed, true);
    const after = await find();
    assert.ok(after.done && after.questions[0].answer === 1);
  });
  test('tries are limited and an old version of a quiz is refused', async () => {
    const c = await t.login('trainee'), quiz = t.items('RECRD2')[2];
    assert.match((await c.op('quiz.submit', { itemId: quiz.id, version: 9, answers: [0, 0, 0] })).error, /changed this quiz/);
    for (let i = 0; i < 3; i++) assert.ok((await c.op('quiz.submit', { itemId: quiz.id, version: 1, answers: [0, 0, 0] })).ok);
    assert.match((await c.op('quiz.submit', { itemId: quiz.id, version: 1, answers: [1, 1, 1] })).error, /all your tries/);
  });
  test('sending the same work twice counts once', async () => {
    const c = await t.login('s1'), quiz = t.items('HEAL77')[1], op = { id: randomUUID(), type: 'quiz.submit', at: Date.now(), data: { itemId: quiz.id, version: 1, answers: [1, 1] } };
    const n = () => t.db.get('SELECT COUNT(*) n FROM attempts WHERE item_id=? AND user_id=?', quiz.id, t.ids.s1).n, was = n();
    const a = await c.post('/sync', { now: Date.now(), ops: [op, op] }), b = await c.post('/sync', { now: Date.now(), ops: [op] });
    assert.deepEqual(a.data.results[0], b.data.results[0]);
    assert.equal(n(), was + 1);
    const thief = await t.login('s2');
    assert.equal((await thief.post('/sync', { ops: [op] })).data.results[0].ok, false);
  });
  test('one bad item does not block the rest', async () => {
    const c = await t.login('student'), l = t.items('MATH77')[3];
    const { results } = (await c.post('/sync', { now: Date.now(), ops: [{ id: randomUUID(), type: 'nope' }, null, { id: randomUUID(), type: 'lesson.done', at: Date.now(), data: { itemId: l.id } }] })).data;
    assert.deepEqual(results.map((r) => r.ok), [false, false, true]);
  });
  test('a wrong device clock is corrected', async () => {
    const c = await t.login('trainee'), l = t.items('RECRD2')[1], wrong = Date.now() - 400 * 86400e3;
    await c.post('/sync', { now: wrong, ops: [{ id: randomUUID(), type: 'lesson.done', at: wrong - 3600e3, data: { itemId: l.id } }] });
    const { done_at } = t.db.get('SELECT done_at FROM completions WHERE item_id=? AND user_id=?', l.id, t.ids.trainee);
    assert.ok(Math.abs(Date.now() - 3600e3 - done_at) < 5000);
  });
  test('joining with a class code', async () => {
    const c = await t.login('student');
    assert.equal((await c.post('/join', { code: 'zzzzzz' })).status, 404);
    assert.equal((await c.post('/join', { code: ' recrd2 ' })).status, 200);
    assert.equal((await c.get(`/courses/${t.course('RECRD2').id}`)).status, 200);
  });
});

describe('assignments, attendance and certificates', () => {
  test('photo work: checked, private, and markable; a mark on old work is refused', async () => {
    const s = await t.login('student'), teacher = await t.login('teacher'), it = t.items('MATH77')[4], id = t.course('MATH77').id;
    assert.equal((await s.op('assignment.submit', { itemId: it.id, text: 'hi', photo: Buffer.from('<script>').toString('base64') })).ok, false);
    assert.ok((await s.op('assignment.submit', { itemId: it.id, text: '', photo: JPEG })).ok);
    const sub = (await teacher.get(`/courses/${id}/book`)).data.submissions.find((x) => x.userId === t.ids.student);
    assert.equal((await teacher.get(`/files/${sub.file}`)).headers.get('content-type'), 'image/jpeg');
    assert.equal((await (await t.login('s1')).get(`/files/${sub.file}`)).status, 404);
    const grade = { itemId: it.id, userId: t.ids.student, workVersion: sub.at, score: 90, feedback: 'Good' };
    assert.match((await teacher.op('assignment.grade', { ...grade, workVersion: 1 })).error, /new work/);
    assert.equal((await s.op('assignment.grade', grade)).ok, false);
    assert.ok((await teacher.op('assignment.grade', grade)).ok);
    assert.match((await s.op('assignment.submit', { itemId: it.id, text: 'again' })).error, /already marked/);
  });
  test('attendance: the newest mark wins and future days are refused', async () => {
    const c = await t.login('teacher'), id = t.course('MATH77').id, uid = t.ids.student, day = '2026-01-05', now = Date.now();
    const read = () => t.db.get('SELECT status FROM attendance WHERE course_id=? AND date=? AND user_id=?', id, day, uid).status;
    await c.op('attendance.mark', { courseId: id, date: day, marks: { [uid]: 'late' } }, { at: now });
    await c.op('attendance.mark', { courseId: id, date: day, marks: { [uid]: 'absent' } }, { at: now - 60e3 });
    assert.equal(read(), 'late');
    assert.equal((await c.op('attendance.mark', { courseId: id, date: '2099-01-01', marks: {} })).ok, false);
  });
  test('only finished learners get a certificate; anyone can check it; it can be cancelled', async () => {
    const c = await t.login('teacher'), id = t.course('MATH77').id, book = async () => (await c.get(`/courses/${id}/book`)).data.learners;
    const ready = (await book()).filter((l) => l.eligible).map((l) => l.id);
    assert.ok(ready.includes(t.ids.student));
    assert.equal((await c.post(`/courses/${id}/certificates`)).data.issued, ready.length);
    assert.equal((await c.post(`/courses/${id}/certificates`)).data.issued, 0);
    const learners = await book();
    assert.ok(learners.every((l) => !!l.certificate === ready.includes(l.id)));
    const { certificate } = learners.find((l) => l.id === t.ids.student), pub = t.client();
    const v = (await pub.get(`/verify/${certificate.toLowerCase()}`)).data;
    assert.deepEqual([v.valid, v.name], [true, 'Musu Kollie']);
    await c.post(`/certificates/${certificate}/revoke`);
    assert.deepEqual((await pub.get(`/verify/${certificate}`)).data, { found: true, valid: false });
  });
  test('a quiz cannot change after learners have taken it', async () => {
    const c = await t.login('teacher'), q = t.items('MATH77')[2], qs = JSON.parse(q.questions);
    assert.equal((await c.patch(`/items/${q.id}`, { title: 'New name', body: '', questions: qs, maxAttempts: 3 })).status, 200);
    qs[0].answer = 0;
    assert.equal((await c.patch(`/items/${q.id}`, { title: 'New name', body: '', questions: qs, maxAttempts: 3 })).status, 409);
    assert.equal((await c.del(`/items/${q.id}`)).status, 409);
  });
});

describe('course building, people and privacy', () => {
  test('teacher builds, orders and opens a course', async () => {
    const c = await t.login('teacher'), { id } = (await c.post('/courses', { title: 'Science' })).data;
    assert.equal((await c.patch(`/courses/${id}`, { status: 'published' })).status, 400);
    const a = (await c.post(`/courses/${id}/items`, { type: 'lesson', title: 'A', body: 'text', photo: JPEG })).data.id;
    const b = (await c.post(`/courses/${id}/items`, { type: 'quiz', title: 'B', questions: [{ text: 'q', options: ['1', '2'], answer: 1 }] })).data.id;
    assert.equal((await c.post(`/courses/${id}/items`, { type: 'quiz', title: 'B', questions: [{ text: 'q', options: ['1'], answer: 0 }] })).status, 400);
    assert.equal((await c.post(`/courses/${id}/order`, { ids: [b, a] })).status, 200);
    assert.deepEqual((await c.get(`/courses/${id}`)).data.items.map((i) => i.title), ['B', 'A']);
    assert.equal((await c.patch(`/courses/${id}`, { status: 'published' })).status, 200);
    assert.equal((await c.del(`/items/${a}`)).status, 200);
  });
  test('adding a class list gives unique usernames', async () => {
    const c = await t.login('school');
    const { people } = (await c.post('/users/import', { role: 'student', names: ['Mary Doe', 'Mary Doe'] })).data;
    assert.deepEqual(people.map((p) => p.username), ['mary.doe', 'mary.doe2']);
  });
  test('turning an account off ends its sessions', async () => {
    const s = await t.login('s5'), c = await t.login('school');
    await c.patch(`/users/${t.ids.s5}`, { active: false });
    assert.equal((await s.get('/home')).status, 401);
  });
  test('erasing a person removes the name everywhere and keeps totals', async () => {
    const c = await t.login('school'), uid = t.ids.s6, before = t.db.get('SELECT COUNT(*) n FROM attendance WHERE user_id=?', uid).n;
    await t.login('s6');
    assert.equal((await c.post(`/users/${uid}/erase`)).status, 200);
    for (const table of ['users', 'certificates', 'audit', 'submissions']) assert.ok(!/Korto|"s6"/.test(JSON.stringify(t.db.all(`SELECT * FROM ${table}`))), table);
    assert.equal(t.db.get('SELECT COUNT(*) n FROM attendance WHERE user_id=?', uid).n, before);
  });
  test('people can download their own data', async () => {
    const d = (await (await t.login('student')).get('/me/export')).data;
    assert.equal(d.profile.name, 'Musu Kollie');
    assert.ok(d.assignments.length && !JSON.stringify(d).includes('scrypt'));
  });
});

describe('slow internet', () => {
  test('unchanged data costs no body, and answers are compressed', async () => {
    const c = await t.login('s2'), p = `/courses/${t.course('MATH77').id}`, a = await c.get(p);
    assert.equal(a.headers.get('content-encoding'), 'gzip');
    assert.equal((await c.get(p, { 'if-none-match': a.headers.get('etag') })).status, 304);
  });
  test('the whole app is under 60 KB to download', async () => {
    const sw = await (await fetch(t.base + '/sw.js')).text(), shell = JSON.parse(/SHELL = (\[.*?\])/.exec(sw)[1]);
    let total = 0;
    for (const f of shell) { const r = await fetch(t.base + f, { headers: { 'accept-encoding': 'br' } }); assert.equal(r.status, 200, f); total += +r.headers.get('content-length'); }
    console.log(`app download size: ${(total / 1024).toFixed(1)} KB`);
    assert.ok(total < 60 * 1024, `${total}`);
  });
});
