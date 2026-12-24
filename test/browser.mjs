/** Drives the real app in Chromium on a small phone, including with the network cut. Needs Playwright. Set SHOTS=dir to save pictures.
 * The three parts have their own server and data, so they run at the same time. */
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { start as startServer, PW } from './helpers.js';
import { codeAt, stepNow } from '../server/twostep.js';
const { chromium } = createRequire(process.env.PLAYWRIGHT_FROM ?? import.meta.url)('playwright');

const browser = await chromium.launch(), errors = [];
const PHONE = { viewport: { width: 360, height: 740 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true }, PC = { viewport: { width: 1280, height: 800 } };
async function open(t, user, opts = PHONE, pw = PW) {
  const ctx = await browser.newContext(opts), page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', (e) => errors.push(`${user}: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && !/net::ERR_|status of 4\d\d/.test(m.text()) && errors.push(`${user}: ${m.text()}`));
  await page.goto(t.base);
  if (user) { await page.fill('[name=username]', user); await page.fill('[name=password]', pw); await page.click('text="Log in" >> nth=-1'); }
  return { ctx, page };
}
const shot = async (page, name) => {
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(over <= 0, `${name}: page is ${over}px too wide`);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage: !name.startsWith('v-') });
};
async function offline(t, ctx, v) { t.cut(v); await ctx.setOffline(v); }
const step = async (name, fn) => { try { await fn(); console.log('ok  ' + name); } catch (e) { e.message = `${name}: ${e.message}`; throw e; } };
const ready = (p) => p.evaluate(() => navigator.serviceWorker.ready.then(() => new Promise((r) => { const f = () => (navigator.serviceWorker.controller ? r() : setTimeout(f, 50)); f(); })));

