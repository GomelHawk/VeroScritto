# VeroScritto - working notes

Context for continuing work on this repository. The current version is whatever
`plugins/vero-scritto/.claude-plugin/plugin.json` says; no other file states one. The
plugin's name is always written **VeroScritto** (display) or `vero-scritto` (key); the slogan
is *Edit in place.*

## Working rules

- **A question gets an answer, nothing else.** When the owner asks for information -
  "how does X work", "what about Y", "why is Z" - reply with the information and change
  no files. Do not edit, stage, create or delete anything as a side effect of answering.
- **Ask before changing anything that was not asked for.** If you spot something worth
  changing - wrong documentation, a bug, a stale reference, an obvious improvement - say
  what it is and why it should change, then wait for a yes. Noticing a problem while
  doing something else is a reason to report it, not a licence to fix it. Approval for
  one change never extends to the next thing you notice.
- **Never commit.** Do not run `git commit`, `git push`, `git tag`, `git rebase` or
  anything else that writes history - not even when the work is finished, the tree is
  clean and the change is obviously correct. Editing files and staging them is fine;
  creating a commit is the repo owner's call, always.
- **Finish with a really short commit description.** When an implementation is done, hand
  back a one-line commit message for the owner to use. One line, no body, no explanation
  wrapped around it.
- **Documentation describes the plugin as it is, not its history.** No "was decided",
  "replaced", "earlier design" or similar in any published file; a section that moves a
  user from an older release is the one exception.

## What this is

A Claude Code plugin - a **mod**: one TypeScript hooks module and one surface module -
that opens a file in a small editor beside the prompt, so a couple of words are changed
without asking Claude or leaving the conversation. `/vero-scritto <path>` reads the file
and opens a pane whose whole body is the editor; the keys go to it, `ctrl+s` writes the
file, `ctrl+q` closes. The rule it keeps: nothing is written until the person saves, and a
file that changed on disk meanwhile is never overwritten by the first `ctrl+s`. Nothing is
kept anywhere: no cache, no history; the `backup` option's `<file>.bak` is the one file
the plugin makes beside the person's own.

