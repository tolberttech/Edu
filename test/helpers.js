import { randomUUID } from 'node:crypto';
import { createServer } from '../server/index.js';
import { codeAt, stepNow } from '../server/twostep.js';
import { seedDemo, DEMO_PASSWORD } from '../server/demo.js';

export const PW = DEMO_PASSWORD;
export async function start() {
  const { server, db } = createServer({});
  const ids = await seedDemo(db);
  let down = false;
  server.on('connection', (c) => down && c.destroy());
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const client = () => {
    let cookie = '';
    const call = async (method, path, body, headers = {}) => {
      const res = await fetch(base + '/api' + path, { method, headers: { 'x-edu': '1', cookie, ...headers }, body: body && JSON.stringify(body) });
      const set = res.headers.get('set-cookie');
      if (set) cookie = set.split(';')[0];
      const text = await res.text();
      let data; try { data = JSON.parse(text); } catch { data = text; }
      return { status: res.status, data, headers: res.headers };
    };
    const c = { call, get: (p, h) => call('GET', p, undefined, h), post: (p, b, h) => call('POST', p, b ?? {}, h), patch: (p, b) => call('PATCH', p, b), del: (p) => call('DELETE', p),
      op: async (type, data, extra = {}) => (await call('POST', '/sync', { now: Date.now(), ops: [{ id: randomUUID(), type, data, at: Date.now(), ...extra }] })).data.results[0] };
    return c;
  };
  const login = async (username, password = PW) => { const c = client(); const r = await c.post('/login', { username, password }); if (r.status !== 200) throw new Error('login ' + r.status);
    if (r.data.needCode) { // tests log in faster than codes change, so forget the last used one
      const u = db.get('SELECT * FROM users WHERE username = ?', username);
      db.run('UPDATE users SET totp_last = 0 WHERE id = ?', u.id);
      await c.post('/login', { username, password, code: codeAt(u.totp_secret, stepNow()) });
    } else if ((await c.get('/me')).data.needsTwoStep) {
      const { secret } = (await c.post('/me/two-step/start')).data;
      await c.post('/me/two-step/confirm', { code: codeAt(secret, stepNow()) });
    }
    return c; };
  const course = (code) => db.get('SELECT * FROM courses WHERE join_code = ?', code);
  const items = (code) => db.all('SELECT i.* FROM items i JOIN courses c ON c.id=i.course_id WHERE c.join_code=? ORDER BY position', code);
  /** Drops every connection, like a real loss of signal. (Playwright's own offline switch can leak when a service worker is running.) */
  const cut = (v) => { down = v; if (v) server.closeAllConnections(); };
  return { base, cut, db, ids, client, login, course, items, stop: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }) };
}
