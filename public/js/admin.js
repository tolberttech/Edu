import { h, icon, btn, tag, field, select, form, toast, act, ask, dialog, empty, plural, pct, loom, facts, fmtTime, fmtDate, today, csv, table, back } from './ui.js';
import { state, get, getLive, send, savedAt } from './store.js';

const COUNTIES = ['Bomi', 'Bong', 'Gbarpolu', 'Grand Bassa', 'Grand Cape Mount', 'Grand Gedeh', 'Grand Kru', 'Lofa', 'Margibi', 'Maryland', 'Montserrado', 'Nimba', 'River Cess', 'River Gee', 'Sinoe'];
const ROLE = { student: 'Student', teacher: 'Teacher', trainer: 'Trainer', supervisor: 'Supervisor', admin: 'Admin' };
const sum = (l, k) => l.reduce((s, x) => s + x[k], 0);

// ---------- Reports ----------
let county = '';
export async function reports(_, { clean }) {
  const r = await get('/reports'), at = await savedAt('/reports');
  const counties = [...new Set(r.institutions.map((i) => i.county))].sort();
  if (!counties.includes(county)) county = '';
  const places = r.institutions.filter((i) => !county || i.county === county), ids = new Set(places.map((p) => p.id)), courses = r.courses.filter((c) => ids.has(c.institutionId));
  const stat = (list) => ({ learners: sum(list, 'learners'), done: sum(list, 'doneItems'), all: sum(list, 'allItems'), att: sum(list, 'attendanceMarks') ? pct(sum(list, 'attended'), sum(list, 'attendanceMarks')) : null, certs: sum(list, 'certificates') });
  const total = stat(courses), canOpen = state.me.role === 'admin', dash = (v) => (v === null ? '–' : `${v}%`);
  const bar = (s) => [loom(s.done, s.all, 0), h('span', { cls: 'small soft' }, `${pct(s.done, s.all)}%`)];
  const byPlace = places.map((p) => ({ ...p, s: stat(courses.filter((c) => c.institutionId === p.id)) }));
  return ['Reports', h('div', { cls: 'stack wide' },
    h('header', { cls: 'row between' }, h('div', { cls: 'stack tight' }, h('h1', { tabindex: '-1' }, 'Reports'), h('p', { cls: 'soft' }, `${r.scope}${at ? `. Updated ${fmtTime(at)}` : ''}`)),
      counties.length > 1 ? h('div', { cls: 'noprint' }, field('County', select({ onchange: (e) => { county = e.target.value; clean(true); } }, [['', 'All counties'], ...counties.map((c) => [c, c])], county))) : null),
    !r.institutions.length ? empty('No schools or places yet', 'Add a school or training centre first, then add people to it.', canOpen ? h('a', { cls: 'btn', href: '#/places' }, 'Add a place') : null) : [
      facts([['Students', sum(places, 'students').toLocaleString('en')], ['Teachers and trainers', sum(places, 'staff').toLocaleString('en')], ['Used the app in 30 days', sum(places, 'active').toLocaleString('en')], ['Attendance', dash(total.att)], ['Work finished', `${pct(total.done, total.all)}%`], ['Certificates', total.certs.toLocaleString('en')]]),
      h('section', { cls: 'stack' }, h('h2', null, 'Schools and places'), table(['Name', 'County', { n: 'Students' }, { n: 'Staff' }, 'Work finished', { n: 'Attendance' }, { n: 'Certificates' }], byPlace.map((p) => [p.name, p.county, p.students, p.staff, bar(p.s), dash(p.s.att), p.s.certs]))),
      courses.length ? h('section', { cls: 'stack' }, h('h2', null, 'Courses'), table(['Course', 'Teacher or trainer', { n: 'Learners' }, 'Work finished', { n: 'Finished all' }, { n: 'Attendance' }, { n: 'Certificates' }], courses.map((c) => { const s = stat([c]); return [canOpen ? h('a', { href: `#/teach/${c.id}/results` }, c.title) : c.title, c.teacher, c.learners, bar(s), c.finished, dash(s.att), c.certificates]; }))) : null,
      h('div', { cls: 'row noprint' }, btn('Download places for Excel', () => csv(`places ${today()}`, ['Name', 'Type', 'County', 'Students', 'Staff', 'Active in 30 days', 'Work finished %', 'Attendance %', 'Certificates'], byPlace.map((p) => [p.name, p.type, p.county, p.students, p.staff, p.active, pct(p.s.done, p.s.all), p.s.att ?? '', p.s.certs])), 'line'),
        btn('Download courses for Excel', () => csv(`courses ${today()}`, ['Course', 'Type', 'Place', 'Teacher or trainer', 'Learners', 'Finished all', 'Work finished %', 'Attendance %', 'Certificates'], courses.map((c) => { const s = stat([c]); return [c.title, c.kind, places.find((p) => p.id === c.institutionId).name, c.teacher, c.learners, c.finished, pct(s.done, s.all), s.att ?? '', s.certs]; })), 'line'), btn('Print', () => print(), 'line')),
    ])];
}

