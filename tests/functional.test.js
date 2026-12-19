// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Baptiste Le Duc <baptiste.leduc@etik.com>
// Functional tests: the extension scripts against a fake mailbox
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { mailbox, fakeMessenger, loadScripts, openPage, settle, plain } = require('./fake');
// Arrays made by the scripts have the prototypes of their context
const eq = (actual, expected, msg) => assert.deepEqual(plain(actual), plain(expected), msg);

// The series of the displayed message, with its replies and versions
async function series(displayed, opts = {}, mails = mailbox()) {
  const fake = fakeMessenger(mails, { displayed, ...opts });
  const ctx = loadScripts(['series.js'], { messenger: fake.messenger });
  const s = await ctx.findSeries(fake.byHeader(displayed));
  await ctx.loadReplies(s);
  const versions = await ctx.findVersions(s);
  return { s, versions, fake };
}
const ids = msgs => msgs.map(m => m.headerMessageId);

test('series: the patches in patch order, from any message of the series', async () => {
  for (const from of ['c1@x', 'p1@x', 'p2@x', 'r1@x']) {
    const { s } = await series(from);
    assert.equal(s.root, 'c1@x', from);
    assert.equal(s.key, 'PATCH/2', from);
    eq(
      s.patches.map(p => [p.n, p.msg.headerMessageId, p.total]),
      [
        [0, 'c1@x', 2],
        [1, 'p1@x', 2],
        [2, 'p2@x', 2],
      ],
      from,
    );
  }
});

test('series: a patch dated hours before its cover letter, from any message', async () => {
  // A time zone set wrong: the clock 12 hours behind
  const mails = mailbox();
  mails.find(m => m.headerMessageId === 'p2@x').date = '2025-12-31T22:00:00Z';
  for (const from of ['c1@x', 'p1@x', 'p2@x', 'r1@x']) {
    const { s } = await series(from, {}, mails);
    eq(ids(s.patches.map(p => p.msg)), ['c1@x', 'p1@x', 'p2@x'], from);
  }
});

test('series: from a reply whose oldest parent is not in the folder, or with only In-Reply-To', async () => {
  const mails = mailbox();
  // References starting with a message archived elsewhere, or cut short
  mails.push({
    headerMessageId: 'a1@x',
    subject: 'Re: [PATCH 1/2] foo: add bar',
    author: 'Bob <bob@example.com>',
    date: '2026-01-04T10:00:00Z',
    references: ['archived@x', 'c1@x', 'p1@x'],
  });
  // An answer to a review, with no References: one parent up at a time
  mails.push({
    headerMessageId: 'a2@x',
    subject: 'Re: [PATCH 1/2] foo: add bar',
    author: 'Bob <bob@example.com>',
    date: '2026-01-04T11:00:00Z',
    inReplyTo: 'r1@x',
  });
  for (const from of ['a1@x', 'a2@x']) {
    const { s } = await series(from, {}, mails);
    assert.equal(s.root, 'c1@x', from);
    eq(ids(s.patches.map(p => p.msg)), ['c1@x', 'p1@x', 'p2@x'], from);
  }
});

test('series: from a reply whose cover letter is not in the folder', async () => {
  // The patches Cc'd to the maintainer, the cover letter only to the list
  const mails = mailbox().filter(m => m.headerMessageId !== 'c1@x');
  // The answer to the review 4 days later
  mails.find(m => m.headerMessageId === 'r2@x').date = '2026-01-05T11:30:00Z';
  for (const from of ['r1@x', 'r2@x']) {
    // The ack on the cover letter is not taken for it
    const { s } = await series(from, {}, mails);
    eq(ids(s.patches.map(p => p.msg)), ['p1@x', 'p2@x'], from);
  }
});

test('series: a patch sent in reply to an older series whose cover letter is not in the folder', async () => {
  // A new series, its cover letter only on the list, sent in reply to patch 1
  // of an older one with the same key
  const mails = mailbox().filter(m => m.headerMessageId !== 'c1@x');
  for (const n of [1, 2])
    mails.push({
      headerMessageId: `n${n}@x`,
      subject: `[PATCH ${n}/2] foo: add baz`,
      author: 'Ann Author <ann@example.com>',
      date: `2026-02-01T10:0${n}:00Z`,
      references: ['c1@x', 'p1@x', 'n0@x'],
    });
  for (const from of ['n1@x', 'n2@x']) {
    const { s } = await series(from, {}, mails);
    eq(ids(s.patches.map(p => p.msg)), ['n1@x', 'n2@x'], from);
  }
});

