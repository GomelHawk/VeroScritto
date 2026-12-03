import { atom, read, update } from 'claude-code'
import type { CommandInfo, EngineInterface, Register } from 'claude-code'

import type { Doc, View } from '../types'
import {
  MOVE_LABELS,
  REMOVE_LABELS,
  REPLACE_NO,
  REPLACE_QUESTION,
  REPLACE_YES,
  RESTART_NOTE,
  cacheDirOf,
  fillRefusedToast,
  legacyBand,
  legacyCopies,
  legacyMarkdown,
  legacyToast,
  moveSteps,
  removeSteps,
  sourceOf,
  stoppedBand,
  stoppedMarkdown,
  stoppedToast,
} from './source-check'
import type { LegacyCopy, ScopeSettings, Source } from './source-check'
import type { EditorMessage, EditorProps } from './editor'
import { MAX_CHARS, closeAnswer, expand, fits } from './buffer'

// VeroScritto - Edit in place.
// Open a file in a small editor beside the prompt, change what you need, save, and keep talking to Claude.
//
// `/vero-scritto <path>` reads the file and opens a pane whose whole body is the editor,
// a `Client` running hooks/editor.ts: it holds the text while it is edited and takes the
// keys. The editor posts what it cannot do itself - save, close - and this module reads
// and writes the file, answers through the editor's props, and keeps the pane open while
// the text is unsaved. Nothing is kept anywhere: the file is written when the person
// saves, with a copy beside it first when the `backup` option is on.
//
// The first part of this module is what every Vero plugin shares: the source check and
// its stopped mode, the command, the band above the prompt. The plugin's own hooks follow
// "the plugin's own hooks"; every one of them starts with the stopped check.

const PLUGIN = 'vero-scritto'
const DISPLAY = 'VeroScritto'
// What the move leaves in place, for the stopped message: a phrase such as
// "VeroScritto's cache lives in ~/.cache/vero-scritto". `undefined` when the plugin keeps nothing.
const KEEPS: string | undefined = undefined

const PANE = 'vero-scritto'
// The pane's height while it sits above the prompt, in rows.
const PANE_ROWS = 24
// How long after the command the pane opens: the box still holds the command's text
// while its hook runs, and a pane takes the keys only over an empty box.
const OPEN_AFTER_MS = 50
// A file larger than the engine reads in one go is not read at all.
const MAX_BYTES = 4 * 1024 * 1024

const TOAST = {
  error: 'VeroScritto could not do that.',
  unreadable: 'VeroScritto could not draw the editor.',
  paused: 'VeroScritto is paused: see the band above the prompt.',
  usage: 'VeroScritto: name the file - /vero-scritto <path>',
  longPaste: 'VeroScritto: a paste of more than three lines stays in the prompt; Claude Code folds it and keeps its text from plugins. Paste up to three lines at a time.',
  unsaved: 'VeroScritto: unsaved changes. ctrl+s saves; closing the pane again closes without saving.',
  noRoom: (reason: string) => `VeroScritto: no room for the editor pane (${reason}).`,
  refused: (path: string, why: string) => `VeroScritto could not open ${path}: ${why}.`,
}

// The footer after a save that found a `<file>.bak` this editing session did not write.
const BAK_KEPT = 'Saved; the existing .bak was left as it was.'
// The footer after a first save whose folder could not be listed to look for a `.bak`.
const BAK_UNKNOWN = 'Saved; no .bak written: its folder could not be listed.'

// Why a file is not opened, for the toast and the command's answer.
const WHY = {
  cannotRead: (why: string) => `cannot read it (${why})`,
  tooLarge: `over ${MAX_CHARS.toLocaleString('en-US')} characters as Claude Code counts them (a line break, tab, quote or backslash counts two); the editor opens smaller files`,
  isFolder: 'it is a folder',
}

const INITIAL: View = { source: { kind: 'dev' } }
const view = atom({ plugin: 'vero-scritto', key: 'view' } as const, INITIAL)

// A /clear starts the conversation from nothing, except where this copy came from (that
// is re-read, never forgotten) and the open document: its pane stays on screen through a
// /clear, and its text is the person's, unsaved or not.
const reset = ($: EngineInterface) => update($, view, cur => ({ ...INITIAL, source: cur.source, legacy: cur.legacy, doc: cur.doc }))