// ---------- People ----------
let query = '';
const slips = (people) => dialog((close) => h('div', { cls: 'stack' }, h('h2', null, plural(people.length, 'account') + ' ready'), h('p', { cls: 'note warn' }, 'Write down or save these passwords now. They will not be shown again.'),
  h('div', { cls: 'slips' }, people.map((p) => h('div', { cls: 'slip' }, h('strong', null, p.name), h('br'), 'Username: ', h('span', { cls: 'code2' }, p.username), h('br'), 'Password: ', h('span', { cls: 'code2' }, p.password)))),
  h('div', { cls: 'row' }, btn('Done', () => close()), btn('Print slips', () => printSlips(people), 'line'), btn('Download list', () => csv(`accounts ${today()}`, ['Name', 'Username', 'Temporary password'], people.map((p) => [p.name, p.username, p.password])), 'line'))));
function printSlips(people) {
  const app = document.getElementById('app'), sheet = h('div', { cls: 'slips' }, people.map((p) => h('div', { cls: 'slip' }, h('strong', null, 'Liberia Learns'), h('br'), location.host, h('br'), p.name, h('br'), `Username: ${p.username}`, h('br'), `Password: ${p.password}`, h('br'), 'You will choose a new password when you log in.')));
  app.hidden = true; document.body.append(sheet); print(); sheet.remove(); app.hidden = false;
}

function personFields(p, places) {
  const me = state.me, role = select({ name: 'role' }, me.creatableRoles.map((r) => [r, ROLE[r]]), p?.role ?? 'student');
  const place = me.national ? field('School or place', select({ name: 'institutionId' }, [['', 'None (whole country or county)'], ...places.map((i) => [i.id, `${i.name} (${i.county})`])], p?.institutionId ?? places[0]?.id)) : null;
  const area = me.national ? field('County', select({ name: 'county' }, [['', 'All counties'], ...COUNTIES.map((c) => [c, c])], p?.county ?? ''), 'Only for supervisors who cover a county and not one school.') : null;
  const paint = () => { if (area) area.hidden = role.value !== 'supervisor'; };
  role.addEventListener('change', paint); paint();
  return [field('Role', role), place, area];
}

export async function people(_, { go, clean }) {
  const { users, total } = await getLive(`/users?q=${encodeURIComponent(query)}`), places = await get('/institutions');
  const open = (u) => dialog((close) => {
    const done = (v) => { close(v); clean(true); }, api = `/users/${u.id}`, mine = u.id === state.me.id || !state.me.creatableRoles.includes(u.role);
    return h('div', { cls: 'stack' }, h('div', { cls: 'row between' }, h('h2', null, u.name), btn('Close', () => close(), 'text')), h('p', { cls: 'soft' }, `Username: ${u.username}. ${u.lastSeen ? `Last used ${fmtDate(u.lastSeen)}.` : 'Not used yet.'}`),
      mine ? h('p', { cls: 'note' }, 'You cannot change this account from here.') : [
        form({ submitLabel: 'Save changes', onsubmit: async (d) => { await send('PATCH', api, d); toast('Saved.'); done(); } }, field('Full name', h('input', { name: 'name', value: u.name, maxlength: 100 })), personFields(u, places), field('Phone', h('input', { name: 'phone', type: 'tel', value: u.phone ?? '', maxlength: 30 }), 'You can leave this empty.')),
        h('div', { cls: 'row' }, btn('New password', act(async () => { const r = await send('POST', `${api}/reset`); done(); slips([r]); }), 'line'),
          btn(u.active ? 'Turn account off' : 'Turn account on', act(async () => { await send('PATCH', api, { active: !u.active }); toast(u.active ? 'Account turned off.' : 'Account turned on.'); done(); }), 'line'),
          u.twoStep ? btn('Reset two-step login', act(async () => { close(); if (await ask('Reset two-step login?', `Do this only if you are sure it is really ${u.name} asking: call them or meet them. They will set it up again at the next login.`, 'Reset', 'danger')) { await send('POST', `${api}/two-step-reset`); toast('Two-step login was reset.'); } clean(true); }), 'line') : null,
          btn('Erase personal data', act(async () => { close(); if (await ask(`Erase ${u.name}?`, 'This removes their name, phone, written work and photos, and cancels their certificates. Scores and attendance stay in the totals without a name. You cannot undo this.', 'Erase for ever', 'danger')) { await send('POST', `${api}/erase`); toast('Personal data erased.'); } clean(true); }), 'danger'))]);
  });
  const search = h('input', { type: 'search', value: query, 'aria-label': 'Search by name or username', placeholder: 'Name or username' });
  return ['People', h('div', { cls: 'stack' }, h('div', { cls: 'row between' }, h('h1', { tabindex: '-1' }, 'People'), places.length ? h('a', { cls: 'btn', href: '#/add-people' }, 'Add people') : null),
    !places.length && empty('Add a school or place first', 'Every student, teacher and trainer belongs to a school or place.', h('a', { cls: 'btn', href: '#/places' }, 'Add a place')),
    h('form', { cls: 'row', onsubmit: (e) => { e.preventDefault(); query = search.value; clean(true); } }, h('div', { cls: 'grow' }, search), h('button', { cls: 'btn line' }, 'Search')),
    h('p', { cls: 'soft' }, total > users.length ? `Showing ${users.length} of ${total.toLocaleString('en')}. Search to find someone.` : plural(total, 'person', 'people')),
    h('ul', { cls: 'list' }, users.map((u) => h('li', { cls: 'line' }, h('span', { cls: 'grow' }, h('strong', null, u.name), h('br'), h('span', { cls: 'soft small' }, `${ROLE[u.role]}, ${u.institution ?? (u.county ? `${u.county} County` : 'All counties')}`)), !u.active && tag('Off'), btn('Open', () => open(u), 'line', { 'aria-label': `Open ${u.name}` })))))];
}

