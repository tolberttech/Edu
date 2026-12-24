import { fail } from './util.js';

/** Who may see what. Every permission rule in the app lives in this file. */

// An admin with an institution runs only that institution; without one, the whole platform.
export const isNational = (u) => u.role === 'admin' && !u.institution_id;

export function canManageCourse(u, c) {
  if (c.owner_id === u.id) return u.role === 'teacher' || u.role === 'trainer';
  return u.role === 'admin' && (!u.institution_id || u.institution_id === c.institution_id);
}
export const isEnrolled = (db, u, courseId) =>
  !!db.get('SELECT 1 FROM enrolments WHERE course_id = ? AND user_id = ?', courseId, u.id);

// "Not found" rather than "not allowed", so ids cannot be probed.
export function managedCourse(db, u, id) {
  const c = db.get('SELECT * FROM courses WHERE id = ?', id);
  if (!c || !canManageCourse(u, c)) fail(404, 'We could not find that course.');
  return c;
}
export function managedUser(db, u, id) {
  const t = db.get('SELECT * FROM users WHERE id = ?', id);
  const ok = t && u.role === 'admin' && t.id !== u.id &&
    (!u.institution_id || (t.institution_id === u.institution_id && ['student', 'teacher', 'trainer'].includes(t.role)));
  if (!ok) fail(404, 'We could not find that person.');
  return t;
}
export const creatableRoles = (u) =>
  isNational(u) ? ['student', 'teacher', 'trainer', 'supervisor', 'admin'] : ['student', 'teacher', 'trainer'];

/** SQL filter on institutions (alias i) for reports. */
export function reportScope(u) {
  if (u.institution_id) return ['i.id = ?', [u.institution_id]];
  if (u.role === 'supervisor' && u.county) return ['i.county = ?', [u.county]];
  return ['1 = 1', []];
}
