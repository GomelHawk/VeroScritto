<p align="center">
  <img src="https://raw.githubusercontent.com/GomelHawk/VeroScritto/main/assets/horizontal-logo.png"
       alt="VeroScritto - Edit in place."
       width="600">
</p>

<p align="center">
  <a href="https://github.com/GomelHawk/VeroScritto/actions/workflows/ci.yml"><img src="https://github.com/GomelHawk/VeroScritto/actions/workflows/ci.yml/badge.svg" alt="CI status"></a>
  <a href="https://github.com/GomelHawk/VeroScritto/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT licence"></a>
  <img src="https://img.shields.io/badge/Claude%20Code-plugin-8a63d2.svg" alt="Claude Code plugin">
</p>

Open a file in a small editor beside the prompt, change what you need, save, and keep talking to Claude.

Sometimes a file needs two words changed and asking Claude is the long way round: you
describe the change, wait, read the diff, confirm. Opening the file somewhere else means
leaving the conversation. VeroScritto puts a small editor in a pane next to the prompt:
`/vero-scritto notes.md` opens the file, the arrows move, you type, `ctrl+s` saves,
`ctrl+q` closes, and the prompt is where you left it.

<p align="center">
  <img src="https://raw.githubusercontent.com/GomelHawk/VeroScritto/main/assets/promo.png"
       alt="VeroScritto at work in Claude Code"
       width="840">
</p>

## What you get

- **A micro editor in a pane**: move with the arrows, Home, End, PgUp and PgDn, type,
  delete, paste, find, go to a line. Enough for a couple of words; nothing to learn.
- **Code in colour**: in the terminal, lines are highlighted by the file's language, as
  Claude Code highlights code in its answers. The line under the cursor is plain, so the
  cursor is always visible. In the desktop app every line is plain text.
- **Nothing happens until you save**: `ctrl+s` writes the file, and a file that changed
  on disk while you were editing is not overwritten without a second `ctrl+s`. A
  `backup` option keeps the file as it was before you edited it in `<file>.bak`.
- **New files too**: a path that does not exist opens empty and is created on save.

## Install

Two commands, typed inside Claude Code. Type the first, press Enter and wait for
`✔ Successfully added marketplace: vero-plugins`, then type the second:

```
/plugin marketplace add GomelHawk/VeroPlugins
```

```
/plugin install vero-scritto@vero-plugins
```

Then restart Claude Code. If you already added VeroPlugins for another Vero plugin, only
the second command is needed. There is nothing to configure and no API key involved.

> Type each line on its own. If a panel appears asking for a `marketplace source`, it
> wants only `GomelHawk/VeroPlugins` and nothing else on the line.

Prefer a terminal? The same two commands work there, back to back:

```bash
claude plugin marketplace add GomelHawk/VeroPlugins
claude plugin install vero-scritto@vero-plugins
```

In the desktop app, where `/plugin` does not run: click **+** next to the prompt box, then
**Plugins**, **Add marketplace** with `GomelHawk/VeroPlugins`, then **Add plugin**.

To check it took, type `/vero-scritto`: it describes the plugin.

**Only from VeroPlugins.** VeroScritto works only when installed from VeroPlugins. A copy
installed from anywhere else pauses and shows, above the prompt, the buttons that move
it here: press them one after another, pressing Enter after each, then restart Claude
Code. Your files stay as you saved them.

<details>
<summary>Installing from a copy of this repository</summary>

```bash
git clone https://github.com/GomelHawk/VeroScritto
cd VeroScritto
./install.sh                                    # for you, in every project
./install.sh --scope project ~/work/our-app     # for everyone who works in our-app
```

`install.sh` checks the plugin and installs it from VeroPlugins. `--scope project DIR`
writes VeroScritto into `DIR/.claude/settings.json` - VeroPlugins and the plugin, never the
path of your copy - so once that file is committed, everyone who trusts the folder gets
VeroScritto without installing anything themselves. `--scope local DIR` does the same in
`DIR/.claude/settings.local.json`, for you alone. Without a copy of the repository, the
same team install is two commands run inside that project:

```bash
claude plugin marketplace add GomelHawk/VeroPlugins --scope project
claude plugin install vero-scritto@vero-plugins --scope project
```
</details>

## Using it

Type the command with the file's path, relative to the project or absolute:

```
/vero-scritto src/app.ts
```

Add `--line <n>` to start with the cursor on that line (`/vero-scritto src/app.ts --line 120`);
a path with spaces goes in double quotes.

A pane opens above the prompt (beside the transcript in a wide terminal). Click into it
once: that gives it the keys (Claude Code hands a plugin's drawing the keys on a click,
never on its own). The top line names the file and the cursor's position, the lines follow
with their numbers, and the bottom line says what the keys do or asks a question.