Repository `GomelHawk/VeroScritto`, plugin `vero-scritto`, display name `VeroScritto`, command
`/vero-scritto`, MIT. English only, by the owner's decision. Installed only from
[VeroPlugins](https://github.com/GomelHawk/VeroPlugins) (marketplace `vero-plugins`), the
one catalog for every Vero plugin; that repository's CLAUDE.md has the catalog rules and
the canonical source check, and its STANDARD.md the rules every Vero plugin follows.

## Repository layout

```
VeroScritto/                                      the plugin's repository (the catalog is VeroPlugins)
├── .gitattributes                          * text=auto eol=lf
├── .github/workflows/ci.yml                manifests + plugin test, shell lint, smoke, endings
├── .github/workflows/release.yml           a v* tag tells VeroPlugins' CI to re-check the entry
├── .github/dependabot.yml                  watches the CI actions; there are no deps
├── assets/                                 logo.png (1024×1024), horizontal-logo.png (1024×368)
├── tests/smoke.sh                          repo invariants: bash + grep + python3
├── install.sh / uninstall.sh               (--scope project|local DIR for a project)
├── CLAUDE.md                               this file
├── CONTRIBUTING.md                         testing, CI, publishing: for maintainers
├── README.md                               user-facing docs; byte-identical copy in the plugin
└── plugins/vero-scritto/                         the plugin, name "vero-scritto"
    ├── .claude-plugin/plugin.json          manifest: version, userConfig, "types" contract
    ├── hooks/hooks.json                    { "modules": ["./register.tsx"] }, nothing else
    ├── hooks/register.tsx                  the mod: the source check, /vero-scritto, the band, the pane, the file
    ├── hooks/editor.ts                     the surface module the pane's Client runs: keys, clicks, the drawing
    ├── hooks/buffer.ts                     the text model: lines, cursor, window, what each key does (pure)
    ├── hooks/source-check.ts               the shared source check: a byte-identical copy of VeroPlugins/shared/hooks/
    ├── types/index.d.ts                    $.state contract: PluginState['vero-scritto']
    ├── tests/buffer.test.ts                the text model, key by key
    ├── tests/editor.test.tsx               the plugin through the engine: open, keys, save, backup, close
    ├── tests/stopped.test.tsx              `claude plugin test`: stopped mode on both surfaces
    └── tests/source-check.test.ts          the source check's table: a copy of VeroPlugins/shared/tests/
```

## How it works

**The command.** `/vero-scritto`, registered in `session.start`, answers `command.run`. Alone
(or with an argument that is only quotes), `statusText()`: the name, the slogan, the keys,
the options' values. With a path (`argsOf()` strips quotes, or the leading `@` of an
unquoted path, so a VeroInserto mention works and a quoted path is taken as it stands, and takes `--back <command>` and `--line <n>` off the end, in
either order; a missing or bad number is no line), `openFile()`:
`$.fs.exists`, `$.fs.stat` (a folder, or a file over `MAX_BYTES`, 4 MiB, what one read
takes), `$.fs.read` (a text holding U+0000 or U+FFFD is not UTF-8 text - a UTF-16 file -
and is refused; one over `MAX_CHARS`, 90,000, serialized (`fits()` in `hooks/buffer.ts`,
`JSON.stringify`), too: the engine caps a `Client`'s props and posts at 100,000
serialized characters, a line break or quote counting two, and the text rides in them; a pane with a refused drawing is
empty), then `view.doc` is set (`path`, `text`, `isNew`, `mtimeMs`, `generation`
+ 1, `isDirty: false`, `highlight`, `back`, `line`) and `openPane()`: `$.ui.open({ id:
'vero-scritto', title: 'VeroScritto: <name>', focus: true, rows: 24 })` (the name through
`expand()`, as the header's path is; an open that fails puts back the document from
before it), inside the
command's hook (the box is empty by then; the open from `/vero-scritto` alone, below, waits
`OPEN_AFTER_MS`, 50 ms, for the box to empty). The answer on success starts with
`OPENED()`'s `VeroScritto: editing <path>`: the opener reads it back. A missing file opens
empty as a new one. The command alone while a document is open runs `openPane()` again,
which brings the pane forward (a tab behind another's); the keys come only from a click
(see Gotchas). One file at a time: a second path while
`view.doc.isDirty` is refused with a toast. The open is the person's own, so the pane is
placed at any width; `isPlaced: false` toasts the reason. No `closeOnEscape`: with a
`Client` in it, Escape only returns the keys, and a pane with unsaved text must not close
on it. The person's own close of unsaved text is refused once (`closeAnswer()` in
`buffer.ts`, `doc.isCloseAsked`, the `unsaved` toast) and closes without saving the next
time, unless the editor has said anything in between: Claude Code Desktop keeps `ctrl+q`
for itself (it opens the app's session switcher), so the close mark is the way out there.

**The pane.** `ui.render` for `Pane` `vero-scritto` draws one element, `<Client
key="editor-<generation>" module="./editor.ts" props={propsOf(doc, isFocused, rows)}
width="100%" height={rows}>`, `rows` being `e.props.scroll.bodyRows`, the room's rows
(a percentage height of a frame that grows to its content collapses to the first
drawing's height); the editor lays out to the rows the region reports (`surface.rows`),
`rows` standing in until the first layout. The key carries the
generation, so a new document is a new instance with fresh state and the same document
redrawn keeps its state and gets its props. `propsOf()` leaves undefined fields out: a
`Client`'s props are plain data and a hole is refused. A surface without `Client` (VS
Code, mobile) gets a line of text instead.

**The editor** (`hooks/editor.ts`, a `ClientModule`). On its first call it opens the
buffer from `props.text` (with `props.line`, at that line through `gotoLine()`, the
`ctrl+l` move, clamped into the file; the window follows on the next drawing), registers
`onKey` and `onPointer` once, and reads the latest props from a `WeakMap` keyed by the
surface, since the handlers run between renders. A
key goes through `press()` in `hooks/buffer.ts`, pure (a line's trailing `\r` is its
ending: `lineEnd()`; the cursor stops before it, it is not drawn, and a new line gets
the line's or the file's `\r`): `{ buffer, effect? }`. The buffer
is lines, a cursor (`row`, `col` in code units, `wantCol` the display column vertical
moves aim for), a window (`top`, `left`), `isDirty`, a `mode` (`edit`, the `search` and
`goto` prompts, `confirm-close`), the last `query` and a `status` line. No cut, undo or
selection: a micro editor, by the owner's decision. A named `space` key is
a space; a ctrl chord the editor does not use is named in the status, so the person can
tell a chord the terminal or the engine kept from one that arrived (`ctrl+c` and `ctrl+d`
release the keys, per the engine). Find (`ctrl+w`, `ctrl+f`) is a prompt that starts from the
last query; Enter runs `findNext()` from the cursor, from one past it when the cursor
already stands on a match, so `ctrl+w` Enter again walks the matches, around the end.
`scrollIntoView()` keeps the cursor in the text area (the region less a header row, a
footer row and the gutter); `expand()` draws a tab as spaces to the next stop of
`TAB_WIDTH` 4 and any other control character (C0, DEL, C1) or format character
(`\p{Cf}`: zero-width and bidi marks) as `?`, one cell, and `displayCol()` / `colAt()` map
between positions and cells. The drawing: a bold header (path, `[modified]`, `(new
file)`, `Ln`/`Col`), the window's lines, a dim footer (`footer()`, one short line: the
mode's prompt or question, else the status, else `KEYS`; while the pane has not got the
keys, how to give them). Every line is its own `Box` row: a gutter `Text` (the number,
right-aligned) and the line, a `Code` with `path` for the language and `wrap:
'truncate-end'`, or plain `Text` when `highlight` is off, on the `desktop` surface (it draws
a `Code` as a boxed block with a copy mark; `propsOf()` turns the prop off there) or the line is blank or all
spaces (the engine's `Code` drops such a line, which would put the gutter out of step);
the cursor line is `Text` pieces with the cursor cell `inverse`. Every line is cut to the
window first, so the horizontal scroll is the plugin's. A click (`onPointer`, `down`,
left) puts the cursor under it.

