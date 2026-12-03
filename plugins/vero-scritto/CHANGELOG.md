# Changelog

## 1.0.1 - 2026-12-03

### Fixed

- **You can always leave the editor.** Closing the pane with unsaved changes is refused
  once, with a note; closing it again closes without saving. In Claude Code Desktop
  `ctrl+q` is the application's own key and never reaches the editor, so this is the way
  out there.
- **In Claude Code Desktop the lines are plain text.** Coloured lines were drawn there as
  boxed blocks with a copy mark, and changed shape as the cursor moved.

## 1.0.0 - 2026-12-02

### New

- `/vero-scritto <path>` opens the file in a pane with a small editor: the arrows, Home,
  End, PgUp and PgDn move, typing edits, `ctrl+s` saves, `ctrl+q` closes and asks first
  when the text is unsaved.
- `--line <n>` after the path starts with the cursor on that line.
- Find (`ctrl+w`, then `ctrl+w` Enter again for the next), go to a line (`ctrl+l`), a
  paste from the clipboard at the cursor while the prompt is empty.
- Lines highlighted by the file's language (`highlight` option); a file changed or
  created on disk meanwhile is not overwritten without a second `ctrl+s`; a path that
  does not exist is created on the first save; a file that is not UTF-8 text is refused;
  the `backup` option keeps the file as it was before you edited it in `<file>.bak`, and
  never replaces a `<file>.bak` already there.
- Opened from VeroInserto's tree (its `edit` button), the tree comes back when the
  editor closes.
- Installs from [VeroPlugins](https://github.com/GomelHawk/VeroPlugins), the one
  marketplace for every Vero plugin. A copy installed from anywhere else pauses and shows,
  above the prompt, the buttons that move it there.