const parts = {
async classroom(t) {
  const s = await open(t, 'student'), p = s.page;
  await step('learner home', async () => { await p.waitForSelector('.next'); await ready(p); await p.waitForTimeout(500); await shot(p, 'student-home'); });
  await step('works with the network cut: reload, read, finish lesson, take quiz, hand in work with a photo', async () => {
    await offline(t, s.ctx, true);
    await p.reload(); await p.waitForSelector('.next');
    await p.click('text=Grade 7 Mathematics >> nth=-1'); await p.waitForSelector('ol.list'); await shot(p, 'student-course');
    await p.click('ol >> text=Percent and money'); await p.waitForSelector('.text'); await shot(p, 'student-lesson');
    await p.click('text=I finished this lesson');
    await p.waitForSelector('h1:has-text("Assignment")');
    await p.fill('textarea', 'Soap 150 → 135');
    const png = await p.evaluate(() => { const c = document.createElement('canvas'); c.width = 3000; c.height = 2000; c.getContext('2d').fillRect(0, 0, 900, 900); return c.toDataURL('image/png').split(',')[1]; });
    await p.setInputFiles('input[type=file]', { name: 'work.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
    await p.waitForSelector('text=Photo size'); await shot(p, 'student-assignment');
    await p.click('text="Hand in"'); await p.waitForSelector('text=Saved on this device, not sent yet.');
    await p.click('.back'); await p.click('text=Quiz: Fractions');
    await p.click('label:has-text("1/6")'); await p.click('label:has-text("4/5")');
    await p.waitForTimeout(200); await p.reload(); await p.waitForSelector('.pick.chosen'); // answers survive a restart
    assert.equal(await p.locator('.pick.chosen').count(), 2);
    await p.click('text=Send my answers'); await p.waitForSelector('text=Please answer question 3');
    await p.click('label:has-text("How many equal parts there are")'); await shot(p, 'student-quiz');
    await p.click('text=Send my answers'); await p.waitForSelector('text=Your answers are saved');
    await p.click('.net'); await p.waitForSelector('text=3 items waiting'); await shot(p, 'student-outbox');
    assert.equal(t.db.get('SELECT COUNT(*) n FROM sync_ops').n, 0);
  });
  await step('everything is sent once when the network returns', async () => {
    await offline(t, s.ctx, false);
    await p.waitForSelector('text=Everything is sent.');
    assert.equal(t.db.get('SELECT COUNT(*) n FROM sync_ops').n, 3);
    await p.click('.brand'); await p.click('text=Grade 7 Mathematics >> nth=-1'); await p.click('text=Quiz: Fractions');
    await p.waitForSelector('text=You got 3 of 3'); await shot(p, 'student-result');
  });

  const te = await open(t, 'teacher'), q = te.page;
  await step('teacher takes attendance and marks work offline', async () => {
    await q.waitForSelector('text=My classes'); await ready(q); await shot(q, 'teacher-home');
    await q.click('text=Grade 7 Mathematics'); await q.waitForSelector('text=Class code'); await shot(q, 'teacher-lessons');
    await offline(t, te.ctx, true);
    await q.click('.tabs >> text=Attendance'); await q.click('text=Mark the rest as here');
    await q.click('[aria-label="Musu Kollie"] label.late'); await shot(q, 'teacher-attendance');
    await q.click('text=Save attendance'); await q.waitForSelector('text=1 to send');
    await q.click('.tabs >> text=To mark'); await q.click('summary:has-text("Musu Kollie")');
    const f = q.locator('details[open]'); await f.locator('[name=score]').fill('88'); await f.locator('[name=feedback]').fill('Well done.'); await shot(q, 'teacher-mark');
    await f.locator('text=Save mark').click(); await q.waitForSelector('text=2 to send');
    await offline(t, te.ctx, false); await q.waitForSelector('text=All saved');
    assert.equal(t.db.get("SELECT status FROM attendance WHERE user_id=? AND date=?", t.ids.student, new Date().toISOString().slice(0, 10)).status, 'late');
  });
  await step('teacher gives certificates', async () => {
    await q.click('.tabs >> text=Results'); await q.waitForSelector('text=can get a certificate'); await shot(q, 'teacher-results');
    await q.click('text=Give certificates'); await q.click('dialog >> text=Give certificates >> nth=-1'); await q.waitForSelector('a:has-text("Given")');
  });
  await step('teacher builds a quiz', async () => {
    await q.click('.tabs >> text=Lessons'); await q.click('text=Add quiz'); await q.fill('[name=title]', 'Quiz: New');
    await q.locator('fieldset input:not([type])').nth(0).fill('2 + 2 = ?');
    await q.fill('[placeholder="Answer 1"]', '4'); await q.fill('[placeholder="Answer 2"]', '5');
    await q.click('text=Save quiz'); await q.waitForSelector('text=mark which answer is correct');
    await q.click('fieldset input[type=radio] >> nth=0'); await shot(q, 'teacher-quiz'); await q.click('text=Save quiz');
    await q.waitForSelector('strong:has-text("Quiz: New")');
  });
  await step('learner sees the certificate, and the public can check it', async () => {
    await p.click('.nav >> text=Certificates'); await p.click('main .list a'); await p.waitForSelector('.cert'); await shot(p, 'certificate');
    const code = await p.textContent('.cert .code'), v = await open(t, null);
    await v.page.click('text=Check a certificate'); await v.page.fill('[name=code]', code); await v.page.click('text="Check"'); await v.page.waitForSelector('text=This certificate is real');
  });

},
async admin(t) {
  await step('admin adds people; the new person sets a password and reads the privacy notice', async () => {
    const { page: a } = await open(t, 'admin', PC); await a.waitForSelector('canvas.qr');
    const key = (await a.textContent('#key')).replaceAll(' ', ''); await shot(a, 'twostep-pc');
    await a.fill('[name=code]', codeAt(key, stepNow())); await a.click('text=Turn on two-step login');
    await a.waitForSelector('.codes li'); const spare = await a.locator('.codes li').allTextContents(); await shot(a, 'twostep-codes');
    await a.click('text=I saved my codes'); await a.waitForSelector('text=Schools and places');
    await a.click('.nav [href="#/me"]'); await a.click('text="Log out"'); await a.waitForSelector('[name=username]');
    await a.fill('[name=username]', 'admin'); await a.fill('[name=password]', PW); await a.click('text="Log in" >> nth=-1');
    await a.waitForSelector('h1:has-text("Type your code")'); await shot(a, 'twostep-login'); await a.fill('[name=code]', 'nope'); await a.click('text="Log in" >> nth=-1'); await a.waitForSelector('text=That code is not right');
    await a.fill('[name=code]', spare[0]); await a.click('text="Log in" >> nth=-1'); await a.waitForSelector('text=Schools and places'); await shot(a, 'v-admin-reports');
    await a.click('.nav >> text=People'); await a.waitForSelector('text=Add people'); await shot(a, 'v-admin-people');
    await a.click('text=Add people'); await a.fill('textarea', 'Blessing Cooper\nMoses Karnga'); await a.click('text=Make accounts');
    await a.waitForSelector('.slip'); await shot(a, 'v-admin-slips');
    const [user, pw] = await a.locator('.slip >> nth=0 >> .code2').allTextContents();
    await a.click('text=Done'); await a.waitForSelector('text=Blessing Cooper');
    await a.click('.nav >> text=Places'); await a.waitForSelector('text=Add a place');
    await a.click('.nav [href="#/me"]'); await a.click('text=Activity log'); await a.waitForSelector('text=people added');
    const { page: n } = await open(t, user, PHONE, pw); await n.waitForSelector('text=Choose your own password');
    await n.fill('[name=current]', pw); await n.fill('[name=next]', 'three big canoes'); await n.click('text=Save new password');
    await n.waitForSelector('text=Who can see it'); await shot(n, 'privacy'); await n.click('text=I understand'); await n.waitForSelector('text=Join your first class');
    await n.fill('[name=code]', 'heal77'); await n.click('text=Join class'); await n.waitForSelector('text=Preventing malaria');
  });
  await step('two-step setup on a small phone', async () => { const { page: m } = await open(t, 'school'); await m.waitForSelector('canvas.qr'); await shot(m, 'twostep-phone'); });
  await step('supervisor sees county totals', async () => {
    const { page: v } = await open(t, 'supervisor'); await v.waitForSelector('text=reports for many schools'); await v.fill('[name=code]', codeAt((await v.textContent('#key')).replaceAll(' ', ''), stepNow())); await v.click('text=Turn on two-step login'); await v.click('text=I saved my codes'); await v.waitForSelector('text=Bong County'); await shot(v, 'supervisor');
    assert.ok(!(await v.textContent('body')).includes('Musu'));
  });
},
async login(t) {
  const s = await open(t, 'student'), p = s.page;
  await p.waitForSelector('.next'); await ready(p);
  await step('logging out offline removes saved data and stays logged out', async () => {
    await offline(t, s.ctx, true); await p.click('.nav [href="#/me"]'); await p.click('text="Log out"'); await p.waitForSelector('[name=username]');
    const left = await p.evaluate(() => new Promise((r) => { const o = indexedDB.open('edu', 1); o.onsuccess = () => { const q = o.result.transaction('kv').objectStore('kv').getAllKeys(); q.onsuccess = () => r(q.result); }; }));
    assert.deepEqual(left, ['loggedOut']);
    await offline(t, s.ctx, false); await p.reload(); await p.waitForSelector('[name=username]'); await p.waitForTimeout(400); await p.reload(); await p.waitForSelector('[name=username]'); await shot(p, 'login');
  });
  await step('login on a computer', async () => { const { page: l } = await open(t, null, PC); await l.waitForSelector('.gate'); await shot(l, 'v-login-pc'); });
  await step('first open on a 2G-speed line (100 kbit/s, 400 ms delay)', async () => {
    const ctx = await browser.newContext(PHONE), g = await ctx.newPage(), cdp = await ctx.newCDPSession(g);
    await cdp.send('Network.enable'); await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 400, downloadThroughput: 12500, uploadThroughput: 6250 });
    const at = Date.now(); await g.goto(t.base); await g.waitForSelector('[name=username]'); console.log(`    login page usable after ${((Date.now() - at) / 1000).toFixed(1)} s`);
  });
},
};

const done = await Promise.allSettled(Object.values(parts).map(async (part) => { const t = await startServer(); try { await part(t); } finally { await t.stop(); } }));
await browser.close();
for (const r of done) if (r.status === 'rejected') errors.push(r.reason.stack);
if (errors.length) { console.error(errors.join('\n\n')); process.exit(1); }
console.log('All browser checks passed.');
