import { h, icon, loom, band, btn, back, tag, field, form, toast, act, empty, plural, pct, prose, photo, photoInput, fmtDate, kb, today } from './ui.js';
import { state, get, getLive, send, submit, waiting, draft, savedAt } from './store.js';

export const TYPE = { lesson: 'Lesson', quiz: 'Quiz', assignment: 'Assignment' };
/** "Quiz: Fractions", without repeating the type if the teacher already wrote it. */
const named = (it) => (it.title.startsWith(TYPE[it.type]) ? it.title : `${TYPE[it.type]}: ${it.title}`);
const pendingFor = (type, itemId) => waiting().filter((o) => o.type === type && o.data.itemId === itemId);

/** Adds work that is still on this device to the copy we have from the server. */
function withPending(c) {
  const items = c.items.map((it) => {
    if (it.type === 'lesson' && !it.done && pendingFor('lesson.done', it.id).length) return { ...it, done: true, pending: true };
    if (it.type === 'quiz') { const n = pendingFor('quiz.submit', it.id).length; if (n) return { ...it, pending: true, pendingTries: n }; }
    if (it.type === 'assignment') {
      const o = pendingFor('assignment.submit', it.id).at(-1);
      if (o) return { ...it, pending: true, submission: { text: o.data.text, localPhoto: o.data.photo, file: o.data.keepPhoto ? it.submission?.file : null, at: o.at, graded: false, score: null } };
    }
    return it;
  });
  return { ...c, items };
}
const loadCourse = async (id) => withPending(await get(`/courses/${id}`));
const doneCount = (c) => c.items.filter((i) => i.done).length;

export function courseCard(c, href, extra) {
  return h('a', { cls: 'course', href }, loom(c.done, c.total, c.pattern), h('div', { cls: 'in' },
    h('h3', null, c.title), h('p', { cls: 'soft small' }, c.kind === 'training' ? `Training, ${c.institution}` : `Teacher: ${c.teacher}`),
    h('p', { cls: 'small' }, extra ?? `${c.done} of ${c.total} finished`)));
}

function joinForm(go) {
  return form({ submitLabel: 'Join class', busy: 'Joining…', cls: 'line', onsubmit: async (d) => { const c = await send('POST', '/join', d); toast(`You joined ${c.title}.`); go(`#/course/${c.id}`); } },
    field('Class code', h('input', { name: 'code', cls: 'code', maxlength: 12, autocapitalize: 'characters', autocomplete: 'off', spellcheck: 'false' }), 'Your teacher or trainer will give you this code.'));
}

/** Learning part of the home page. Also saves every open course for offline use, quietly. */
export async function learningHome(home, go) {
  const list = home.learning.map((c) => {
    const extra = waiting().filter((o) => o.type === 'lesson.done' && o.courseId === c.id).length;
    return { ...c, done: Math.min(c.total, c.done + extra) };
  });
  const open = list.filter((c) => c.status === 'published');
  if (state.online && !navigator.connection?.saveData) (async () => { for (const c of open.slice(0, 12)) if (!(await savedAt(`/courses/${c.id}`))) await get(`/courses/${c.id}`).catch(() => {}); })();

  const current = open.filter((c) => c.done < c.total).sort((a, b) => b.done / b.total - a.done / a.total)[0];
  let next = null;
  if (current) {
    const c = await loadCourse(current.id).catch(() => null), it = c?.items.find((i) => !i.done && !i.pending && !i.submission);
    if (it) {
      next = h('section', { cls: 'next' }, loom(doneCount(c), c.items.length, c.pattern), h('div', { cls: 'in' },
        h('div', { cls: 'stack tight' }, h('p', { cls: 'soft' }, `Next in ${c.title}`), h('h2', null, it.title)),
        h('a', { cls: 'btn', href: `#/course/${c.id}/item/${it.id}` }, `${doneCount(c) ? 'Continue' : 'Start'}: ${TYPE[it.type].toLowerCase()}`, icon('go'))));
    }
  }
  const finished = list.filter((c) => !open.includes(c) || (c.total && c.done >= c.total)), active = open.filter((c) => !finished.includes(c));
  return [
    next,
    active.length ? h('section', { cls: 'stack' }, h('h2', null, 'My courses'), h('div', { cls: 'grid' }, active.map((c) => courseCard(c, `#/course/${c.id}`)))) : null,
    finished.length ? h('section', { cls: 'stack' }, h('h2', null, 'Finished or closed'), h('div', { cls: 'grid' }, finished.map((c) => courseCard(c, `#/course/${c.id}`, c.certificate ? 'Certificate ready' : c.status === 'archived' ? 'Course closed' : 'All work finished')))) : null,
    h('section', { cls: 'card stack' }, h('h2', null, list.length ? 'Join another class' : 'Join your first class'), joinForm(go)),
  ];
}

