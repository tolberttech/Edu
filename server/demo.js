import { hashPassword } from './auth.js';
import { uuid } from './util.js';

/** Made-up people and places for trying the app. Nothing here is a real institution or person. */
export const DEMO_PASSWORD = 'palm-river-42';
// username, name, role, place (0 = school, 1 = training centre), county for supervisors
export const DEMO_USERS = [
  ['student', 'Musu Kollie', 'student', 0], ['teacher', 'James Flomo', 'teacher', 0], ['trainer', 'Hawa Sirleaf', 'trainer', 1],
  ['admin', 'Patience Weah', 'admin'], ['school', 'Emmanuel Dolo', 'admin', 0], ['supervisor', 'Comfort Gaye', 'supervisor', undefined, 'Bong'], ['trainee', 'Prince Nyan', 'student', 1],
  ['s1', 'Alfred Kpadeh', 'student', 0], ['s2', 'Bendu Massaquoi', 'student', 0], ['s3', 'Decontee Toe', 'student', 0], ['s4', 'Fatu Kamara', 'student', 0],
  ['s5', 'Joseph Suah', 'student', 0], ['s6', 'Korto Mulbah', 'student', 0], ['s7', 'Saah Tamba', 'student', 0], ['s8', 'Tenneh Gbessay', 'student', 0],
  ['t1', 'Augustine Wleh', 'student', 1], ['t2', 'Garmai Yarkpawolo', 'student', 1], ['t3', 'Oretha Doe', 'student', 1],
];

const q = (text, options, answer) => ({ text, options, answer });
const COURSES = [
  {
    owner: 'teacher', place: 0, kind: 'school', title: 'Grade 7 Mathematics', summary: 'Fractions, percent and money, using examples from the market.', code: 'MATH77', pass: 60, att: 75,
    items: [
      ['lesson', 'What is a fraction?', `A fraction is a part of something whole.

# Sharing bread
You have one loaf of bread. You cut it into **4 equal parts** and eat 1 part. You ate one-fourth of the bread. We write it as 1/4.

- The bottom number (4) tells how many equal parts there are.
- The top number (1) tells how many parts you have.

# The parts must be equal
If one piece is bigger than the others, we cannot call each piece 1/4.

# Try it
Fold a sheet of paper in half, then in half again. Open it. How many parts do you see? Shade 3 of them. You have shaded 3/4 of the paper.`],
      ['lesson', 'Adding fractions with the same bottom number', `When the bottom numbers are the same, add only the top numbers.

# Example
Ma Hawa sold 2/8 of her rice in the morning and 3/8 in the afternoon.

2/8 + 3/8 = 5/8

She sold **5/8** of her rice that day.

# Remember
- Add the top numbers.
- Keep the bottom number the same.
- Do not add the bottom numbers.`],
      ['quiz', 'Quiz: Fractions', 'Take your time. You can use paper to work.', [
        q('You cut a pineapple into 6 equal parts and eat 1. How much did you eat?', ['1/5', '1/6', '6/1', '5/6'], 1),
        q('What is 1/5 + 3/5?', ['4/10', '4/5', '3/5', '3/25'], 1),
        q('In the fraction 3/4, what does the 4 tell you?', ['How many parts you have', 'How many equal parts there are', 'How many people are sharing'], 1)]],
      ['lesson', 'Percent and money', `Percent means "out of 100". So 10 percent (10%) is 10 out of every 100.

# Example at the market
A bag costs 2,000 Liberian dollars. The seller takes off 10%.

1. Find 1%: 2,000 ÷ 100 = 20
2. Find 10%: 20 × 10 = 200
3. Take it off: 2,000 - 200 = **1,800**

You pay 1,800 Liberian dollars.`],
      ['assignment', 'Assignment: Prices at the market', 'Go to a market or shop near you. Write down the price of 3 things.\n\nFor each one, work out the new price if the seller takes off 10%. Show your work.\n\nYou can type your answer, or write it on paper and take a photo.'],
    ],
  },
  {
    owner: 'teacher', place: 0, kind: 'school', title: 'Grade 7 Health Science', summary: 'Keeping ourselves and our families well.', code: 'HEAL77', pass: 60, att: 0,
    items: [
      ['lesson', 'Preventing malaria', `Malaria is spread by the bite of some mosquitoes. These mosquitoes bite mostly at night.

# Protect your family
- Sleep under a treated mosquito net every night.
- Empty standing water from tires, cans and buckets.
- Wear long sleeves in the evening.

# When someone has fever
Go to the clinic for a test **the same day**. Young children and pregnant women can get very sick quickly.`],
      ['quiz', 'Quiz: Malaria', '', [
        q('How do people usually get malaria?', ['Eating mangoes', 'Mosquito bites', 'Cold water', 'Walking in the rain'], 1),
        q('What should you do when a child has fever?', ['Wait one week', 'Go to the clinic the same day for a test', 'Give any tablet you have at home'], 1)]],
    ],
  },
  {
    owner: 'trainer', place: 1, kind: 'training', title: 'Good Record Keeping for Public Offices', summary: 'A short course for clerks and office staff on filing, tracking and protecting records.', code: 'RECRD2', pass: 70, att: 80,
    items: [
      ['lesson', 'Why records matter', `A record shows what was decided, who decided it, and when. Good records help the public trust an office.

# A good record is
- **Complete**: nothing important is missing.
- **Correct**: the facts were checked.
- **Easy to find**: anyone allowed to see it can find it in a few minutes.
- **Safe**: only the right people can open it.`],
      ['lesson', 'A simple filing system', `You do not need a computer to file well. You need one rule that everyone follows.

# Name every file the same way
Year, then subject, then number. For example: **2026 / Staff leave / 014**

# Keep a file register
Each time a file leaves the cabinet, write down:
1. The file name
2. Who took it
3. The date it went out
4. The date it came back`],
      ['quiz', 'Quiz: Record keeping', '', [
        q('A file left the cabinet. What should you do first?', ['Nothing', 'Write it in the file register', 'Make a new file'], 1),
        q('Which file name follows the rule?', ['Leave papers new', '2026 / Staff leave / 014', 'Misc 2'], 1),
        q('Who should be able to open a staff medical record?', ['Anyone in the building', 'Only people whose job needs it', 'Visitors who ask politely'], 1)]],
      ['assignment', 'Assignment: Improve one file drawer', 'Choose one drawer in your office. Rename its files using the rule from Lesson 2.\n\nWrite 5 to 10 lines: what was hard, and how long it now takes to find a file. Do not include any private information from the files.'],
    ],
  },
];

