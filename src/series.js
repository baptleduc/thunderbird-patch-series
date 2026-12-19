// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Baptiste Le Duc <baptiste.leduc@etik.com>
// Finding a patch series and its replies, shared by the popup and the
// background script.

// "[PATCH v4 3/7]" -> { name: 'PATCH v4', n: '3', total: '7', end }, end the
// index after "]". A single patch, "[PATCH v2]", has no number: it is patch
// 1 of 1. As b4 does, "[RFC v2 1/3]" is a series too. Read by hand: a regex
// for it backtracks for seconds on a long subject.
function patchPrefix(subject) {
  // The first "[" whose text up to the next "]" has the word PATCH or RFC;
  // without it, no "[" before that "]" has it either
  for (let open = subject.indexOf('['); open >= 0;) {
    const close = subject.indexOf(']', open);
    if (close < 0) return null;
    const inner = subject.slice(open + 1, close);
    if (/\b(?:PATCH|RFC)\b/i.test(inner)) {
      // "3/7" at the end, not glued to a word before it
      const digitsBefore = i => {
        while (i > 0 && inner[i - 1] >= '0' && inner[i - 1] <= '9') i--;
        return i;
      };
      const t = digitsBefore(inner.length);
      const s = digitsBefore(t - 1);
      const numbered =
        t < inner.length && inner[t - 1] === '/' && s < t - 1 && !/\w/.test(inner[s - 1] ?? ' ');
      return numbered
        ? {
            name: inner.slice(0, s).trim(),
            n: inner.slice(s, t - 1),
            total: inner.slice(t),
            end: close + 1,
          }
        : { name: inner.trim(), end: close + 1 };
    }
    open = subject.indexOf('[', close + 1);
  }
  return null;
}

// Review tags at the start of a line; quoted ones start with "> "
const TAG_RE = /^[ \t]*(Reviewed-by|Acked-by|Tested-by):(.*)$/gim;
const TAG_ABBR = { 'reviewed-by': 'R-b', 'acked-by': 'A-b', 'tested-by': 'T-b' };

// "[PATCH v4 3/7]" -> "PATCH v4/7": the same for every patch of a series
function seriesKey(subject) {
  const p = patchPrefix(subject);
  return p && `${p.name}/${p.total || 1}`;
}

function patchNum(subject) {
  const p = patchPrefix(subject);
  return p ? +(p.n || 1) : null;
}

async function listAll(list) {
  let msgs = list.messages;
  while (list.id) {
    list = await messenger.messages.continueList(list.id);
    msgs = msgs.concat(list.messages);
  }
  return msgs;
}

async function displayedMessage(tab) {
  const [msg] = await listAll(await messenger.messageDisplay.getDisplayedMessages(tab.id));
  return msg;
}

function reviewTags(text) {
  const tags = [];
  for (const m of text.matchAll(TAG_RE)) {
    // The name, without the address. Cut here: a regex taking both apart
    // backtracks for minutes on a line of a few thousand spaces.
    let name = m[2].trim();
    if (name.endsWith('>')) {
      const at = name.indexOf('<', name.lastIndexOf('>', name.length - 2) + 1);
      if (at >= 0) name = name.slice(0, at).trim();
    }
    tags.push({ type: TAG_ABBR[m[1].toLowerCase()], name: name.replace(/^"|"$/g, '') });
  }
  return tags;
}

// Download messages for their parents (References then In-Reply-To, oldest
// first, without <>) and the review tags of their plain text. A message that
// cannot be downloaded (IMAP offline) has neither, so one such reply does not
// fail the whole list.
// They never change, and the popup starts afresh each time it opens: keep
// them for the session, but not a failed download.
async function fetchFull(msgs) {
  const keys = msgs.map(m => `full:${m.headerMessageId}`);
  const kept = await messenger.storage.session.get(keys);
  const fresh = {};
  const result = await Promise.all(
    msgs.map(async (msg, i) => {
      if (kept[keys[i]]) return kept[keys[i]];
      let full;
      try {
        full = await messenger.messages.getFull(msg.id);
      } catch (e) {
        console.error(e);
        return { parents: [], tags: [] };
      }
      const h = full.headers;
      const raw = [...(h.references || []), ...(h['in-reply-to'] || [])].join(' ');
      const text = [];
      const walk = part => {
        if (part.contentType === 'text/plain' && part.body) text.push(part.body);
        (part.parts || []).forEach(walk);
      };
      walk(full);
      return (fresh[keys[i]] = {
        // No '<' inside: a '<' never closed backtracked to the end of the header
        parents: (raw.match(/<[^<>]+>/g) || []).map(id => id.slice(1, -1)),
        tags: reviewTags(text.join('\n')),
      });
    }),
  );
  // A full storage (10 MB) is emptied for what is downloaded now; when that
  // fails too, the next look is only slower
  if (Object.keys(fresh).length)
    await messenger.storage.session
      .set(fresh)
      .catch(() =>
        messenger.storage.session.clear().then(() => messenger.storage.session.set(fresh)),
      )
      .catch(console.error);
  return result;
}

