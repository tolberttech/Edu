/**
 * Data layer. Two ideas:
 *  1. Reads show the copy saved on the device first, then refresh it quietly.
 *  2. Learner work, attendance and marks go into an "outbox" and are sent when there is a connection.
 */
export const state = { me: null, online: navigator.onLine, outbox: [] };
const bus = new EventTarget();
export const on = (name, fn) => bus.addEventListener(name, (e) => fn(e.detail));
const emit = (name, detail) => bus.dispatchEvent(new CustomEvent(name, { detail }));

// ---------- IndexedDB ----------
let opening;
const open = () => (opening ??= new Promise((res, rej) => {
  const r = indexedDB.open('edu', 1);
  r.onupgradeneeded = () => { r.result.createObjectStore('kv'); r.result.createObjectStore('outbox', { keyPath: 'seq', autoIncrement: true }); };
  r.onsuccess = () => res(r.result);
  r.onerror = () => rej(r.error);
}));
async function run(store, mode, fn) {
  const db = await open();
  return new Promise((res, rej) => {
    const tx = db.transaction(store, mode), req = fn(tx.objectStore(store));
    tx.oncomplete = () => res(req?.result);
    tx.onerror = tx.onabort = () => rej(tx.error);
  });
}
const kvGet = (k) => run('kv', 'readonly', (s) => s.get(k));
const kvSet = (k, v) => run('kv', 'readwrite', (s) => s.put(v, k));

// ---------- Network ----------
export class NetError extends Error { constructor() { super('No internet right now. Please try again when you are connected.'); } }
export class ApiError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

function setOnline(v) { if (state.online !== v) { state.online = v; emit('status'); } }

async function request(method, path, body, { etag, timeout = 30000 } = {}) {
  const stop = new AbortController(), timer = setTimeout(() => stop.abort(), timeout);
  try {
    let res, data;
    try {
      res = await fetch('/api' + path, {
        method, cache: 'no-store', credentials: 'same-origin', signal: stop.signal,
        headers: { 'x-edu': '1', ...(body ? { 'content-type': 'application/json' } : {}), ...(etag ? { 'if-none-match': etag } : {}) },
        body: body && JSON.stringify(body),
      });
      data = res.status === 304 ? null : await res.json();
    } catch { setOnline(false); throw new NetError(); }
    setOnline(true);
    if (res.status === 401 && path !== '/login') await sessionEnded();
    if (!res.ok && res.status !== 304) throw new ApiError(res.status, data.error);
    return { status: res.status, data, etag: res.headers.get('etag') };
  } finally { clearTimeout(timer); }
}

let staleBefore = 0;
const cacheKey = (path) => `${state.me.id}|${path}`;

async function refresh(path, cached) {
  const key = cacheKey(path), r = await request('GET', path, null, { etag: cached?.etag });
  if (!state.me || key !== cacheKey(path)) throw new NetError(); // logged out while waiting
  const entry = r.status === 304 ? { ...cached, at: Date.now() } : { data: r.data, etag: r.etag, at: Date.now() };
  await kvSet(key, entry);
  return { entry, changed: r.status !== 304 };
}
/** Returns saved data at once when we have it, and announces 'data' if a newer copy arrives. */
export async function get(path) {
  const cached = await kvGet(cacheKey(path));
  if (cached && cached.at > staleBefore) {
    refresh(path, cached).then((r) => r.changed && emit('data'), () => {});
    return cached.data;
  }
  try { return (await refresh(path, cached)).entry.data; }
  catch (e) { if (cached && e instanceof NetError) return cached.data; throw e; }
}
export const savedAt = async (path) => (await kvGet(cacheKey(path)))?.at ?? null;
/** For data that should not be kept on the device, such as search results. */
export const getLive = async (path) => (await request('GET', path)).data;
/** Needs a connection. */
export async function send(method, path, body = {}) {
  const r = await request(method, path, body, { timeout: 60000 });
  staleBefore = Date.now();
  return r.data;
}

// ---------- Drafts (saved while typing) ----------
export const draft = {
  get: (id) => kvGet(`${state.me.id}|draft|${id}`),
  set: (id, v) => kvSet(`${state.me.id}|draft|${id}`, v),
  clear: (id) => run('kv', 'readwrite', (s) => s.delete(`${state.me.id}|draft|${id}`)),
};