**Effects and messages.** `press()` returns an effect for what the buffer cannot do:
`save` (ctrl+s, or `s` at the close question) and `close` (ctrl+q on clean text, `y` at
the question). The editor posts them with `surface.post()` (a save whose text does not `fit()` is not
posted: the footer says it is too large): `{ kind: 'save', seq, text,
force, isDirty }`, `{ kind: 'close' }`, and `{ kind: 'dirty', isDirty }` whenever the
dirtiness changes, every post carrying `isDirty` since one frame delivers one post. The
`ui.message` hook (`messageOf()` validates the data: it comes from code, not from a fact)
handles them: a save runs `save()` - `$.fs.stat` first, and a `mtimeMs` other than the
one read refuses with `failedSeq` + `failure` + `needsForce: true` unless the message said
`force`, and so does a file that exists now when the document was new (no `mtimeMs`); with the `backup` option, on the
document's first save that gets this far (no `savedSeq` yet) and a file on disk, the
current content is written to `<path>.bak` unless `bakListed()` finds an entry of that
name in the folder's `$.fs.list` - of any kind, a link that leads nowhere included, which
`$.fs.exists` would follow and the write would go through - which is never replaced: the
save goes on and `savedNote` (`BAK_KEPT`) takes the footer's `Saved.`; a folder that
cannot be listed gets no `.bak` and `BAK_UNKNOWN` in the footer;
later saves of the document never touch the `.bak`, so it holds the file from before the
editing; a new open is a new `Doc` and starts the rule again, and a `/clear` keeps the
`Doc` and with it `savedSeq`. Then
`$.fs.write`, a new stat, and `doc.text`, `mtimeMs`, `savedSeq`, `savedNote`, `isDirty: false` - and
answers `{ props }` so the editor sees the result without a redraw. The editor's
`settled()` reads `savedSeq` / `failedSeq` against its `pendingSeq`: saved, the buffer is
clean unless typed into since (then it posts `dirty` again) and the footer shows
`savedNote` when there is one; failed, the footer says why.
A close is `closeDoc()`: `view.doc` cleared, `$.ui.close`, then `handBack()`.

