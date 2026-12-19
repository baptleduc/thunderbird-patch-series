// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Baptiste Le Duc <baptiste.leduc@etik.com>
// A fake of the parts of the Thunderbird messenger API the extension uses,
// over an in-memory mailbox, and a loader running the extension scripts
// against it.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');

// The extension, as packaged
const SRC = path.join(__dirname, '..', 'src');
const read = file => fs.readFileSync(path.join(SRC, file), 'utf8');

// Two series of the same author, a v1 with replies and a v2 missing patch 2,
// and the noise around them: another series with the same subject prefix,
// a message with a patch subject in another thread.
function mailbox() {
  const author = 'Ann Author <ann@example.com>';
  const jane = '"Jane Doe" <jane@example.com>';
  return [
    {
      headerMessageId: 'c1@x',
      subject: '[PATCH 0/2] foo: add bar',
      author,
      date: '2026-01-01T10:00:00Z',
    },
    {
      headerMessageId: 'p1@x',
      subject: '[PATCH 1/2] foo: add bar',
      author,
      date: '2026-01-01T10:01:00Z',
      references: ['c1@x'],
    },
    {
      headerMessageId: 'p2@x',
      subject: '[PATCH 2/2] foo: add bar',
      author,
      date: '2026-01-01T10:02:00Z',
      references: ['c1@x'],
      read: false,
    },
    // Review of patch 1, and the author's answer quoting it
    {
      headerMessageId: 'r1@x',
      subject: 'Re: [PATCH 1/2] foo: add bar',
      author: jane,
      date: '2026-01-01T11:00:00Z',
      references: ['c1@x', 'p1@x'],
      body: 'Looks good.\n\nReviewed-by: "Jane Doe" <jane@example.com>\n',
      read: false,
    },
    {
      headerMessageId: 'r2@x',
      subject: 'Re: [PATCH 1/2] foo: add bar',
      author,
      date: '2026-01-01T11:30:00Z',
      references: ['c1@x', 'p1@x', 'r1@x'],
      body: '> Reviewed-by: "Jane Doe" <jane@example.com>\n\nThanks!\n',
    },
    // The author answering their own patch without "Re: "
    {
      headerMessageId: 'r3@x',
      subject: '[PATCH 1/2] foo: add bar',
      author,
      date: '2026-01-01T12:00:00Z',
      references: ['c1@x', 'p1@x'],
    },
    // Ack on the cover letter, for the whole series
    {
      headerMessageId: 'r4@x',
      subject: 'Re: [PATCH 0/2] foo: add bar',
      author: 'Bob <bob@example.com>',
      date: '2026-01-01T13:00:00Z',
      inReplyTo: 'c1@x',
      body: 'Acked-by: Bob <bob@example.com>\n',
    },
    // Same subject, another thread: not a reply
    {
      headerMessageId: 'z1@x',
      subject: 'Re: [PATCH 1/2] foo: add bar',
      author: 'Eve <eve@example.com>',
      date: '2026-01-01T14:00:00Z',
      references: ['elsewhere@x'],
      body: 'Reviewed-by: Eve <eve@example.com>\n',
    },
    // Same author, same series key, not threaded under the cover
    {
      headerMessageId: 'o1@x',
      subject: '[PATCH 1/2] baz: other',
      author,
      date: '2026-01-01T15:00:00Z',
      references: ['o0@x'],
    },
    // v2
    {
      headerMessageId: 'c2@x',
      subject: '[PATCH v2 0/2] foo: add bar',
      author,
      date: '2026-02-01T10:00:00Z',
    },
    {
      headerMessageId: 'q1@x',
      subject: '[PATCH v2 1/2] foo: add bar',
      author,
      date: '2026-02-01T10:01:00Z',
      references: ['c2@x'],
    },
  ];
}

