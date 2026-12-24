import { h, icon, loom, btn, back, tag, field, select, form, toast, act, ask, empty, plural, prose, photo, photoInput, fmtDate, today, csv, table, pct } from './ui.js';
import { get, send, submit, waiting } from './store.js';
import { TYPE } from './learn.js';

export function teachingHome(home, trainer) {
  const list = home.teaching;
  return h('section', { cls: 'stack' }, h('div', { cls: 'row between' }, h('h2', null, trainer ? 'My trainings' : 'My classes'), h('a', { cls: 'btn', href: '#/new-course' }, trainer ? 'New training' : 'New class')),
    list.length ? h('ul', { cls: 'list' }, list.map((c) => h('li', null, h('a', { cls: 'line', href: `#/teach/${c.id}/content` }, h('span', { cls: 'grow' }, h('strong', null, c.title), h('br'),
      h('span', { cls: 'soft small' }, `${plural(c.learners, 'learner')}, ${plural(c.total, 'lesson or task', 'lessons and tasks')}`)),
      c.status === 'draft' ? tag('Not open yet', 'warn') : c.status === 'archived' ? tag('Closed') : null, c.to_mark ? tag(`${c.to_mark} to mark`, 'bad') : null, icon('go')))))
      : empty(trainer ? 'Start your first training' : 'Start your first class', 'Add lessons, a quiz or an assignment. Then share the class code so people can join.'));
}

const courseForm = (c, onsubmit, submitLabel) => form({ submitLabel, onsubmit },
  field('Name', h('input', { name: 'title', value: c?.title ?? '', maxlength: 120 }), 'For example: Grade 7 Mathematics'),
  field('What is it about?', h('textarea', { name: 'summary', value: c?.summary ?? '', maxlength: 1000 })),
  field('Pass mark (%)', h('input', { name: 'passMark', type: 'number', inputmode: 'numeric', min: 1, max: 100, value: c?.passMark ?? 60 }), 'Used for every quiz and assignment.'),
  field('Attendance needed for the certificate (%)', h('input', { name: 'minAttendance', type: 'number', inputmode: 'numeric', min: 0, max: 100, value: c?.minAttendance ?? 0 }), 'Write 0 if you do not take attendance.'));

export async function newCourse(_, { go }) {
  return ['New course', h('div', { cls: 'stack read' }, back('#/', 'Home'), h('h1', { tabindex: '-1' }, 'New course'), courseForm(null, async (d) => { const { id } = await send('POST', '/courses', d); go(`#/teach/${id}/content`); }, 'Create course'))];
}

/** Adds marks and attendance still waiting on this device. */
function withPending(b, courseId) {
  const ops = waiting(), attendance = { ...b.attendance };
  for (const o of ops) if (o.type === 'attendance.mark' && o.data.courseId === courseId) attendance[o.data.date] = { ...attendance[o.data.date], ...o.data.marks };
  const submissions = b.submissions.map((s) => {
    const o = ops.filter((x) => x.type === 'assignment.grade' && x.data.itemId === s.itemId && x.data.userId === s.userId).at(-1);
    return o ? { ...s, score: o.data.score, feedback: o.data.feedback, gradedAt: o.at, pending: true } : s;
  });
  return { ...b, attendance, submissions };
}

export async function teach({ id, tab }, ctx) {
  const c = await get(`/courses/${id}`), b = withPending(await get(`/courses/${id}/book`), id);
  if (!c.manage) throw new Error('We could not find that course.');
  const toMark = b.submissions.filter((s) => !s.gradedAt).length;
  const tabs = [['content', 'Lessons'], ['register', 'Attendance'], ['mark', 'To mark', toMark], ['results', 'Results'], ['settings', 'Settings']];
  return [c.title, h('div', { cls: 'stack' }, h('header', { cls: 'stack tight' }, back('#/', 'Home'), h('div', { cls: 'row' }, h('h1', { tabindex: '-1' }, c.title), c.status === 'draft' ? tag('Not open yet', 'warn') : c.status === 'archived' ? tag('Closed') : null)),
    h('nav', { cls: 'tabs noprint', 'aria-label': 'Course' }, tabs.map(([k, t, n]) => h('a', { href: `#/teach/${id}/${k}`, 'aria-current': k === tab ? 'page' : null }, t, n ? tag(n, 'bad') : null))),
    ({ content, register, mark, results, settings }[tab] ?? content)(c, b, ctx))];
}