test('series: a cover letter sent in reply to a message not in the folder', async () => {
  // v2 sent in reply to the v1 cover letter, archived
  const mails = mailbox().filter(m => m.headerMessageId !== 'c1@x');
  for (const m of mails.filter(m => ['c2@x', 'q1@x'].includes(m.headerMessageId)))
    m.references = ['c1@x', ...(m.references || [])];
  for (const from of ['c2@x', 'q1@x']) {
    const { s } = await series(from, {}, mails);
    eq(ids(s.patches.map(p => p.msg)), ['c2@x', 'q1@x'], from);
  }
});

test('series: an In-Reply-To of thousands of "<" read at once', async () => {
  // Never closed: a regex for the Message-IDs backtracked on it for seconds
  const mails = mailbox();
  mails.find(m => m.headerMessageId === 'r1@x').headers = { 'in-reply-to': ['<'.repeat(100000)] };
  const start = performance.now();
  const { s } = await series('r1@x', {}, mails);
  assert.ok(performance.now() - start < 1000);
  eq(ids(s.patches.map(p => p.msg)), ['c1@x', 'p1@x', 'p2@x']);
});

test('series: a cover letter with a mistyped subject is still the root', async () => {
  const mails = mailbox();
  mails.find(m => m.headerMessageId === 'c1@x').subject = '[PATCH] 0/2] foo: add bar';
  const { s } = await series('p2@x', {}, mails);
  assert.equal(s.root, 'c1@x');
  eq(
    s.patches.map(p => p.msg.headerMessageId),
    ['p1@x', 'p2@x'],
  );
});

test('series: a v2 sent in reply to a v1 message is not rooted there', async () => {
  // git send-email --in-reply-to, without a cover letter: to the v1 cover
  // letter or to a review of v1
  for (const parent of [['c1@x'], ['c1@x', 'p1@x', 'r1@x']]) {
    const mails = mailbox().filter(m => m.headerMessageId !== 'c2@x');
    mails.find(m => m.headerMessageId === 'q1@x').references = parent;
    mails.push({
      headerMessageId: 'q2@x',
      subject: '[PATCH v2 2/2] foo: add bar',
      author: 'Ann Author <ann@example.com>',
      date: '2026-02-01T10:02:00Z',
      references: [...parent, 'q1@x'],
    });
    for (const from of ['q1@x', 'q2@x']) {
      const { s } = await series(from, {}, mails);
      assert.equal(s.root, 'q1@x', `${parent} ${from}`);
      eq(ids(s.patches.map(p => p.msg)), ['q1@x', 'q2@x'], `${parent} ${from}`);
    }
  }
});

test('series: another series with the same prefix is left out', async () => {
  const { s } = await series('p1@x');
  assert.ok(!s.patches.some(p => p.msg.headerMessageId === 'o1@x'));
});

test('series: a reply without "Re: " is not taken for its patch', async () => {
  const { s } = await series('r3@x');
  assert.equal(s.patches[1].msg.headerMessageId, 'p1@x');
});

test('series: without a cover letter, patch 1 is the root', async () => {
  const mails = mailbox().filter(m => m.headerMessageId !== 'c2@x');
  mails.push({
    headerMessageId: 'q2@x',
    subject: '[PATCH v2 2/2] foo: add bar',
    author: 'Ann Author <ann@example.com>',
    date: '2026-02-01T10:02:00Z',
    references: ['q1@x'],
  });
  mails.find(m => m.headerMessageId === 'q1@x').references = undefined;
  const { s } = await series('q2@x', {}, mails);
  assert.equal(s.root, 'q1@x');
  eq(
    s.patches.map(p => p.n),
    [1, 2],
  );
});