function fakeMessenger(mails, { settings = {}, displayed, tabType = 'mail' } = {}) {
  let nextId = 1;
  const msgs = mails.map(m => ({
    id: nextId++,
    folder: { id: m.folder || 'inbox' },
    read: true,
    ...m,
    date: new Date(m.date),
  }));
  const byHeader = id => msgs.find(m => m.headerMessageId === id);
  // messagesPerPage messages a page, or two so that listAll goes through
  // continueList
  const pages = new Map();
  const page = (all, size = 2) => {
    const id = all.length > size ? `list-${nextId++}` : null;
    if (id) pages.set(id, { rest: all.slice(size), size });
    return { id, messages: all.slice(0, size) };
  };
  const has = (field, part) => field.toLowerCase().includes(part.toLowerCase());
  const store = { ...settings };
  const session = {};
  const calls = {
    selected: [],
    opened: [],
    browser: [],
    queries: [],
    full: [],
    session: 0,
    continued: 0,
  };
  const commandListeners = [];
  const registered = [];
  const tab = { id: 1, type: tabType };
  const shown = displayed && byHeader(displayed);

  const messenger = {
    messages: {
      async query(i) {
        calls.queries.push(i);
        return page(
          msgs.filter(
            m =>
              (!i.folderId || m.folder.id === i.folderId) &&
              (!i.headerMessageId || m.headerMessageId === i.headerMessageId) &&
              (!i.subject || has(m.subject, i.subject)) &&
              (!i.author || has(m.author, i.author)) &&
              (!i.fromDate || m.date >= i.fromDate) &&
              (!i.toDate || m.date <= i.toDate),
          ),
          i.messagesPerPage,
        );
      },
      async continueList(id) {
        calls.continued++;
        const { rest, size } = pages.get(id);
        pages.delete(id);
        return page(rest, size);
      },
      async getFull(id) {
        const m = msgs.find(x => x.id === id);
        calls.full.push(m.headerMessageId);
        if (m.offline) throw new Error('Message not downloaded');
        const headers = {};
        if (m.references) headers.references = [m.references.map(r => `<${r}>`).join(' ')];
        if (m.inReplyTo || m.references)
          headers['in-reply-to'] = [`<${m.inReplyTo || m.references.at(-1)}>`];
        // Headers as sent, malformed ones included
        Object.assign(headers, m.headers);
        return {
          headers,
          contentType: 'multipart/alternative',
          parts: [
            { contentType: 'text/plain', body: m.body || '' },
            { contentType: 'text/html', body: '<p>html</p>' },
          ],
        };
      },
    },
    messageDisplay: {
      async getDisplayedMessages() {
        return page(shown ? [shown] : []);
      },
      async open({ messageId }) {
        calls.opened.push(messageId);
      },
    },
    mailTabs: {
      async setSelectedMessages(tabId, ids) {
        calls.selected.push(...ids);
      },
    },
    tabs: {
      async query() {
        return [tab];
      },
    },
    windows: {
      async openDefaultBrowser(url) {
        calls.browser.push(url);
      },
    },
    storage: {
      local: {
        async get(defaults) {
          return { ...defaults, ...store };
        },
        async set(values) {
          Object.assign(store, values);
        },
      },
      session: {
        async get(key) {
          calls.session++;
          const keys = [key].flat().filter(k => k in session);
          return structuredClone(Object.fromEntries(keys.map(k => [k, session[k]])));
        },
        async set(values) {
          Object.assign(session, structuredClone(values));
        },
        async clear() {
          for (const k in session) delete session[k];
        },
      },
    },
    scripting: {
      messageDisplay: {
        async getRegisteredScripts({ ids }) {
          return registered.filter(s => ids.includes(s.id));
        },
        async registerScripts(scripts) {
          if (scripts.some(s => registered.some(r => r.id === s.id))) throw new Error('id taken');
          registered.push(...scripts);
        },
      },
    },
    runtime: {
      onStartup: { addListener() {} },
    },
    commands: {
      onCommand: {
        addListener(f) {
          commandListeners.push(f);
        },
      },
    },
  };
  const idOf = header => byHeader(header).id;
  const headerOf = id => msgs.find(m => m.id === id).headerMessageId;
  return {
    messenger,
    calls,
    store,
    session,
    tab,
    commandListeners,
    registered,
    idOf,
    headerOf,
    byHeader,
  };
}

// Every promise of the fake resolves at once, so one macrotask is enough for
// a script to be done
const settle = () => new Promise(r => setTimeout(r));

// Run extension scripts in a context of their own, as the background page does
function loadScripts(files, globals) {
  const ctx = vm.createContext({ console, ...globals });
  for (const f of files) vm.runInContext(read(f), ctx, { filename: f });
  return ctx;
}

// Open an extension page (popup.html, options.html) with its scripts
async function openPage(file, messenger) {
  const dom = new JSDOM(read(file), { runScripts: 'outside-only' });
  const { window } = dom;
  window.messenger = messenger;
  window.close = () => {
    window.closed = true;
  };
  // As <script> elements: the top-level names of one are seen by the next
  for (const [, src] of read(file).matchAll(/<script src="([^"]+)"/g))
    vm.runInContext(read(src), dom.getInternalVMContext(), { filename: src });
  await settle();
  return window;
}

// Objects made in another context have other prototypes: compare them as JSON
const plain = v => JSON.parse(JSON.stringify(v));

module.exports = { mailbox, fakeMessenger, loadScripts, openPage, settle, plain };