function shareBox(c) {
  const msg = `Join "${c.title}" on Liberia Learns.\n1. Open ${location.origin}\n2. Log in\n3. Type this class code: ${c.joinCode}`;
  return h('section', { cls: 'card row between' }, h('div', { cls: 'stack tight' }, h('p', { cls: 'soft' }, 'Class code'), h('p', { cls: 'code h' }, h('span', null, c.joinCode)), h('p', { cls: 'soft small' }, 'Learners type this code to join.')),
    btn('Share the code', act(async () => {
      if (navigator.share) return navigator.share({ text: msg }).catch(() => {});
      await navigator.clipboard.writeText(msg); toast('Message copied. You can paste it into WhatsApp or SMS.');
    }), 'line'));
}

function content(c, b, { clean }) {
  const move = (i, d) => act(async () => { const ids = c.items.map((x) => x.id); [ids[i], ids[i + d]] = [ids[i + d], ids[i]]; await send('POST', `/courses/${c.id}/order`, { ids }); clean(true); });
  const add = ['lesson', 'quiz', 'assignment'].map((t) => h('a', { cls: 'btn line', href: `#/edit/${c.id}/new-${t}` }, icon(t), `Add ${t}`));
  return h('div', { cls: 'stack' },
    c.status === 'published' ? shareBox(c) : h('div', { cls: 'note warn row between' }, h('p', { cls: 'grow' }, c.status === 'draft' ? (c.items.length ? 'Only you can see this course. Open it when it is ready.' : 'Add at least one lesson, then open the course.') : 'This course is closed. Learners can read it but cannot send work.'),
      c.items.length ? btn(c.status === 'draft' ? 'Open the course' : 'Open again', act(async () => { await send('PATCH', `/courses/${c.id}`, { status: 'published' }); toast('The course is open. Share the class code.'); clean(true); })) : null),
    c.items.length ? h('ol', { cls: 'list' }, c.items.map((it, i) => h('li', { cls: 'line' }, h('span', { cls: 'dot' }, icon(it.type)),
      h('a', { cls: 'grow', href: `#/edit/${c.id}/${it.id}` }, h('strong', null, it.title)),
      btn(icon('up'), move(i, -1), 'text', { 'aria-label': `Move ${it.title} up`, disabled: i === 0 }), btn(icon('down'), move(i, 1), 'text', { 'aria-label': `Move ${it.title} down`, disabled: i === c.items.length - 1 })))) : null,
    h('div', { cls: 'row' }, add));
}

export async function editItem({ id, item }, { go }) {
  const c = await get(`/courses/${id}`), isNew = item.startsWith('new-'), it = isNew ? { type: item.slice(4), title: '', body: '', maxAttempts: 3 } : c.items.find((x) => x.id === item);
  if (!it || !TYPE[it.type]) throw new Error('We could not find that lesson.');
  const home = `#/teach/${id}/content`, t = it.type, pic = photoInput(it.file ? 'Change picture' : 'Add a picture');
  let keepPhoto = !!it.file;
  const old = it.file && h('div', { cls: 'stack tight' }, photo(it.file.id, 'Current picture'), h('div', { cls: 'row' }, btn('Remove picture', () => { keepPhoto = false; old.remove(); }, 'danger')));
  const body = h('textarea', { name: 'body', value: it.body, maxlength: 40000, rows: t === 'lesson' ? 14 : 5 }), preview = h('div');
  const qs = t === 'quiz' ? questionEditor(it.questions ?? [{ text: '', options: ['', ''], answer: null }]) : null;
  return [isNew ? `New ${t}` : it.title, h('div', { cls: 'stack read' }, back(home, c.title), h('h1', { tabindex: '-1' }, isNew ? `New ${t}` : `Change ${t}`),
    form({ submitLabel: `Save ${t}`, onsubmit: async (d) => {
      const data = { ...d, type: t, photo: pic.value ?? undefined, keepPhoto, questions: qs?.read(), maxAttempts: Number(d.maxAttempts ?? 3) };
      await (isNew ? send('POST', `/courses/${id}/items`, data) : send('PATCH', `/items/${it.id}`, data));
      toast('Saved.'); go(home);
    }, extra: isNew ? null : btn('Delete', act(async () => {
      if (await ask(`Delete this ${t}?`, 'It will be removed for all learners. You cannot undo this.', 'Delete', 'danger')) { await send('DELETE', `/items/${it.id}`); go(home); }
    }), 'danger') },
    field('Title', h('input', { name: 'title', value: it.title, maxlength: 150 })),
    field(t === 'lesson' ? 'Lesson' : t === 'quiz' ? 'Instructions (you can leave this empty)' : 'What should learners do?', body, t === 'lesson' ? 'For a heading, start the line with # and a space. For a list, start each line with - and a space. For bold, write **word**.' : null),
    t === 'lesson' && h('details', { ontoggle: (e) => e.target.open && preview.replaceChildren(prose(body.value)) }, h('summary', null, 'See how it looks'), h('div', { cls: 'card' }, preview)),
    old, pic,
    t !== 'lesson' && field('Hand in by', h('input', { type: 'date', name: 'due', value: it.due ?? '' }), 'You can leave this empty.'),
    t === 'quiz' && field('How many tries?', select({ name: 'maxAttempts' }, [[1, '1 try'], [2, '2 tries'], [3, '3 tries'], [5, '5 tries'], [0, 'No limit']].map(([v, x]) => [String(v), x]), String(it.maxAttempts))),
    qs))];
}