**The keys and a paste.** The engine hands a paste to the prompt box whatever holds the
keys. So the editor tells the hooks module when it has them (`{ kind: 'keys' }` on the
first key or click; any message counts, `doc.hasKeys`), and a `prompt.edit` hook, while
`hasKeys`, takes an edit with no `key` into the empty box (a paste, as the engine marks
it; a lone newline excepted) off the box (`{ text: '', cursor: 0 }`) and hands its text to the editor through
`doc.paste` (`{ seq, text }`, applied once, CRLF made LF, `insert()` at the cursor). The
engine folds a paste of more than two line breaks, or a long one, into `[Pasted text #n
+m lines]` and keeps the text in the composer's own store, which no plugin API reads;
`prompt.edit` then carries the fold as `inputText` (the event's text is a diff of the box
before and after). Such an edit (`FOLDED_PASTE`) is left to the box with a toast
(`TOAST.longPaste`). The engine also sends a keybinding's newline and a burst of keys
folded into one edit without a `key`, and nothing tells the hooks module about an Esc, so
a key-less edit into a box with a draft stays there. That edit, or one with a `key`,
while `hasKeys` means Esc gave the keys back unseen: `hasKeys` off,
`doc.keysLost` + 1, and the editor's footer says `click here to type` again.

**Closing.** The person's close (the mark, ctrl+x x) reaches the `ui.close` hook with
`origin.kind === 'person'`: while `doc.isDirty` it answers `{ value: undefined }` without
`next`, which keeps the pane, and toasts what to press. Otherwise the document is
forgotten (not on `unload`), the close passes, and `handBack()` runs. `turn.start` keeps
`view.doc` across turns, so the pane stays up while Claude works, and `session.end` keeps
it too: a `/clear` leaves the pane on screen, so the document and its unsaved text stay.

**Handing back.** A plugin that sends a file here and wants its pane back afterwards
(VeroInserto's `edit` button) runs `vero-scritto "<path>" --back <its command>`;
`doc.back` keeps the command, and `handBack()` runs `$.command.run({ command: doc.back,
args: '--back' })` when the editor closes, a rejection (that plugin is gone) ignored. Only
a Vero plugin's own command is a target (`isHandBack()`): a name `vero-<name>` that
`$.command.list()` lists with `source: 'plugin'` and `plugin` the same name, and lists no
other command of that name, checked when the file opens (any other name is dropped; the file still opens) and again at the close. The
contract is the two strings: the `--back <command>` argument and the `VeroScritto:
editing ` answer prefix; VeroInserto's CLAUDE.md names the same two. A plugin cannot
watch another plugin's panes (`$.ui.panes()` lists its own, and an op such as `ui.open`
reaches only the hooks above its caller), which is why the hand-back is a command. A
command hook may not run a command itself (the engine refuses: it would wait on the turn
the hook holds), so `handBack()` runs from `ui.message` and `ui.close`, never from
`command.run`.

**Options.** `backup` (off) and `highlight` (on), read off `config` in `register`.

