// The editor's text model: a list of lines, a cursor, a window over them, and what each
// key does. Pure functions over plain data, so the surface module stays a thin drawing
// and the table in tests/buffer.test.ts drives every key without the engine.

export type Key = { key: string; ctrl?: true; shift?: true; meta?: true }

export type Size = { rows: number; cols: number }

// What the editor is doing besides editing: a prompt line at the bottom, or a question.
export type Mode = { kind: 'edit' } | { kind: 'search'; text: string } | { kind: 'goto'; text: string } | { kind: 'confirm-close' }

export type Buffer = {
  lines: readonly string[]
  // the cursor: a line, and a position in it (code units)
  row: number
  col: number
  // the display column vertical moves aim for, kept across short lines
  wantCol: number
  // the window: the first line shown, and the first display column
  top: number
  left: number
  isDirty: boolean
  mode: Mode
  // the last search: the find prompt starts from it
  query: string
  // what the bottom line says until the next key
  status: string
}

// What a key asks of the world outside the buffer: the hooks module does these.
export type Effect = { kind: 'save' } | { kind: 'close' }

export type Pressed = { buffer: Buffer; effect?: Effect }

export const TAB_WIDTH = 4
const PAGE_OVERLAP = 2

export function open(text: string): Buffer {
  return {
    lines: split(text),
    row: 0,
    col: 0,
    wantCol: 0,
    top: 0,
    left: 0,
    isDirty: false,
    mode: { kind: 'edit' },
    query: '',
    status: '',
  }
}

// The text as a file holds it: lines joined by newlines. A file is read with its own line
// endings; CRLF is kept per line so a Windows file stays one. A line's trailing `\r` is
// part of its ending: the cursor never passes it, and it is not drawn.
export function join(b: Buffer): string {
  return b.lines.join('\n')
}

export function split(text: string): string[] {
  const lines = text.split('\n')
  return lines.length === 0 ? [''] : lines
}

// Where a line's text ends: before its `\r`, when it has one.
export const lineEnd = (line: string): number => (line.endsWith('\r') ? line.length - 1 : line.length)

// The most text the editor holds, as Claude Code counts it: a `Client`'s props and its
// posts are capped at 100,000 serialized characters (a line break, tab, quote or
// backslash costs two), and the text travels in them beside the rest.
export const MAX_CHARS = 90_000
export const fits = (text: string): boolean => JSON.stringify(text).length <= MAX_CHARS

// --- columns ----------------------------------------------------------------------------
// A tab is drawn as spaces to the next stop; any other control character (C0, DEL, C1)
// and any format character (zero-width and bidi marks among them) as `?`, one cell.

const UNDRAWN = /^[\p{Cc}\p{Cf}]$/u

export function expand(line: string): string {
  let out = ''
  for (const ch of line) {
    if (ch === '\t') out += ' '.repeat(TAB_WIDTH - (out.length % TAB_WIDTH))
    else if (UNDRAWN.test(ch)) out += '?'
    else out += ch
  }
  return out
}

// The display column of position `col` in `line`.
export function displayCol(line: string, col: number): number {
  return expand(line.slice(0, col)).length
}

// The position in `line` under display column `want`: the last position whose column is
// at or before it.
export function colAt(line: string, want: number): number {
  let col = 0
  for (let i = 0; i < lineEnd(line); i++) {
    const next = displayCol(line, i + 1)
    if (next > want) return col
    col = i + 1
  }
  return col
}

// --- the window -------------------------------------------------------------------------

// The text rows and columns the window has: the frame's less the header, the footer and
// the gutter.
export function textArea(b: Buffer, size: Size): Size {
  return { rows: Math.max(1, size.rows - 2), cols: Math.max(1, size.cols - gutterWidth(b)) }
}

export function gutterWidth(b: Buffer): number {
  return Math.max(2, String(b.lines.length).length) + 1
}

// Keeps the cursor inside the window, moving the window as little as needed.
export function scrollIntoView(b: Buffer, size: Size): Buffer {
  const { rows, cols } = textArea(b, size)
  let { top, left } = b
  if (b.row < top) top = b.row
  if (b.row >= top + rows) top = b.row - rows + 1
  const line = b.lines[b.row] ?? ''
  const dcol = displayCol(line, b.col)
  // the cursor cell itself needs a column
  if (dcol < left) left = dcol
  if (dcol >= left + cols) left = dcol - cols + 1
  return top === b.top && left === b.left ? b : { ...b, top, left }
}

