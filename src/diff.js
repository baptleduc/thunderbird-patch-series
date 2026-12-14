// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Baptiste Le Duc <baptiste.leduc@etik.com>
// Colors the diff of a plain text message, as a message display script: from
// its first file header, each hunk to the count of lines its @@ line gives,
// and the headers between them, up to the "-- " of the signature.
'use strict';

// CSS of each class of line, by theme
const DIFF_THEMES = {
  light: `.pd-addition { color: #116329; background: #dafbe1 }
.pd-deletion { color: #82071e; background: #ffebe9 }
.pd-meta { color: #0550ae }
.pd-comment { color: #6e7781; font-weight: bold }`,
  dark: `.pd-addition { color: #7ee787; background: #12261e }
.pd-deletion { color: #ffa198; background: #25171c }
.pd-meta { color: #79c0ff }
.pd-comment { color: #8b949e; font-weight: bold }`,
};

// Themes of highlight.js, as the Colored Diffs add-on offers them: the text
// and background of the message, then the color of added, removed, @@ and
// header lines
const PALETTES = {
  'atom-one-light': ['#383a42', '#fafafa', '#50a14f', '#e45649', '#4078f2', '#a0a1a7'],
  'atom-one-dark': ['#abb2bf', '#282c34', '#98c379', '#e06c75', '#61aeee', '#5c6370'],
  dracula: ['#e9e9f4', '#282936', '#ebff87', '#ea51b2', '#00f769', '#626483'],
  'gruvbox-light': ['#504945', '#f9f5d7', '#79740e', '#9d0006', '#d65d0e', '#bdae93'],
  'gruvbox-dark': ['#d5c4a1', '#1d2021', '#b8bb26', '#fb4934', '#d65d0e', '#665c54'],
  monokai: ['#f8f8f2', '#272822', '#a6e22e', '#f92672', '#cc6633', '#75715e'],
  nord: ['#d8dee9', '#2e3440', '#a3be8c', '#bf616a', '#5e81ac', '#4c566a'],
  'solarized-light': ['#586e75', '#fdf6e3', '#859900', '#dc322f', '#d33682', '#839496'],
  'solarized-dark': ['#93a1a1', '#002b36', '#859900', '#dc322f', '#d33682', '#657b83'],
  'tokyo-night': ['#9aa5ce', '#1a1b26', '#9ece6a', '#f7768e', '#565f89', '#565f89'],
  'tomorrow-night': ['#cccccc', '#2d2d2d', '#99cc99', '#f2777a', '#a3685a', '#999999'],
};
const paletteCss = ([text, background, addition, deletion, meta, comment]) =>
  `.pd-diff { color: ${text}; background: ${background} }
.pd-addition { color: ${addition} }
.pd-deletion { color: ${deletion} }
.pd-meta { color: ${meta} }
.pd-comment { color: ${comment}; font-weight: bold }`;

// The lines of the old and new file in the hunk, when not 1
const HUNK = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/m;
// The first line of the header of a file
const FILE = /^(diff --git |Index: |--- \S)/;

// The class of each line, given in order
function lineClasses() {
  let inDiff = false;
  let old = 0;
  let added = 0;
  return line => {
    if (old > 0 || added > 0) {
      const c = line.charAt(0);
      if (c === '\\') return 'comment';
      // A blank context line may have lost its space in the mail
      const context = c === ' ' || c === '';
      if (context || c === '-') old--;
      if (context || c === '+') added--;
      if (c === '-') return 'deletion';
      if (c === '+') return 'addition';
      if (context) return '';
      // The hunk is shorter than it said
      old = added = 0;
    }
    const hunk = HUNK.exec(line);
    if (hunk) {
      inDiff = true;
      old = Number(hunk[1] ?? 1);
      added = Number(hunk[2] ?? 1);
      return 'meta';
    }
    if (line === '-- ') inDiff = false;
    else if (FILE.test(line)) inDiff = true;
    return inDiff && line ? 'comment' : '';
  };
}

// The marks of white space take no room, so the text keeps its columns
const MARKS = `.pd-space, .pd-tab { position: relative }
.pd-space::before, .pd-tab::before { position: absolute; opacity: 0.5 }
.pd-space::before { content: '·' }
.pd-tab::before { content: '→' }`;

const DIFF_DEFAULTS = { diffTheme: 'auto', tabSize: 8, showSpaces: false, textZoom: '' };

function colorDiff(doc, pre, { diffTheme, tabSize, showSpaces, textZoom }) {
  // A percentage of the size of Thunderbird, empty for 100; without colors too.
  // Zoomed, as a font-size would not go below the minimum size of the fonts.
  // Kept in the range of the setting, should the storage hold another value
  if (Number(textZoom) > 0) pre.style.zoom = Math.min(Math.max(textZoom, 50), 300) / 100;
  if (diffTheme === 'none') return;
  // An emptied field is stored as ""
  pre.style.tabSize = Number(tabSize) || 8;
  const style = doc.createElement('style');
  // A theme of highlight.js colors the whole message, as its background
  pre.classList.add('pd-diff');
  style.textContent =
    DIFF_THEMES[diffTheme] ??
    (PALETTES[diffTheme]
      ? paletteCss(PALETTES[diffTheme])
      : `${DIFF_THEMES.light}\n@media (prefers-color-scheme: dark) {\n${DIFF_THEMES.dark}\n}`);
  if (showSpaces) style.textContent += `\n${MARKS}`;
  doc.head.append(style);

  // Text nodes are cut by links and quotes: a line may go on in the next one
  const walker = doc.createTreeWalker(pre, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  const classOf = lineClasses();
  let cls = '';
  let lineStart = true;
  for (const node of nodes) {
    const frag = doc.createDocumentFragment();
    for (const piece of node.data.split(/(?<=\n)/)) {
      // What decides the class is at the start of the line
      if (lineStart) cls = classOf(piece.replace(/\n$/, ''));
      if (cls) {
        const span = doc.createElement('span');
        span.className = `pd-${cls}`;
        const marked = showSpaces && (cls === 'addition' || cls === 'deletion');
        for (const part of marked ? piece.split(/([ \t])/) : [piece]) {
          if (marked && (part === ' ' || part === '\t')) {
            const ws = doc.createElement('span');
            ws.className = part === ' ' ? 'pd-space' : 'pd-tab';
            ws.textContent = part;
            span.append(ws);
          } else if (part) span.append(part);
        }
        frag.append(span);
      } else frag.append(piece);
      lineStart = piece.endsWith('\n');
    }
    node.replaceWith(frag);
  }
}

// Every displayed message runs this: leave at once when it has no diff
const pre = document.querySelector('body > div.moz-text-plain > pre');
if (pre && HUNK.test(pre.textContent))
  browser.storage.local
    .get(DIFF_DEFAULTS)
    .then(settings => colorDiff(document, pre, settings))
    .catch(console.error);