function itemState(it) {
  if (it.pending) return ['wait', 'clock', 'Saved here, not sent yet'];
  if (it.done) return ['done', 'check', it.type === 'assignment' ? `Passed: ${it.submission.score}/100` : 'Finished'];
  if (it.type === 'quiz' && it.attempts.length) { const a = it.attempts.at(-1); return ['', 'quiz', `Last score ${a.score} of ${a.total}. ${triesLeft(it) ? 'Try again' : 'No tries left'}`]; }
  if (it.submission) return it.submission.graded ? ['', 'assignment', `Mark: ${it.submission.score}/100`] : ['wait', 'clock', 'Waiting to be marked'];
  return ['', it.type, it.due ? `Hand in by ${fmtDate(it.due)}` : null];
}
const triesLeft = (it) => (it.maxAttempts ? Math.max(0, it.maxAttempts - it.attempts.length - (it.pendingTries ?? 0)) : Infinity);

export async function course({ id }) {
  const c = await loadCourse(id), done = doneCount(c), n = c.items.length;
  const days = c.attendance ?? [], counted = days.filter((d) => d.status !== 'excused'), came = counted.filter((d) => d.status !== 'absent').length;
  const files = c.items.filter((i) => i.file).map((i) => i.file);
  const have = files.length && window.caches ? (await Promise.all(files.map((f) => caches.match(`/api/files/${f.id}`)))).every(Boolean) : true;
  return ['' + c.title, h('div', { cls: 'stack wide' },
    h('header', { cls: 'stack' }, back('#/', 'Home'), h('div', { cls: 'stack tight' }, h('h1', { tabindex: '-1' }, c.title), h('p', { cls: 'soft' }, `${c.kind === 'training' ? 'Trainer' : 'Teacher'}: ${c.teacher}. ${c.institution}`)),
      c.summary && h('p', { cls: 'read' }, c.summary),
      h('div', { cls: 'stack tight' }, loom(done, n, c.pattern), h('p', { cls: 'num' }, `${done} of ${n} finished`)),
      c.status === 'archived' && h('p', { cls: 'note warn' }, 'This course is closed. You can still read it, but new work is not accepted.'),
      c.certificate && h('p', { cls: 'note good row between' }, h('strong', null, 'You earned a certificate.'), h('a', { cls: 'btn', href: `#/certificate/${c.certificate}` }, 'See certificate')),
      !have && h('div', { cls: 'note row between' }, h('span', { cls: 'grow' }, 'The words are saved on this device. Pictures are not saved yet.'),
        btn(`Save pictures (${kb(files.reduce((s, f) => s + f.bytes, 0))})`, act(async () => {
          for (const f of files) if (!(await fetch(`/api/files/${f.id}`).catch(() => null))?.ok) throw new Error('Not all pictures were saved. Please check your internet and try again.');
          toast('Pictures saved. This course works offline.');
          dispatchEvent(new Event('rerender'));
        }), 'line'))),
    h('ol', { cls: 'list' }, c.items.map((it) => {
      const [cls, ic, text] = itemState(it);
      return h('li', null, h('a', { cls: 'line', href: `#/course/${c.id}/item/${it.id}` }, h('span', { cls: `dot ${cls}` }, icon(ic)),
        h('span', { cls: 'grow' }, h('strong', null, it.title), h('br'), h('span', { cls: 'soft small' }, [it.title.startsWith(TYPE[it.type]) ? null : TYPE[it.type], text].filter(Boolean).join('. '))), icon('go')));
    })),
    h('section', { cls: 'card stack tight' }, h('h2', null, 'To earn the certificate'), h('ul', { cls: 'text' },
      h('li', null, 'Finish every lesson.'), h('li', null, `Get ${c.passMark}% or more in every quiz and assignment.`),
      c.minAttendance ? h('li', null, `Come to ${c.minAttendance}% or more of the classes.`) : null)),
    days.length ? h('section', { cls: 'stack' }, h('h2', null, `Attendance: ${pct(came, counted.length)}%`), h('p', { cls: 'soft' }, `You came to ${came} of ${plural(counted.length, 'class', 'classes')}.`),
      h('details', null, h('summary', null, 'See each day'), h('ul', { cls: 'list' }, days.map((d) => h('li', { cls: 'line' }, h('span', { cls: 'grow' }, fmtDate(d.date)), tag(...STATUS_TAG[d.status])))))) : null)];
}
export const STATUS_TAG = { present: ['Here', 'good'], late: ['Late', 'warn'], absent: ['Absent', 'bad'], excused: ['Excused', ''] };