// --- keys -------------------------------------------------------------------------------

// What `key` does, in the current mode. The buffer comes back with the cursor in view.
// The space bar arrives by name on some surfaces; it is the one named key that is text.
export function press(b: Buffer, key: Key, size: Size): Pressed {
  const out = pressRaw({ ...b, status: '' }, key.key === 'space' ? { ...key, key: ' ' } : key, size)
  return { ...out, buffer: scrollIntoView(out.buffer, size) }
}

function pressRaw(b: Buffer, key: Key, size: Size): Pressed {
  switch (b.mode.kind) {
    case 'edit':
      return editKey(b, key, size)
    case 'search':
      return promptKey(
        b,
        key,
        b.mode.text,
        text => ({ ...b, mode: { kind: 'search', text } }),
        text => ({ buffer: findNext({ ...b, mode: { kind: 'edit' }, query: text }) }),
      )
    case 'goto':
      return promptKey(b, key, b.mode.text, text => ({ ...b, mode: { kind: 'goto', text: text.replace(/\D/g, '') } }), text => ({ buffer: gotoLine(b, text) }))
    case 'confirm-close':
      if (!key.ctrl && !key.meta && (key.key === 'y' || key.key === 'Y')) return { buffer: { ...b, mode: { kind: 'edit' } }, effect: { kind: 'close' } }
      if (!key.ctrl && !key.meta && (key.key === 's' || key.key === 'S')) return { buffer: { ...b, mode: { kind: 'edit' } }, effect: { kind: 'save' } }
      return { buffer: { ...b, mode: { kind: 'edit' }, status: 'Not closed.' } }
  }
}

// A prompt line at the bottom: typing fills it, Enter answers, ctrl+q leaves it.
function promptKey(b: Buffer, key: Key, text: string, typed: (text: string) => Buffer, entered: (text: string) => Pressed): Pressed {
  if (key.ctrl && key.key === 'q') return { buffer: { ...b, mode: { kind: 'edit' }, status: 'Cancelled.' } }
  if (key.ctrl || key.meta) return { buffer: b }
  switch (key.key) {
    case 'return':
      return entered(text)
    case 'backspace':
      return { buffer: typed(text.slice(0, -1)) }
    case 'tab':
    case 'up':
    case 'down':
    case 'left':
    case 'right':
    case 'home':
    case 'end':
    case 'pageup':
    case 'pagedown':
    case 'delete':
      return { buffer: b }
    default:
      return { buffer: typed(text + key.key) }
  }
}

function editKey(b: Buffer, key: Key, size: Size): Pressed {
  const { rows } = textArea(b, size)
  const line = b.lines[b.row] ?? ''
  const base = b
  if (key.ctrl) {
    switch (key.key) {
      case 's':
        return { buffer: base, effect: { kind: 'save' } }
      case 'q':
        return b.isDirty ? { buffer: { ...base, mode: { kind: 'confirm-close' } } } : { buffer: base, effect: { kind: 'close' } }
      case 'w':
      case 'f':
        return { buffer: { ...base, mode: { kind: 'search', text: b.query } } }
      case 'l':
        return { buffer: { ...base, mode: { kind: 'goto', text: '' } } }
      case 'a':
        return { buffer: moveTo(base, b.row, 0) }
      case 'e':
        return { buffer: moveTo(base, b.row, line.length) }
      case 'left':
        return { buffer: wordLeft(base) }
      case 'right':
        return { buffer: wordRight(base) }
      case 'home':
        return { buffer: moveTo(base, 0, 0) }
      case 'end':
        return { buffer: moveTo(base, b.lines.length - 1, (b.lines[b.lines.length - 1] ?? '').length) }
      default:
        // a chord the editor does not use: said, so a chord the terminal or the engine
        // keeps for itself is told apart from one that arrives
        return { buffer: { ...base, status: `ctrl+${key.key}: not a key here` } }
    }
  }
  if (key.meta) return { buffer: base }
  switch (key.key) {
    case 'left':
      return { buffer: b.col > 0 ? moveTo(base, b.row, b.col - 1) : b.row > 0 ? moveTo(base, b.row - 1, (b.lines[b.row - 1] ?? '').length) : base }
    case 'right':
      return { buffer: b.col < lineEnd(line) ? moveTo(base, b.row, b.col + 1) : b.row < b.lines.length - 1 ? moveTo(base, b.row + 1, 0) : base }
    case 'up':
      return { buffer: moveVertically(base, -1) }
    case 'down':
      return { buffer: moveVertically(base, 1) }
    case 'pageup':
      return { buffer: page(base, -(rows - PAGE_OVERLAP), rows) }
    case 'pagedown':
      return { buffer: page(base, rows - PAGE_OVERLAP, rows) }
    case 'home':
      return { buffer: moveTo(base, b.row, 0) }
    case 'end':
      return { buffer: moveTo(base, b.row, line.length) }
    case 'return':
      return { buffer: insert(base, '\n') }
    case 'tab':
      return { buffer: insert(base, '\t') }
    case 'backspace':
      return { buffer: deleteBefore(base) }
    case 'delete':
      return { buffer: deleteAt(base) }
    default:
      // a printable character, or a pasted run of them; the names of keys this editor
      // does not use (`insert`, `f1`) are never text
      return SPECIAL_KEYS.has(key.key) ? { buffer: base } : { buffer: insert(base, key.key) }
  }
}

