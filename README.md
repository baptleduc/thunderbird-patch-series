<p align="center"><img src="src/icon.svg" alt="Patch Series logo" width="96"></p>

<h1 align="center">Patch Series</h1>

<p align="center"><a href="https://buymeacoffee.com/baptistelee"><img src="https://img.shields.io/badge/Buy%20me%20a%20coffee-ffdd00?logo=buymeacoffee&amp;logoColor=black" alt="Buy me a coffee"></a></p>

A Thunderbird / Betterbird extension to simplify the reading of mailing-list
patch series.

> [!WARNING]
> This project was vibe coded. I needed to read patch series in patch order in
> my mail client, and wanted the tool more than the time to write it. An AI
> coding assistant wrote the code, I directed and reviewed the changes.
> Expect rough edges, and report them.

Open any message of a series (cover letter, patch or reply) and click
**Patch series** in the message header toolbar. Its **git am** button copies
the command that downloads the patches from lore as an mbox and applies them,
to paste in a terminal at the top of the tree.

![Patch series in Thunderbird: the series in patch order, with its replies and reviews](docs/demo.gif)

## Colored diffs

The diff of a plain text patch is colored, light or dark as the system.
The extension settings choose the colors, among them themes of highlight.js
as the Colored Diffs add-on offers (Solarized, Nord, Dracula, Gruvbox...),
or turn them off; they set the width of tabs and the size of the text, and
can show the spaces and tabs of the added and removed lines.

## Keyboard

- `Alt+Shift+Down`: next patch of the series
- `Alt+Shift+Up`: previous patch

Change them in Settings > Add-ons > ⚙ > Manage Extension Shortcuts.

## Build

```
make build
```

Then Settings > Add-ons > ⚙ > Install Add-on From File.

## How to contribute

Issues and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md)
for how to write the commits, run the tests and sign off your work.

## License

Copyright (C) 2026 Baptiste Le Duc <baptiste.leduc@etik.com>

GPL-3.0-or-later, see [LICENSE](LICENSE).