function questionEditor(start) {
  const data = structuredClone(start), box = h('div', { cls: 'stack' });
  const draw = () => box.replaceChildren(h('h2', null, 'Questions'), ...data.map((q, qi) => h('fieldset', { cls: 'card stack' },
    field(`Question ${qi + 1}`, h('input', { value: q.text, maxlength: 1000, oninput: (e) => { q.text = e.target.value; } })),
    h('p', { cls: 'soft small' }, 'Mark the circle next to the correct answer.'),
    q.options.map((o, oi) => h('div', { cls: 'row' }, h('input', { type: 'radio', name: `right${qi}`, checked: q.answer === oi, 'aria-label': `Answer ${oi + 1} is correct`, onchange: () => { q.answer = oi; } }),
      h('input', { cls: 'grow', value: o, maxlength: 300, 'aria-label': `Question ${qi + 1}, answer ${oi + 1}`, placeholder: `Answer ${oi + 1}`, oninput: (e) => { q.options[oi] = e.target.value; } }))),
    h('div', { cls: 'row' }, q.options.length < 6 && btn('Add answer', () => { q.options.push(''); draw(); }, 'text'),
      q.options.length > 2 && btn('Remove last answer', () => { q.options.pop(); if (q.answer >= q.options.length) q.answer = null; draw(); }, 'text'),
      data.length > 1 && btn('Remove question', () => { data.splice(qi, 1); draw(); }, 'text')))),
  h('div', { cls: 'row' }, btn('Add question', () => { data.push({ text: '', options: ['', ''], answer: null }); draw(); box.querySelectorAll('fieldset')[data.length - 1].querySelector('input').focus(); }, 'line')));
  draw();
  box.read = () => data;
  return box;
}

let registerDate = null;
function register(c, b, { clean }) {
  if (!b.learners.length) return empty('No learners yet', 'Share the class code. When learners join, you can take attendance here.', h('a', { cls: 'btn line', href: `#/teach/${c.id}/content` }, 'See the class code'));
  const date = registerDate ?? today(), saved = b.attendance[date] ?? {}, marks = { ...saved };
  const count = h('p', { cls: 'soft', role: 'status' });
  const OPT = [['present', 'Here'], ['late', 'Late'], ['absent', 'Absent'], ['excused', 'Excused']];
  const rows = b.learners.map((l) => {
    const seg = h('div', { cls: 'seg', role: 'radiogroup', 'aria-label': l.name }, OPT.map(([v, t]) => h('label', { cls: v }, h('input', { type: 'radio', name: `a-${l.id}`, value: v, checked: marks[l.id] === v, onchange: () => { marks[l.id] = v; paint(); } }), t)));
    return { l, seg };
  });
  const paint = () => {
    for (const { l, seg } of rows) for (const lab of seg.children) { const inp = lab.firstChild; inp.checked = marks[l.id] === inp.value; lab.classList.toggle('on', inp.checked); }
    const left = b.learners.filter((l) => !marks[l.id]).length;
    count.textContent = left ? `${plural(left, 'learner')} not marked yet` : 'Everyone is marked';
  };
  paint();
  return h('div', { cls: 'stack' }, h('div', { cls: 'row' }, h('div', { cls: 'grow' }, field('Class date', h('input', { type: 'date', value: date, max: today(), onchange: (e) => { if (e.target.value) { registerDate = e.target.value; clean(true); } } }))),
    btn('Mark the rest as here', () => { for (const l of b.learners) marks[l.id] ??= 'present'; paint(); }, 'line')), count,
    h('ul', { cls: 'list' }, rows.map(({ l, seg }) => h('li', { cls: 'line row' }, h('strong', { cls: 'grow' }, l.name), seg))),
    h('div', { cls: 'row' }, btn('Save attendance', act(async () => {
      if (!Object.keys(marks).length) throw new Error('Please mark at least one learner.');
      const r = await submit('attendance.mark', { courseId: c.id, date, marks }, { courseId: c.id, label: `Attendance: ${c.title}, ${fmtDate(date)}` });
      toast(!r ? 'Saved on this device. We will send it when you have internet.' : r.ok ? `Attendance saved for ${fmtDate(date)}.` : r.error); clean(true);
    }))));
}