test('replies: nested by In-Reply-To, other threads left out', async () => {
  const { s } = await series('p1@x');
  const [cover, p1, p2] = s.patches;
  eq(ids(p1.replies), ['r1@x', 'r2@x', 'r3@x']);
  eq(
    p1.replies.map(r => r.parent),
    ['p1@x', 'r1@x', 'p1@x'],
  );
  eq(ids(cover.replies), ['r4@x']);
  eq(p2.replies, []);
});

test('replies: the review tags, quoted ones and other threads left out', async () => {
  const { s } = await series('p1@x');
  const [cover, p1, p2] = s.patches;
  eq(
    p1.tags.map(t => [t.type, t.name]),
    [['R-b', 'Jane Doe']],
  );
  eq(
    cover.tags.map(t => [t.type, t.name]),
    [['A-b', 'Bob']],
  );
  eq(p2.tags, []);
});

test('versions: v1 and v2 find each other', async () => {
  eq(ids((await series('p1@x')).versions), ['c2@x']);
  eq(ids((await series('q1@x')).versions), ['c1@x']);
});

test('versions: a v2 sent in reply to the v1 cover letter is a series of its own', async () => {
  // git send-email --in-reply-to=<v1 cover>
  const mails = mailbox();
  for (const m of mails) {
    if (m.headerMessageId === 'c2@x') m.references = ['c1@x'];
    if (m.headerMessageId === 'q1@x') m.references = ['c1@x', 'c2@x'];
  }
  for (const from of ['c2@x', 'q1@x']) {
    const { s, versions } = await series(from, {}, mails);
    assert.equal(s.root, 'c2@x', from);
    eq(
      s.patches.map(p => p.msg.headerMessageId),
      ['c2@x', 'q1@x'],
      from,
    );
    eq(ids(versions), ['c1@x'], from);
  }
  const { s } = await series('p1@x', {}, mails);
  eq(
    s.patches.map(p => p.msg.headerMessageId),
    ['c1@x', 'p1@x', 'p2@x'],
  );
});

test('versions: found when the list tags the subject', async () => {
  const mails = mailbox();
  for (const m of mails) m.subject = m.subject.replace(/^(Re: )?/, '$1[foo-devel] ');
  const { s, versions } = await series('p1@x', {}, mails);
  eq(
    s.patches.map(p => p.n),
    [0, 1, 2],
  );
  eq(ids(versions), ['c2@x']);
});

test('replies: a message that cannot be downloaded is left out, not fatal', async () => {
  const mails = mailbox();
  mails.find(m => m.headerMessageId === 'r1@x').offline = true;
  const { s } = await series('p1@x', {}, mails);
  eq(
    s.patches.map(p => p.n),
    [0, 1, 2],
  );
  eq(ids(s.patches[1].replies), ['r2@x', 'r3@x']);
});

test('series: one search for the patches and their replies, after the root', async () => {
  const fake = fakeMessenger(mailbox(), { displayed: 'p1@x' });
  const ctx = loadScripts(['series.js'], { messenger: fake.messenger });
  const s = await ctx.findSeries(fake.byHeader('p1@x'));
  await ctx.loadReplies(s);
  eq(
    fake.calls.queries.map(q => q.headerMessageId || q.subject),
    ['c1@x', '/2]'],
  );
  eq(ids(s.patches[1].replies), ['r1@x', 'r2@x', 'r3@x']);
});

