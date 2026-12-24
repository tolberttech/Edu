import { canManageCourse, managedCourse } from './access.js';
import { HttpError, fail, uuid, str, int, oneOf, date, image } from './util.js';

/**
 * Work done offline arrives here as a list of operations. Each has an id made on the device,
 * and each id is applied at most once, so a device can safely resend after a dropped connection.
 */

function learnerItem(db, user, itemId, type) {
  const it = db.get(`SELECT i.*, c.status, c.pass_mark FROM items i JOIN courses c ON c.id = i.course_id
    JOIN enrolments e ON e.course_id = c.id AND e.user_id = ? WHERE i.id = ? AND i.type = ?`, user.id, String(itemId), type);
  if (!it) fail(404, 'This work is no longer in your course.');
  if (it.status !== 'published') fail(409, 'This course is closed, so the work was not accepted.');
  return it;
}

const handlers = {
  'lesson.done'(db, user, p, at, now) {
    const it = learnerItem(db, user, p.itemId, 'lesson');
    db.run('INSERT INTO completions VALUES(?,?,?,?) ON CONFLICT DO NOTHING', it.id, user.id, at, now);
    return {};
  },

  'quiz.submit'(db, user, p, at, now) {
    const it = learnerItem(db, user, p.itemId, 'quiz');
    if (p.version !== it.version) fail(409, 'Your teacher changed this quiz after you opened it. Please take it again.');
    const used = db.get('SELECT COUNT(*) n FROM attempts WHERE item_id = ? AND user_id = ?', it.id, user.id).n;
    if (it.max_attempts && used >= it.max_attempts) fail(409, 'You have used all your tries for this quiz.');
    const qs = JSON.parse(it.questions);
    if (!Array.isArray(p.answers) || p.answers.length !== qs.length) fail(400, 'Some answers are missing.');
    const answers = p.answers.map((a, i) => (Number.isInteger(a) && a >= 0 && a < qs[i].options.length ? a : null));
    const score = answers.filter((a, i) => a === qs[i].answer).length;
    db.run('INSERT INTO attempts VALUES(?,?,?,?,?,?,?,?)', uuid(), it.id, user.id, JSON.stringify(answers), score, qs.length, at, now);
    return { score, total: qs.length, passed: score * 100 >= it.pass_mark * qs.length };
  },

  'assignment.submit'(db, user, p, at, now) {
    const it = learnerItem(db, user, p.itemId, 'assignment');
    const old = db.get('SELECT * FROM submissions WHERE item_id = ? AND user_id = ?', it.id, user.id);
    if (old?.graded_at) fail(409, 'This assignment is already marked, so it cannot be changed.');
    if (old && old.done_at > at) return {}; // an older copy from another device
    let fileId = p.keepPhoto ? old?.file_id ?? null : null;
    if (p.photo) {
      const { buf, mime } = image(p.photo);
      fileId = uuid();
      db.run('INSERT INTO files VALUES(?,?,?,?,?,?,?)', fileId, it.course_id, user.id, 'work', mime, buf.length, buf);
    }
    const text = str(p.text, 'Your answer', 20000, { required: !fileId });
    db.run(`INSERT INTO submissions(item_id,user_id,text,file_id,done_at,received_at) VALUES(?,?,?,?,?,?)
      ON CONFLICT(item_id,user_id) DO UPDATE SET text=excluded.text, file_id=excluded.file_id, done_at=excluded.done_at, received_at=excluded.received_at`,
      it.id, user.id, text, fileId, at, now);
    if (old?.file_id && old.file_id !== fileId) db.run('DELETE FROM files WHERE id = ?', old.file_id);
    return {};
  },

  'assignment.grade'(db, user, p, at, now, audit) {
    const it = db.get("SELECT i.*, c.owner_id, c.institution_id, c.title AS course FROM items i JOIN courses c ON c.id = i.course_id WHERE i.id = ? AND i.type = 'assignment'", String(p.itemId));
    if (!it || !canManageCourse(user, it)) fail(404, 'We could not find that assignment.');
    const sub = db.get('SELECT * FROM submissions WHERE item_id = ? AND user_id = ?', it.id, String(p.userId));
    if (!sub) fail(404, 'This learner has not handed in work.');
    if (sub.done_at !== p.workVersion) fail(409, 'The learner sent new work after you opened this. Please mark it again.');
    if (sub.graded_at && sub.graded_at > at) return {};
    const score = int(p.score, 'Mark', 0, 100);
    db.run('UPDATE submissions SET score=?, feedback=?, graded_by=?, graded_at=? WHERE item_id=? AND user_id=?',
      score, str(p.feedback, 'Feedback', 2000, { required: false }), user.id, at, it.id, sub.user_id);
    audit('mark given', `${it.course}: ${it.title}, ${score}/100`, it.institution_id);
    return {};
  },

  'attendance.mark'(db, user, p, at, now, audit) {
    const c = managedCourse(db, user, String(p.courseId));
    const day = date(p.date, 'Date');
    if (day > new Date(now).toISOString().slice(0, 10)) fail(400, 'You cannot take attendance for a day that has not come yet.');
    if (!p.marks || typeof p.marks !== 'object') fail(400, 'No attendance was sent.');
    const enrolled = new Set(db.all('SELECT user_id FROM enrolments WHERE course_id = ?', c.id).map((r) => r.user_id));
    for (const [uid, status] of Object.entries(p.marks)) {
      if (!enrolled.has(uid)) continue; // left the course while the teacher was offline
      oneOf(status, 'attendance', ['present', 'late', 'absent', 'excused']);
      db.run(`INSERT INTO attendance VALUES(?,?,?,?,?,?) ON CONFLICT(course_id,date,user_id)
        DO UPDATE SET status=excluded.status, marked_by=excluded.marked_by, marked_at=excluded.marked_at
        WHERE excluded.marked_at >= attendance.marked_at`, c.id, day, uid, status, user.id, at);
    }
    audit('attendance saved', `${c.title}, ${day}`, c.institution_id);
    return {};
  },
};

export function applyOps(db, user, body, audit) {
  if (!Array.isArray(body.ops) || body.ops.length > 50) fail(400, 'Too much at once.');
  const now = Date.now();
  // Cheap phones often have the wrong time. Shift device times by the gap we can see right now.
  const skew = Number.isFinite(body.now) ? now - body.now : 0;
  return body.ops.map((op) => {
    const id = typeof op?.id === 'string' && /^[\w-]{16,64}$/.test(op.id) ? op.id : null;
    try {
      if (!id || !Object.hasOwn(handlers, op.type)) fail(400, 'This item is not valid.');
      return db.tx(() => {
        const seen = db.get('SELECT * FROM sync_ops WHERE id = ?', id);
        if (seen) return seen.user_id === user.id ? { id, ok: true, ...JSON.parse(seen.result) } : fail(409, 'This item is not valid.');
        const at = Math.min(now, Number.isFinite(op.at) ? Math.max(0, Math.round(op.at + skew)) : now);
        const result = handlers[op.type](db, user, op.data ?? {}, at, now, audit);
        db.run('INSERT INTO sync_ops VALUES(?,?,?,?,?)', id, user.id, op.type, JSON.stringify(result), now);
        return { id, ok: true, ...result };
      });
    } catch (e) {
      if (e instanceof HttpError) return { id: op?.id, ok: false, error: e.message };
      console.error('sync', op?.type, e);
      return { id: op?.id, ok: false, retry: true, error: 'The server had a problem. We will try again.' };
    }
  });
}