export async function addPeople(_, { go }) {
  const places = await get('/institutions');
  return ['Add people', h('div', { cls: 'stack read' }, back('#/people', 'People'), h('h1', { tabindex: '-1' }, 'Add people'), h('p', { cls: 'soft' }, 'Write one full name on each line, up to 100. We make a username and a password for each person.'),
    form({ submitLabel: 'Make accounts', busy: 'Making accounts…', onsubmit: async (d) => {
      const names = d.names.split('\n').map((s) => s.trim()).filter(Boolean);
      if (!names.length) throw new Error('Please write at least one name.');
      const r = await send('POST', '/users/import', { ...d, names });
      await slips(r.people); go('#/people');
    } }, field('Names', h('textarea', { name: 'names', rows: 8 })), personFields(null, places)))];
}

// ---------- Places ----------
const TYPES = [['school', 'School'], ['training centre', 'Training centre'], ['government office', 'Government office']];
export async function places(_, { clean }) {
  const list = await get('/institutions'), national = state.me.national;
  const edit = (p) => dialog((close) => h('div', { cls: 'stack' }, h('h2', null, p ? 'Change place' : 'Add a place'), form({ submitLabel: 'Save', extra: btn('Cancel', () => close(), 'text'), onsubmit: async (d) => { await (p ? send('PATCH', `/institutions/${p.id}`, d) : send('POST', '/institutions', d)); close(); toast('Saved.'); clean(true); } },
    field('Name', h('input', { name: 'name', value: p?.name ?? '', maxlength: 150 })), field('Type', select({ name: 'type' }, TYPES, p?.type)), field('County', select({ name: 'county' }, [['', 'Choose a county'], ...COUNTIES.map((c) => [c, c])], p?.county ?? '')))));
  return ['Places', h('div', { cls: 'stack' }, h('div', { cls: 'row between' }, h('h1', { tabindex: '-1' }, 'Schools and places'), national && btn('Add a place', () => edit())),
    list.length ? h('ul', { cls: 'list' }, list.map((p) => h('li', { cls: 'line' }, h('span', { cls: 'grow' }, h('strong', null, p.name), h('br'), h('span', { cls: 'soft small' }, `${TYPES.find((t) => t[0] === p.type)[1]}, ${p.county} County`)), national && btn('Change', () => edit(p), 'line', { 'aria-label': `Change ${p.name}` })))) : empty('No places yet', 'Add the first school, training centre or office.'))];
}

export async function log() {
  const list = await getLive('/audit');
  return ['Activity log', h('div', { cls: 'stack' }, back('#/me', 'Me'), h('h1', { tabindex: '-1' }, 'Activity log'), h('p', { cls: 'soft' }, 'The last 200 important actions: who did what, and when.'), table(['When', 'Who', 'What', 'Details'], list.map((a) => [fmtTime(a.at), a.actor ?? '–', a.action, a.detail])))];
}