test('series: a 1000-patch series takes as many searches as a small one', async () => {
  // A cover letter, 1000 patches and a review of every tenth, among 1000
  // messages of another list
  const mails = [];
  const at = s => new Date(Date.UTC(2026, 5, 1, 10, 0, s)).toISOString();
  const subject = n => `[PATCH v2 ${String(n).padStart(4, '0')}/1000] big: change ${n}`;
  for (let n = 0; n <= 1000; n++) {
    mails.push({
      headerMessageId: `s${n}@x`,
      subject: subject(n),
      author: 'Ann Author <ann@example.com>',
      date: at(n),
      references: n ? ['s0@x'] : undefined,
    });
    if (n % 10 === 0 && n)
      mails.push({
        headerMessageId: `r${n}@x`,
        subject: `Re: ${subject(n)}`,
        author: 'Jane Doe <jane@example.com>',
        date: at(2000 + n),
        references: ['s0@x', `s${n}@x`],
        body: 'Reviewed-by: Jane Doe <jane@example.com>\n',
      });
    mails.push({
      headerMessageId: `o${n}@x`,
      subject: `[PATCH ${n % 9}/8] other: change ${n}`,
      author: 'Bob <bob@example.com>',
      date: at(n),
      folder: 'other',
    });
  }
  const { s, fake } = await series('s500@x', {}, mails);
  assert.equal(s.patches.length, 1001);
  eq(
    s.patches.filter(p => p.replies.length).map(p => p.n),
    Array.from({ length: 100 }, (_, i) => 10 * (i + 1)),
  );
  eq(s.patches[10].tags, [{ type: 'R-b', name: 'Jane Doe' }]);
  // The root, the patches with their replies, the other versions
  assert.equal(fake.calls.queries.length, 3);
  // The 1101 patches and replies in two pages of 1000
  assert.equal(fake.calls.continued, 1);
  // The cache read once for the displayed message, the patches, the replies
  assert.equal(fake.calls.session, 3);
});

test('cache: a second look downloads only what could not be downloaded', async () => {
  const mails = mailbox();
  const r1 = mails.find(m => m.headerMessageId === 'r1@x');
  r1.offline = true;
  const fake = fakeMessenger(mails, { displayed: 'p1@x' });
  const look = async () => {
    // A popup starts afresh: only the session storage is kept
    const ctx = loadScripts(['series.js'], { messenger: fake.messenger });
    const s = await ctx.findSeries(fake.byHeader('p1@x'));
    await ctx.loadReplies(s);
    return s;
  };
  await look();
  assert.ok(fake.calls.full.length > 1);
  fake.calls.full.length = 0;
  fake.byHeader('r1@x').offline = false;
  const again = await look();
  eq(fake.calls.full, ['r1@x']);
  eq(ids(again.patches[1].replies), ['r1@x', 'r2@x', 'r3@x']);
  // The tags kept are those found without the cache
  const { s } = await series('p1@x');
  eq(
    again.patches.map(p => p.tags),
    s.patches.map(p => p.tags),
  );
});

test('cache: a full session storage does not fail the lookup', async () => {
  const { s: expected } = await series('p1@x');
  const fake = fakeMessenger(mailbox(), { displayed: 'p1@x' });
  fake.messenger.storage.session.set = async () => {
    throw new Error('QUOTA_BYTES exceeded');
  };
  const ctx = loadScripts(['series.js'], { messenger: fake.messenger });
  const s = await ctx.findSeries(fake.byHeader('p1@x'));
  await ctx.loadReplies(s);
  eq(
    s.patches.map(p => ids(p.replies)),
    expected.patches.map(p => ids(p.replies)),
  );
});

test('cache: a full session storage is emptied for the new downloads', async () => {
  const fake = fakeMessenger(mailbox(), { displayed: 'p1@x' });
  fake.session['full:old@x'] = { parents: [], tags: [] };
  const { set } = fake.messenger.storage.session;
  fake.messenger.storage.session.set = async values => {
    if ('full:old@x' in fake.session) throw new Error('QUOTA_BYTES exceeded');
    return set(values);
  };
  const ctx = loadScripts(['series.js'], { messenger: fake.messenger });
  await ctx.loadReplies(await ctx.findSeries(fake.byHeader('p1@x')));
  assert.ok(!('full:old@x' in fake.session));
  assert.ok('full:p1@x' in fake.session);
});

test('folders: only the folder of the message, unless all folders are searched', async () => {
  const mails = mailbox();
  for (const m of mails) if (m.headerMessageId === 'r1@x') m.folder = 'reviews';
  // A copy of patch 2 in Sent is the same message
  mails.push({ ...mails.find(m => m.headerMessageId === 'p2@x'), folder: 'sent' });

  let { s } = await series('p1@x', {}, mails);
  eq(ids(s.patches[1].replies), ['r2@x', 'r3@x']);

  ({ s } = await series('p1@x', { settings: { allFolders: true } }, mails));
  eq(ids(s.patches[1].replies), ['r1@x', 'r2@x', 'r3@x']);
  eq(
    s.patches.map(p => p.n),
    [0, 1, 2],
  );
});