function mark(c, b, { clean }) {
  const name = Object.fromEntries(b.learners.map((l) => [l.id, l.name])), items = Object.fromEntries(b.items.map((i) => [i.id, i]));
  const one = (s) => {
    const it = items[s.itemId], day = new Date(s.at).toISOString().slice(0, 10), got = new Date(s.received).toISOString().slice(0, 10);
    return h('li', null, h('details', null, h('summary', { cls: 'line' }, h('span', { cls: 'grow' }, h('strong', null, name[s.userId] ?? 'Left the course'), h('br'), h('span', { cls: 'soft small' }, it.title)),
      it.due && day > it.due ? tag('Late', 'warn') : null, s.gradedAt ? tag(`${s.score}/100`, s.score >= c.passMark ? 'good' : 'warn') : null, s.pending ? tag('Not sent yet', 'warn') : null),
    h('div', { cls: 'stack in-pad' }, h('p', { cls: 'soft small' }, `Work done ${fmtDate(day)}${got !== day ? `, reached us ${fmtDate(got)} because the learner was offline` : ''}.`), s.text && prose(s.text), s.file && photo(s.file, `Work by ${name[s.userId] ?? 'learner'}`),
      form({ submitLabel: s.gradedAt ? 'Change mark' : 'Save mark', onsubmit: async (d) => {
        const score = Number(d.score);
        if (d.score === '' || !Number.isInteger(score) || score < 0 || score > 100) throw new Error('Please write a mark from 0 to 100.');
        const r = await submit('assignment.grade', { itemId: s.itemId, userId: s.userId, workVersion: s.at, score, feedback: d.feedback }, { courseId: c.id, label: `Mark: ${name[s.userId]}, ${it.title}` });
        toast(!r ? 'Saved on this device. We will send it when you have internet.' : r.ok ? 'Mark saved.' : r.error); clean(true);
      } }, field(`Mark out of 100 (pass is ${c.passMark})`, h('input', { name: 'score', type: 'number', inputmode: 'numeric', min: 0, max: 100, value: s.gradedAt ? s.score : '' })),
      field('Message to the learner', h('textarea', { name: 'feedback', rows: 3, maxlength: 2000, value: s.feedback ?? '' }), 'Say what was good and what to do next.')))));
  };
  const todo = b.submissions.filter((s) => !s.gradedAt), done = b.submissions.filter((s) => s.gradedAt).reverse();
  return h('div', { cls: 'stack wide' }, todo.length ? h('ul', { cls: 'list' }, todo.map(one)) : empty('Nothing to mark', 'When learners hand in assignments, they will show here.'),
    done.length ? h('section', { cls: 'stack' }, h('h2', null, 'Already marked'), h('ul', { cls: 'list' }, done.map(one))) : null);
}