**Source check.** VeroScritto works only when installed from VeroPlugins or loaded as a
development copy. `refreshSource()` runs first in `session.start` and again on
`turn.start` - every turn while stopped, at most every 10 s (`RECHECK_MS`,
`$.clock.now()`) while working: `sourceOf($.plugin.root)` reads the marketplace off the
root (`<config dir>/plugins/cache/<marketplace>/<plugin>/<version>`; no such segment means
`dev`), and a `home` copy then reads `$.settings.read({ source })` for `user`, `project`
and `local` and asks `legacyCopies()` whether an older copy of `vero-scritto` is still enabled
under another marketplace; such a copy counts only when its install folder exists
(`$.fs.exists(cacheDirOf())`, a failed check counting as absent), so a settings line alone
never stops the plugin. `foreign`, or a legacy copy, means **stopped** (`view.source`,
`view.legacy`): every hook's first line is the engine's own behaviour; `session.start`
registers the command and shows one toast; `/vero-scritto` answers `stoppedMarkdown()` /
`legacyMarkdown()`; and the `AbovePrompt` hook, otherwise `next(e)`, draws the stopped
row - `stoppedBand()` with a `MOVE_LABELS` button per `moveSteps()` command
(`vero-scritto-move:1..4`), or `legacyBand()` with a `REMOVE_LABELS` button per
`removeSteps()` command (`vero-scritto-move:remove-1..2`), then `RESTART_NOTE`, then what
`next(e)` drew beneath - with no ×. The old marketplace's removal is offered only for
one named `vero…` (`isVeroMarketplace()`): any other may hold plugins the person uses.
A button puts its command
(`moveSteps()` / `removeSteps()`) into the prompt box with `$.prompt.fill({ mode: 'replace' })` for the
person to press Enter on. A draft in the box (`$.prompt.read()`) is asked about first
(`view.confirmingFill`, `REPLACE_QUESTION`, `vero-scritto-move:replace` / `vero-scritto-move:cancel`);
a refused fill toasts `fillRefusedToast()`. All texts, keys and rules come from
`hooks/source-check.ts`, the byte-identical copy of VeroPlugins' canonical file; its table
is `tests/source-check.test.ts`. The test seam: a `dev` copy reads
`$.env.get('VERO_TEST_ROOT')` and, when set, takes its source from that path; only a dev
copy consults it, so no installed copy can opt out.

## Gotchas discovered the hard way

- **A `Client` gets the keys from a click, and from nothing else.** Read off the engine
  (2.1.309): a pointer `down` in the drawing's region makes it the held drawing and clears
  the pane's focus; Esc, ctrl+c and ctrl+d release it; a pane becoming focused releases it.
  `$.ui.open({ focus: true })` focuses the pane's ring, which with no Button, Input or
  Select sends keys to the prompt; no chord reaches a `Client`; `$.ui.focus` cannot name
  one. So `e.props.isFocused` is false while the editor has the keys: the footer's
  hint goes by `hasKeys`, set on the first click or key, and says `click here to type`
  until then.
- **The engine's `Code` drops a blank line.** A multi-line `source` with empty lines
  draws fewer rows than lines; draw a line per element and blank ones as `Text`.
- **A named `space` key.** The terminal hands a `Client` the space bar as `{ key: 'space' }`.
- **`$.command.run` from a `command.run` hook is refused** (it would wait on the turn the
  hook holds); run commands from other events.

- **Never declare `hooks` in `plugin.json`.** `hooks/hooks.json` is auto-discovered;
  naming it in the manifest loads it twice and the plugin fails to load.
- **`hooks.json` names the module and nothing else.** `tests/smoke.sh` asserts the content.
- **Never add a top-level `bin/`.** claude.ai organization distribution rejects it.
- **`version` in `plugin.json` pins the plugin.** The catalog is VeroPlugins; never put
  `version` in its entry.
- **`name` is the user-visible key** in `enabledPlugins`. Renaming needs `renames` in
  VeroPlugins' catalog.