// The popup, as the user sees it
async function popup(displayed, opts) {
  const fake = fakeMessenger(mailbox(), { displayed, ...opts });
  const window = await openPage('popup.html', fake.messenger);
  const doc = window.document;
  const rows = [...doc.querySelectorAll('#list li')];
  return {
    fake,
    window,
    doc,
    rows,
    status: doc.getElementById('status').textContent,
    labels: rows.map(li => li.textContent.replace(/🔗$/, '')),
    buttons: [...doc.querySelectorAll('#bar button')],
  };
}

test('popup: the series, its replies and tags', async () => {
  const { status, labels, rows } = await popup('r1@x');
  assert.equal(status, '3 messages · 2/2 reviewed 🔗', 'acked on the cover');
  eq(
    labels.map(l => l.replace(/ · .*/, '')),
    [
      '[PATCH 0/2] foo: add bar',
      'A-b: Bob  (whole series)',
      '↳ Bob',
      '[PATCH 1/2] foo: add bar',
      'R-b: Jane Doe',
      '↳ Jane Doe',
      '↳ Ann Author',
      '↳ Ann Author',
      '[PATCH 2/2] foo: add bar',
    ],
  );
  const jane = rows[5];
  assert.match(jane.className, /\breply\b.*\bcurrent\b.*\bunread\b/);
  assert.equal(jane.style.paddingLeft, '28px');
  assert.equal(rows[6].style.paddingLeft, '48px', 'the answer to Jane nests under her');
  assert.equal(rows[7].style.paddingLeft, '28px');
  assert.match(rows[8].className, /unread/);
});

test('popup: a mistyped total lists the first 10 patches missing', async () => {
  const mails = [
    {
      headerMessageId: 'h1@x',
      subject: '[PATCH 1/1000000] foo: add bar',
      author: 'Ann <ann@example.com>',
      date: '2026-01-01T10:00:00Z',
    },
  ];
  const fake = fakeMessenger(mails, { displayed: 'h1@x' });
  const window = await openPage('popup.html', fake.messenger);
  assert.equal(
    window.document.getElementById('status').textContent,
    '1 message (missing: 2, 3, 4, 5, 6, 7, 8, 9, 10, 11 and 999989 more) · 0/1000000 reviewed 🔗',
  );
});

test('popup: the missing patches of a series', async () => {
  const { status } = await popup('q1@x');
  assert.equal(status, '2 messages (missing: 2) · 0/2 reviewed 🔗');
});

test('popup: the patches reviewed, a Tested-by is not a review', async () => {
  const mails = mailbox().filter(m => !m.body?.startsWith('Acked-by'));
  mails.push({
    headerMessageId: 't2@x',
    subject: 'Re: [PATCH 2/2] foo: add bar',
    author: 'Tom <tom@example.com>',
    date: '2026-01-01T16:00:00Z',
    references: ['c1@x', 'p2@x'],
    body: 'Tested-by: Tom <tom@example.com>\n',
  });
  const fake = fakeMessenger(mails, { displayed: 'p1@x' });
  const window = await openPage('popup.html', fake.messenger);
  assert.equal(
    window.document.getElementById('status').textContent,
    '3 messages · 1/2 reviewed 🔗',
  );
});

test('popup: « and » step between versions', async () => {
  let { buttons, fake, window } = await popup('p1@x');
  eq(
    buttons.map(b => [b.textContent, b.disabled]),
    [
      ['«', true],
      ['»', false],
    ],
  );
  buttons[1].click();
  await settle();
  eq(fake.calls.selected, [fake.idOf('c2@x')]);
  assert.ok(window.closed);

  ({ buttons } = await popup('q1@x'));
  eq(
    buttons.map(b => [b.textContent, b.disabled]),
    [
      ['«', false],
      ['»', true],
    ],
  );
});

test('popup: a click opens the message, in the mail tab or a new tab', async () => {
  let { rows, fake, window } = await popup('p1@x');
  rows.at(-1).click();
  await settle();
  eq(fake.calls.selected, [fake.idOf('p2@x')]);
  assert.ok(window.closed);

  ({ rows, fake } = await popup('p1@x', { tabType: 'messageDisplay' }));
  rows[0].click();
  await settle();
  eq(fake.calls.opened, [fake.idOf('c1@x')]);
});

