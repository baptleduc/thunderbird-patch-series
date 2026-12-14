// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Baptiste Le Duc <baptiste.leduc@etik.com>
// Every checkbox, number and list of the page is a setting stored under its id; its
// default is how the page comes (checkboxes unticked, the selected option)
const fields = [...document.querySelectorAll('input[type=checkbox], input[type=number], select')];
const saved = document.getElementById('saved');
const prop = f => (f.type === 'checkbox' ? 'checked' : 'value');

// A diff colored by diff.js as the settings of the page say
const SAMPLE = `diff --git a/foo.c b/foo.c
--- a/foo.c
+++ b/foo.c
@@ -1,3 +1,3 @@ int foo(void)
 int foo(void)
-\treturn 0;
+\treturn bar( 1);
 }
`;
function preview() {
  const pre = document.createElement('pre');
  pre.id = 'preview';
  pre.textContent = SAMPLE;
  document.getElementById('preview').replaceWith(pre);
  // The style of the previous preview, after the page's own
  document.querySelector('head > style ~ style')?.remove();
  const settings = Object.fromEntries(
    Object.keys(DIFF_DEFAULTS).map(id => {
      const f = document.getElementById(id);
      return [id, f[prop(f)]];
    }),
  );
  colorDiff(document, pre, settings);
}

messenger.storage.local
  .get(Object.fromEntries(fields.map(f => [f.id, f[prop(f)]])))
  .then(values => {
    for (const f of fields) f[prop(f)] = values[f.id];
    preview();
  });
for (const f of fields)
  f.onchange = async () => {
    preview();
    await messenger.storage.local.set({ [f.id]: f[prop(f)] });
    saved.style.visibility = 'visible';
    setTimeout(() => {
      saved.style.visibility = 'hidden';
    }, 1500);
  };