function results(c, b, { clean }) {
  if (!b.learners.length) return empty('No learners yet', 'Results will show here when learners join and start working.');
  const tasks = b.items.filter((i) => i.type !== 'lesson'), low = Math.max(75, c.minAttendance);
  const help = (l) => (l.attendancePct !== null && l.attendancePct < low ? 'Low attendance' : tasks.some((t) => l.marks[t.id] < c.passMark) ? 'Below pass mark' : null);
  const ready = b.learners.filter((l) => l.eligible && !l.certificate), needs = b.learners.filter(help);
  const adder = form({ submitLabel: 'Add learner', cls: 'line', onsubmit: async (d) => { const r = await send('POST', `/courses/${c.id}/learners`, d); toast(`${r.name} was added.`); clean(true); } }, field('Username', h('input', { name: 'username', autocapitalize: 'none', autocomplete: 'off' }), 'For learners from your own school. Others can use the class code.'));
  return h('div', { cls: 'stack' },
    ready.length ? h('div', { cls: 'note good row between' }, h('p', { cls: 'grow' }, `${plural(ready.length, 'learner has', 'learners have')} finished and can get a certificate.`), btn('Give certificates', act(async () => {
      if (!(await ask('Give certificates?', `${ready.map((l) => l.name).join(', ')} will get a certificate for ${c.title}, issued in your name.`, 'Give certificates'))) return;
      const r = await send('POST', `/courses/${c.id}/certificates`); toast(`${plural(r.issued, 'certificate')} given.`); clean(true);
    }))) : null,
    needs.length ? h('p', null, h('strong', null, `${plural(needs.length, 'learner needs', 'learners need')} help. `), h('span', { cls: 'soft' }, `This means attendance under ${low}% or a mark under ${c.passMark}.`)) : null,
    table(['Learner', 'Finished', { n: 'Attendance' }, ...tasks.map((t) => ({ n: t.title.replace(/^(Quiz|Assignment): /, '') })), 'Certificate', ''], b.learners.map((l) => [
      [l.name, help(l) ? [h('br'), tag(help(l), 'warn')] : null], [loom(l.done.length, b.items.length, c.pattern), h('span', { cls: 'small soft' }, `${l.done.length} of ${b.items.length}`)], l.attendancePct === null ? '–' : `${l.attendancePct}%`,
      ...tasks.map((t) => l.marks[t.id] ?? '–'), l.certificate ? h('a', { href: `#/certificate/${l.certificate}` }, 'Given') : l.eligible ? 'Ready' : '–',
      l.certificate ? btn('Cancel certificate', act(async () => { if (await ask('Cancel this certificate?', `Anyone who checks ${l.name}'s certificate will see that it is not valid.`, 'Cancel certificate', 'danger')) { await send('POST', `/certificates/${l.certificate}/revoke`); clean(true); } }), 'text')
        : btn('Remove', act(async () => { if (await ask(`Remove ${l.name}?`, 'They will not see this course any more. Their work is kept, and comes back if they join again.', 'Remove', 'danger')) { await send('DELETE', `/courses/${c.id}/learners/${l.id}`); clean(true); } }), 'text', { 'aria-label': `Remove ${l.name}` })])),
    h('div', { cls: 'row noprint' }, btn('Download for Excel', () => csv(`${c.title} results ${today()}`, ['Name', 'Username', 'Finished', 'Total', 'Attendance %', ...tasks.map((t) => t.title), 'Certificate'], b.learners.map((l) => [l.name, l.username, l.done.length, b.items.length, l.attendancePct ?? '', ...tasks.map((t) => l.marks[t.id] ?? ''), l.certificate ?? ''])), 'line'),
      btn('Download attendance', () => { const days = Object.keys(b.attendance).sort(); csv(`${c.title} attendance ${today()}`, ['Name', ...days], b.learners.map((l) => [l.name, ...days.map((d) => b.attendance[d][l.id] ?? '')])); }, 'line'), btn('Print', () => print(), 'line')),
    h('details', { cls: 'card noprint' }, h('summary', null, 'Add a learner by username'), adder));
}

function settings(c, b, { clean }) {
  return h('div', { cls: 'stack wide read' }, courseForm(c, async (d) => { await send('PATCH', `/courses/${c.id}`, d); toast('Saved.'); clean(true); }, 'Save changes'),
    h('section', { cls: 'stack' }, h('h2', null, 'Class code'), h('p', { cls: 'soft' }, 'If the code reached people who should not join, make a new one. The old code will stop working.'), h('div', { cls: 'row' }, btn('Make a new code', act(async () => { await send('PATCH', `/courses/${c.id}`, { newCode: true }); toast('New class code made.'); clean(true); }), 'line'))),
    c.status === 'published' ? h('section', { cls: 'stack' }, h('h2', null, 'Close the course'), h('p', { cls: 'soft' }, 'Learners can still read it, but they cannot send new work. You can open it again later.'), h('div', { cls: 'row' }, btn('Close the course', act(async () => {
      if (await ask('Close this course?', 'Work that learners finished offline and have not sent will not be accepted while it is closed.', 'Close the course', 'danger')) { await send('PATCH', `/courses/${c.id}`, { status: 'archived' }); clean(true); }
    }), 'danger'))) : null);
}
