// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Baptiste Le Duc <baptiste.leduc@etik.com>
// The demo mailing list of docs/demo.gif, as an mbox: a series sent as v2,
// v3 and v4, with reviews on v3. The names and addresses are made up.
'use strict';

const alice = 'Alice Martin <alice@example.org>';
const bob = 'Bob Keller <bob@example.org>';
const carol = 'Carol Diaz <carol@example.org>';
const titles = [
  'net: add a fast path for small packets',
  'net: move the checksum out of the hot loop',
  'net: add the fast path',
  'net: test the fast path',
];
const subject = (v, n) => `[PATCH ${v}${n}/3] ${titles[n]}`;

// The part of each patch after its "---": diffstat and diff
const dev = (hunk, stat, sum) => ` net/core/dev.c | ${stat}
 1 file changed, ${sum}

diff --git a/net/core/dev.c b/net/core/dev.c
--- a/net/core/dev.c
+++ b/net/core/dev.c
${hunk}`;
const diffs = [
  '',
  dev(
    `@@ -20,7 +20,6 @@ u32 dev_sum(struct sk_buff *skb)
 \tu32 sum = 0;
+\tu32 csum = skb_csum(skb);
 
 \tfor (i = 0; i < skb->len; i++) {
-\t\tu32 csum = skb_csum(skb);
-
 \t\tsum += skb->data[i] ^ csum;
 \t}
`,
    '3 +--',
    '1 insertion(+), 2 deletions(-)',
  ),
  dev(
    `@@ -10,5 +10,8 @@ int dev_len(struct sk_buff *skb)
 \tint len;
 
-\tlen = slow_len(skb);
+\tif (skb->len < 128)
+\t\tlen = fast_len(skb);
+\telse
+\t\tlen = slow_len(skb);
 \treturn len;
 }
`,
    '5 ++++-',
    '4 insertions(+), 1 deletion(-)',
  ),
  ` tools/testing/net/fast_path.sh | 5 +++++
 1 file changed, 5 insertions(+)

diff --git a/tools/testing/net/fast_path.sh b/tools/testing/net/fast_path.sh
new file mode 100755
--- /dev/null
+++ b/tools/testing/net/fast_path.sh
@@ -0,0 +1,5 @@
+#!/bin/sh
+# A packet under 128 bytes takes the fast path
+set -e
+ping -c 1 -s 64 127.0.0.1
+grep -q fast_path /proc/net/dev_stats
`,
];

// A cover letter and its 3 patches, sent one minute apart
const series = (v, id, day) =>
  titles.map((t, n) => ({
    id: `${id}${n}@example.org`,
    subject: subject(v, n),
    from: alice,
    date: `2026-03-${day}T09:0${n}:00Z`,
    parents: n ? [`${id}0@example.org`] : [],
    body: n
      ? `Signed-off-by: ${alice}\n---\n${diffs[n]}`
      : `This adds a fast path for packets under 128 bytes.\n`,
  }));

// A reply to patch n of v3, threaded under its parents (oldest first)
const reply = (id, n, parents, from, hour, body) => ({
  id: `${id}@example.org`,
  subject: `Re: ${subject('v3 ', n)}`,
  from,
  date: `2026-03-10T${hour}:00:00Z`,
  parents: parents.map(p => `${p}@example.org`),
  body,
});

const messages = [
  ...series('v2 ', 'a', '02'),
  ...series('v3 ', 'b', '10'),
  reply('r1', 0, ['b0'], bob, '11', `Acked-by: ${bob}\n`),
  reply('r2', 1, ['b0', 'b1'], carol, '12', 'Why move it?\n'),
  reply('r3', 1, ['b0', 'b1', 'r2'], alice, '13', 'It is cheaper there.\n'),
  reply('r4', 1, ['b0', 'b1', 'r2', 'r3'], carol, '14', `Reviewed-by: ${carol}\n`),
  reply('r5', 2, ['b0', 'b2'], bob, '15', `Reviewed-by: ${bob}\n`),
  ...series('v4 ', 'c', '20'),
];

// The order the list delivered them in: not the order they were sent in
const arrival = 'a0 a2 a1 a3 b0 b2 r1 b3 b1 r2 r5 r3 r4 c1 c0 c3 c2'.split(' ');

function mbox() {
  return arrival
    .map(id => messages.find(m => m.id === `${id}@example.org`))
    .map(m => {
      const date = new Date(m.date);
      const headers = [
        `From ${m.from.replace(/.*<|>/g, '')} ${date.toUTCString()}`,
        `From: ${m.from}`,
        'To: net-dev@example.org',
        `Subject: ${m.subject}`,
        `Date: ${date.toUTCString().replace('GMT', '+0000')}`,
        `Message-ID: <${m.id}>`,
        ...(m.parents.length
          ? [
              `References: ${m.parents.map(p => `<${p}>`).join(' ')}`,
              `In-Reply-To: <${m.parents.at(-1)}>`,
            ]
          : []),
        'MIME-Version: 1.0',
        'Content-Type: text/plain; charset=utf-8',
      ];
      const body = m.body.replace(/^From /gm, '>From ');
      return `${headers.join('\n')}\n\n${body}\n`;
    })
    .join('');
}

module.exports = { messages, mbox };

if (require.main === module) process.stdout.write(mbox());
