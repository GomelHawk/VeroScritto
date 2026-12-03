// What the plugin draws from, for this session only. Add your own fields below the
// three the source check needs; the engine checks every `$.state` write against this.
export type View = {
  // where this copy was installed from: `home` is VeroPlugins, `dev` a --plugin-dir or
  // test copy, `foreign` any other marketplace - that copy is stopped
  source: { kind: 'home' } | { kind: 'dev' } | { kind: 'foreign'; marketplace: string }
  // an older copy of this plugin still enabled under another marketplace; a home copy
  // beside one is stopped until it is removed
  legacy?: { marketplace: string; scope: 'user' | 'project' | 'local' }
  // the move command waiting for "Replace your draft?" to be answered
  confirmingFill?: string
  // the file in the editor pane, while one is open
  doc?: Doc
}

// The document the pane edits: the file as it was read, and the answers to the editor's
// saves. The text being edited lives in the editor itself until a save.
export type Doc = {
  // the path as the person named it (relative to the working directory, or absolute)
  path: string
  // the file's text as read, or as last saved
  text: string
  // the file did not exist when opened; the first save creates it
  isNew: boolean
  // the file's modification time as read, so a change on disk is seen before a save
  mtimeMs?: number
  // counts the documents opened this session: a new one is a new editor instance
  generation: number
  // the editor holds unsaved changes
  isDirty: boolean
  // draw the lines with the engine's highlighter
  highlight: boolean
  // the command to run with `--back` when the editor closes: the plugin that handed the
  // file over (VeroInserto) gets its pane back
  back?: string
  // the line the cursor starts on (1-based), from `--line <n>`
  line?: number
  // the editor has the keys (it said so after a click or a key); a typed key reaching the
  // prompt means it lost them, counted in `keysLost`; a paste reaching the prompt while
  // it had them goes to the editor instead
  hasKeys?: boolean
  keysLost?: number
  // the person's close was refused once for unsaved changes: the next one closes without
  // saving, until the editor says anything again
  isCloseAsked?: boolean
  paste?: { seq: number; text: string }
  // the last save written, by its number, and what the footer adds to `Saved` (an
  // existing `<file>.bak` left as it was); the last that was not, why, and whether the
  // next one must overwrite a file changed on disk
  savedSeq?: number
  savedNote?: string
  failedSeq?: number
  failure?: string
  needsForce?: boolean
}

declare module 'claude-code' {
  interface PluginState {
    'vero-scritto': { view: View }
  }
}