// How far a sender's clock may be behind: a whole day, for a time zone set
// wrong. No patch of a series is dated before its root by more.
const SKEW = 86400e3;

// Search the folder of the displayed message, or all folders when the
// setting says so. A message filed in several folders (the list and Sent)
// is kept once.
async function query(series, info) {
  if (!series.allFolders) info.folderId = series.folderId;
  const seen = new Set();
  // A page costs about 60 ms however few messages it has: take 1000 a page
  info.messagesPerPage = 1000;
  return (await listAll(await messenger.messages.query(info))).filter(
    m => !seen.has(m.headerMessageId) && seen.add(m.headerMessageId),
  );
}

// The patches of the series the message belongs to, in patch order
async function findSeries(sel) {
  // An .eml file opened from disk or an attached message has no folder to
  // search: it is not taken for a patch of a series.
  if (!sel.folder) return { patches: [] };
  const { allFolders } = await messenger.storage.local.get({ allFolders: false });
  const series = { folderId: sel.folder.id, allFolders };
  // The series root is the cover letter, or patch 1 without one: the oldest
  // parent of the same series. A v2 sent in reply to the v1 cover letter
  // (git send-email --in-reply-to) has v1 messages as parents too.
  // A parent outside the searched folders (archived, or References cut
  // short) is passed over; some mailers set only In-Reply-To, so the parents
  // of the parent found are searched too, up to a cover letter. Where the
  // climb stops, the oldest parent outside the searched folders (the cover
  // letter sent only to the list) is taken as the root.
  const want = seriesKey(sel.subject);
  let rootMsg = sel;
  const [{ parents }] = await fetchFull([sel]);
  const seen = new Set([sel.headerMessageId]);
  const absent = new Set();
  let ids = parents;
  while (ids.length) {
    const next = [...new Set(ids)].filter(i => !seen.has(i));
    next.forEach(i => seen.add(i));
    // The oldest parent first, usually the cover letter, then the others at
    // once: each search reads the whole folder
    const found = [];
    const of = m => !want || seriesKey(m.subject) === want;
    for (const batch of [next.slice(0, 1), next.slice(1)]) {
      if (found.flat().some(of)) break;
      found.push(...(await Promise.all(batch.map(id => query(series, { headerMessageId: id })))));
    }
    found.forEach((f, i) => f.length || absent.add(next[i]));
    const up = found.flat().find(of);
    if (!up) break;
    rootMsg = up;
    ids = [];
    if (want && patchNum(up.subject) !== 0) [{ parents: ids }] = await fetchFull([up]);
  }
  const outside = ids.find(i => absent.has(i));
  // The message to search around: the displayed patch, or for a reply, which
  // can come days after the patches, the oldest one of the series at hand.
  // Not for a patch: one sent in reply to an older series with the same key
  // ("[PATCH 1/2]" again) climbs up to that series.
  const oldest = patchNum(sel.subject) > 0 && !/^re:/i.test(sel.subject) ? sel : rootMsg;
  if (outside) rootMsg = undefined;
  let root = outside || rootMsg.headerMessageId;
  // None of the series: a patch is sent in reply to its cover letter, even
  // one whose subject was mistyped ("[PATCH v4] 00/30]"): by the same sender
  // and with the same prefix. Not the v1 message, a review or a bug report
  // a patch can be sent in reply to.
  if (root === sel.headerMessageId && patchNum(sel.subject) > 0 && parents.length) {
    const [m] = await query(series, { headerMessageId: parents[parents.length - 1] });
    const prefix = key => key && key.split('/')[0];
    if (m && m.author === sel.author && prefix(seriesKey(m.subject)) === prefix(want)) {
      root = m.headerMessageId;
      rootMsg = m;
    }
  }

  const base = new Date((rootMsg || oldest).date).getTime();
  // A reply whose subject was edited has no key: take the root's
  const key = want || (rootMsg && seriesKey(rootMsg.subject));

  // The API cannot search by References, so first narrow the search, from
  // the root on: no patch is sent before its cover letter, give or take
  // SKEW. Each search reads the whole folder, so search once for the
  // patches and their replies, kept for loadReplies: in a numbered series,
  // their subjects all have "/<total>]" ("[PATCH v3 05/41]"). Else search
  // the messages of the root's sender. The patches are those of that sender
  // with the series key; when the root is not in the searched folders, its
  // sender is unknown: those of a 1-day window around the oldest message at
  // hand.
  const fromDate = new Date(base - SKEW);
  const tail = key && `/${key.split('/').pop()}]`;
  const numbered = tail && (want ? sel : rootMsg).subject.includes(tail);
  const all = await query(
    series,
    numbered
      ? { subject: tail, fromDate }
      : rootMsg
        ? { author: rootMsg.author, fromDate }
        : { fromDate, toDate: new Date(base + 86400e3) },
  );
  // The displayed message is in the series even when its clock is further
  // behind: add it rather than widen the search to its date
  if (!all.some(m => m.headerMessageId === sel.headerMessageId)) all.push(sel);
  const sent = m =>
    rootMsg
      ? m.author.toLowerCase().includes(rootMsg.author.toLowerCase())
      : new Date(m.date).getTime() <= base + 86400e3;
  const found = all.filter(m => key && seriesKey(m.subject) === key && sent(m));
  // Then keep what is threaded under the root (References/In-Reply-To), as b4
  // does: another series with the same subject prefix is left out
  const full = await fetchFull(found);
  const candidates = found.filter(
    (m, i) => m.headerMessageId === root || full[i].parents.includes(root),
  );

  // The subject may come without "Re: ", so a reply can look like its patch.
  // The patch is the first message of its number (it is sent before any
  // reply to it); the replies are placed by loadReplies. Patch 0 is the
  // cover letter: the root, or what the patches are sent in reply to when
  // it is a reply itself. An ack on one not at hand is a reply.
  const covers = new Set(found.flatMap((m, i) => (patchNum(m.subject) > 0 ? full[i].parents : [])));
  const byNum = new Map();
  for (const m of candidates) {
    const n = patchNum(m.subject);
    if (n === 0 && m.headerMessageId !== root && !covers.has(m.headerMessageId)) continue;
    const prev = byNum.get(n);
    if (!prev || new Date(m.date) < new Date(prev.msg.date))
      byNum.set(n, { msg: m, n, total: +(patchPrefix(m.subject).total || 1) });
  }
  const patches = [...byNum.values()].sort((a, b) => a.n - b.n);
  return Object.assign(series, { root, key, base, patches, all: numbered && all });
}