- **`$.plugin` has `name` and `root` only, no provenance.** `<name>@<marketplace>` exists
  on the `plugin.register` event, which a plugin cannot hook for itself; the path is the
  source check.
- **`$.settings.read({ source: 'user' | 'project' | 'local' })`** returns that one file's
  object, `enabledPlugins` included, with no permission prompt; a scope with no file is
  `{}`. In a test it is an op answered with `{ value }`.
- **`$.env.get` takes a string literal**; `claude plugin validate` lists the names read.
  `mock.env` answers it in a test from a fixed set; a test that changes the environment
  between turns answers `env.get` itself.
- **The command name must be a literal** in both `$.command.register` and the
  `command.run` matcher. Through a `const`, `claude plugin validate` lists the hook as a
  gate without `.catch` instead of "answers its own command".
- **Every hook but `session.start`, `turn.start` and `session.end` ends with a `.catch`.**
  A hook that throws is skipped; `claude plugin validate` flags `ui.close`, `tool.call`
  and a render that replaces the engine's drawing without one. The handler is `next(e)`
  on the engine's own events (there it answers what the hook's own `next` settled to and
  runs nothing twice), `{ text: TOAST.error }` for `/vero-scritto`, one dim line for the
  plugin's own pane. A promise nobody awaits ends in a `.catch` too: a press goes through
  `pressed()`, and a toast built from a read that may have fallen back is never empty.
- **`/clear` fires `session.end` (`reason: 'clear'`) and no `session.start`.** The
  conversation goes on under a new session id with the same process, state and panes.
  `session.end` resets only what belongs to the conversation; what a later hook needs
  from `session.start` is kept there or worked out again when first needed; a pane left
  open keeps its content. Anything that must outlast the session goes in `$.store`.
- **A test answers every event the plugin's hooks call `next` on** - `ui.render`,
  `turn.start`, `session.end` - or the kit fails with "no implementation".
- **`$.fs` has no delete.** Anything written to disk stays.
- **The mod API is early access.** Re-run `claude plugin validate` and `claude plugin test`
  against each new Claude Code release before cutting one of ours.

## Testing

```bash
tests/smoke.sh                                   # repo invariants
claude plugin test ./plugins/vero-scritto              # stopped mode, the source check's table, your tests

claude plugin validate ./plugins/vero-scritto          # manifest, hooks module, state contract
claude plugin validate ./plugins/vero-scritto --strict # for CI
```

Loading the plugin once with `--plugin-dir` makes the engine write its declarations into
`plugins/vero-scritto/.claude-plugin/types/` (self-ignored) and a `tsconfig.json` beside
`plugin.json` (in `.gitignore`); after that, `npx -p typescript tsc -p plugins/vero-scritto`
type-checks the module and the tests.

Live, in a scratch repository:

```bash
claude --plugin-dir /path/to/VeroScritto/plugins/vero-scritto
```

Try: `/vero-scritto README.md` - the pane opens; click into it; the arrows, PgDn, Home and
End; type, space, Enter, Backspace; `ctrl+w` a word, Enter, `ctrl+w` Enter again;
a paste from the clipboard; `ctrl+s` and check the file; change the
file in another editor, type, `ctrl+s` twice; Esc, type in the prompt, a click
back; the close mark while modified (a toast, the pane stays); `ctrl+q`, `y`. A `.ts`
file with blank lines for the colours and the gutter. A UTF-16 file (refused, the reason
in the answer). With VeroInserto loaded too: `@@`, `edit` beside a file, `ctrl+q`, the
tree back with the draft. A narrow terminal, and the pane docked in fullscreen (`tui:
fullscreen` in settings). A chord that never arrives is named on the bottom line when it
does arrive; silence means the terminal or the engine kept it.

