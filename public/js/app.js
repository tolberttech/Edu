import { h, icon, band, btn, field, form, toast, act, ask, plural, back, downloadFile, fmtTime } from './ui.js';
import * as store from './store.js';
import * as learn from './learn.js';
import * as teach from './teach.js';
import * as admin from './admin.js';
import { setup as twoStepSetup, codeInput } from './twostep.js';

const { state } = store;
const app = document.getElementById('app');
let main = null, dirty = false, turn = 0, shown = '', installPrompt = null;

const go = (hash) => { if (location.hash === hash) render(); else location.hash = hash; };
/** Forget unsaved typing on this page and, if asked, draw it again. */
const clean = (redraw) => { dirty = false; if (redraw) render(); };
const helpers = { go, clean };

const ROUTES = [
  [/^\/?$/, home], [/^\/course\/([\w-]+)$/, learn.course, ['id']], [/^\/course\/([\w-]+)\/item\/([\w-]+)$/, learn.item, ['id', 'item']],
  [/^\/certificates$/, learn.certificates], [/^\/certificate\/(\w+)$/, learn.certificate, ['code']], [/^\/verify(?:\/(\w+))?$/, learn.verify, ['code']],
  [/^\/new-course$/, teach.newCourse], [/^\/teach\/([\w-]+)\/(\w+)$/, teach.teach, ['id', 'tab']], [/^\/edit\/([\w-]+)\/([\w-]+)$/, teach.editItem, ['id', 'item']],
  [/^\/people$/, admin.people], [/^\/add-people$/, admin.addPeople], [/^\/places$/, admin.places], [/^\/log$/, admin.log], [/^\/me$/, me], [/^\/privacy$/, privacyPage],
];
const STAFF_HOME = ['admin', 'supervisor'];
const NAV = {
  learner: [['#/', 'home', 'Home'], ['#/certificates', 'award', 'Certificates'], ['#/me', 'user', 'Me']],
  admin: [['#/', 'chart', 'Reports'], ['#/people', 'people', 'People'], ['#/places', 'place', 'Places'], ['#/me', 'user', 'Me']],
  supervisor: [['#/', 'chart', 'Reports'], ['#/me', 'user', 'Me']],
};

async function home(p, ctx) {
  if (STAFF_HOME.includes(state.me.role)) return admin.reports(p, ctx);
  const data = await store.get('/home'), staff = state.me.role !== 'student';
  const learning = !staff || data.learning.length ? await learn.learningHome(data, go) : null;
  return ['Home', h('div', { cls: 'stack wide' }, h('h1', { tabindex: '-1' }, `Hello, ${state.me.name.split(' ')[0]}`), staff && teach.teachingHome(data, state.me.role === 'trainer'), learning,
    staff && !learning ? h('details', { cls: 'card' }, h('summary', null, 'Join a training as a learner'), await learn.learningHome(data, go)) : null)];
}

// ---------- Frame ----------
function netButton() {
  const wait = store.waiting().length, bad = store.problems().length;
  const [cls, text] = bad ? ['bad', `${bad} not accepted`] : wait ? [state.online ? '' : 'off', `${wait} to send`] : state.online ? ['', 'All saved'] : ['off', 'Offline'];
  return h('a', { cls: `net ${cls}`, href: '#/me', 'aria-label': `${state.online ? 'Online' : 'Offline'}. ${text}` }, icon(wait || bad || !state.online ? 'clock' : 'check'), text);
}
function frame() {
  const nav = NAV[STAFF_HOME.includes(state.me.role) ? state.me.role : 'learner'];
  main = h('main', { id: 'main' });
  main.addEventListener('input', () => { dirty = true; });
  app.replaceChildren(h('header', { cls: 'top' }, h('div', { cls: 'in' }, h('a', { cls: 'brand', href: '#/' }, h('img', { src: '/icon.svg', alt: '', width: 30, height: 30 }), 'Liberia Learns'), h('span', { id: 'net' }, netButton())), band(0)),
    h('div', { cls: 'frame' }, h('nav', { cls: 'nav', 'aria-label': 'Main' }, nav.map(([href, ic, t]) => h('a', { href }, icon(ic), t))), main));
}
const gate = (...kids) => { main = null; app.replaceChildren(h('div', { cls: 'gate' }, h('div', { cls: 'cloths', 'aria-hidden': 'true' }, h('div', { cls: 'p2' }), h('div', { cls: 'p0' }), h('div', { cls: 'p1' })), h('main', { cls: 'in stack' }, kids))); };