// Fill p.replies (with r.parent, the In-Reply-To) and p.tags for each patch
async function loadReplies(series) {
  // A reply refers to the root or to a patch; some mailers only set
  // In-Reply-To, so any of them will do
  const thread = new Set([series.root, ...series.patches.map(p => p.msg.headerMessageId)]);
  // A reply has the subject of the patch it answers: in the search of
  // findSeries, or for a patch without a number, one of its subject
  const subjects = series.patches.map(p => p.msg.subject.toLowerCase());
  const all =
    series.all ||
    (await query(series, {
      subject: series.patches[0].msg.subject,
      fromDate: new Date(series.base - SKEW),
    }));
  const lower = all.map(r => r.subject.toLowerCase());
  const found = series.patches.map((p, i) =>
    all
      .filter(
        (r, j) =>
          r.headerMessageId !== p.msg.headerMessageId &&
          lower[j].includes(subjects[i]) &&
          seriesKey(r.subject) === series.key,
      )
      .sort((a, b) => new Date(a.date) - new Date(b.date)),
  );
  const full = await fetchFull(found.flat());
  let k = 0;
  series.patches.forEach((p, i) => {
    p.replies = [];
    p.tags = [];
    // A message with the same subject in another thread is not a reply
    for (const r of found[i]) {
      const { parents, tags } = full[k++];
      if (!parents.some(id => thread.has(id))) continue;
      r.parent = parents[parents.length - 1];
      p.replies.push(r);
      p.tags.push(...tags);
    }
  });
}

// The same series sent as another version, found by the subject and sender
// of its first message (the cover letter, or patch 1)
async function findVersions(series) {
  const first = series.patches[0];
  // What follows "[PATCH ...]", even after a list tag: "[foo-devel] [PATCH 1/2]"
  const title = first.msg.subject.slice(patchPrefix(first.msg.subject).end).trim();
  if (!title) return [];
  const found = await query(series, { subject: title, author: first.msg.author });
  const byKey = new Map();
  for (const m of found) {
    const key = seriesKey(m.subject);
    if (!key || key === series.key || patchNum(m.subject) !== first.n) continue;
    const prev = byKey.get(key);
    if (!prev || new Date(m.date) < new Date(prev.date)) byKey.set(key, m);
  }
  return [...byKey.values()].sort((a, b) => new Date(a.date) - new Date(b.date));
}

async function openMessage(tab, id) {
  if (tab.type === 'mail') await messenger.mailTabs.setSelectedMessages(tab.id, [id]);
  else await messenger.messageDisplay.open({ messageId: id, location: 'tab' });
}