A scripted terminal can drive all of this: `pexpect` + `pyte` spawn `claude --plugin-dir
...` in a scratch repository, send keys (`@`, a pause, `@`; `\x1b[B` for Down; SGR mouse
`\x1b[<0;x;yM` / `m` for a click, `64`/`65` for the wheel) and read the screen, inverse
cells marking the focus ring. Strip every `CLAUDE*` variable from the child's
environment, or the nested session loads no plugins; answer the trust dialog first.

Add a case to the tests for anything you fix in the module, and to `smoke.sh` for
anything in the scripts.

## Cutting a release

**Trigger.** The owner says "update version", "bump the version", "prepare a release" or
anything equivalent. Run the whole procedure; do not start it unprompted, and do not skip
steps because the change looks small.

### 1. Collect every change since the last release

```bash
# tags are plain `v<version>`, e.g. v1.0.0. A pattern that matches nothing fails silently
# and rebuilds a changelog for work already shipped, so keep these two in step.
LAST="$(git describe --tags --abbrev=0 --match 'v[0-9]*' 2>/dev/null)"
[ -n "$LAST" ] || LAST="$(git log -1 --format=%H \
    -S'"version"' -- plugins/vero-scritto/.claude-plugin/plugin.json)"

git log --no-merges --format='%h %s' "$LAST..HEAD"
git diff --stat "$LAST..HEAD"
git diff "$LAST..HEAD" -- plugins/vero-scritto
```

Read the diff, not only the subjects. Keep CI, tests and internal refactors out of the
user-facing notes.

### 2. Propose a number

| What changed | Bump |
| :-- | :-- |
| a command, option or key removed or renamed | major - `2.0.0` |
| a new option, button or capability | minor - `1.1.0` |
| fixes, wording, docs, CI, tests only | patch - `1.0.1` |

### 3. Ask before editing anything

Put it to the owner with `AskUserQuestion`: the computed number first, the neighbouring
ones as alternatives, each labelled with why it fits. Their answer wins. Never bump
without a reply.

### 4. Make the edits

- **`plugins/vero-scritto/.claude-plugin/plugin.json`** - `version`. The only place a
  version has any effect. Never also in the marketplace entry.
- **`plugins/vero-scritto/CHANGELOG.md`** - a new `## <version> - <YYYY-MM-DD>` at the top,
  user-facing, grouped, never raw commit subjects.
- Anything the release makes untrue in `README.md`, `plugins/vero-scritto/README.md` (keep
  them byte-identical) or this file.
- Run `tests/smoke.sh`, `claude plugin test ./plugins/vero-scritto` and both
  `claude plugin validate` commands, and report the result.

### 5. Hand back - never execute

No commit, no push, no tag. Stage the edits and hand the owner:

1. The one-line commit message.
2. **Release notes** for the GitHub Release body: the changelog entry as a standalone
   note, opening with one sentence on why anyone should care.
3. The commands:

```bash
git add -A && git commit -m "VeroScritto <version>" && git push
git tag v<version> && git push origin v<version>
gh release create v<version> --title "VeroScritto <version>" --notes-file notes.md
```

### What a release actually is

Users' marketplace is VeroPlugins, whose `vero-scritto` entry follows this repository's
**`main`** (a `git-subdir` source, no ref), so pushing a bumped `version` to `main` **is**
the release; the tag and the GitHub Release announce it. The `v<version>` tag also runs
`.github/workflows/release.yml`, which sends `plugin-released` to VeroPlugins (secret
`VEROPLUGINS_DISPATCH_TOKEN`), whose CI then re-checks the entry against this repository.
A fix pushed without a version bump reaches nobody (the cache is keyed by version, at
`~/.claude/plugins/cache/vero-plugins/vero-scritto/<version>/`), and unfinished work on
`main` ships the moment the version changes - keep it on a branch. Users update with
`/plugin marketplace update vero-plugins`, then `/plugin update vero-scritto@vero-plugins`,
and a restart.

## Open ideas, not implemented

None yet.
