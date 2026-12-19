// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Baptiste Le Duc <baptiste.leduc@etik.com>
// Unit tests of the subject, trailer and URL parsing
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { loadScripts, plain } = require('./fake');

// popup.js runs main() when loaded: give it a page where nothing is displayed
const statusEl = {};
const ctx = loadScripts(['series.js', 'popup.js'], {
  document: { getElementById: () => statusEl },
  messenger: {
    tabs: { query: async () => [{ id: 1 }] },
    messageDisplay: { getDisplayedMessages: async () => ({ id: null, messages: [] }) },
  },
});
const { seriesKey, patchNum, reviewTags } = ctx;
const loreUrl = vm.runInContext('loreUrl', ctx);
const nameOf = vm.runInContext('nameOf', ctx);
const dateText = vm.runInContext('dateText', ctx);

test('seriesKey is the same for every patch of a series', () => {
  assert.equal(seriesKey('[PATCH v4 3/7] x86: fix'), 'PATCH v4/7');
  assert.equal(seriesKey('[PATCH v4 0/7] x86: fix'), 'PATCH v4/7');
  assert.equal(seriesKey('Re: [PATCH v4 3/7] x86: fix'), 'PATCH v4/7');
});

test('seriesKey of a single patch is 1 of 1', () => {
  assert.equal(seriesKey('[PATCH v2] x86: fix'), 'PATCH v2/1');
  assert.equal(seriesKey('[PATCH] x86: fix'), 'PATCH/1');
});

test('seriesKey takes RFC and other prefixes in, case ignored', () => {
  assert.equal(seriesKey('[RFC v2 1/3] mm: x'), 'RFC v2/3');
  assert.equal(seriesKey('[RFC PATCH 1/3] mm: x'), 'RFC PATCH/3');
  assert.equal(seriesKey('[PATCH net-next 2/5] net: x'), 'PATCH net-next/5');
  assert.equal(seriesKey('[patch 1/2] mm: x'), 'patch/2');
});

test('seriesKey is null for a subject that is not a patch', () => {
  assert.equal(seriesKey('Meeting notes'), null);
  assert.equal(seriesKey('[ANNOUNCE] v6.0'), null);
  assert.equal(seriesKey('[PATCHES] not a word match'), null);
});

test('seriesKey reads a subject of thousands of "[PATCH " at once', () => {
  // Never closed: a regex for the prefix backtracked on it for seconds
  const start = performance.now();
  assert.equal(seriesKey('[PATCH '.repeat(1000)), null);
  assert.equal(seriesKey(`${'[PATCH '.repeat(1000)}1/2]`), `${'PATCH ['.repeat(999)}PATCH/2`);
  assert.ok(performance.now() - start < 100);
});

test('patchNum', () => {
  assert.equal(patchNum('[PATCH v4 3/7] x'), 3);
  assert.equal(patchNum('[PATCH 0/7] x'), 0);
  assert.equal(patchNum('[PATCH] x'), 1);
  assert.equal(patchNum('Hello'), null);
});

test('reviewTags finds the three tags, without addresses or quotes', () => {
  const text = [
    'Some text.',
    'Reviewed-by: "Jane Doe" <jane@example.com>',
    '  Acked-by: Bob <bob@example.com>',
    'tested-by: Carol',
  ].join('\n');
  assert.deepEqual(plain(reviewTags(text)), [
    { type: 'R-b', name: 'Jane Doe' },
    { type: 'A-b', name: 'Bob' },
    { type: 'T-b', name: 'Carol' },
  ]);
});

test('reviewTags skips quoted tags and other trailers', () => {
  const text = [
    '> Reviewed-by: Jane <jane@example.com>',
    'Signed-off-by: Ann <ann@example.com>',
    'Not a tag: Reviewed-by: X',
  ].join('\n');
  assert.deepEqual(plain(reviewTags(text)), []);
});

test('reviewTags reads a line of thousands of spaces at once', () => {
  // An address never closed: a regex taking the name and address apart
  // backtracked on it for seconds
  const name = `a${' \t'.repeat(1000)}<b`;
  const start = performance.now();
  assert.deepEqual(plain(reviewTags(`Reviewed-by: ${name}`)), [{ type: 'R-b', name }]);
  assert.ok(performance.now() - start < 100);
});

test('loreUrl quotes the Message-ID but keeps @', () => {
  assert.equal(
    loreUrl('20260101.1234-1-ann@example.com'),
    'https://lore.kernel.org/r/20260101.1234-1-ann@example.com',
  );
  assert.equal(loreUrl('a#b?c%d/e@x'), 'https://lore.kernel.org/r/a%23b%3Fc%25d%2Fe@x');
});

test('nameOf keeps the name of an author', () => {
  assert.equal(nameOf('Ann Author <ann@example.com>'), 'Ann Author');
  assert.equal(nameOf('"Doe, Jane" <jane@example.com>'), 'Doe, Jane');
  assert.equal(nameOf('<bare@example.com>'), '<bare@example.com>');
  assert.equal(nameOf('bare@example.com'), 'bare@example.com');
  assert.equal(nameOf('Ann Author <ann@example.com>  '), 'Ann Author');
  assert.equal(nameOf('a <b>c>'), 'a <b>c>');
});

test('nameOf reads a name of thousands of "<" or spaces at once', () => {
  const start = performance.now();
  assert.equal(nameOf('<'.repeat(100000)), '<'.repeat(100000));
  assert.equal(nameOf(`a${' '.repeat(100000)}b`), `a${' '.repeat(100000)}b`);
  assert.ok(performance.now() - start < 1000);
});

// 15:04:05, whatever the separators of the locale
const date = new Date(2026, 0, 2, 15, 4, 5);

test('dateText has no seconds, unless set', () => {
  assert.doesNotMatch(dateText(date, {}), /04\D05/);
  assert.match(dateText(date, { showSeconds: true }), /04\D05/);
});

test('dateText uses the clock of the settings', () => {
  assert.match(dateText(date, { clock: 'h23' }), /15\D04/);
  const h12 = dateText(date, { clock: 'h12' });
  assert.doesNotMatch(h12, /15\D04/);
  assert.match(h12, /\b3\D04/);
  assert.equal(dateText(date, { clock: 'system' }), dateText(date, {}));
});

test('the popup says when no message is displayed', () => {
  assert.equal(statusEl.textContent, 'No message displayed.');
});