const SPECIAL_KEYS = new Set([
  'escape',
  'insert',
  'capslock',
  'numlock',
  'scrolllock',
  'pause',
  'printscreen',
  'menu',
  ...Array.from({ length: 24 }, (_, i) => `f${i + 1}`),
])

// --- movement ---------------------------------------------------------------------------

function moveTo(b: Buffer, row: number, col: number): Buffer {
  const r = Math.max(0, Math.min(b.lines.length - 1, row))
  const c = Math.max(0, Math.min(lineEnd(b.lines[r] ?? ''), col))
  return { ...b, row: r, col: c, wantCol: displayCol(b.lines[r] ?? '', c) }
}

function moveVertically(b: Buffer, by: number): Buffer {
  const row = Math.max(0, Math.min(b.lines.length - 1, b.row + by))
  if (row === b.row) return by < 0 ? moveTo(b, 0, 0) : moveTo(b, row, (b.lines[row] ?? '').length)
  return { ...b, row, col: colAt(b.lines[row] ?? '', b.wantCol) }
}

function page(b: Buffer, by: number, rows: number): Buffer {
  const moved = moveVertically(b, by)
  // the window turns a page too, so the eye keeps its place on the screen
  const top = Math.max(0, Math.min(Math.max(0, b.lines.length - rows), b.top + by))
  return { ...moved, top }
}

const isWord = (ch: string) => /[\p{L}\p{N}_]/u.test(ch)

function wordLeft(b: Buffer): Buffer {
  let { row, col } = b
  if (col === 0) {
    if (row === 0) return b
    return moveTo(b, row - 1, (b.lines[row - 1] ?? '').length)
  }
  const line = b.lines[row] ?? ''
  while (col > 0 && !isWord(line[col - 1] ?? '')) col--
  while (col > 0 && isWord(line[col - 1] ?? '')) col--
  return moveTo(b, row, col)
}

function wordRight(b: Buffer): Buffer {
  let { row, col } = b
  const line = b.lines[row] ?? ''
  const end = lineEnd(line)
  if (col >= end) {
    if (row >= b.lines.length - 1) return b
    return moveTo(b, row + 1, 0)
  }
  while (col < end && isWord(line[col] ?? '')) col++
  while (col < end && !isWord(line[col] ?? '')) col++
  return moveTo(b, row, col)
}

export function gotoLine(b: Buffer, text: string): Buffer {
  const n = Number.parseInt(text, 10)
  const back: Buffer = { ...b, mode: { kind: 'edit' } }
  if (!Number.isFinite(n) || n < 1) return { ...back, status: 'A line number, please.' }
  return moveTo(back, n - 1, 0)
}

// --- edits ------------------------------------------------------------------------------

const edited = (b: Buffer): Buffer => (b.isDirty ? b : { ...b, isDirty: true })