const SAVED = 'Saved on this device. We will send it when you have internet.';

export async function item({ id, item: itemId }, { go, clean }) {
  const c = await loadCourse(id), i = c.items.findIndex((x) => x.id === itemId), it = c.items[i];
  if (!it) throw new Error('This lesson is no longer in the course.');
  const next = c.items[i + 1], here = `#/course/${id}`, nextHref = next ? `${here}/item/${next.id}` : here;
  const nextBtn = (cls) => h('a', { cls: `btn ${cls}`, href: nextHref }, next ? `Next: ${next.title}` : 'Back to course');
  const closed = c.status !== 'published' || c.manage;
  const ctx = { c, it, closed, nextBtn, go, nextHref, clean };
  return [it.title, h('article', { cls: 'stack wide read' },
    h('header', { cls: 'stack tight' }, back(here, c.title), h('p', { cls: 'soft small' }, `${TYPE[it.type]}, step ${i + 1} of ${c.items.length}`), h('h1', { tabindex: '-1' }, it.title)),
    it.file && photo(it.file.id, `Picture for ${it.title}`), it.body && prose(it.body),
    await { lesson, quiz, assignment }[it.type](ctx))];
}

function lesson({ c, it, closed, nextBtn, go, nextHref }) {
  if (it.done || closed) return h('div', { cls: 'row' }, it.done && tag(it.pending ? 'Finished, not sent yet' : 'Finished', it.pending ? 'warn' : 'good'), nextBtn(''));
  return h('div', { cls: 'row' }, btn([icon('check'), 'I finished this lesson'], act(async () => {
    const r = submit('lesson.done', { itemId: it.id }, { courseId: c.id, label: named(it) });
    go(nextHref); // no need to wait for the network
    if ((await r)?.ok === false) toast('That lesson could not be saved. See the "Me" page.');
  })));
}

function questions(qs, { chosen = [], locked, onpick }) {
  return qs.map((q, qi) => h('fieldset', null, h('legend', null, `${qi + 1}. ${q.text}`), q.options.map((o, oi) => {
    const mine = chosen[qi] === oi, right = locked && q.answer === oi, wrong = locked && mine && q.answer !== undefined && q.answer !== oi;
    const l = h('label', { cls: `pick ${mine ? 'chosen' : ''} ${right ? 'right' : ''} ${wrong ? 'wrong' : ''}` },
      h('input', { type: 'radio', name: `q${qi}`, value: String(oi), checked: mine, disabled: locked, onchange: () => { for (const x of l.parentElement.querySelectorAll('.pick')) x.classList.toggle('chosen', x === l); onpick(qi, oi); } }),
      h('span', { cls: 'grow' }, o), right && tag('Correct answer', 'good'), wrong && tag('Your answer', 'bad'));
    return l;
  })));
}

