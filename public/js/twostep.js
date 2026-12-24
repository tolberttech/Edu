import { h, btn, field, form, downloadFile, toast } from './ui.js';
import { send, refreshMe } from './store.js';
import { qr } from './qr.js';

export const codeInput = () => h('input', { name: 'code', cls: 'code', autocomplete: 'one-time-code', autocapitalize: 'characters', spellcheck: 'false', maxlength: 14 });

/** Scan or type the key, prove it with a code, then save the backup codes. */
export function setup({ secret, uri }, after) {
  const box = h('div', { cls: 'stack' });
  box.append(
    h('p', null, 'You need a free authenticator app on your phone, such as Google Authenticator or Microsoft Authenticator. It works without internet.'),
    h('h2', null, '1. Add Liberia Learns to the app'),
    h('p', null, 'In the authenticator app, press + and scan this picture.'), qr(uri, 'QR code for your authenticator app'),
    h('p', null, h('a', { cls: 'btn line', href: uri }, 'Using this phone? Open the app')),
    h('p', { cls: 'soft' }, 'Or type this key in the app: ', h('span', { cls: 'code2', id: 'key' }, secret.match(/.{4}/g).join(' '))),
    h('h2', null, '2. Type the code it shows'),
    form({ submitLabel: 'Turn on two-step login', busy: 'Checking…', onsubmit: async (d) => {
      const { backupCodes } = await send('POST', '/me/two-step/confirm', d);
      box.replaceChildren(...backup(backupCodes, async () => { await refreshMe(); toast('Two-step login is on.'); after(); }));
      box.querySelector('h2').scrollIntoView({ block: 'center' });
    } }, field('6-digit code', Object.assign(codeInput(), { inputMode: 'numeric' }))));
  return box;
}
function backup(codes, done) {
  return [h('h2', null, 'Save your backup codes'), h('p', { cls: 'note warn' }, 'If you lose your phone, one of these codes lets you log in. Each works once. They will not be shown again. Keep them on paper in a safe place, not with your password.'),
    h('ul', { cls: 'codes' }, codes.map((c) => h('li', { cls: 'code2' }, c))),
    h('div', { cls: 'row noprint' }, btn('I saved my codes', async () => { try { await done(); } catch (e) { toast(e.message); } }), btn('Print', () => print(), 'line'),
      btn('Download', () => downloadFile('backup-codes.txt', 'text/plain', `Liberia Learns backup codes. Each works once.\r\n\r\n${codes.join('\r\n')}\r\n`), 'line'))];
}
