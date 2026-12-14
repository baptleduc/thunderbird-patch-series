// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Baptiste Le Duc <baptiste.leduc@etik.com>
// The colors of the diffs, in a message displayed as Thunderbird does
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { settle } = require('./fake');

const script = fs.readFileSync(path.join(__dirname, '..', 'src', 'diff.js'), 'utf8');
const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');

const PATCH = `Add bar to foo.

Signed-off-by: Ann Author <ann@example.com>
---
Changes in v2:
- call bar
+ no new warning

 foo.c | 3 ++-
 1 file changed, 2 insertions(+), 1 deletion(-)

diff --git a/foo.c b/foo.c
index 1111111..2222222 100644
--- a/foo.c
+++ b/foo.c
@@ -1,3 +1,4 @@ int foo(void)
 int foo(void)
-\treturn 0;
+\treturn bar( 1);
+// see https://example.com/x
 }
diff --git a/a.sql b/a.sql
--- a/a.sql
+++ b/a.sql
@@ -1 +1 @@
--- old
+++ new
-- 
2.43.0
`;

// The message of Thunderbird's plain text display, with the diff script run on it
async function display(body, settings = {}, html = esc(body)) {
  const dom = new JSDOM(
    `<html><head></head><body><div class="moz-text-plain"><pre>${html}</pre></div></body></html>`,
    { runScripts: 'outside-only' },
  );
  const { window } = dom;
  window.browser = {
    storage: { local: { get: async defaults => ({ ...defaults, ...settings }) } },
  };
  window.eval(script);
  await settle();
  return window.document;
}
const lines = (doc, cls) => [...doc.querySelectorAll(`.pd-${cls}`)].map(s => s.textContent);

test('diff: the lines of the patch get the class of their kind', async () => {
  const doc = await display(PATCH);
  assert.deepEqual(lines(doc, 'addition'), [
    '+\treturn bar( 1);\n',
    '+// see https://example.com/x\n',
    '+++ new\n',
  ]);
  assert.deepEqual(lines(doc, 'deletion'), ['-\treturn 0;\n', '--- old\n']);
  assert.deepEqual(lines(doc, 'meta'), ['@@ -1,3 +1,4 @@ int foo(void)\n', '@@ -1 +1 @@\n']);
  assert.deepEqual(lines(doc, 'comment'), [
    'diff --git a/foo.c b/foo.c\n',
    'index 1111111..2222222 100644\n',
    '--- a/foo.c\n',
    '+++ b/foo.c\n',
    'diff --git a/a.sql b/a.sql\n',
    '--- a/a.sql\n',
    '+++ b/a.sql\n',
  ]);
  assert.equal(doc.querySelector('pre').textContent, PATCH, 'the text is unchanged');
  assert.match(doc.querySelector('style').textContent, /prefers-color-scheme: dark/);
});

test('diff: a line cut by a link keeps its class after the link', async () => {
  const html = esc(PATCH).replace(
    'https://example.com/x',
    '<a href="https://example.com/x">https://example.com/x</a>',
  );
  const doc = await display(PATCH, {}, html);
  assert.deepEqual(lines(doc, 'addition'), [
    '+\treturn bar( 1);\n',
    '+// see ',
    'https://example.com/x',
    '\n',
    '+++ new\n',
  ]);
  assert.equal(doc.querySelector('a').textContent, 'https://example.com/x');
});

test('diff: a message without a diff is left as is', async () => {
  const body = 'Hello\n---\n-- \nAnn\n';
  const doc = await display(body);
  assert.equal(doc.querySelector('style'), null);
  assert.equal(doc.querySelector('pre').textContent, body);
});

test('diff: a chosen theme, or none', async () => {
  const dark = await display(PATCH, { diffTheme: 'dark' });
  assert.match(dark.querySelector('style').textContent, /#7ee787/);
  assert.doesNotMatch(dark.querySelector('style').textContent, /prefers-color-scheme/);
  const nord = await display(PATCH, { diffTheme: 'nord' });
  assert.match(
    nord.querySelector('style').textContent,
    /\.pd-diff \{ color: #d8dee9; background: #2e3440 \}/,
  );
  assert.match(nord.querySelector('style').textContent, /\.pd-addition \{ color: #a3be8c \}/);
  const unknown = await display(PATCH, { diffTheme: 'gone' });
  assert.match(unknown.querySelector('style').textContent, /prefers-color-scheme/);
  const none = await display(PATCH, { diffTheme: 'none' });
  assert.equal(none.querySelector('style'), null);
  assert.equal(none.querySelector('pre').children.length, 0);
});

test('diff: the width of tabs', async () => {
  for (const [tabSize, width] of [
    [undefined, '8'],
    ['4', '4'],
    ['', '8'],
  ]) {
    const doc = await display(PATCH, { tabSize });
    assert.equal(doc.querySelector('pre').style.tabSize, width);
  }
});

test('diff: the size of the text', async () => {
  // jsdom has no zoom: the property stays as it is set, a number or undefined
  const zoom = doc => Number(doc.querySelector('pre').style.zoom || 1);
  for (const [textZoom, z] of [
    [undefined, 1],
    ['', 1],
    ['80', 0.8],
    ['10', 0.5],
    ['1000', 3],
  ])
    assert.equal(zoom(await display(PATCH, { textZoom })), z);
  const none = await display(PATCH, { textZoom: '80', diffTheme: 'none' });
  assert.equal(zoom(none), 0.8, 'without colors too');
});

test('diff: the marks of white space', async () => {
  const doc = await display(PATCH, { showSpaces: true });
  const marks = s => [...doc.querySelectorAll(s)].map(e => e.textContent);
  assert.deepEqual(marks('.pd-tab'), ['\t', '\t']);
  assert.equal(marks('.pd-space').length, 7, 'on added and removed lines only');
  assert.match(doc.querySelector('style').textContent, /content: '·'/);
  assert.equal(doc.querySelector('pre').textContent, PATCH, 'copied as it was');
});