// ---------- Outbox ----------
const newId = () => (crypto.randomUUID ? crypto.randomUUID() : [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join(''));
async function loadOutbox() {
  state.outbox = state.me ? (await run('outbox', 'readonly', (s) => s.getAll())).filter((o) => o.uid === state.me.id) : [];
  emit('status');
}
export const waiting = () => state.outbox.filter((o) => !o.error);
export const problems = () => state.outbox.filter((o) => o.error);

/**
 * Saves work on the device, then tries to send it. Resolves to the server's answer,
 * or null when the work is safely saved but not sent yet.
 */
export async function submit(type, data, { courseId, label }) {
  const op = { id: newId(), uid: state.me.id, type, data, courseId, label, at: Date.now() };
  await run('outbox', 'readwrite', (s) => s.add(op));
  navigator.storage?.persist?.().catch(() => {});
  await loadOutbox();
  const answer = new Promise((res) => results.set(op.id, res));
  flush();
  const r = await Promise.race([answer, new Promise((res) => setTimeout(res, 10000, null))]);
  results.delete(op.id);
  emit('data');
  return r;
}
const results = new Map();
const giveUp = () => { for (const res of results.values()) res(null); };

let flushing = false;
export async function flush() {
  if (flushing || !state.me) return;
  flushing = true;
  let sent = false;
  try {
    for (let list = waiting(); list.length; list = waiting()) {
      const batch = []; let size = 0;
      for (const o of list) {
        size += JSON.stringify(o.data).length;
        if (batch.length && (size > 900000 || batch.length >= 20)) break;
        batch.push(o);
      }
      const r = await request('POST', '/sync', { now: Date.now(), ops: batch.map(({ id, type, data, at }) => ({ id, type, data, at })) }, { timeout: 170000 });
      let later = false;
      for (const [i, res] of r.data.results.entries()) {
        const o = batch[i];
        if (res.retry) { later = true; continue; }
        await run('outbox', 'readwrite', (s) => (res.ok ? s.delete(o.seq) : s.put({ ...o, error: res.error })));
        results.get(o.id)?.(res);
        sent = true;
      }
      await loadOutbox();
      if (later) break;
    }
  } catch { /* still saved; the next flush will try again */ }
  finally {
    flushing = false;
    giveUp();
    if (sent) { staleBefore = Date.now(); emit('data'); }
  }
}
export async function dismiss(op) { await run('outbox', 'readwrite', (s) => s.delete(op.seq)); await loadOutbox(); emit('data'); }

// ---------- Session ----------
const OFFLINE_DAYS = 14;
async function wipe() {
  await run('kv', 'readwrite', (s) => s.clear());
  await window.caches?.delete('files');
}
async function sessionEnded() {
  if (!state.me) return;
  // An expired login or a switched-off account also clears what this device had saved. Unsent work stays.
  state.me = null;
  await wipe();
  await loadOutbox();
  emit('session');
}
export async function refreshMe() {
  const { data } = await request('GET', '/me');
  state.me = data;
  await kvSet('me', { me: data, at: Date.now() });
  await loadOutbox();
}
/** Opens the app from saved data, so it works with no connection at all. */
export async function boot() {
  if (await kvGet('loggedOut')) {
    try { await request('POST', '/logout', {}); } catch (e) { if (e instanceof NetError) return; }
    await run('kv', 'readwrite', (s) => s.delete('loggedOut'));
    return;
  }
  const saved = await kvGet('me');
  if (saved && Date.now() - saved.at < OFFLINE_DAYS * 86400e3) {
    state.me = saved.me;
    await loadOutbox();
    refreshMe().then(() => { emit('status'); if (state.me.needsTwoStep) emit('data'); flush(); }, () => {});
  } else {
    if (saved) await wipe();
    // The cookie may still be good even if this device was cleared.
    await refreshMe().catch(() => {});
  }
}
/** Resolves to false when the password was right but a two-step code is needed. */
export async function login(username, password, code) {
  const { data } = await request('POST', '/login', { username, password, code });
  if (data.needCode) return false;
  await wipe(); // never show one person's saved data to another
  await refreshMe();
  flush();
  return true;
}
export async function logout() {
  // Logging out must work offline too, for shared phones. The server is told at the next connection.
  let told = true;
  try { await request('POST', '/logout', {}); } catch (e) { if (!(e instanceof NetError)) throw e; told = false; }
  state.me = null;
  await wipe();
  if (!told) await kvSet('loggedOut', true);
  await loadOutbox();
  emit('session');
}

addEventListener('online', () => { setOnline(true); flush(); });
addEventListener('offline', () => setOnline(false));
document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && flush());
setInterval(() => waiting().length && document.visibilityState === 'visible' && flush(), 45000);