test('popup: the arrows move between the messages, Enter opens one', async () => {
  const { doc, rows, fake, window } = await popup('p1@x');
  const messages = rows.filter(li => !li.classList.contains('tags'));
  const press = key =>
    doc.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true }));
  const i = messages.findIndex(li => li.classList.contains('current'));
  assert.equal(doc.activeElement, messages[i], 'starts on the message displayed');
  press('ArrowUp');
  assert.equal(doc.activeElement, messages[i - 1]);
  press('ArrowDown');
  press('ArrowDown');
  assert.equal(doc.activeElement, messages[i + 1], 'the tags are skipped');
  press('Enter');
  await settle();
  eq(fake.calls.selected, [fake.idOf('r1@x')]);
  assert.ok(window.closed);
});

test('popup: 🔗 opens lore in the browser, not the message', async () => {
  const { doc, rows, fake } = await popup('p1@x');
  doc.querySelector('#status a').click();
  rows[3].querySelector('a.lore').click();
  await settle();
  eq(fake.calls.browser, ['https://lore.kernel.org/r/c1@x', 'https://lore.kernel.org/r/p1@x']);
  eq(fake.calls.selected, []);
});

test('popup: the number of replies, when the setting is on', async () => {
  let { labels } = await popup('p1@x', { settings: { showReplyCount: true } });
  assert.equal(labels[0], '[PATCH 0/2] foo: add bar  (1 reply)');
  assert.equal(labels[3], '[PATCH 1/2] foo: add bar  (3 replies, 1 new)');
  assert.equal(labels[8], '[PATCH 2/2] foo: add bar');

  ({ labels } = await popup('p1@x'));
  assert.equal(labels[0], '[PATCH 0/2] foo: add bar');
});