async function quiz({ c, it, closed, nextBtn, clean }) {
  const last = it.attempts?.at(-1), left = triesLeft(it);
  const result = last && h('div', { cls: `note ${it.done ? 'good' : 'warn'} stack tight` },
    h('h2', { cls: 'num' }, `You got ${last.score} of ${last.total}`),
    h('p', null, it.done ? 'You passed this quiz.' : `You need ${Math.ceil(c.passMark * last.total / 100)} to pass. ${left === Infinity ? 'You can try again.' : left ? `You have ${plural(left, 'try', 'tries')} left.` : 'You have no tries left. Please talk to your teacher.'}`));
  if (it.pending) return h('div', { cls: 'stack' }, h('div', { cls: 'note warn stack tight' }, h('h2', null, 'Your answers are saved'), h('p', null, 'They are on this device. You will see your score when you have internet.')), nextBtn(''));
  if (it.done || closed || !left) return h('div', { cls: 'stack' }, result, questions(it.questions, { chosen: it.lastAnswers, locked: true }), h('div', { cls: 'row' }, nextBtn('')));

  const saved = await draft.get(it.id), answers = saved?.version === it.version ? saved.answers : it.questions.map(() => null);
  return h('div', { cls: 'stack' }, result, form({ submitLabel: 'Send my answers', busy: 'Sending…', onsubmit: async () => {
    const miss = answers.findIndex((a) => a === null);
    if (miss >= 0) throw new Error(`Please answer question ${miss + 1}.`);
    const r = await submit('quiz.submit', { itemId: it.id, version: it.version, answers }, { courseId: c.id, label: named(it) });
    await draft.clear(it.id);
    toast(!r ? SAVED : r.ok ? `You got ${r.score} of ${r.total}.` : r.error);
    clean(true);
  } }, h('div', { cls: 'stack wide' }, questions(it.questions, { chosen: answers, onpick: (q, o) => { answers[q] = o; draft.set(it.id, { version: it.version, answers }); } })),
  left !== Infinity && h('p', { cls: 'soft' }, `You have ${plural(left, 'try', 'tries')} left.`)));
}

async function assignment({ c, it, closed, nextBtn, clean }) {
  const s = it.submission;
  const mine = s && h('section', { cls: 'card stack' }, h('h2', null, 'Your work'), s.text && prose(s.text), s.file && photo(s.file.id, 'Your photo'), s.localPhoto && h('img', { src: 'data:image/jpeg;base64,' + s.localPhoto, alt: 'Your photo' }),
    h('p', { cls: 'soft small' }, it.pending ? 'Saved on this device, not sent yet.' : `Handed in ${fmtDate(s.at)}.`));
  if (s?.graded) return h('div', { cls: 'stack' }, h('div', { cls: `note ${it.done ? 'good' : 'warn'} stack tight` }, h('h2', { cls: 'num' }, `Mark: ${s.score}/100`), s.feedback && h('p', null, s.feedback)), mine, h('div', { cls: 'row' }, nextBtn('')));
  if (closed) return h('div', { cls: 'stack' }, mine, h('div', { cls: 'row' }, nextBtn('')));

  const saved = await draft.get(it.id), text = h('textarea', { name: 'text', value: saved?.text ?? s?.text ?? '', maxlength: 20000 });
  const pic = photoInput(s?.file || s?.localPhoto ? 'Change photo' : 'Take or choose a photo', () => keep());
  if (saved?.photo ?? s?.localPhoto) pic.show(saved?.photo ?? s.localPhoto);
  const keep = () => draft.set(it.id, { text: text.value, photo: pic.value });
  let timer; text.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(keep, 500); });
  const f = form({ submitLabel: s ? 'Send new version' : 'Hand in', busy: 'Sending…', onsubmit: async () => {
    if (!text.value.trim() && !pic.value && !s?.file) throw new Error('Please write your answer or add a photo.');
    clearTimeout(timer);
    const r = await submit('assignment.submit', { itemId: it.id, text: text.value, photo: pic.value ?? undefined, keepPhoto: !pic.value && !!s?.file }, { courseId: c.id, label: named(it) });
    if (r?.ok !== false) await draft.clear(it.id);
    toast(!r ? SAVED : r.ok ? 'Your work was handed in.' : r.error);
    clean(true);
  } }, field('Your answer', text, 'You can type here, or write on paper and add a photo.'), pic);
  return h('div', { cls: 'stack' },
    it.due && h('p', { cls: it.due < today() ? 'note warn' : 'soft' }, it.due < today() ? `This was due ${fmtDate(it.due)}. You can still hand it in, and it will show as late.` : `Hand in by ${fmtDate(it.due)}.`),
    s ? [mine, h('details', null, h('summary', null, 'Change my work'), h('div', { cls: 'card' }, f))] : f);
}

