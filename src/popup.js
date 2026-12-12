// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Baptiste Le Duc <baptiste.leduc@etik.com>
function show(text) {
  document.getElementById('status').textContent = text;
}

const nameOf = author => author.replace(/\s*<[^>]*>\s*$/, '').replace(/^"|"$/g, '') || author;

// Quote the Message-ID ('#', '?', '%'...) but keep '@', as b4 does; quote
// "!'()*" too, so that the URL needs no quoting in a shell
const loreUrl = msgid =>
  'https://lore.kernel.org/r/' +
  encodeURIComponent(msgid)
    .replace(/%40/g, '@')
    .replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

// The date of a reply, "1/2/2026, 3:04 PM": the seconds only when set, and
// the clock of the settings ('h23', 'h12') or of the language
const dateText = (date, { showSeconds, clock }) =>
  new Date(date).toLocaleString(undefined, {
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    ...(showSeconds && { second: '2-digit' }),
    ...(clock && clock !== 'system' && { hourCycle: clock }),
  });

// The command that downloads the patches from lore, in patch order, as an
// mbox (lore serves each as mboxrd) and applies them. lore refuses the
// User-Agent of curl.
const amCommand = patches =>
  'curl -sfL --fail-early -A patch-series ' +
  patches.map(p => `${loreUrl(p.msg.headerMessageId)}/raw`).join(' ') +
  ' > series.mbox && git am --patch-format=mboxrd series.mbox';

const openLore = msgid => messenger.windows.openDefaultBrowser(loreUrl(msgid));

function button(parent, text, title, onclick) {
  const b = document.createElement('button');
  b.textContent = text;
  b.title = title;
  b.onclick = e => {
    e.stopPropagation();
    onclick();
  };
  parent.appendChild(b);
  return b;
}

async function main() {
  const [tab] = await messenger.tabs.query({ active: true, currentWindow: true });
  const sel = await displayedMessage(tab);
  if (!sel) return show('No message displayed.');

  const settings = await messenger.storage.local.get({
    showReplyCount: false,
    showSeconds: false,
    clock: 'system',
  });
  const { showReplyCount } = settings;
  const series = await findSeries(sel);
  const { patches } = series;
  if (!patches.length) return show('Not a patch series.');

  const total = Math.max(...patches.map(p => p.total));
  const missing = [];
  for (let i = 1; i <= total; i++) if (!patches.some(p => p.n === i)) missing.push(i);
  // "<n> messages 🔗", the link opening the series on lore in the browser
  const count = patches.length;
  show(
    `${count} message${count > 1 ? 's' : ''}` +
      (missing.length ? ` (missing: ${missing.join(', ')})` : '') +
      ' ',
  );
  const lore = document.createElement('a');
  lore.href = loreUrl(series.root);
  lore.textContent = '🔗';
  lore.title = lore.href;
  lore.onclick = e => {
    e.preventDefault();
    openLore(series.root);
  };
  document.getElementById('status').appendChild(lore);

  const [versions] = await Promise.all([findVersions(series), loadReplies(series)]);

  const bar = document.getElementById('bar');
  // « previous version (left), git am (middle), next version » (right)
  const date = new Date(patches[0].msg.date);
  const older = versions.filter(v => new Date(v.date) < date);
  const newer = versions.filter(v => new Date(v.date) > date);
  const nav = (text, v) => {
    if (!versions.length) return;
    const b = button(bar, text, v ? v.subject : 'No other version', () =>
      openMessage(tab, v.id).then(() => window.close()),
    );
    b.disabled = !v;
  };
  nav('«', older[older.length - 1]);
  // The command that applies the series, for the clipboard: not with a
  // patch missing
  const command = amCommand(patches.filter(p => p.n > 0));
  const copy = button(
    bar,
    'git am',
    missing.length ? `Missing: ${missing.join(', ')}` : command,
    () => navigator.clipboard.writeText(command).then(() => (copy.textContent = 'Copied')),
  );
  copy.disabled = missing.length > 0;
  nav('»', newer[0]);

  const ol = document.getElementById('list');
  const row = (msg, text, cls, depth) => {
    const li = document.createElement('li');
    li.className =
      cls +
      (msg.headerMessageId === sel.headerMessageId ? ' current' : '') +
      (msg.read ? '' : ' unread');
    li.style.paddingLeft = `${8 + 20 * depth}px`;
    li.title = msg.subject;
    const label = document.createElement('span');
    label.className = 'label';
    label.textContent = text;
    li.appendChild(label);
    const link = document.createElement('a');
    link.className = 'lore';
    link.href = loreUrl(msg.headerMessageId);
    link.textContent = '🔗';
    link.title = link.href;
    link.onclick = e => {
      e.preventDefault();
      e.stopPropagation();
      openLore(msg.headerMessageId);
    };
    li.appendChild(link);
    li.onclick = async () => {
      await openMessage(tab, msg.id);
      window.close();
    };
    ol.appendChild(li);
    return li;
  };

  for (const p of patches) {
    let info = '';
    const count = p.replies.length;
    if (showReplyCount && count) {
      const unread = p.replies.filter(r => !r.read).length;
      info = `  (${count} repl${count > 1 ? 'ies' : 'y'}${unread ? `, ${unread} new` : ''})`;
    }
    row(p.msg, p.msg.subject + info, 'patch', 0);

    // Review tags, once per person; on the cover they cover the series
    const seen = new Set();
    const tags = p.tags.filter(t => !seen.has(t.type + t.name) && seen.add(t.type + t.name));
    if (tags.length) {
      const byType = {};
      for (const t of tags) (byType[t.type] = byType[t.type] || []).push(t.name);
      const li = document.createElement('li');
      li.className = 'tags';
      li.textContent =
        Object.entries(byType)
          .map(([t, n]) => `${t}: ${n.join(', ')}`)
          .join(' · ') + (p.n === 0 ? '  (whole series)' : '');
      ol.appendChild(li);
    }

    // As b4 does, nest the replies by In-Reply-To. A reply whose parent is
    // not listed hangs under the patch.
    const ids = new Set(p.replies.map(r => r.headerMessageId));
    const tree = (parentId, depth) => {
      for (const r of p.replies) {
        const parent = ids.has(r.parent) ? r.parent : p.msg.headerMessageId;
        if (parent !== parentId) continue;
        row(r, `↳ ${nameOf(r.author)} · ${dateText(r.date, settings)}`, 'reply', depth);
        tree(r.headerMessageId, depth + 1);
      }
    };
    tree(p.msg.headerMessageId, 1);
  }
}

main().catch(e => show(`Error: ${e.message}`));