test('popup: the seconds of the reply dates, only when the setting is on', async () => {
  const jane = ({ labels }) => labels.find(l => l.startsWith('↳ Jane Doe'));
  const date = new Date('2026-01-01T11:00:00Z');
  const minutes = date.toLocaleString(undefined, {
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
  assert.equal(jane(await popup('p1@x')), `↳ Jane Doe · ${minutes}`);
  assert.match(jane(await popup('p1@x', { settings: { showSeconds: true } })), /00\D00\b/);
});

test('popup: a message that is not a patch', async () => {
  const fake = fakeMessenger(
    [
      {
        headerMessageId: 'm@x',
        subject: 'Lunch?',
        author: 'Bob <bob@example.com>',
        date: '2026-01-01',
      },
    ],
    { displayed: 'm@x' },
  );
  const window = await openPage('popup.html', fake.messenger);
  assert.equal(window.document.getElementById('status').textContent, 'Not a patch series.');
});

test('popup: a patch outside any folder, an .eml file opened from disk', async () => {
  const fake = fakeMessenger(
    [
      {
        headerMessageId: 'e@x',
        subject: '[PATCH 1/2] foo: add bar',
        author: 'Ann Author <ann@example.com>',
        date: '2026-01-01',
        folder: null,
      },
    ],
    { displayed: 'e@x' },
  );
  const window = await openPage('popup.html', fake.messenger);
  assert.equal(window.document.getElementById('status').textContent, 'Not a patch series.');
});

// The keyboard commands of the background script
async function command(name, displayed, mails = mailbox()) {
  const fake = fakeMessenger(mails, { displayed });
  loadScripts(['series.js', 'background.js'], { messenger: fake.messenger });
  const [listener] = fake.commandListeners;
  await listener(name, fake.tab);
  return fake.calls.selected.map(fake.headerOf);
}

test('background: next and previous patch', async () => {
  eq(await command('next-patch', 'c1@x'), ['p1@x']);
  eq(await command('next-patch', 'p1@x'), ['p2@x']);
  eq(await command('prev-patch', 'p2@x'), ['p1@x']);
  eq(await command('next-patch', 'r1@x'), ['p2@x'], 'from a reply');
});

test('background: nothing before the first or after the last patch', async () => {
  eq(await command('prev-patch', 'c1@x'), []);
  eq(await command('next-patch', 'p2@x'), []);
});

test('background: nothing from a reply whose subject was edited', async () => {
  const mails = mailbox();
  mails.push({
    headerMessageId: 'r5@x',
    subject: 'Re: what about bar?',
    author: 'Bob <bob@example.com>',
    date: '2026-01-01T16:00:00Z',
    references: ['c1@x', 'p1@x'],
  });
  eq(await command('next-patch', 'r5@x', mails), []);
  eq(await command('prev-patch', 'r5@x', mails), []);
});

test('background: an error is logged, not left unhandled', async () => {
  const fake = fakeMessenger(mailbox(), { displayed: 'p1@x' });
  fake.messenger.messageDisplay.getDisplayedMessages = async () => {
    throw new Error('no display');
  };
  const errors = [];
  loadScripts(['series.js', 'background.js'], {
    messenger: fake.messenger,
    console: { error: e => errors.push(e.message) },
  });
  await fake.commandListeners[0]('next-patch', fake.tab);
  eq(errors, ['no display']);
});

test('options: the checkboxes show and save the settings', async () => {
  const fake = fakeMessenger([], { settings: { showReplyCount: true } });
  const window = await openPage('options.html', fake.messenger);
  const doc = window.document;
  const all = doc.getElementById('allFolders');
  assert.equal(all.checked, false);
  assert.equal(doc.getElementById('showReplyCount').checked, true);
  assert.equal(doc.getElementById('showSeconds').checked, false);
  assert.equal(doc.getElementById('clock').value, 'system');

  all.click();
  await settle();
  assert.equal(fake.store.allFolders, true);
  assert.equal(doc.getElementById('saved').style.visibility, 'visible');

  const clock = doc.getElementById('clock');
  clock.value = 'h12';
  clock.dispatchEvent(new window.Event('change'));
  await settle();
  assert.equal(fake.store.clock, 'h12');
});

test('options: a saved clock is shown', async () => {
  const fake = fakeMessenger([], { settings: { clock: 'h23' } });
  const window = await openPage('options.html', fake.messenger);
  assert.equal(window.document.getElementById('clock').value, 'h23');
});

test('popup: the reply dates use the clock of the settings', async () => {
  const jane = ({ labels }) => labels.find(l => l.startsWith('↳ Jane Doe'));
  const hour = new Date('2026-01-01T11:00:00Z').getHours();
  assert.match(
    jane(await popup('p1@x', { settings: { clock: 'h23' } })),
    new RegExp(`\\b${String(hour).padStart(2, '0')}\\D00\\b`),
  );
  assert.match(
    jane(await popup('p1@x', { settings: { clock: 'h12' } })),
    new RegExp(`\\b${hour % 12 || 12}\\D00\\b`),
  );
});

test('background: the diff script is registered once', async () => {
  const fake = fakeMessenger([]);
  const errors = [];
  const globals = { messenger: fake.messenger, console: { error: e => errors.push(e.message) } };
  loadScripts(['series.js', 'background.js'], globals);
  await settle();
  loadScripts(['series.js', 'background.js'], globals);
  await settle();
  eq(fake.registered, [{ id: 'diff', js: ['diff.js'] }]);
  eq(errors, []);
});

test('options: the width of tabs is saved', async () => {
  const fake = fakeMessenger([]);
  const window = await openPage('options.html', fake.messenger);
  const tabSize = window.document.getElementById('tabSize');
  assert.equal(tabSize.value, '8');
  tabSize.value = '4';
  tabSize.dispatchEvent(new window.Event('input'));
  await settle();
  assert.equal(fake.store.tabSize, '4');
});

test('options: the size of the text is saved and previewed', async () => {
  const fake = fakeMessenger([]);
  const window = await openPage('options.html', fake.messenger);
  const textZoom = window.document.getElementById('textZoom');
  const type = async value => {
    textZoom.value = value;
    textZoom.dispatchEvent(new window.Event('input'));
    await settle();
  };
  // The arrows of an empty field would step from its minimum, 50
  assert.equal(textZoom.value, '100');
  await type('8');
  assert.equal(fake.store.textZoom, undefined, 'out of its range');
  await type('75');
  assert.equal(fake.store.textZoom, '75', 'any number in its range');
  await type('80');
  assert.equal(fake.store.textZoom, '80');
  assert.equal(window.document.getElementById('preview').style.zoom, 0.8);
  await type('');
  assert.equal(fake.store.textZoom, '80', 'emptied, not saved');
  textZoom.dispatchEvent(new window.Event('change'));
  await settle();
  assert.equal(textZoom.value, '100', 'emptied then left');
  assert.equal(fake.store.textZoom, '100');
});

test('options: the diff preview follows the theme chosen', async () => {
  const fake = fakeMessenger([], { settings: { diffTheme: 'dracula' } });
  const window = await openPage('options.html', fake.messenger);
  const doc = window.document;
  const preview = () => doc.getElementById('preview');
  const styles = () => [...doc.querySelectorAll('head > style')].slice(1);
  assert.equal(preview().querySelector('.pd-addition').textContent, '+\treturn bar( 1);\n');
  assert.equal(styles().length, 1);
  assert.match(styles()[0].textContent, /#282936/);

  const theme = doc.getElementById('diffTheme');
  theme.value = 'nord';
  theme.dispatchEvent(new window.Event('change'));
  assert.equal(styles().length, 1, 'the style of the previous theme is gone');
  assert.match(styles()[0].textContent, /#2e3440/);
  assert.equal(doc.getElementById('themeButton').textContent, 'Nord ▾');
  assert.equal(preview().querySelectorAll('.pd-addition').length, 1, 'colored once');

  theme.value = 'none';
  theme.dispatchEvent(new window.Event('change'));
  assert.equal(styles().length, 0);
  assert.equal(preview().querySelector('span'), null);
});

test('options: a click on a theme closes the list', async () => {
  const window = await openPage('options.html', fakeMessenger([]).messenger);
  const themes = window.document.getElementById('diffTheme');
  let closed = 0;
  themes.hidePopover = () => closed++;
  const arrow = new window.KeyboardEvent('keydown', { key: 'ArrowDown', cancelable: true });
  themes.dispatchEvent(arrow);
  assert.equal(closed, 0);
  assert.equal(arrow.defaultPrevented, false, 'the arrow keys go through the themes');
  const enter = new window.KeyboardEvent('keydown', { key: 'Enter', cancelable: true });
  themes.dispatchEvent(enter);
  assert.equal(closed, 1);
  assert.equal(enter.defaultPrevented, true, 'the button does not open the list again');
  themes.options[3].click();
  assert.equal(closed, 2);
});

test('options: the theme under the mouse is previewed, not saved', async () => {
  const fake = fakeMessenger([]);
  const window = await openPage('options.html', fake.messenger);
  const doc = window.document;
  const css = () =>
    [...doc.querySelectorAll('head > style')]
      .slice(1)
      .map(s => s.textContent)
      .join();
  const themes = doc.getElementById('diffTheme');
  themes
    .querySelector('option[value=monokai]')
    .dispatchEvent(new window.MouseEvent('mouseover', { bubbles: true }));
  assert.match(css(), /#272822/);
  assert.equal(fake.store.diffTheme, undefined);
  themes.dispatchEvent(new window.MouseEvent('mouseleave'));
  assert.doesNotMatch(css(), /#272822/);
});

test('options: the arrow keys preview a theme, Escape goes back, Enter saves', async () => {
  const fake = fakeMessenger([]);
  const window = await openPage('options.html', fake.messenger);
  const themes = window.document.getElementById('diffTheme');
  const toggle = newState =>
    themes.dispatchEvent(Object.assign(new window.Event('toggle'), { newState }));
  themes.hidePopover = () => toggle('closed');
  // A listbox changes on each arrow key
  const arrow = value => {
    themes.value = value;
    themes.dispatchEvent(new window.Event('change'));
  };

  toggle('open');
  arrow('monokai');
  await new Promise(setImmediate);
  assert.equal(fake.store.diffTheme, undefined, 'previewed, not saved');
  toggle('closed');
  assert.equal(themes.value, 'auto', 'back to the saved theme');

  toggle('open');
  arrow('nord');
  themes.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter' }));
  await new Promise(setImmediate);
  assert.equal(fake.store.diffTheme, 'nord');
});