// --- the source check -------------------------------------------------------------------
// VeroScritto works only when installed from VeroPlugins (the `vero-plugins` marketplace) or
// loaded as a development copy. A copy from any other marketplace is stopped: every hook
// passes through, and the band above the prompt holds the commands that move it. A home
// copy beside an older copy of itself (enabled in the settings under another marketplace)
// stops too, so two copies never act together.

async function checkSource($: EngineInterface): Promise<{ source: Source; legacy?: LegacyCopy }> {
  try {
    let root = $.plugin.root
    let source = sourceOf(root)
    if (source.kind === 'dev') {
      // the test seam: only a development copy consults it, so no installed copy can opt out
      const testRoot = await $.env.get('VERO_TEST_ROOT')
      if (testRoot) source = sourceOf((root = testRoot))
    }
    if (source.kind !== 'home') return { source }
    const sources: ScopeSettings[] = []
    for (const scope of ['user', 'project', 'local'] as const) {
      sources.push({ scope, settings: await $.settings.read({ source: scope }).catch(() => undefined) })
    }
    // an old copy counts only when its install folder exists: a settings line alone never pauses
    for (const legacy of legacyCopies(PLUGIN, sources)) {
      const dir = cacheDirOf(root, legacy.marketplace, PLUGIN)
      if (dir !== undefined && (await $.fs.exists(dir).catch(() => false))) return { source, legacy }
    }
    return { source }
  } catch {
    return { source: { kind: 'dev' } }
  }
}

const isStopped = (v: View) => v.source.kind === 'foreign' || v.legacy !== undefined

// While a copy works, its source is re-read at most this often: another copy appearing
// beside it mid-session is rare, and the band tells the person to restart anyway. A
// stopped copy re-reads on every turn, so the old copy's removal is seen at the next Enter.
const RECHECK_MS = 10_000
let checkedAt = -Infinity

async function refreshSource($: EngineInterface, isForced: boolean): Promise<{ source: Source; legacy?: LegacyCopy }> {
  const v = await read($, view)
  const now = await $.clock.now()
  if (!isForced && !isStopped(v) && now - checkedAt < RECHECK_MS) return { source: v.source, legacy: v.legacy }
  checkedAt = now
  return checkSource($)
}

// The stopped message: the command's answer.
function stoppedMessage(v: View): string {
  if (v.legacy !== undefined) return legacyMarkdown(DISPLAY, PLUGIN, v.legacy)
  return stoppedMarkdown(DISPLAY, PLUGIN, v.source.kind === 'foreign' ? v.source.marketplace : '', KEEPS)
}

// Puts one move command into the prompt box, for the person to press Enter on. A draft
// already there is never overwritten without asking.
async function fillCommand($: EngineInterface, command: string, isConfirmed = false) {
  if (!isConfirmed) {
    const { text } = await $.prompt.read()
    if (text.trim() !== '' && text !== command) {
      await update($, view, cur => ({ ...cur, confirmingFill: command }))
      return
    }
  }
  await update($, view, cur => ({ ...cur, confirmingFill: undefined }))
  const filled = await $.prompt.fill({ text: command, mode: 'replace' })
  if (!filled.isFilled) $.ui.toast(fillRefusedToast(DISPLAY))
}

// Every press runs through here, so a failure is a toast rather than an unhandled
// rejection.
const pressed = ($: EngineInterface, work: () => Promise<unknown>) => () => {
  void work().catch(() => $.ui.toast(TOAST.error))
}

// --- the file ---------------------------------------------------------------------------