// ---------- Certificates ----------
export async function certificates() {
  const list = await get('/certificates');
  return ['My certificates', h('div', { cls: 'stack wide' }, h('h1', { tabindex: '-1' }, 'My certificates'), list.length
    ? h('ul', { cls: 'list' }, list.map((x) => h('li', null, h('a', { cls: 'line', href: `#/certificate/${x.code}` }, h('span', { cls: 'dot done' }, icon('award')), h('span', { cls: 'grow' }, h('strong', null, x.course), h('br'), h('span', { cls: 'soft small' }, `${x.institution}, ${fmtDate(x.issuedAt)}`)), icon('go')))))
    : empty('No certificates yet', 'Finish all the work in a course. Your teacher or trainer will then give you the certificate, and it will show here.', h('a', { cls: 'btn line', href: '#/' }, 'Go to my courses')))];
}
const paper = (x) => h('div', { cls: 'cert' }, band(0), h('div', { cls: 'in' }, h('p', { cls: 'soft' }, 'Certificate of completion'), h('p', { cls: 'who' }, x.name), h('p', null, 'finished the course'), h('p', { cls: 'what' }, x.course),
  h('p', null, `${x.institution}, ${x.county} County`), h('p', null, fmtDate(x.issuedAt)), h('p', { cls: 'soft' }, `Issued by ${x.issuedBy}`),
  h('p', { cls: 'small' }, `Check this certificate at ${location.host}/#/verify with code `, h('span', { cls: 'code' }, x.code))), band(0));
export async function certificate({ code }) {
  const x = (await get('/certificates')).find((y) => y.code === code) ?? (await getLive(`/verify/${code}`));
  if (!x.name) throw new Error('This certificate is not valid.');
  return ['Certificate', h('div', { cls: 'stack' }, back(state.me.role === 'student' ? '#/certificates' : '#/', 'Back'), h('h1', { cls: 'noprint', tabindex: '-1' }, 'Certificate'), paper(x), h('div', { cls: 'row noprint' }, btn('Print or save as PDF', () => print())))];
}
export async function verify({ code }, { go }) {
  let out = null;
  if (code) {
    const x = await getLive(`/verify/${encodeURIComponent(code)}`);
    out = !x.found ? h('div', { cls: 'note bad stack tight' }, h('h2', null, 'Not found'), h('p', null, 'No certificate has this code. Check each letter and try again.'))
      : !x.valid ? h('div', { cls: 'note bad stack tight' }, h('h2', null, 'Cancelled'), h('p', null, 'This certificate was cancelled. It is not valid.'))
      : h('div', { cls: 'stack' }, h('p', { cls: 'note good' }, h('strong', null, 'This certificate is real.')), paper(x));
  }
  return ['Check a certificate', h('div', { cls: 'stack read' }, h('h1', { tabindex: '-1' }, 'Check a certificate'),
    form({ submitLabel: 'Check', busy: 'Checking…', onsubmit: async (d) => { const v = d.code.toUpperCase().replace(/[^A-Z0-9]/g, ''); if (!v) throw new Error('Please type the code.'); go(`#/verify/${v}`); } },
      field('Certificate code', h('input', { name: 'code', cls: 'code', value: code ?? '', autocomplete: 'off', autocapitalize: 'characters', maxlength: 20 }), 'It is printed at the bottom of the certificate.')), out)];
}