async function render() {
  const mine = ++turn, path = location.hash.replace(/^#/, '') || '/', fresh = path !== shown;
  if (!state.me && !path.startsWith('/verify')) { shown = path; document.title = 'Log in – Liberia Learns'; return loginPage(); }
  if (state.me && (state.me.mustChange || !state.me.privacyAccepted || state.me.needsTwoStep)) { shown = path; return state.me.mustChange ? passwordStep() : !state.me.privacyAccepted ? privacyStep() : twoStepStep(); }
  const [re, view, keys = []] = ROUTES.find(([r]) => r.test(path)) ?? [/^/, notFound], m = re.exec(path);
  if (state.me && !main) frame();
  if (fresh) dirty = false;
  const slow = fresh && setTimeout(() => mine === turn && main?.replaceChildren(h('p', { cls: 'loading' }, 'Loading… Slow internet can take a little time.')), 400);
  let title, node;
  try { [title, node] = await view(Object.fromEntries(keys.map((k, i) => [k, m[i + 1]])), helpers); }
  catch (e) {
    if (!(e instanceof store.NetError || e instanceof store.ApiError)) console.error(e);
    const offline = e instanceof store.NetError;
    [title, node] = ['Sorry', h('div', { cls: 'card stack' }, h('h1', { tabindex: '-1' }, offline ? 'This page is not saved yet' : 'Something is not right'), h('p', null, offline ? 'Open it once with internet, and it will work offline after that.' : e.message), h('div', { cls: 'row' }, btn('Try again', () => render()), h('a', { cls: 'btn line', href: '#/' }, 'Go home')))];
  }
  clearTimeout(slow);
  if (mine !== turn || (state.me && !main)) return;
  if (!state.me) { gate(node, back('#/', 'Log in')); shown = path; document.title = `${title} – Liberia Learns`; return; }
  if (!fresh && dirty) return; // someone is typing; do not pull the page away
  main.replaceChildren(node);
  shown = path; document.title = `${title} – Liberia Learns`;
  const top = '#/' + (path.split('/')[1] ?? '');
  for (const a of app.querySelectorAll('.nav a')) a.toggleAttribute('aria-current', a.getAttribute('href') === top || (a.getAttribute('href') === '#/' && /^#\/(course|teach|edit|new-course)?$/.test(top)));
  if (fresh) { scrollTo(0, 0); main.querySelector('h1')?.focus({ preventScroll: true }); main.querySelector('.tabs [aria-current]')?.scrollIntoView({ block: 'nearest', inline: 'center' }); }
}
const notFound = async () => ['Not found', h('div', { cls: 'card stack' }, h('h1', { tabindex: '-1' }, 'Page not found'), h('div', { cls: 'row' }, h('a', { cls: 'btn', href: '#/' }, 'Go home')))];

// ---------- Login and first steps ----------
function passwordInput(name, auto) {
  const input = h('input', { name, type: 'password', autocomplete: auto, autocapitalize: 'none', maxlength: 128 });
  const show = h('label', { cls: 'row small' }, h('input', { type: 'checkbox', onchange: (e) => { input.type = e.target.checked ? 'text' : 'password'; } }), 'Show password');
  return [input, show];
}
function loginPage() {
  const [pw, show] = passwordInput('password', 'current-password');
  gate(h('div', { cls: 'stack tight' }, h('h1', { tabindex: '-1' }, 'Liberia Learns'), h('p', { cls: 'soft' }, 'Lessons and training that work even when the internet does not.')),
    form({ submitLabel: 'Log in', busy: 'Logging in…', cls: 'full', onsubmit: async (d) => {
      const name = d.username.trim();
      if (!(await store.login(name, d.password))) return codePage(name, d.password);
      main = null; render();
    } },
      field('Username', h('input', { name: 'username', autocomplete: 'username', autocapitalize: 'none', spellcheck: 'false' })), field('Password', pw), show),
    h('p', { cls: 'soft small' }, 'No account, or forgot your password? Ask the admin at your school or office.'),
    h('p', null, h('a', { href: '#/verify' }, 'Check a certificate')));
}
function codePage(username, password) {
  gate(h('h1', { tabindex: '-1' }, 'Type your code'), h('p', null, 'Open the authenticator app on your phone and type the 6-digit code for Liberia Learns.'),
    form({ submitLabel: 'Log in', busy: 'Checking…', cls: 'full', onsubmit: async (d) => {
      if (!d.code.trim()) throw new Error('Please type the code.');
      if (await store.login(username, password, d.code)) { main = null; render(); }
    } }, field('Code', codeInput(), 'No phone with you? Type one of your backup codes.')),
    btn('Back', () => render(), 'text'), h('p', { cls: 'soft small' }, 'Lost your phone and your backup codes? Ask a platform admin to reset your two-step login.'));
  document.querySelector('[name=code]').focus();
}
async function twoStepStep() {
  const mine = turn;
  let key; try { key = await store.send('POST', '/me/two-step/start'); } catch (e) { return gate(h('h1', { tabindex: '-1' }, 'Set up two-step login'), h('p', { cls: 'note warn' }, e.message), btn('Try again', () => render(), 'full'), btn('Log out', act(store.logout), 'text')); }
  if (mine !== turn) return;
  dirty = true; // a redraw here would throw away the key being saved
  gate(h('h1', { tabindex: '-1' }, 'Set up two-step login'), h('p', { cls: 'soft' }, state.me.role === 'admin' ? 'Admins can see many people\'s information, so your account needs a second lock.' : 'Your account shows reports for many schools, so it needs a second lock.'),
    twoStepSetup(key, () => { dirty = false; main = null; render(); }), btn('Log out', act(store.logout), 'text'));
}
/** On the Me page: move to a new phone, or get new backup codes. */
function twoStepChange() {
  const [pw, show] = passwordInput('password', 'current-password'), box = h('div', { cls: 'stack' });
  box.append(h('p', null, `You have ${plural(state.me.backupCodesLeft, 'backup code')} left. Set up again to use a new phone or get new codes. The old ones stop working when you finish.`),
    form({ submitLabel: 'Set up again', onsubmit: async (d) => { box.replaceChildren(twoStepSetup(await store.send('POST', '/me/two-step/start', d), () => clean(true))); } }, field('Your password', pw), show));
  return box;
}
function passwordForm(after) {
  const [cur, s1] = passwordInput('current', 'current-password'), [next, s2] = passwordInput('next', 'new-password');
  return form({ submitLabel: 'Save new password', onsubmit: async (d) => { await store.send('POST', '/me/password', d); await store.refreshMe(); toast('Your new password is saved.'); after(); } },
    field('Password you have now', cur), s1, field('New password', next, 'At least 8 letters or numbers. Three words you will remember work well.'), s2);
}
const passwordStep = () => gate(h('p', { cls: 'soft' }, `Step 1 of ${STAFF_HOME.includes(state.me.role) ? 3 : 2}`), h('h1', { tabindex: '-1' }, 'Choose your own password'), h('p', null, 'Only you should know it. Do not share it, even with your teacher.'), passwordForm(render), btn('Log out', act(store.logout), 'text'));
const PRIVACY = () => h('div', { cls: 'text' }, h('h2', null, 'What we keep'), h('ul', null, h('li', null, 'Your name, username, school or office, and phone number if you gave it.'), h('li', null, 'Your lessons, quiz answers, assignments, marks, attendance and certificates.'), h('li', null, 'The time and network address when you log in, to keep accounts safe.')),
  h('h2', null, 'Who can see it'), h('ul', null, h('li', null, 'Your teacher or trainer sees your work in their course.'), h('li', null, 'The admin of your school or office sees your account and course results.'), h('li', null, 'Supervisors see totals only. They do not see your name or your marks.'), h('li', null, 'If you earn a certificate, anyone who has its code can see your name, the course and the date.')),
  h('h2', null, 'On this device'), h('p', null, 'Your lessons and work are saved here so you can learn offline. If you share this phone or computer, log out when you finish.'),
  h('h2', null, 'Your choices'), h('p', null, 'You can download your data from the "Me" page. You can ask your admin to correct or erase it. There are no adverts and no tracking.'));
const privacyStep = () => gate(h('h1', { tabindex: '-1' }, 'Your information'), PRIVACY(), btn('I understand', act(async () => { await store.send('POST', '/me/privacy'); await store.refreshMe(); main = null; render(); }), 'full'), btn('Log out', act(store.logout), 'text'));
async function privacyPage() { return ['Your information', h('div', { cls: 'stack read' }, back('#/me', 'Me'), h('h1', { tabindex: '-1' }, 'Your information'), PRIVACY())]; }

// ---------- Me ----------
async function me() {
  const u = state.me, wait = store.waiting(), bad = store.problems();
  return ['Me', h('div', { cls: 'stack wide read' },
    h('header', { cls: 'stack tight' }, h('h1', { tabindex: '-1' }, u.name), h('p', { cls: 'soft' }, `Username: ${u.username}. ${u.institution ?? (u.county ? `${u.county} County` : 'All counties')}.`)),
    h('section', { cls: 'stack' }, h('h2', null, 'Work on this device'),
      !wait.length && !bad.length ? h('p', { cls: state.online ? 'note good' : 'note warn' }, state.online ? 'Everything is sent. You can turn off your internet and keep learning.' : 'You are offline. Everything you did before is already sent.') : null,
      wait.length ? [h('p', { cls: 'note warn' }, `${plural(wait.length, 'item')} waiting to be sent. Keep this app open when you have internet.`), h('ul', { cls: 'list' }, wait.map((o) => h('li', { cls: 'line' }, h('span', { cls: 'grow' }, o.label, h('br'), h('span', { cls: 'soft small' }, fmtTime(o.at)))))), h('div', { cls: 'row' }, btn('Send now', act(async () => { await store.flush(); if (store.waiting().length) throw new Error('Still no internet. Your work is safe on this device.'); toast('Everything is sent.'); })))] : null,
      bad.length ? [h('h3', null, 'Not accepted'), h('ul', { cls: 'list' }, bad.map((o) => h('li', { cls: 'line' }, h('span', { cls: 'grow stack tight' }, h('strong', null, o.label), h('span', { cls: 'err' }, o.error), o.data.text ? h('details', null, h('summary', null, 'See what you wrote'), h('p', null, o.data.text)) : null), btn('Remove', act(() => store.dismiss(o)), 'text'))))] : null),
    installPrompt ? h('section', { cls: 'stack' }, h('h2', null, 'Put the app on your screen'), h('p', { cls: 'soft' }, 'It opens faster and works without internet.'), h('div', { cls: 'row' }, btn('Install', async () => { await installPrompt.prompt(); installPrompt = null; render(); }, 'line'))) : null,
    h('details', { cls: 'card' }, h('summary', null, 'Change password'), passwordForm(() => clean(true))),
    u.twoStep ? h('details', { cls: 'card' }, h('summary', null, 'Two-step login'), twoStepChange()) : null,
    h('section', { cls: 'stack' }, h('h2', null, 'Your information'), h('div', { cls: 'row' }, h('a', { cls: 'btn line', href: '#/privacy' }, 'Who sees my information?'), btn('Download my data', act(async () => downloadFile('my-data.json', 'application/json', JSON.stringify(await store.getLive('/me/export'), null, 2))), 'line'), u.role === 'admin' ? h('a', { cls: 'btn line', href: '#/log' }, 'Activity log') : null)),
    h('div', { cls: 'row' }, btn('Log out', act(async () => {
      if (wait.length && !(await ask('You have work that is not sent', `${plural(wait.length, 'item')} will stay on this device. It will be sent the next time you log in here. If this is not your device, connect to the internet and send it first.`, 'Log out anyway', 'danger'))) return;
      await store.logout();
    }), 'danger')))];
}

// ---------- Start ----------
addEventListener('hashchange', render);
addEventListener('rerender', render);
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installPrompt = e; });
store.on('data', () => { if (!dirty && !document.querySelector('dialog[open]') && !main?.querySelector('details[open]')) render(); });
store.on('status', () => { document.getElementById('net')?.replaceChildren(netButton()); });
store.on('session', () => { main = null; go('#/'); });
await store.boot();
render();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
