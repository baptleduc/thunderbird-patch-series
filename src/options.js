// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Baptiste Le Duc <baptiste.leduc@etik.com>
// Every checkbox, number and list of the page is a setting stored under its id; its
// default is how the page comes (checkboxes unticked, the selected option)
const fields = [...document.querySelectorAll('input[type=checkbox], input[type=number], select')];
const saved = document.getElementById('saved');
const prop = f => (f.type === 'checkbox' ? 'checked' : 'value');

messenger.storage.local.get(Object.fromEntries(fields.map(f => [f.id, f[prop(f)]]))).then(values =>
  fields.forEach(f => {
    f[prop(f)] = values[f.id];
  }),
);
for (const f of fields)
  f.onchange = async () => {
    await messenger.storage.local.set({ [f.id]: f[prop(f)] });
    saved.style.visibility = 'visible';
    setTimeout(() => {
      saved.style.visibility = 'hidden';
    }, 1500);
  };