// What Claude Code puts in the box in place of a paste of more than three lines (or a
// long one): the text itself is kept where no plugin reads it.
const FOLDED_PASTE = /^\[(Pasted text|\.\.\.Truncated text) #\d+/

// One flag at the end of the command's arguments, its value never holding a quote, so a
// quoted path keeps what is inside its quotes.
const FLAG = /(?:^|\s)--(back|line)(?:\s+([^\s"']+))?$/i

// The command's arguments: the path as typed, less what a prompt mention or a shell would
// add around it, and after it, in either order: `--back <command>`, the command run with
// `--back` when the editor closes, for a plugin that opened the file and wants its pane
// back (VeroInserto); `--line <n>`, the line the cursor starts on (no number, or not one:
// the top).
export function argsOf(args: string): { path: string; back?: string; line?: number } {
  let rest = args.trim()
  let back: string | undefined
  let line: number | undefined
  for (let flag = FLAG.exec(rest); flag !== null; flag = FLAG.exec(rest)) {
    const value = flag[2] ?? ''
    if (flag[1]?.toLowerCase() === 'back' && /^[a-z][a-z0-9-]*$/i.test(value)) back = value
    if (flag[1]?.toLowerCase() === 'line' && /^\d+$/.test(value) && Number(value) >= 1) line = Number(value)
    rest = rest.slice(0, flag.index).trim()
  }
  // a quoted path is taken as it stands inside the quotes
  if ((rest.startsWith('"') && rest.endsWith('"')) || (rest.startsWith("'") && rest.endsWith("'"))) rest = rest.slice(1, -1)
  else if (rest.startsWith('@')) rest = rest.slice(1).trim()
  return { path: rest, ...(back === undefined ? {} : { back }), ...(line === undefined ? {} : { line }) }
}

// A hand-back target is a Vero plugin's own command: one named `vero-<name>` that the plugin
// of that very name registered, with no other command of that name listed. Any other name
// (a built-in, a skill, another plugin's command) is never run.
export const isHandBack = (name: string, commands: readonly CommandInfo[]) => {
  const named = commands.filter(c => c.name === name)
  return /^vero-[a-z0-9-]+$/.test(name) && named.length > 0 && named.every(c => c.source === 'plugin' && c.plugin === name)
}

// `back` when it is a hand-back target now, else undefined; a list that cannot be read
// is no target.
const handBackOf = async ($: EngineInterface, back: string | undefined) =>
  back !== undefined && isHandBack(back, await $.command.list().catch(() => [])) ? back : undefined

// What the command answers when the editor has the file: the opener reads it back.
export const OPENED = (path: string) => `VeroScritto: editing ${path}. ^S saves, ^Q closes.`

// A file that is not UTF-8 text is not edited: the engine writes UTF-8 only, so a save
// would change the file's encoding. UTF-16 (what Windows writes for desktop.ini and the
// like) starts with its byte-order mark; anything else that reads as U+FFFD or holds
// NUL is binary.
function notText(text: string): string | undefined {
  if (text.startsWith('\uFFFD\uFFFD') || text.startsWith('\uFEFF\u0000') || /^.\u0000/u.test(text)) return 'UTF-16, and VeroScritto edits UTF-8 files'
  if (text.includes('\u0000') || text.includes('\uFFFD')) return 'not a UTF-8 text file'
  return undefined
}

// Reads the file and opens the editor over it, or says why not; a file that is not
// there opens empty and is created on the first save. The open is the person's own (the
// command), so the pane is placed at any width.
async function openFile($: EngineInterface, path: string, highlight: boolean, back: string | undefined, line: number | undefined): Promise<string | undefined> {
  let text = ''
  let isNew = true
  let mtimeMs: number | undefined
  if (await $.fs.exists(path)) {
    const stat = await $.fs.stat(path)
    if (stat.kind === 'dir') return WHY.isFolder
    if (stat.size > MAX_BYTES) return WHY.tooLarge
    try {
      text = await $.fs.read(path)
    } catch (error) {
      return WHY.cannotRead(error instanceof Error ? error.message : String(error))
    }
    const why = notText(text)
    if (why !== undefined) return why
    if (!fits(text)) return WHY.tooLarge
    isNew = false
    mtimeMs = stat.mtimeMs
  }
  const before = (await read($, view)).doc
  await update($, view, cur => ({
    ...cur,
    doc: { path, text, isNew, mtimeMs, generation: (cur.doc?.generation ?? 0) + 1, isDirty: false, highlight, back, line },
  }))
  // a pane that cannot open leaves no document behind: what was open before stays
  await openPane($, path).catch(async error => {
    await update($, view, cur => ({ ...cur, doc: before }))
    throw error
  })
  return undefined
}

// Opens the pane over the document, asking for the keys; opened again while up, it asks
// for them again, which is how they come back after Esc.
async function openPane($: EngineInterface, path: string) {
  // control and format characters are drawn as `?`, as in the editor: a title holding one is refused
  const name = expand(path.split(/[\\/]/).pop() ?? path)
  const opened = await $.ui.open({ id: PANE, title: `VeroScritto: ${name}`, focus: true, rows: PANE_ROWS })
  if (!opened.isPlaced) $.ui.toast(TOAST.noRoom(opened.reason))
}

// A save: the file on disk must be the one that was opened, unless the editor says
// `force` (its second ctrl+s after being told). With `backup` on, the first save of the
// document puts the content on disk before it into `<path>.bak`, unless a `<path>.bak` is
// there already, of any kind, which is never replaced (the footer says so); later saves of the same
// document leave the `.bak` alone, so it keeps the file as it was before the editing
// began. A file with nothing on disk gets none. The answer travels through the editor's
// props.
async function save($: EngineInterface, doc: Doc, message: Extract<EditorMessage, { kind: 'save' }>, backup: boolean) {
  const fail = (failure: string, needsForce = false) =>
    update($, view, cur => (cur.doc === undefined ? cur : { ...cur, doc: { ...cur.doc, failedSeq: message.seq, failure, needsForce } }))
  let savedNote: string | undefined
  try {
    const exists = await $.fs.exists(doc.path)
    if (exists) {
      const stat = await $.fs.stat(doc.path)
      if (!message.force && doc.mtimeMs !== undefined && stat.mtimeMs !== doc.mtimeMs) {
        await fail('Changed on disk since you opened it. ctrl+s again overwrites it.', true)
        return
      }
      if (!message.force && doc.mtimeMs === undefined) {
        await fail('Created on disk since you opened it. ctrl+s again overwrites it.', true)
        return
      }
      // the document's first save: none of it is written yet (`savedSeq`)
      if (backup && doc.savedSeq === undefined) {
        const bak = await bakListed($, doc.path)
        if (bak === 'unknown') savedNote = BAK_UNKNOWN
        else if (bak) savedNote = BAK_KEPT
        else await $.fs.write(`${doc.path}.bak`, await $.fs.read(doc.path))
      }
    }
    await $.fs.write(doc.path, message.text)
    const written = await $.fs.stat(doc.path)
    await update($, view, cur =>
      cur.doc === undefined
        ? cur
        : { ...cur, doc: { ...cur.doc, text: message.text, isNew: false, mtimeMs: written.mtimeMs, isDirty: false, savedSeq: message.seq, savedNote, failedSeq: undefined, failure: undefined, needsForce: false } },
    )
  } catch (error) {
    await fail(`Not saved: ${error instanceof Error ? error.message : String(error)}`)
  }
}

// Whether `<path>.bak` is there, from its folder's listing: an entry of that name of any
// kind counts, a link included even when it leads nowhere (an exists check follows the
// link, and a write would go through it). A folder that cannot be listed is `unknown`.
async function bakListed($: EngineInterface, path: string): Promise<boolean | 'unknown'> {
  const cut = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  const name = `${path.slice(cut + 1)}.bak`
  const entries = await $.fs.list(cut < 0 ? '.' : path.slice(0, cut + 1)).catch(() => undefined)
  if (entries === undefined) return 'unknown'
  return entries.some(entry => entry.name === name)
}

// The editor is closed: the document is forgotten, the pane closes, and the plugin that
// handed the file over gets its command back with `--back`; a command that is not there
// (that plugin is gone) is nothing to do.
async function closeDoc($: EngineInterface, doc: Doc) {
  await update($, view, cur => ({ ...cur, doc: undefined }))
  await $.ui.close({ id: PANE })
  await handBack($, doc)
}

async function handBack($: EngineInterface, doc: Doc) {
  const back = await handBackOf($, doc.back)
  if (back === undefined) return
  await $.command.run({ command: back, args: '--back' }).catch(() => undefined)
}

// The editor's props, from the document and the pane: plain data, so a field with no
// value is left out rather than undefined.
function propsOf(doc: Doc, isFocused: boolean, rows: number, isColoured: boolean): EditorProps {
  const props: EditorProps = { path: doc.path, text: doc.text, isNew: doc.isNew, highlight: doc.highlight && isColoured, isFocused, rows }
  if (doc.line !== undefined) props.line = doc.line
  if (doc.savedSeq !== undefined) props.savedSeq = doc.savedSeq
  if (doc.savedNote !== undefined) props.savedNote = doc.savedNote
  if (doc.failedSeq !== undefined) props.failedSeq = doc.failedSeq
  if (doc.failure !== undefined) props.failure = doc.failure
  if (doc.needsForce !== undefined) props.needsForce = doc.needsForce
  if (doc.keysLost !== undefined) props.keysLost = doc.keysLost
  if (doc.paste !== undefined) props.paste = doc.paste
  return props
}

// What a post from the editor holds, once checked: it is data from code, not a fact.
function messageOf(data: unknown): EditorMessage | undefined {
  if (typeof data !== 'object' || data === null) return undefined
  const m = data as Record<string, unknown>
  const isDirty = m.isDirty === true
  if (m.kind === 'save' && typeof m.seq === 'number' && typeof m.text === 'string') return { kind: 'save', seq: m.seq, text: m.text, force: m.force === true, isDirty }
  if (m.kind === 'close') return { kind: 'close', isDirty }
  if (m.kind === 'dirty') return { kind: 'dirty', isDirty }
  if (m.kind === 'keys') return { kind: 'keys', isDirty }
  return undefined
}

// What `/vero-scritto` answers while the plugin works: the name, the slogan, what it does,
// and the options' values.
function statusText(backup: boolean, highlight: boolean): string {
  return [
    '**VeroScritto** - *Edit in place.*',
    '',
    'Open a file in a small editor beside the prompt, change what you need, save, and keep talking to Claude.',
    '',
    '`/vero-scritto <path>` opens the file in a pane that takes the keys: the arrows, Home, End, PgUp and PgDn ' +
      'move, typing inserts, Backspace and Delete remove, a paste goes in at the cursor. ctrl+s saves, ' +
      'ctrl+q closes (it asks when the text is unsaved), ctrl+w finds (ctrl+w Enter again finds the next), ctrl+l ' +
      'goes to a line. A click into the pane gives it the keys; Esc gives them back to the prompt and leaves ' +
      'the pane open. A file that does not exist yet is created on the first save.',
    '',
    'Options (change them in `/config`):',
    `- \`backup\`: **${backup ? 'on' : 'off'}** - keep the file as it was before you edited it in \`<file>.bak\`; an existing \`<file>.bak\` is never replaced`,
    `- \`highlight\`: **${highlight ? 'on' : 'off'}** - colour the lines by the file's language`,
  ].join('\n')
}

export const register: Register = (on, config) => {
  const backup = config.backup === true
  const highlight = config.highlight !== false

  // Each step fails quiet: the session starts whatever happens here.
  on('session.start', async ($, e, next) => {
    const { source, legacy } = await refreshSource($, true).catch(() => ({ source: INITIAL.source, legacy: undefined }))
    await update($, view, () => ({ ...INITIAL, source, legacy })).catch(() => undefined)
    await $.command
      .register({
        name: 'vero-scritto',
        description: 'VeroScritto: opens a file in a small editor pane (/vero-scritto <path>); describes the plugin',
      })
      .catch(() => undefined)
    // stopped: the command answers, the band says how to move; nothing else happens
    if (legacy !== undefined) $.ui.toast(legacyToast(DISPLAY, legacy), { timeoutMs: 8000 })
    else if (source.kind === 'foreign') $.ui.toast(stoppedToast(DISPLAY, source.marketplace), { timeoutMs: 8000 })
    return next(e)
  })

  // A /clear ends the conversation with no session.start after it; the editor stays.
  on('session.end', async ($, e, next) => {
    const done = await next(e)
    await reset($).catch(() => undefined)
    return done
  })

  // The source is read again each turn: an install or uninstall mid-session is picked up
  // here (every turn while stopped, at most every 10 s while working).
  on('turn.start', async ($, e, next) => {
    try {
      const { source, legacy } = await refreshSource($, false)
      // the open document outlives the turn: the pane stays up while Claude works
      await update($, view, cur => ({ ...INITIAL, source, legacy, doc: cur.doc }))
    } catch {
      // the turn starts whatever happens here
    }
    return next(e)
  })

  // The command: stopped, the message; with a path, the editor over that file; alone,
  // the description.
  on('command.run', { command: 'vero-scritto' }, async ($, e) => {
    const v = await read($, view)
    if (isStopped(v)) return { text: stoppedMessage(v) }
    const { path, back: asked, line } = argsOf(e.args)
    if (path.trim() === '') {
      if (e.args.trim() !== '') $.ui.toast(TOAST.usage)
      // a document is open: the command alone brings its pane forward
      if (v.doc !== undefined) {
        const open = v.doc.path
        void $.clock
          .sleep(OPEN_AFTER_MS)
          .then(() => openPane($, open))
          .catch(() => $.ui.toast(TOAST.error))
        return { text: `VeroScritto: ${open} is open; click into the pane to type.` }
      }
      return { text: statusText(backup, highlight) }
    }
    if (v.doc?.isDirty) {
      $.ui.toast(TOAST.unsaved)
      return { text: `VeroScritto: ${v.doc.path} has unsaved changes; save or close it first.` }
    }
    const back = await handBackOf($, asked)
    const why = await openFile($, path, highlight, back, line).catch(error => `${error instanceof Error ? error.message : String(error)}`)
    if (why === undefined) return { text: OPENED(path) }
    const refused = TOAST.refused(path, why)
    $.ui.toast(refused)
    return { text: refused }
  }).catch(() => ({ text: TOAST.error }))

  // The band above the prompt: nothing, unless this copy is stopped. Then the reason and
  // the buttons that put the move commands into the prompt box, with what the plugins
  // beneath drew kept under it. No ×: the row stays until the copy is moved.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const v = await read($, view)
    if (e.props.hasSurvey || !isStopped(v)) return next(e)
    const { Box, Text, Button } = $.ui.resolve(e)
    const below = await next(e)
    const legacy = v.legacy
    const marketplace = v.source.kind === 'foreign' ? v.source.marketplace : ''
    const fill = (command: string, isConfirmed = false) => pressed($, () => fillCommand($, command, isConfirmed))

    const buttons =
      v.confirmingFill !== undefined ? (
        <Box flexDirection="row" gap={1}>
          <Text>{REPLACE_QUESTION}</Text>
          <Button key="vero-scritto-move:replace" variant="primary" onPress={fill(v.confirmingFill, true)}>
            {REPLACE_YES}
          </Button>
          <Button key="vero-scritto-move:cancel" onPress={pressed($, () => update($, view, cur => ({ ...cur, confirmingFill: undefined })))}>
            {REPLACE_NO}
          </Button>
        </Box>
      ) : legacy !== undefined ? (
        <Box flexDirection="row" gap={2}>
          {removeSteps(PLUGIN, legacy).map((command, i) => (
            <Button key={`vero-scritto-move:remove-${i + 1}`} onPress={fill(command)}>
              {REMOVE_LABELS[i]}
            </Button>
          ))}
          <Text dimColor>{RESTART_NOTE}</Text>
        </Box>
      ) : (
        <Box flexDirection="row" gap={2}>
          {moveSteps(PLUGIN, marketplace).map((command, i) => (
            <Button key={`vero-scritto-move:${i + 1}`} onPress={fill(command)}>
              {MOVE_LABELS[i]}
            </Button>
          ))}
          <Text dimColor>{RESTART_NOTE}</Text>
        </Box>
      )

    return (
      <Box flexDirection="column">
        <Text>{legacy !== undefined ? legacyBand(DISPLAY, legacy) : stoppedBand(DISPLAY, marketplace)}</Text>
        {buttons}
        {below}
      </Box>
    )
  }).catch(($, e, next) => next(e))

  // --- the plugin's own hooks ----------------------------------------------------------

  // The pane: its whole body is the editor. A new document is a new instance (the key
  // carries the generation), so the text starts afresh; a redraw of the same one hands
  // it its props and keeps its state. A surface without `Client` says so.
  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const table = $.ui.resolve(e)
    const { Box, Text } = table
    const v = await read($, view)
    if (isStopped(v)) return <Text dimColor>{TOAST.paused}</Text>
    if (v.doc === undefined) return <Box />
    if (!('Client' in table)) return <Text dimColor>VeroScritto edits in the terminal and in Claude Code Desktop; this surface draws no editor.</Text>
    const { Client } = table
    // the editor asks for the room's rows (a percentage of a frame that grows to its
    // content collapses to the first drawing's height) and lays out to the rows the
    // region reports, `rows` standing in before the first layout
    const rows = Math.max(5, e.props.scroll.bodyRows)
    // Claude Code Desktop draws a highlighted line as a boxed block with a copy mark, and
    // the plain cursor line beside it as text: there every line is plain
    return <Client key={`editor-${v.doc.generation}`} module="./editor.ts" props={propsOf(v.doc, e.props.isFocused, rows, e.surface !== 'desktop')} width="100%" height={rows} />
  }).catch(($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text dimColor>{TOAST.unreadable}</Text>
  })

  // What the editor posts: a save is written and answered through the props; a close
  // closes the pane; every post says whether the text is unsaved.
  on('ui.message', async ($, e, next) => {
    const v = await read($, view)
    if (isStopped(v) || v.doc === undefined || e.element !== `editor-${v.doc.generation}`) return next(e)
    const message = messageOf(e.data)
    if (message === undefined) return next(e)
    // any word from the editor means it has the keys
    await update($, view, cur => (cur.doc === undefined ? cur : { ...cur, doc: { ...cur.doc, hasKeys: true, isCloseAsked: false } }))
    const doc = { ...v.doc, hasKeys: true }
    if (message.kind === 'save') {
      await save($, doc, message, backup)
      const saved = (await read($, view)).doc
      return { props: saved === undefined ? undefined : propsOf(saved, true, PANE_ROWS, e.surface !== 'desktop') }
    }
    await update($, view, cur => (cur.doc === undefined ? cur : { ...cur, doc: { ...cur.doc, isDirty: message.isDirty } }))
    if (message.kind === 'close') await closeDoc($, doc)
    return {}
  }).catch(($, e, next) => next(e))

  // The prompt box edited while the editor has the keys. A paste into the empty box goes to the editor:
  // the engine hands a paste to the prompt whatever holds the keys, so the editor takes
  // it from there and the box stays as it was. A typed key means the keys went back to
  // the prompt (Esc, unseen by the editor): the editor is told, and the key is the
  // prompt's.
  on('prompt.edit', async ($, e, next) => {
    const v = await read($, view)
    if (isStopped(v) || v.doc === undefined || v.doc.hasKeys !== true) return next(e)
    if (e.key === undefined && FOLDED_PASTE.test(e.inputText)) {
      // the engine folded the paste: its text is out of reach, the box keeps the fold
      $.ui.toast(TOAST.longPaste, { timeoutMs: 8000 })
      return next(e)
    }
    // A key-less edit is also a keybinding's newline or a burst of keys typed into the
    // prompt after an Esc the editor never saw, and nothing tells those from a paste. So
    // only one that puts text into an empty box goes to the editor; any other stays in
    // the box and counts as the keys gone back.
    if (e.key === undefined && e.text === '' && /[^\r\n]/.test(e.inputText)) {
      await update($, view, cur =>
        cur.doc === undefined ? cur : { ...cur, doc: { ...cur.doc, paste: { seq: (cur.doc.paste?.seq ?? 0) + 1, text: e.inputText } } },
      )
      return { text: e.text.slice(0, e.start) + e.text.slice(e.end), cursor: e.start }
    }
    await update($, view, cur => (cur.doc === undefined ? cur : { ...cur, doc: { ...cur.doc, hasKeys: false, keysLost: (cur.doc.keysLost ?? 0) + 1 } }))
    return next(e)
  }).catch(($, e, next) => next(e))

  // The person's close (the mark, ctrl+x x) while the text is unsaved keeps the pane once
  // and says so; the next close, with nothing from the editor in between, closes without
  // saving - the way out where ctrl+q is the application's own key (Claude Code Desktop).
  // A saved document closes and is forgotten.
  on('ui.close', async ($, e, next) => {
    const v = await read($, view)
    if (isStopped(v) || e.id !== PANE || v.doc === undefined) return next(e)
    if (closeAnswer(e.origin.kind === 'person', v.doc.isDirty, v.doc.isCloseAsked === true) === 'ask') {
      await update($, view, cur => (cur.doc === undefined ? cur : { ...cur, doc: { ...cur.doc, isCloseAsked: true } }))
      $.ui.toast(TOAST.unsaved)
      return { value: undefined }
    }
    if (e.origin.kind === 'unload') return next(e)
    await update($, view, cur => ({ ...cur, doc: undefined }))
    const done = await next(e)
    // the person's close: the plugin's own has handed back already
    if (e.origin.kind === 'person') await handBack($, v.doc)
    return done
  }).catch(($, e, next) => next(e))
}
