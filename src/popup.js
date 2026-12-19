// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Baptiste Le Duc <baptiste.leduc@etik.com>
function show(text) {
  document.getElementById('status').textContent = text;
}

// No '<' inside the address and no '\s*' before it: either backtracked on a
// name of thousands of '<' or spaces
const nameOf = author =>
  author
    .trimEnd()
    .replace(/<[^<>]*>$/, '')
    .trimEnd()
    .replace(/^"|"$/g, '') || author;

// Quote the Message-ID ('#', '?', '%'...) but keep '@', as b4 does
const loreUrl = msgid =>
  `https://lore.kernel.org/r/${encodeURIComponent(msgid).replace(/%40/g, '@')}`;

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
  // The first 10 patches missing, and how many more: a mistyped total
  // ("[PATCH 1/10000000]") lists no ten million numbers
  const have = new Set(patches.map(p => p.n).filter(n => n >= 1 && n <= total));
  const missing = [];
  for (let i = 1; i <= total && missing.length < 10; i++) if (!have.has(i)) missing.push(i);
  const more = total - have.size - missing.length;
  // "<n> messages 🔗", the link opening the series on lore in the browser
  const count = patches.length;
  show(
    `${count} message${count > 1 ? 's' : ''}` +
      (missing.length
        ? ` (missing: ${missing.join(', ')}${more ? ` and ${more} more` : ''})`
        : '') +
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

  // "· 1/2 reviewed": the patches with a Reviewed-by or an Acked-by, all of
  // them with one on the cover
  const reviewed = p => p.tags.some(t => t.type !== 'T-b');
  const done = patches.some(p => p.n === 0 && reviewed(p))
    ? total
    : patches.filter(p => p.n > 0 && reviewed(p)).length;
  lore.before(`· ${done}/${total} reviewed `);

  const bar = document.getElementById('bar');
  // « previous version (left), next version » (right)
  if (versions.length) {
    const date = new Date(patches[0].msg.date);
    const older = versions.filter(v => new Date(v.date) < date);
    const newer = versions.filter(v => new Date(v.date) > date);
    const nav = (text, v) => {
      const b = button(bar, text, v ? v.subject : 'No other version', () =>
        openMessage(tab, v.id).then(() => window.close()),
      );
      b.disabled = !v;
    };
    nav('«', older[older.length - 1]);
    nav('»', newer[0]);
  }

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
    li.tabIndex = 0;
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

  // From the keyboard: the arrows move between the messages, Enter opens one
  const rows = [...ol.querySelectorAll('li[tabindex]')];
  document.onkeydown = e => {
    const i = rows.indexOf(document.activeElement);
    if (e.key === 'Enter' && i >= 0) return rows[i].click();
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    rows[Math.min(Math.max(i + step, 0), rows.length - 1)].focus();
  };
  ol.querySelector('.current')?.focus();
}

main().catch(e => show(`Error: ${e.message}`));