```
 src/app.ts [modified]   Ln 12, Col 7
 10 export function greet(name: string) {
 11   const text = `Hello, ${name}`
 12   return text
 13 }
 ^S save ^Q close ^W find ^L line
```

| Keys | What they do |
| :-- | :-- |
| arrows, Home, End, PgUp, PgDn | move; `ctrl+←` / `ctrl+→` by word; `ctrl+Home` / `ctrl+End` to the start and the end of the file |
| typing, Enter, Tab, Backspace, Delete | edit |
| `ctrl+s` | save |
| `ctrl+q` | close; with unsaved changes it asks: `y` discards, `s` saves, any other key stays. In the desktop app this key is the app's own and does not reach the editor: close the pane with its **×** |
| the pane's **×** | close; with unsaved changes it stays open once and says so, and a second **×** closes without saving |
| `ctrl+w` | find (case does not matter): type, Enter finds from the cursor, around the end; `ctrl+w` Enter again finds the next |
| a paste | goes in at the cursor, while the editor has the keys and the prompt is empty (with a draft there, the paste joins the draft): up to three lines at a time. Claude Code folds a longer paste into `[Pasted text #1 +n lines]` and keeps its text where no plugin can read it, so that one stays in the prompt and a message says so |
| `ctrl+l` | go to a line number |
| `ctrl+a` / `ctrl+e` | the start / the end of the line |
| Esc | give the keys back to the prompt; the pane stays open. A click in the pane returns them |
| a click | gives the pane the keys, and puts the cursor there |

There is no selection: a plugin's pane gets no mouse selection from Claude Code. In a
prompt at the bottom, `ctrl+q` cancels. A chord the editor does not use is named on
the bottom line, so you can tell a key the terminal kept from one that arrived. A file
that another program changed or created after you opened it is not overwritten: the bottom line says
so, and a second `ctrl+s` overwrites it. One file is open at a time; `/vero-scritto` with
another path while the first has unsaved changes says so and opens nothing. A file over
90,000 characters as Claude Code counts them (a line break, tab, quote or backslash
counts two) is refused with the reason: a Claude Code pane takes that much and no more;
text that grows past it is not saved, and the bottom line says so. A Windows file keeps
its CRLF line endings, new lines included. A file that is
not UTF-8 text (a UTF-16 `.ini`, a binary) is refused rather than shown as garbage.

**From VeroInserto's tree.** With [VeroInserto](https://github.com/GomelHawk/VeroInserto)
installed, the `edit` button beside a file in its tree opens the file here; when you
close the editor, the tree comes back where it was.

`/vero-scritto` alone describes the plugin and shows the options' values. The editor runs in
the terminal and in the desktop app; on other surfaces the pane says it cannot draw one.

## Options

Set them in `/config`, under the plugin's name.

| Option | Default | What it does |
| :-- | :-- | :-- |
| `backup` | off | On the first save after you open a file, the file as it was is written to `<file>.bak` beside it; later saves leave that copy alone. A `<file>.bak` already there is never replaced: the save goes through and the editor's bottom line says the backup was left as it was. A new file gets none, and so does a file whose folder cannot be listed (the bottom line says so). |
| `highlight` | on | Colour the lines by the file's language. Off: plain text. |

## Updating

Nothing updates by itself, and Claude Code will not tell you a new version exists. New
versions are announced at
[github.com/GomelHawk/VeroScritto/releases](https://github.com/GomelHawk/VeroScritto/releases);
watch the repository if you want an email.

Inside Claude Code, one command at a time, same as installing:

```
/plugin marketplace update vero-plugins
```

```
/plugin update vero-scritto@vero-plugins
```

Then restart Claude Code. From a terminal, where you can run them back to back:

```bash
claude plugin marketplace update vero-plugins
claude plugin update vero-scritto@vero-plugins
```

`claude plugin list` shows which version you have.

## Uninstalling

Inside Claude Code:

```
/plugin uninstall vero-scritto@vero-plugins
```

or, from a clone, `./uninstall.sh` (`./uninstall.sh --scope project ~/work/our-app` for a
project install). The VeroPlugins marketplace stays registered for your other Vero
plugins.

Nothing is left behind: VeroScritto writes only the files you save, and the `.bak` copies
the `backup` option makes beside them.

## Requirements

Claude Code with plugin support, in the terminal or the desktop app. Nothing else to install.

## Contributing

How to test changes, what CI checks and how releases reach users are in
[CONTRIBUTING.md](CONTRIBUTING.md).

## License

MIT
