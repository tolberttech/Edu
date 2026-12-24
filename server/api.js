import { HttpError, fail, uuid, code, str, int, oneOf, date, image, COUNTIES } from './util.js';
import { hashPassword, checkPassword, DUMMY_HASH, tempPassword, checkNewPassword, startSession, Limiter } from './auth.js';
import { isNational, canManageCourse, isEnrolled, managedCourse, managedUser, creatableRoles, reportScope } from './access.js';
import { applyOps } from './sync.js';
import { usesTwoStep, needsTwoStep, newSecret, matchStep, otpauth, newBackupCodes, useCode, clearTwoStep } from './twostep.js';

const STAFF = ['teacher', 'trainer', 'admin'];
const TEACHING = ['teacher', 'trainer'];
const LEARNING = ['student', 'teacher', 'trainer'];
const MIN15 = 15 * 60e3;

export function createApi(db) {
  const routes = [];
  /** opts.roles: who may call. opts.open: no login needed. opts.setup: allowed before the password change and privacy step. */
  const on = (method, path, opts, handler) => {
    const keys = [];
    const re = new RegExp('^' + path.replace(/:(\w+)/g, (_, k) => (keys.push(k), '([\\w-]{1,64})')) + '$');
    routes.push({ method, re, keys, opts, handler });
  };

  const loginPair = new Limiter(5, MIN15), loginName = new Limiter(30, MIN15), loginIp = new Limiter(150, MIN15);
  const joinTries = new Limiter(15, MIN15), verifyTries = new Limiter(60, MIN15), pwTries = new Limiter(5, MIN15), codeTries = new Limiter(5, MIN15);

  const auditFor = (ctx) => (action, detail = '', inst = ctx.user?.institution_id ?? null) =>
    db.run('INSERT INTO audit(at,actor_id,actor,institution_id,action,detail,ip) VALUES(?,?,?,?,?,?,?)',
      Date.now(), ctx.user?.id ?? null, ctx.user?.username ?? null, inst, action, detail, ctx.ip);

  const publicUser = (u) => ({
    id: u.id, username: u.username, name: u.name, role: u.role, institution: u.institution ?? null, institutionId: u.institution_id,
    county: u.county ?? u.inst_county ?? null, phone: u.phone, mustChange: !!u.must_change, privacyAccepted: !!u.privacy_at,
    national: isNational(u), needsTwoStep: needsTwoStep(u), twoStep: !!u.totp_secret, backupCodesLeft: u.totp_secret ? JSON.parse(u.backup_codes ?? '[]').length : 0, creatableRoles: u.role === 'admin' ? creatableRoles(u) : [],
  });

  // ---------- Login and account ----------
  /** Tries are counted per person, not per connection: someone guessing codes already has the password. */
  function checkCode(ctx, input) {
    const { user } = ctx;
    if (codeTries.blocked(user.id)) fail(429, 'Too many wrong codes. Please wait 15 minutes.');
    codeTries.add(user.id);
    const how = useCode(db, user, input);
    if (!how) { auditFor(ctx)('two-step code wrong'); fail(401, 'That code is not right. Wait for a new code in your app and try again.'); }
    codeTries.clear(user.id);
    if (how === 'backup') auditFor(ctx)('backup code used');
  }
  on('POST', '/login', { open: true }, async (ctx) => {
    const username = str(ctx.body.username, 'Username', 60).toLowerCase();
    const password = typeof ctx.body.password === 'string' ? ctx.body.password.slice(0, 200) : '';
    const pair = `${username}|${ctx.ip}`;
    // The per-address limit is generous because a whole school can share one connection.
    if (loginPair.blocked(pair) || loginName.blocked(username) || loginIp.blocked(ctx.ip)) fail(429, 'Too many tries. Please wait 15 minutes, or ask your admin for a new password.');
    // Count before the slow check, so parallel guesses cannot slip through.
    loginPair.add(pair); loginName.add(username); loginIp.add(ctx.ip);
    const u = db.get('SELECT * FROM users WHERE username = ?', username);
    const ok = await checkPassword(password, u?.password_hash ?? DUMMY_HASH);
    if (!u || !ok || !u.active) {
      auditFor(ctx)('login failed', username, u?.institution_id ?? null);
      fail(401, 'That username or password is not right.');
    }
    if (u.totp_secret) {
      if (!ctx.body.code) return { needCode: true };
      ctx.user = u;
      checkCode(ctx, ctx.body.code);
    }
    loginPair.clear(pair); loginName.clear(username);
    ctx.setSession(startSession(db, u.id));
    ctx.user = u;
    db.run('UPDATE users SET last_seen = ? WHERE id = ?', Date.now(), u.id);
    auditFor(ctx)('login');
    return { ok: true };
  });
  on('POST', '/logout', { setup: true }, (ctx) => {
    db.run('DELETE FROM sessions WHERE token_hash = ?', ctx.user.tokenHash);
    ctx.setSession('');
    return { ok: true };
  });
  on('GET', '/me', { setup: true }, (ctx) => publicUser(ctx.user));
  on('POST', '/me/password', { setup: true }, async (ctx) => {
    if (pwTries.blocked(ctx.user.id)) fail(429, 'Too many tries. Please wait 15 minutes.');
    pwTries.add(ctx.user.id);
    if (!(await checkPassword(String(ctx.body.current ?? '').slice(0, 200), ctx.user.password_hash))) fail(400, 'Your current password is not right.');
    const next = checkNewPassword(ctx.body.next, ctx.user.username);
    if (next === ctx.body.current) fail(400, 'Please choose a different password from the old one.');
    db.run('UPDATE users SET password_hash = ?, must_change = 0 WHERE id = ?', await hashPassword(next), ctx.user.id);
    db.run('DELETE FROM sessions WHERE user_id = ?', ctx.user.id); // log out every other device
    ctx.setSession(startSession(db, ctx.user.id));
    pwTries.clear(ctx.user.id);
    auditFor(ctx)('password changed');
    return { ok: true };
  });
  on('POST', '/me/privacy', { setup: true }, (ctx) => {
    db.run('UPDATE users SET privacy_at = ? WHERE id = ?', Date.now(), ctx.user.id);
    return { ok: true };
  });
  // First step: a new key for the app. Nothing changes until a code from the app proves it was saved.
  on('POST', '/me/two-step/start', { setup: true }, async (ctx) => {
    const { user } = ctx;
    if (!usesTwoStep(user.role)) fail(403, 'Two-step login is for admins and supervisors.');
    if (user.must_change) fail(403, 'Please choose your own password first.');
    if (user.totp_secret) {
      if (pwTries.blocked(user.id)) fail(429, 'Too many tries. Please wait 15 minutes.');
      pwTries.add(user.id);
      if (!(await checkPassword(String(ctx.body.password ?? '').slice(0, 200), user.password_hash))) fail(400, 'Your password is not right.');
      pwTries.clear(user.id);
    }
    const secret = newSecret();
    db.run('UPDATE users SET totp_pending = ? WHERE id = ?', secret, user.id);
    return { secret, uri: otpauth(secret, user.username) };
  });
  on('POST', '/me/two-step/confirm', { setup: true }, (ctx) => {
    const { user } = ctx;
    if (!usesTwoStep(user.role) || !user.totp_pending) fail(400, 'Please start again.');
    if (codeTries.blocked(user.id)) fail(429, 'Too many wrong codes. Please wait 15 minutes.');
    codeTries.add(user.id);
    const step = matchStep(user.totp_pending, String(ctx.body.code ?? '').replace(/\D/g, ''));
    if (step === null) fail(400, 'That code is not right. Check that the time on your phone is correct, then try the newest code.');
    codeTries.clear(user.id);
    const codes = newBackupCodes();
    db.run('UPDATE users SET totp_secret = totp_pending, totp_pending = NULL, totp_last = ?, backup_codes = ? WHERE id = ?', step, codes.stored, user.id);
    db.run('DELETE FROM sessions WHERE user_id = ?', user.id);
    ctx.setSession(startSession(db, user.id));
    auditFor(ctx)('two-step login set up');
    return { backupCodes: codes.plain };
  });
  on('GET', '/me/export', {}, (ctx) => {
    const id = ctx.user.id, { tokenHash, ...me } = publicUser(ctx.user);
    return {
      exportedAt: new Date().toISOString(), profile: me,
      courses: db.all('SELECT c.title, e.created_at FROM enrolments e JOIN courses c ON c.id=e.course_id WHERE e.user_id=?', id),
      lessonsDone: db.all('SELECT i.title, c.done_at FROM completions c JOIN items i ON i.id=c.item_id WHERE c.user_id=?', id),
      quizzes: db.all('SELECT i.title, a.answers, a.score, a.total, a.done_at FROM attempts a JOIN items i ON i.id=a.item_id WHERE a.user_id=?', id),
      assignments: db.all('SELECT i.title, s.text, s.score, s.feedback, s.done_at, s.file_id AS photo FROM submissions s JOIN items i ON i.id=s.item_id WHERE s.user_id=?', id),
      attendance: db.all('SELECT c.title, a.date, a.status FROM attendance a JOIN courses c ON c.id=a.course_id WHERE a.user_id=?', id),
      certificates: db.all('SELECT code, course_title, issued_at, revoked_at FROM certificates WHERE user_id=?', id),
    };
  });

  // ---------- Home ----------
  on('GET', '/home', {}, (ctx) => {
    const id = ctx.user.id;
    // Counted in one go by learner. A per-course subquery here would scan everyone's work.
    const done = new Map(db.all('SELECT course_id, COUNT(*) n FROM item_done WHERE user_id = ? GROUP BY course_id', id).map((r) => [r.course_id, r.n]));
    const learning = db.all(`SELECT c.id, c.title, c.kind, c.pattern, c.status, i.name AS institution, u.name AS teacher,
        (SELECT COUNT(*) FROM items t WHERE t.course_id = c.id) AS total,
        (SELECT code FROM certificates x WHERE x.course_id = c.id AND x.user_id = e.user_id AND x.revoked_at IS NULL) AS certificate
      FROM enrolments e JOIN courses c ON c.id = e.course_id JOIN institutions i ON i.id = c.institution_id JOIN users u ON u.id = c.owner_id
      WHERE e.user_id = ? AND c.status != 'draft' ORDER BY e.created_at DESC`, id).map((c) => ({ ...c, done: done.get(c.id) ?? 0 }));
    const teaching = TEACHING.includes(ctx.user.role) ? db.all(`SELECT c.id, c.title, c.kind, c.pattern, c.status, c.join_code,
        (SELECT COUNT(*) FROM enrolments e WHERE e.course_id = c.id) AS learners,
        (SELECT COUNT(*) FROM items t WHERE t.course_id = c.id) AS total,
        (SELECT COUNT(*) FROM submissions s JOIN items t ON t.id = s.item_id WHERE t.course_id = c.id AND s.graded_at IS NULL) AS to_mark
      FROM courses c WHERE c.owner_id = ? ORDER BY c.status = 'archived', c.created_at DESC`, id) : [];
    return { learning, teaching };
  });
  on('POST', '/join', { roles: LEARNING }, (ctx) => {
    if (joinTries.blocked(ctx.user.id)) fail(429, 'Too many tries. Please check the code with your teacher and try again in 15 minutes.');
    joinTries.add(ctx.user.id);
    const c = db.get("SELECT * FROM courses WHERE join_code = ? AND status = 'published'", str(ctx.body.code, 'Class code', 20).toUpperCase().replace(/[^A-Z0-9]/g, ''));
    if (!c) fail(404, 'We could not find a class with that code. Please check it with your teacher.');
    if (c.owner_id === ctx.user.id) fail(400, 'You teach this course, so you cannot join it as a learner.');
    db.run('INSERT INTO enrolments VALUES(?,?,?) ON CONFLICT DO NOTHING', c.id, ctx.user.id, Date.now());
    return { id: c.id, title: c.title };
  });

  // ---------- Courses ----------
  const fileInfo = (id) => (id ? db.get('SELECT id, bytes FROM files WHERE id = ?', id) ?? null : null);

  on('GET', '/courses/:id', {}, (ctx) => {
    const { user } = ctx;
    const c = db.get(`SELECT c.*, i.name AS institution, u.name AS teacher FROM courses c JOIN institutions i ON i.id=c.institution_id
      JOIN users u ON u.id=c.owner_id WHERE c.id = ?`, ctx.params.id);
    const manage = c && canManageCourse(user, c);
    if (!c || (!manage && (c.status === 'draft' || !isEnrolled(db, user, c.id)))) fail(404, 'We could not find that course.');
    const items = db.all('SELECT * FROM items WHERE course_id = ? ORDER BY position', c.id);
    const base = {
      id: c.id, title: c.title, summary: c.summary, kind: c.kind, status: c.status, pattern: c.pattern, institution: c.institution,
      teacher: c.teacher, passMark: c.pass_mark, minAttendance: c.min_attendance, manage,
    };
    const common = (it) => ({ id: it.id, type: it.type, title: it.title, body: it.body, due: it.due_date, maxAttempts: it.max_attempts, version: it.version, file: fileInfo(it.file_id) });
    if (manage) {
      return { ...base, joinCode: c.join_code, items: items.map((it) => ({ ...common(it), questions: it.questions ? JSON.parse(it.questions) : undefined })) };
    }
    const done = new Set(db.all('SELECT item_id FROM item_done WHERE course_id = ? AND user_id = ?', c.id, user.id).map((r) => r.item_id));
    const attempts = db.all('SELECT a.* FROM attempts a JOIN items i ON i.id=a.item_id WHERE i.course_id=? AND a.user_id=? ORDER BY a.received_at, a.rowid', c.id, user.id);
    const subs = db.all('SELECT s.* FROM submissions s JOIN items i ON i.id=s.item_id WHERE i.course_id=? AND s.user_id=?', c.id, user.id);
    return {
      ...base,
      attendance: db.all('SELECT date, status FROM attendance WHERE course_id=? AND user_id=? ORDER BY date DESC', c.id, user.id),
      certificate: db.get('SELECT code FROM certificates WHERE course_id=? AND user_id=? AND revoked_at IS NULL', c.id, user.id)?.code ?? null,
      items: items.map((it) => {
        const out = { ...common(it), done: done.has(it.id) };
        if (it.type === 'quiz') {
          const qs = JSON.parse(it.questions), mine = attempts.filter((a) => a.item_id === it.id), last = mine.at(-1);
          // The answer key never leaves the server while the learner can still use it.
          const reveal = out.done || (it.max_attempts > 0 && mine.length >= it.max_attempts);
          out.questions = qs.map((q) => ({ text: q.text, options: q.options, ...(reveal ? { answer: q.answer } : {}) }));
          out.attempts = mine.map((a) => ({ score: a.score, total: a.total, at: a.done_at }));
          if (last) out.lastAnswers = JSON.parse(last.answers);
        }
        if (it.type === 'assignment') {
          const s = subs.find((x) => x.item_id === it.id);
          if (s) out.submission = { text: s.text, file: fileInfo(s.file_id), at: s.done_at, score: s.graded_at ? s.score : null, feedback: s.feedback, graded: !!s.graded_at };
        }
        return out;
      }),
    };
  });

  const courseFields = (b) => ({
    title: str(b.title, 'Course name', 120), summary: str(b.summary, 'About this course', 1000, { required: false }),
    pass: int(b.passMark ?? 60, 'Pass mark', 1, 100), att: int(b.minAttendance ?? 0, 'Attendance needed', 0, 100),
  });
  const freshCode = () => { let c; do c = code(6); while (db.get('SELECT 1 FROM courses WHERE join_code = ?', c)); return c; };
  on('POST', '/courses', { roles: TEACHING }, (ctx) => {
    if (!ctx.user.institution_id) fail(400, 'Your account is not linked to a school or training centre yet. Please ask your admin.');
    const f = courseFields(ctx.body), id = uuid();
    const n = db.get('SELECT COUNT(*) n FROM courses WHERE owner_id = ?', ctx.user.id).n;
    db.run('INSERT INTO courses VALUES(?,?,?,?,?,?,?,?,?,?,?,?)', id, f.title, f.summary, ctx.user.role === 'trainer' ? 'training' : 'school',
      ctx.user.institution_id, ctx.user.id, freshCode(), 'draft', f.pass, f.att, n % 5, Date.now());
    auditFor(ctx)('course created', f.title);
    return { id };
  });
  on('PATCH', '/courses/:id', { roles: STAFF }, (ctx) => {
    const c = managedCourse(db, ctx.user, ctx.params.id);
    if (ctx.body.status !== undefined) {
      const s = oneOf(ctx.body.status, 'status', ['published', 'archived']);
      if (s === 'published' && !db.get('SELECT 1 FROM items WHERE course_id = ?', c.id)) fail(400, 'Add at least one lesson before you open the course.');
      db.run('UPDATE courses SET status = ? WHERE id = ?', s, c.id);
      auditFor(ctx)(s === 'published' ? 'course opened' : 'course closed', c.title, c.institution_id);
    } else if (ctx.body.newCode) {
      db.run('UPDATE courses SET join_code = ? WHERE id = ?', freshCode(), c.id);
    } else {
      const f = courseFields(ctx.body);
      db.run('UPDATE courses SET title=?, summary=?, pass_mark=?, min_attendance=? WHERE id=?', f.title, f.summary, f.pass, f.att, c.id);
      auditFor(ctx)('course settings changed', `${f.title}: pass mark ${f.pass}, attendance ${f.att}`, c.institution_id);
    }
    return { ok: true };
  });

  function itemFields(b, type) {
    const f = {
      title: str(b.title, 'Title', 150), body: str(b.body, type === 'lesson' ? 'Lesson text' : 'Instructions', 40000, { required: type !== 'quiz' }),
      questions: null, max: 3, due: type === 'lesson' ? null : date(b.due, 'Due date', { required: false }),
    };
    if (type === 'quiz') {
      f.max = int(b.maxAttempts ?? 3, 'Number of tries', 0, 20);
      if (!Array.isArray(b.questions) || !b.questions.length) fail(400, 'Add at least one question.');
      if (b.questions.length > 60) fail(400, 'A quiz can have 60 questions at most.');
      f.questions = JSON.stringify(b.questions.map((q, i) => {
        const n = `Question ${i + 1}`;
        if (!Array.isArray(q?.options) || q.options.length < 2 || q.options.length > 6) fail(400, `${n} needs 2 to 6 answers.`);
        const options = q.options.map((o, j) => str(o, `${n}, answer ${j + 1}`, 300));
        if (!Number.isInteger(q.answer) || q.answer < 0 || q.answer >= options.length) fail(400, `${n}: mark which answer is correct.`);
        return { text: str(q.text, n, 1000), options, answer: q.answer };
      }));
    }
    return f;
  }
  const saveLessonImage = (ctx, c, old) => {
    if (ctx.body.photo) {
      const { buf, mime } = image(ctx.body.photo), id = uuid();
      db.run('INSERT INTO files VALUES(?,?,?,?,?,?,?)', id, c.id, ctx.user.id, 'lesson', mime, buf.length, buf);
      return id;
    }
    return ctx.body.keepPhoto ? old ?? null : null;
  };
  on('POST', '/courses/:id/items', { roles: STAFF }, (ctx) => {
    const c = managedCourse(db, ctx.user, ctx.params.id);
    const type = oneOf(ctx.body.type, 'type', ['lesson', 'quiz', 'assignment']);
    const f = itemFields(ctx.body, type), id = uuid();
    return db.tx(() => {
      const { n, p } = db.get('SELECT COUNT(*) n, COALESCE(MAX(position),0)+1 p FROM items WHERE course_id = ?', c.id);
      if (n >= 200) fail(400, 'A course can have 200 items at most.');
      db.run('INSERT INTO items VALUES(?,?,?,?,?,?,?,?,?,?,?)', id, c.id, p, type, f.title, f.body, f.questions, f.max, f.due, saveLessonImage(ctx, c), 1);
      return { id };
    });
  });
  const managedItem = (ctx) => {
    const it = db.get('SELECT * FROM items WHERE id = ?', ctx.params.id);
    if (!it) fail(404, 'We could not find that item.');
    return [it, managedCourse(db, ctx.user, it.course_id)];
  };
  on('PATCH', '/items/:id', { roles: STAFF }, (ctx) => {
    const [it, c] = managedItem(ctx), f = itemFields(ctx.body, it.type);
    return db.tx(() => {
      const changed = f.questions !== it.questions;
      if (changed && db.get('SELECT 1 FROM attempts WHERE item_id = ?', it.id)) fail(409, 'Learners have already taken this quiz, so its questions cannot change. Please add a new quiz instead.');
      const file = saveLessonImage(ctx, c, it.file_id);
      db.run('UPDATE items SET title=?, body=?, questions=?, max_attempts=?, due_date=?, file_id=?, version=version+? WHERE id=?',
        f.title, f.body, f.questions, f.max, f.due, file, changed ? 1 : 0, it.id);
      if (it.file_id && it.file_id !== file) db.run('DELETE FROM files WHERE id = ?', it.file_id);
      return { ok: true };
    });
  });
  on('DELETE', '/items/:id', { roles: STAFF }, (ctx) => {
    const [it, c] = managedItem(ctx);
    if (db.get('SELECT 1 FROM attempts WHERE item_id=? UNION SELECT 1 FROM submissions WHERE item_id=?', it.id, it.id)) fail(409, 'Learners have already done this work, so it cannot be deleted.');
    db.tx(() => {
      db.run('DELETE FROM items WHERE id = ?', it.id);
      if (it.file_id) db.run('DELETE FROM files WHERE id = ?', it.file_id);
    });
    auditFor(ctx)('item deleted', `${c.title}: ${it.title}`, c.institution_id);
    return { ok: true };
  });
  on('POST', '/courses/:id/order', { roles: STAFF }, (ctx) => {
    const c = managedCourse(db, ctx.user, ctx.params.id), ids = ctx.body.ids;
    const have = db.all('SELECT id FROM items WHERE course_id = ?', c.id).map((r) => r.id);
    if (!Array.isArray(ids) || ids.length !== have.length || new Set(ids).size !== ids.length || !ids.every((i) => have.includes(i))) fail(409, 'The course changed. Please reload and try again.');
    db.tx(() => ids.forEach((id, i) => db.run('UPDATE items SET position = ? WHERE id = ?', i + 1, id)));
    return { ok: true };
  });

  // ---------- Learners, marks and attendance ----------
  function book(c) {
    const items = db.all('SELECT id, type, title, due_date AS due FROM items WHERE course_id = ? ORDER BY position', c.id);
    const done = new Map(), quiz = new Map(), att = new Map();
    const push = (m, k, v) => (m.has(k) ? m.get(k).push(v) : m.set(k, [v]));
    for (const r of db.all('SELECT user_id, item_id FROM item_done WHERE course_id = ?', c.id)) push(done, r.user_id, r.item_id);
    for (const r of db.all(`SELECT a.user_id, a.item_id, MAX(a.score * 100.0 / a.total) pct FROM attempts a JOIN items i ON i.id=a.item_id
      WHERE i.course_id=? GROUP BY a.user_id, a.item_id`, c.id)) push(quiz, r.user_id, [r.item_id, Math.round(r.pct)]);
    const attendance = {};
    for (const r of db.all('SELECT date, user_id, status FROM attendance WHERE course_id = ? ORDER BY date', c.id)) {
      (attendance[r.date] ??= {})[r.user_id] = r.status;
      push(att, r.user_id, r.status);
    }
    const submissions = db.all(`SELECT s.item_id AS itemId, s.user_id AS userId, s.text, s.file_id AS file, s.done_at AS at, s.received_at AS received,
      s.score, s.feedback, s.graded_at AS gradedAt FROM submissions s JOIN items i ON i.id=s.item_id WHERE i.course_id=? ORDER BY s.received_at`, c.id);
    const certs = new Map(db.all('SELECT user_id, code FROM certificates WHERE course_id=? AND revoked_at IS NULL', c.id).map((r) => [r.user_id, r.code]));
    const learners = db.all('SELECT u.id, u.name, u.username, u.last_seen AS lastSeen FROM enrolments e JOIN users u ON u.id=e.user_id WHERE e.course_id=? ORDER BY u.name', c.id).map((u) => {
      const marks = Object.fromEntries(quiz.get(u.id) ?? []);
      for (const s of submissions) if (s.userId === u.id && s.gradedAt) marks[s.itemId] = s.score;
      const days = (att.get(u.id) ?? []).filter((s) => s !== 'excused');
      const attendancePct = days.length ? Math.round(days.filter((s) => s !== 'absent').length * 100 / days.length) : null;
      const d = done.get(u.id) ?? [], complete = items.length > 0 && d.length === items.length;
      const enough = !c.min_attendance || (attendancePct !== null && attendancePct >= c.min_attendance);
      return { ...u, done: d, marks, attendancePct, complete, eligible: complete && enough, certificate: certs.get(u.id) ?? null };
    });
    return { items, learners, submissions, attendance };
  }
  on('GET', '/courses/:id/book', { roles: STAFF }, (ctx) => book(managedCourse(db, ctx.user, ctx.params.id)));

  on('POST', '/courses/:id/learners', { roles: STAFF }, (ctx) => {
    const c = managedCourse(db, ctx.user, ctx.params.id), username = str(ctx.body.username, 'Username', 60).toLowerCase();
    const u = db.get('SELECT * FROM users WHERE username = ? AND active = 1', username);
    // A teacher can add people from the same school. Others join by themselves with the class code.
    if (!u || !LEARNING.includes(u.role) || u.id === c.owner_id || u.institution_id !== c.institution_id) fail(404, 'We could not find that username in your school. People from other places can join with the class code.');
    db.run('INSERT INTO enrolments VALUES(?,?,?) ON CONFLICT DO NOTHING', c.id, u.id, Date.now());
    return { name: u.name };
  });
  on('DELETE', '/courses/:id/learners/:uid', { roles: STAFF }, (ctx) => {
    const c = managedCourse(db, ctx.user, ctx.params.id);
    db.run('DELETE FROM enrolments WHERE course_id = ? AND user_id = ?', c.id, ctx.params.uid);
    auditFor(ctx)('learner removed', c.title, c.institution_id);
    return { ok: true };
  });

  // ---------- Certificates ----------
  on('POST', '/courses/:id/certificates', { roles: STAFF }, (ctx) => {
    const c = managedCourse(db, ctx.user, ctx.params.id), inst = db.get('SELECT * FROM institutions WHERE id = ?', c.institution_id);
    return db.tx(() => {
      const ready = book(c).learners.filter((l) => l.eligible && !l.certificate);
      for (const l of ready) {
        db.run('INSERT INTO certificates VALUES(?,?,?,?,?,?,?,?,?,NULL)', code(10), c.id, l.id, l.name, c.title, inst.name, inst.county, ctx.user.name, Date.now());
      }
      if (ready.length) auditFor(ctx)('certificates issued', `${c.title}: ${ready.length}`, c.institution_id);
      return { issued: ready.length };
    });
  });
  on('POST', '/certificates/:code/revoke', { roles: STAFF }, (ctx) => {
    const x = db.get('SELECT * FROM certificates WHERE code = ?', ctx.params.code);
    if (!x) fail(404, 'We could not find that certificate.');
    const c = managedCourse(db, ctx.user, x.course_id);
    db.run('UPDATE certificates SET revoked_at = ? WHERE code = ? AND revoked_at IS NULL', Date.now(), x.code);
    auditFor(ctx)('certificate cancelled', `${c.title}: ${x.code}`, c.institution_id);
    return { ok: true };
  });
  const certOut = (x) => ({ code: x.code, name: x.name, course: x.course_title, institution: x.institution, county: x.county, issuedBy: x.issued_by, issuedAt: x.issued_at });
  on('GET', '/certificates', {}, (ctx) => db.all('SELECT * FROM certificates WHERE user_id = ? AND revoked_at IS NULL ORDER BY issued_at DESC', ctx.user.id).map(certOut));
  on('GET', '/verify/:code', { open: true }, (ctx) => {
    if (verifyTries.blocked(ctx.ip)) fail(429, 'Too many checks from this connection. Please wait 15 minutes.');
    verifyTries.add(ctx.ip);
    const x = db.get('SELECT * FROM certificates WHERE code = ?', ctx.params.code.toUpperCase());
    if (!x) return { found: false };
    return x.revoked_at ? { found: true, valid: false } : { found: true, valid: true, ...certOut(x) };
  });

  // ---------- Files ----------
  on('GET', '/files/:id', {}, (ctx) => {
    const f = db.get('SELECT * FROM files WHERE id = ?', ctx.params.id);
    const c = f && db.get('SELECT * FROM courses WHERE id = ?', f.course_id);
    const ok = f && (f.owner_id === ctx.user.id || canManageCourse(ctx.user, c) || (f.kind === 'lesson' && c.status !== 'draft' && isEnrolled(db, ctx.user, c.id)));
    if (!ok) fail(404, 'We could not find that photo.');
    return ctx.raw(f.data, f.mime);
  });

  // ---------- Offline sync ----------
  on('POST', '/sync', {}, (ctx) => ({ results: applyOps(db, ctx.user, ctx.body, auditFor(ctx)) }));

  // ---------- Reports ----------
  const reportCache = new Map(); // key: the area covered, so people only share a report they may both see
  on('GET', '/reports', { roles: ['admin', 'supervisor'] }, (ctx) => {
    const [where, args] = reportScope(ctx.user), since = Date.now() - 30 * 86400e3, key = where + args;
    const kept = reportCache.get(key);
    if (kept && Date.now() - kept.at < 60e3) return kept.data;
    const began = Date.now();
    // Totals only: no learner names here. That is on purpose, see README "Privacy".
    const courses = db.all(`
      WITH tot AS (SELECT course_id, COUNT(*) n FROM items GROUP BY course_id),
      dn AS (SELECT d.course_id, d.user_id, COUNT(*) n FROM item_done d JOIN enrolments e ON e.course_id=d.course_id AND e.user_id=d.user_id GROUP BY d.course_id, d.user_id),
      pr AS (SELECT dn.course_id, SUM(dn.n) done, SUM(dn.n >= tot.n) finished FROM dn JOIN tot ON tot.course_id=dn.course_id GROUP BY dn.course_id),
      en AS (SELECT course_id, COUNT(*) n FROM enrolments GROUP BY course_id),
      att AS (SELECT course_id, SUM(status IN ('present','late')) y, SUM(status != 'excused') n FROM attendance GROUP BY course_id),
      ce AS (SELECT course_id, COUNT(*) n FROM certificates WHERE revoked_at IS NULL GROUP BY course_id)
      SELECT c.id, c.title, c.kind, c.status, c.institution_id AS institutionId, u.name AS teacher,
        COALESCE(en.n,0) AS learners, COALESCE(pr.finished,0) AS finished, COALESCE(pr.done,0) AS doneItems, COALESCE(en.n,0)*COALESCE(tot.n,0) AS allItems,
        COALESCE(att.y,0) AS attended, COALESCE(att.n,0) AS attendanceMarks, COALESCE(ce.n,0) AS certificates
      FROM courses c JOIN institutions i ON i.id=c.institution_id JOIN users u ON u.id=c.owner_id
      LEFT JOIN tot ON tot.course_id=c.id LEFT JOIN pr ON pr.course_id=c.id LEFT JOIN en ON en.course_id=c.id LEFT JOIN att ON att.course_id=c.id LEFT JOIN ce ON ce.course_id=c.id
      WHERE c.status != 'draft' AND ${where} ORDER BY c.title`, ...args);
    const institutions = db.all(`SELECT i.id, i.name, i.type, i.county,
        COALESCE(SUM(u.role='student' AND u.active),0) AS students, COALESCE(SUM(u.role IN ('teacher','trainer') AND u.active),0) AS staff,
        COALESCE(SUM(u.active AND u.last_seen > ?),0) AS active
      FROM institutions i LEFT JOIN users u ON u.institution_id=i.id WHERE ${where} GROUP BY i.id ORDER BY i.county, i.name`, since, ...args);
    const data = { scope: ctx.user.institution ?? (ctx.user.role === 'supervisor' && ctx.user.county ? `${ctx.user.county} County` : 'All counties'), institutions, courses };
    // Big national reports are kept for a minute, so many viewers do not slow the server for learners.
    if (Date.now() - began > 200) reportCache.set(key, { at: Date.now(), data });
    return data;
  });
  on('GET', '/audit', { roles: ['admin'] }, (ctx) => {
    const own = ctx.user.institution_id;
    return db.all(`SELECT at, actor, action, detail FROM audit ${own ? 'WHERE institution_id = ?' : ''} ORDER BY id DESC LIMIT 200`, ...(own ? [own] : []));
  });

  // ---------- People and places ----------
  on('GET', '/institutions', { roles: ['admin'] }, (ctx) => {
    const [where, args] = reportScope(ctx.user);
    return db.all(`SELECT i.* FROM institutions i WHERE ${where} ORDER BY i.name`, ...args);
  });
  const instFields = (b) => [str(b.name, 'Name', 150), oneOf(b.type, 'type', ['school', 'training centre', 'government office']), oneOf(b.county, 'county', COUNTIES)];
  const nationalOnly = (ctx) => isNational(ctx.user) || fail(403, 'Only a platform admin can do this.');
  on('POST', '/institutions', { roles: ['admin'] }, (ctx) => {
    nationalOnly(ctx);
    const f = instFields(ctx.body), id = uuid();
    db.run('INSERT INTO institutions VALUES(?,?,?,?,?)', id, ...f, Date.now());
    auditFor(ctx)('place added', f[0]);
    return { id };
  });
  on('PATCH', '/institutions/:id', { roles: ['admin'] }, (ctx) => {
    nationalOnly(ctx);
    const f = instFields(ctx.body);
    db.run('UPDATE institutions SET name=?, type=?, county=? WHERE id=?', ...f, ctx.params.id);
    auditFor(ctx)('place changed', f[0]);
    return { ok: true };
  });

  on('GET', '/users', { roles: ['admin'] }, (ctx) => {
    const own = ctx.user.institution_id, q = String(ctx.query.get('q') ?? '').slice(0, 60).toLowerCase().replace(/[\\%_]/g, '\\$&');
    const where = `WHERE (lower(u.name) LIKE ? ESCAPE '\\' OR u.username LIKE ? ESCAPE '\\') ${own ? 'AND u.institution_id = ?' : ''}`;
    const args = [`%${q}%`, `%${q}%`, ...(own ? [own] : [])];
    return {
      total: db.get(`SELECT COUNT(*) n FROM users u ${where}`, ...args).n,
      users: db.all(`SELECT u.id, u.name, u.username, u.role, u.phone, u.active, u.county, u.institution_id AS institutionId, i.name AS institution, u.last_seen AS lastSeen, u.must_change AS mustChange, u.totp_secret IS NOT NULL AS twoStep
        FROM users u LEFT JOIN institutions i ON i.id=u.institution_id ${where} ORDER BY u.active DESC, u.name LIMIT 100`, ...args),
    };
  });

  function userFields(ctx, b) {
    const role = oneOf(b.role, 'role', creatableRoles(ctx.user));
    const institutionId = ctx.user.institution_id ?? (b.institutionId || null);
    if (institutionId && !db.get('SELECT 1 FROM institutions WHERE id = ?', institutionId)) fail(400, 'Please choose: school or place.');
    if (LEARNING.includes(role) && !institutionId) fail(400, 'Please choose the school or place for this person.');
    return {
      role, institutionId, name: str(b.name, 'Full name', 100),
      county: role === 'supervisor' && !institutionId && b.county ? oneOf(b.county, 'county', COUNTIES) : null,
      phone: str(b.phone, 'Phone', 30, { required: false }).replace(/[^\d+ ]/g, '') || null,
    };
  }
  function pickUsername(wanted, name) {
    if (wanted) {
      const u = str(wanted, 'Username', 30).toLowerCase();
      if (!/^[a-z0-9][a-z0-9._-]{2,29}$/.test(u)) fail(400, 'A username needs 3 to 30 letters or numbers, with no spaces.');
      if (db.get('SELECT 1 FROM users WHERE username = ?', u)) fail(409, `The username "${u}" is already taken.`);
      return u;
    }
    const parts = name.normalize('NFD').toLowerCase().replace(/[^a-z\s]/g, '').split(/\s+/).filter(Boolean);
    const stem = ((parts[0] ?? 'user') + (parts.length > 1 ? '.' + parts.at(-1) : '')).slice(0, 24).padEnd(3, 'x');
    for (let n = 1; ; n++) {
      const u = n === 1 ? stem : stem + n;
      if (!db.get('SELECT 1 FROM users WHERE username = ?', u)) return u;
    }
  }
  const insertUser = (f, username, hash) => db.run(
    'INSERT INTO users(id,username,name,role,institution_id,county,phone,password_hash,created_at) VALUES(?,?,?,?,?,?,?,?,?)',
    uuid(), username, f.name, f.role, f.institutionId, f.county, f.phone, hash, Date.now());

  on('POST', '/users', { roles: ['admin'] }, async (ctx) => {
    const f = userFields(ctx, ctx.body), password = tempPassword(), hash = await hashPassword(password);
    const username = pickUsername(ctx.body.username, f.name);
    insertUser(f, username, hash);
    auditFor(ctx)('person added', `${username} (${f.role})`, f.institutionId);
    return { name: f.name, username, password };
  });
  on('POST', '/users/import', { roles: ['admin'] }, async (ctx) => {
    const names = ctx.body.names;
    if (!Array.isArray(names) || !names.length || names.length > 100) fail(400, 'Please add between 1 and 100 names at a time.');
    const rows = names.map((name) => userFields(ctx, { ...ctx.body, name, phone: '' }));
    const made = await Promise.all(rows.map(async (f) => { const password = tempPassword(); return { f, password, hash: await hashPassword(password) }; }));
    return db.tx(() => {
      const people = made.map(({ f, password, hash }) => { const username = pickUsername('', f.name); insertUser(f, username, hash); return { name: f.name, username, password }; });
      auditFor(ctx)('people added', `${people.length} (${rows[0].role})`, rows[0].institutionId);
      return { people };
    });
  });
  on('PATCH', '/users/:id', { roles: ['admin'] }, (ctx) => {
    const t = managedUser(db, ctx.user, ctx.params.id);
    if (ctx.body.active !== undefined) {
      db.run('UPDATE users SET active = ? WHERE id = ?', ctx.body.active ? 1 : 0, t.id);
      if (!ctx.body.active) db.run('DELETE FROM sessions WHERE user_id = ?', t.id);
      auditFor(ctx)(ctx.body.active ? 'account turned on' : 'account turned off', t.username, t.institution_id);
      return { ok: true };
    }
    const f = userFields(ctx, ctx.body);
    db.run('UPDATE users SET name=?, role=?, institution_id=?, county=?, phone=? WHERE id=?', f.name, f.role, f.institutionId, f.county, f.phone, t.id);
    if (!usesTwoStep(f.role)) clearTwoStep(db, t.id);
    auditFor(ctx)('person changed', `${t.username} (${f.role})`, f.institutionId);
    return { ok: true };
  });
  on('POST', '/users/:id/reset', { roles: ['admin'] }, async (ctx) => {
    const t = managedUser(db, ctx.user, ctx.params.id), password = tempPassword();
    db.run('UPDATE users SET password_hash = ?, must_change = 1 WHERE id = ?', await hashPassword(password), t.id);
    db.run('DELETE FROM sessions WHERE user_id = ?', t.id);
    loginName.clear(t.username);
    auditFor(ctx)('password reset', t.username, t.institution_id);
    return { name: t.name, username: t.username, password };
  });
  // For someone who lost both the phone and the backup codes. They set it up again at the next login.
  on('POST', '/users/:id/two-step-reset', { roles: ['admin'] }, (ctx) => {
    const t = managedUser(db, ctx.user, ctx.params.id);
    clearTwoStep(db, t.id);
    codeTries.clear(t.id);
    db.run('DELETE FROM sessions WHERE user_id = ?', t.id);
    auditFor(ctx)('two-step login reset', t.username, t.institution_id);
    return { ok: true };
  });
  // Removes everything personal but keeps scores and attendance, so past totals stay correct.
  on('POST', '/users/:id/erase', { roles: ['admin'] }, async (ctx) => {
    const t = managedUser(db, ctx.user, ctx.params.id), hash = await hashPassword(tempPassword() + tempPassword());
    if (db.get("SELECT 1 FROM courses WHERE owner_id = ? AND status != 'archived'", t.id)) fail(409, 'This person still has open courses. Close them first.');
    db.tx(() => {
      db.run("DELETE FROM files WHERE owner_id = ? AND kind = 'work'", t.id);
      db.run("UPDATE submissions SET text = '', feedback = NULL WHERE user_id = ?", t.id);
      db.run("UPDATE certificates SET name = 'Removed', revoked_at = COALESCE(revoked_at, ?) WHERE user_id = ?", Date.now(), t.id);
      db.run("UPDATE certificates SET issued_by = 'Removed' WHERE course_id IN (SELECT id FROM courses WHERE owner_id = ?)", t.id);
      db.run('DELETE FROM sessions WHERE user_id = ?', t.id);
      clearTwoStep(db, t.id);
      db.run("UPDATE audit SET actor = 'removed', ip = NULL WHERE actor_id = ?", t.id);
      db.run("UPDATE audit SET detail = replace(detail, ?, 'removed') WHERE detail = ? OR detail LIKE ? || ' (%'", t.username, t.username, t.username);
      db.run("UPDATE users SET name='Removed person', username=?, phone=NULL, active=0, last_seen=NULL, password_hash=? WHERE id=?", 'removed-' + t.id.slice(0, 8), hash, t.id);
      auditFor(ctx)('personal data erased', 'removed-' + t.id.slice(0, 8), t.institution_id);
    });
    return { ok: true };
  });

  /** Finds and runs the handler. ctx: { method, path, user, body, query, ip, setSession, raw } */
  return async function handle(ctx, readBody) {
    const r = routes.find((x) => x.method === ctx.method && x.re.test(ctx.path));
    if (!r) fail(404, 'Not found.');
    const { user } = ctx, { opts } = r;
    if (!opts.open) {
      if (!user) fail(401, 'Please log in.');
      if (!opts.setup && (user.must_change || !user.privacy_at || needsTwoStep(user))) fail(403, 'Please finish setting up your account first.');
      if (opts.roles && !opts.roles.includes(user.role)) fail(403, 'Your account cannot do this.');
    }
    ctx.params = Object.fromEntries(r.re.exec(ctx.path).slice(1).map((v, i) => [r.keys[i], v]));
    ctx.body = ctx.method === 'GET' ? {} : await readBody();
    return r.handler(ctx);
  };
}
export { HttpError };