export function insert(b: Buffer, text: string): Buffer {
  const line = b.lines[b.row] ?? ''
  // a new line ends as this one does, or as the file's do
  const eol = line.endsWith('\r') || b.lines.slice(0, -1).some(one => one.endsWith('\r')) ? '\r' : ''
  const pieces = split(line.slice(0, b.col) + text + line.slice(b.col)).map((one, i, all) => (i < all.length - 1 && !one.endsWith('\r') ? one + eol : one))
  const lines = [...b.lines.slice(0, b.row), ...pieces, ...b.lines.slice(b.row + 1)]
  const row = b.row + pieces.length - 1
  const col = pieces.length === 1 ? b.col + text.length : (pieces[pieces.length - 1] ?? '').length - (line.length - b.col)
  return moveTo({ ...edited(b), lines }, row, col)
}

function deleteBefore(b: Buffer): Buffer {
  const line = b.lines[b.row] ?? ''
  if (b.col > 0) {
    const lines = [...b.lines]
    lines[b.row] = line.slice(0, b.col - 1) + line.slice(b.col)
    return moveTo({ ...edited(b), lines }, b.row, b.col - 1)
  }
  if (b.row === 0) return b
  const above = (b.lines[b.row - 1] ?? '').slice(0, lineEnd(b.lines[b.row - 1] ?? ''))
  const lines = [...b.lines.slice(0, b.row - 1), above + line, ...b.lines.slice(b.row + 1)]
  return moveTo({ ...edited(b), lines }, b.row - 1, above.length)
}

function deleteAt(b: Buffer): Buffer {
  const line = b.lines[b.row] ?? ''
  if (b.col < lineEnd(line)) {
    const lines = [...b.lines]
    lines[b.row] = line.slice(0, b.col) + line.slice(b.col + 1)
    return moveTo({ ...edited(b), lines }, b.row, b.col)
  }
  if (b.row >= b.lines.length - 1) return b
  const lines = [...b.lines.slice(0, b.row), line.slice(0, lineEnd(line)) + (b.lines[b.row + 1] ?? ''), ...b.lines.slice(b.row + 2)]
  return moveTo({ ...edited(b), lines }, b.row, b.col)
}





// --- search -----------------------------------------------------------------------------
// Case-insensitive, wrapping around the end. From the cursor; from one past it when the
// cursor already stands on a match, so Enter again in the find prompt walks the matches.

export function findNext(b: Buffer): Buffer {
  const query = b.query.toLowerCase()
  if (query === '') return { ...b, status: 'Nothing to find.' }
  const total = b.lines.length
  const atMatch = (b.lines[b.row] ?? '').slice(b.col, b.col + query.length).toLowerCase() === query
  let row = b.row
  let col = atMatch ? b.col + 1 : b.col
  for (let n = 0; n <= total; n++) {
    const line = (b.lines[row] ?? '').toLowerCase()
    const at = line.indexOf(query, col)
    if (at >= 0) {
      const wrapped = n > 0 && row < b.row ? ' (wrapped)' : n === total ? ' (wrapped)' : ''
      return { ...moveTo(b, row, at), status: `found${wrapped}` }
    }
    row = (row + 1) % total
    col = 0
  }
  return { ...b, status: `not found: ${b.query}` }
}

// --- what the bottom line says ---------------------------------------------------------
// One line, short: the keys while nothing is up, a prompt while one is.

export const KEYS = '^S save ^Q close ^W find ^L line'

export function footer(b: Buffer): string {
  switch (b.mode.kind) {
    case 'search':
      return `find: ${b.mode.text}▏  Enter finds · ^Q cancels`
    case 'goto':
      return `line: ${b.mode.text}▏`
    case 'confirm-close':
      return 'unsaved: y discard · s save · other key stays'
    case 'edit':
      return b.status !== '' ? b.status : KEYS
  }
}

// What a close of the pane does: the person's close of unsaved text is refused once
// (`ask`: a toast says so) and closes without saving the next time; any other close, and
// a close of saved text, closes.
export function closeAnswer(byPerson: boolean, isDirty: boolean, isCloseAsked: boolean): 'ask' | 'close' {
  return byPerson && isDirty && !isCloseAsked ? 'ask' : 'close'
}