export async function seedDemo(db) {
  const now = Date.now(), DAY = 86400e3, hash = await hashPassword(DEMO_PASSWORD), ids = {};
  const day = (n) => new Date(now + n * DAY).toISOString().slice(0, 10);
  db.tx(() => {
    const places = [['Demo Community School, Gbarnga', 'school', 'Bong'], ['Demo Training Centre, Monrovia', 'training centre', 'Montserrado']].map(([n, t, c]) => {
      const id = uuid(); db.run('INSERT INTO institutions VALUES(?,?,?,?,?)', id, n, t, c, now); return id;
    });
    for (const [username, name, role, place, county] of DEMO_USERS) {
      ids[username] = uuid();
      db.run('INSERT INTO users(id,username,name,role,institution_id,county,phone,password_hash,must_change,active,privacy_at,last_seen,created_at) VALUES(?,?,?,?,?,?,?,?,0,1,?,?,?)', ids[username], username, name, role, place === undefined ? null : places[place], county ?? null, null, hash, now, now - 3 * DAY, now - 60 * DAY);
    }
    COURSES.forEach((c, ci) => {
      const cid = uuid(), itemIds = [];
      db.run('INSERT INTO courses VALUES(?,?,?,?,?,?,?,?,?,?,?,?)', cid, c.title, c.summary, c.kind, places[c.place], ids[c.owner], c.code, 'published', c.pass, c.att, ci, now - (30 - ci) * DAY);
      c.items.forEach(([type, title, body, qs], i) => {
        const id = uuid(); itemIds.push(id);
        db.run('INSERT INTO items VALUES(?,?,?,?,?,?,?,?,?,NULL,1)', id, cid, i + 1, type, title, body, qs ? JSON.stringify(qs) : null, 3, type === 'assignment' ? day(5) : null);
      });
      const learners = DEMO_USERS.filter((u) => u[2] === 'student' && u[3] === c.place).map((u) => u[0]);
      learners.forEach((u, li) => {
        db.run('INSERT INTO enrolments VALUES(?,?,?)', cid, ids[u], now - 28 * DAY);
        const upto = u === 'student' ? 2 : u === 'trainee' ? 1 : (li * 3 + ci) % (c.items.length + 1);
        c.items.slice(0, upto).forEach(([type, , , qs], i) => {
          const at = now - (20 - i * 3) * DAY;
          if (type === 'lesson') db.run('INSERT INTO completions VALUES(?,?,?,?)', itemIds[i], ids[u], at, at);
          if (type === 'quiz') {
            const answers = qs.map((x, k) => (li % 3 === 0 && k === 0 ? 0 : x.answer)), score = answers.filter((a, k) => a === qs[k].answer).length;
            db.run('INSERT INTO attempts VALUES(?,?,?,?,?,?,?,?)', uuid(), itemIds[i], ids[u], JSON.stringify(answers), score, qs.length, at, at);
          }
          if (type === 'assignment') {
            const marked = li % 2 === 0;
            db.run('INSERT INTO submissions VALUES(?,?,?,NULL,?,?,?,?,?,?)', itemIds[i], ids[u], c.kind === 'school'
              ? 'Soap 150 → 135\nOne cup rice 100 → 90\nCooking oil 400 → 360\nI found 10% first, then took it away.'
              : 'The hardest part was agreeing on one name for each subject. Before, it took about 15 minutes to find a file. Now it takes 2 minutes.',
              at, at + (li % 3) * DAY, marked ? 85 : null, marked ? 'Good work. Your steps are clear.' : null, marked ? ids[c.owner] : null, marked ? at + 4 * DAY : null);
          }
        });
        if (c.att) for (let d = 1; d <= 8; d++) {
          const r = (li * 7 + d * 3) % 11, status = r === 0 ? 'absent' : r === 1 ? 'late' : r === 2 && li % 2 ? 'excused' : 'present';
          db.run('INSERT INTO attendance VALUES(?,?,?,?,?,?)', cid, day(-d * 2), ids[u], status, ids[c.owner], now - d * 2 * DAY);
        }
      });
    });
  });
  return ids;
}
