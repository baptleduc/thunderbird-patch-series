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
function preview(hovered) {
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
  colorDiff(document, pre, { ...settings, diffTheme: hovered ?? settings.diffTheme });
  themeButton.textContent = `${themes.selectedOptions[0]?.text ?? ''} ▾`;
}

// The list of themes opens under its button, or above when there is more room
// there; placed before it shows, or it would show first in the middle
const themes = document.getElementById('diffTheme');
const themeButton = document.getElementById('themeButton');
themes.addEventListener('beforetoggle', e => {
  if (e.newState !== 'open') return;
  const button = themeButton.getBoundingClientRect();
  const below = innerHeight - button.bottom;
  const up = button.top > below;
  Object.assign(themes.style, {
    left: `${button.left}px`,
    top: up ? 'auto' : `${button.bottom}px`,
    bottom: up ? `${innerHeight - button.top}px` : 'auto',
    maxHeight: `${up ? button.top : below}px`,
  });
});
// While the list is open, the saved theme: a listbox changes on each arrow key, which
// previews; a click or Enter picks and saves, Escape or a click outside goes back to it
let kept;
themes.ontoggle = e => {
  if (e.newState === 'open') {
    kept = themes.value;
    themes.focus();
  } else if (kept === undefined) themes.onchange();
  else {
    themes.value = kept;
    kept = undefined;
    preview();
  }
};
const pick = () => {
  kept = undefined;
  themes.hidePopover();
};
themes.onclick = e => e.target instanceof HTMLOptionElement && pick();
// Only Enter is cancelled: the focus goes back to the button, which it would press
// and open the list again; returning false would cancel the arrow keys too
themes.onkeydown = e => {
  if (e.key !== 'Enter') return;
  e.preventDefault();
  pick();
};
// The theme under the mouse is previewed, not saved
themes.onmouseover = e => e.target instanceof HTMLOptionElement && preview(e.target.value);
themes.onmouseleave = () => preview();

messenger.storage.local
  .get(Object.fromEntries(fields.map(f => [f.id, f[prop(f)]])))
  .then(values => {
    for (const f of fields) f[prop(f)] = values[f.id];
    preview();
  });
// A number field changes only once left: it saves as it is typed, once in its range
for (const f of fields)
  f[f.type === 'number' ? 'oninput' : 'onchange'] = async () => {
    if (!f.checkValidity()) return;
    preview();
    if (f === themes && kept !== undefined) return;
    await messenger.storage.local.set({ [f.id]: f[prop(f)] });
    saved.style.visibility = 'visible';
    setTimeout(() => {
      saved.style.visibility = 'hidden';
    }, 1500);
  };
// An emptied number field is not saved, being required; left empty, it takes its
// default back, to step from it and not from its minimum
for (const f of fields)
  if (f.type === 'number')
    f.onchange = () => {
      if (f.value !== '') return;
      f.value = f.defaultValue;
      f.oninput();
    };
