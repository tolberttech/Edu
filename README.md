# Liberia Learns

A simple learning and training platform for schools and public-service training in Liberia. It runs on small phones and old computers, keeps working when the internet drops, and sends the work when the connection returns.

"Liberia Learns" is a working name. This is not an official government product.

## Try it

You need [Node.js](https://nodejs.org) 22.13 or newer. There is nothing else to install.

```sh
npm run demo      # makes sample data (again, from scratch) and starts http://localhost:3000
```

Every demo account uses the password `palm-river-42`. The admin and supervisor accounts also ask you to set up two-step login, so have an authenticator app ready.

| Username | Role | What to look at |
|---|---|---|
| `student` | Student | Continue a lesson, take a quiz, hand in work with a photo |
| `teacher` | Teacher | Lessons, attendance, marking, results, certificates |
| `trainer` | Trainer | The same tools for a public-office training |
| `school` | Admin of one school | Adds people for that school only |
| `admin` | Platform admin | All schools, people, reports, activity log |
| `supervisor` | Supervisor, Bong County | Totals for one county, with no learner names |

To see offline mode: log in as `student`, stop the server, then keep learning. Start it again with `DB_FILE=data/demo.db npm start` and the work is sent.

## Put it online

1. Get a small Linux server and a domain name. **HTTPS is required**: browsers only allow offline mode on secure sites, including on a school's own network.
2. Create the first admin. The command prints a temporary password.
   ```sh
   npm run admin -- <username> "<Full Name>"
   ```
3. Start the app. Use systemd or similar to keep it running.
   ```sh
   NODE_ENV=production TRUST_PROXY=1 npm start
   ```
4. Put [Caddy](https://caddyserver.com) in front. It gets the HTTPS certificate for you.
   ```
   learn.example.org {
     reverse_proxy 127.0.0.1:3000
   }
   ```
5. Log in, then: **Places** → add a school. **People** → add a class list and print the password slips.

**Admin or supervisor lost their phone?** They can log in with a backup code. If those are lost too, a platform admin opens **People** → the person → **Reset two-step login**. If a platform admin is locked out and there is no other one, run the `npm run admin` command from step 2 again on the server with the same username: it gives a new password and resets two-step login. The server's clock must be right, or codes will be refused.

| Setting | Default | Meaning |
|---|---|---|
| `PORT`, `HOST` | `3000`, `127.0.0.1` | Where the app listens |
| `DB_FILE` | `data/edu.db` | The database: one file holds everything, photos included |
| `NODE_ENV=production` | off | Secure cookies and HSTS. Login then works only over HTTPS |
| `TRUST_PROXY=1` | off | Read the visitor's address from the proxy. Set it only when a proxy is in front |

**Backups:** run `npm run backup` every day and copy the new file in `backups/` to another place. To restore, stop the app, remove `data/edu.db-wal` and `data/edu.db-shm`, put the backup at `data/edu.db`, and start again. Backups hold personal data and the keys for two-step login, and are not encrypted. A person erased from the app is still in older backups, so delete those on a schedule.

## How offline works

- The app (about 45 KB) and every course a person has joined are saved on the device. Lesson pictures are saved with one tap, which shows the size first.
- Pages show the saved copy at once, then check for changes. If nothing changed, almost no data is used.
- Finished lessons, quiz answers, assignments, attendance and marks go into a queue on the device. Each has its own id, and the server applies each id only once, so resending is safe.
- Quiz answer keys stay on the server until the learner passes or has no tries left. A quiz taken offline is therefore scored after it is sent.
- If two people save attendance for the same day, the newest mark for each learner wins. Wrong device clocks are corrected.
- If the server cannot accept something (for example, the course closed), the learner sees the reason and keeps their text until they remove it.
- Work is sent while the app is open, not in the background.
- These need internet: logging in, joining a class, building lessons, managing people, giving certificates.

## Security

- Passwords are hashed with scrypt. Wrong tries are limited per person and per connection.
- Sessions use HttpOnly, SameSite=Strict cookies. Only a hash is stored. They end after 14 days without use, and a password change or reset ends all of them.
- Admins and supervisors must use two-step login: a password, then a 6-digit code from an authenticator app. Codes and backup codes work once.
- New accounts must replace the temporary password. There is no open sign-up.
- Strict content security policy, protection against requests from other sites, and typed text is never treated as HTML.
- Photos are checked by content, made smaller on the phone (which also removes the location), and shown only to people allowed to see them.
- All permission rules are in one file: `server/access.js`.
- Important actions are written to an activity log.

## Privacy

- The app asks for a name and nothing else. A phone number is optional.
- Supervisors see totals only. In a very small school, totals can still hint at one person's results.
- People can download their data. Admins can erase a person: name, phone, written work and photos go, while scores stay in the totals without a name.
- Logging out clears saved lessons and pages from the device. Work not yet sent stays until that person logs in there again.
- Data saved on a device, and the database file, are not encrypted by the app. Use screen locks and disk encryption.

## Before real use

- Have someone independent test the security, and get legal advice on data protection and on consent for children.
- Have at least two platform admins, so one can help the other after a lost phone.
- Try it with a few real classes and phones. Tests here used Chromium only.
- One server and one database file fit a pilot or a county. In a test with 30,000 learners, pages took under 0.1 seconds of server time and the national report about 1 second.

## For developers

```
server/   index.js (HTTP)  api.js (routes)  access.js (permissions)  twostep.js  sync.js (offline queue)  db.js (tables)
public/   app.css  sw.js  js/store.js (saved data and queue)  js/ui.js  js/learn.js  js/teach.js  js/admin.js  js/twostep.js  js/qr.js
```

No build step and no packages. `npm test` runs the server tests. `npm run test:browser` drives the app in Chromium and needs Playwright; if it is installed elsewhere, set `PLAYWRIGHT_FROM` to that folder, ending with `/`. GitHub runs both on every pull request and every change to `main` (`.github/workflows/tests.yml`).
