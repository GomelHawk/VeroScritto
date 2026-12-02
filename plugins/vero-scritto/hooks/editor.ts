import type { ClientModule, ClientSurface, RenderElement } from 'claude-code'

import type { Buffer, Key } from './buffer'
import { MAX_CHARS, colAt, displayCol, expand, fits, footer, gotoLine, gutterWidth, insert, join, lineEnd, open, press, scrollIntoView, textArea } from './buffer'

// The editor on screen: the surface module a `Client` in the pane runs. It holds the text
// while it is being edited, takes every key and click, and draws a header, the window
// over the lines and a footer. What it cannot do itself - read, write, close - it posts
// to the hooks module (`ui.message`), which answers through the next props.

// What the hooks module hands the editor.
export type EditorProps = {
  // the file as the person named it: drawn in the header, and the language is read off it
  path: string
  // the file's text when it was opened
  text: string
  // the file did not exist: saving creates it
  isNew: boolean
  // draw the lines with the engine's highlighter
  highlight: boolean
  // the pane holds the keyboard
  isFocused: boolean
  // the region's height before the first layout reports one
  rows: number
  // the line the cursor starts on (1-based), clamped into the file
  line?: number
  // the hooks module's word on the keys: a typed key in the prompt means they went back
  // there (`keysLost` counts those), and a paste in the prompt while the editor had them
  // comes here instead (`paste`, a new `seq` each time)
  keysLost?: number
  paste?: { seq: number; text: string }
  // the last save that was written, by its number, and what the footer says of it
  // instead of `Saved.`
  savedSeq?: number
  savedNote?: string
  // the last save that was not, why, and whether the next one must say `force`
  failedSeq?: number
  failure?: string
  needsForce?: boolean
}

// What the editor posts to the hooks module. Every post carries `isDirty`, since one
// frame delivers one post.
export type EditorMessage =
  | { kind: 'save'; seq: number; text: string; force: boolean; isDirty: boolean }
  | { kind: 'close'; isDirty: boolean }
  | { kind: 'dirty'; isDirty: boolean }
  | { kind: 'keys'; isDirty: boolean }

type State = {
  b: Buffer
  // saves so far, the one waiting for an answer, and the lines it carried
  saveSeq: number
  pendingSeq?: number
  savedLines?: readonly string[]
  // a click has given the editor the keys (the engine's one way); until then the footer
  // says so. Esc hands them back unseen; the hooks module tells (`keysLost`).
  hasKeys: boolean
  keysLostSeen: number
  pasteSeen: number
}

const DEFAULT_COLS = 80

// The latest props of each instance, for the key handler, which runs between renders.
const latest = new WeakMap<ClientSurface<State>, EditorProps>()

const sizeOf = (s: ClientSurface<State>, props: EditorProps) => ({ rows: s.rows > 0 ? s.rows : props.rows, cols: s.columns > 0 ? s.columns : DEFAULT_COLS })

function onKey(s: ClientSurface<State>, k: Key) {
  const st = s.state
  const props = latest.get(s)
  if (st === undefined || props === undefined) return
  const { buffer, effect } = press(st.b, k, sizeOf(s, props))
  let next: State = { ...st, b: buffer, hasKeys: true }
  if (effect?.kind === 'save' && !fits(join(buffer))) {
    // a post this large is not sent: said, rather than waiting on an answer that never comes
    next = { ...next, b: { ...buffer, status: `Too large to save: over ${MAX_CHARS.toLocaleString('en-US')} characters as Claude Code counts them.` } }
    if (!st.hasKeys) s.post({ kind: 'keys', isDirty: buffer.isDirty } satisfies EditorMessage)
  } else if (effect?.kind === 'save') {
    const seq = st.saveSeq + 1
    next = { ...next, saveSeq: seq, pendingSeq: seq, savedLines: buffer.lines, b: { ...buffer, status: 'Saving...' } }
    s.post({ kind: 'save', seq, text: join(buffer), force: props.needsForce === true, isDirty: buffer.isDirty } satisfies EditorMessage)
  } else if (effect?.kind === 'close') {
    s.post({ kind: 'close', isDirty: false } satisfies EditorMessage)
  } else if (buffer.isDirty !== st.b.isDirty) {
    s.post({ kind: 'dirty', isDirty: buffer.isDirty } satisfies EditorMessage)
  } else if (!st.hasKeys) {
    // the first key: the hooks module learns the editor has them
    s.post({ kind: 'keys', isDirty: buffer.isDirty } satisfies EditorMessage)
  }
  s.setState(next)
}

function onPointer(s: ClientSurface<State>, e: { type: string; x: number; y: number; button?: string }) {
  const st = s.state
  const props = latest.get(s)
  if (st === undefined || props === undefined || e.type !== 'down' || e.button !== 'left') return
  const b = st.b
  const { rows } = textArea(b, sizeOf(s, props))
  const y = e.y - 1
  if (!st.hasKeys) s.post({ kind: 'keys', isDirty: b.isDirty } satisfies EditorMessage)
  if (y < 0 || y >= rows) {
    if (!st.hasKeys) s.setState({ ...st, hasKeys: true })
    return
  }
  const row = Math.min(b.lines.length - 1, b.top + y)
  const line = b.lines[row] ?? ''
  const col = colAt(line, Math.max(0, b.left + e.x - gutterWidth(b)))
  s.setState({ ...st, hasKeys: true, b: { ...b, row, col, wantCol: displayCol(line, col), mode: b.mode.kind === 'confirm-close' ? { kind: 'edit' } : b.mode } })
}

// The answer to a save, read off the props: the buffer is clean again if nothing was
// typed meanwhile, and the footer says so, or adds the hooks module's note; or the footer
// says why it was not written.
function settled(st: State, props: EditorProps): State | undefined {
  if (st.pendingSeq === undefined) return undefined
  if (props.savedSeq === st.pendingSeq) {
    const isDirty = st.savedLines !== st.b.lines
    return { ...st, pendingSeq: undefined, savedLines: undefined, b: { ...st.b, isDirty, status: props.savedNote ?? (isDirty ? 'Saved; edited since.' : 'Saved.') } }
  }
  if (props.failedSeq === st.pendingSeq) {
    return { ...st, pendingSeq: undefined, savedLines: undefined, b: { ...st.b, status: props.failure ?? 'Not saved.' } }
  }
  return undefined
}

const Editor: ClientModule<EditorProps, State> = (props, s) => {
  const { Box, Text, Code } = s.elements
  latest.set(s, props)
  if (s.state === undefined) {
    s.setState({ b: props.line === undefined ? open(props.text) : gotoLine(open(props.text), String(props.line)), saveSeq: 0, hasKeys: false, keysLostSeen: props.keysLost ?? 0, pasteSeen: props.paste?.seq ?? 0 })
    s.onKey(k => onKey(s, k))
    s.onPointer(e => onPointer(s, e))
    return Text({ children: 'Opening...' })
  }
  const size = sizeOf(s, props)
  // a save answered, or a resize: one state change, drawn next frame
  let st = s.state
  const answered = settled(st, props)
  if (answered !== undefined) {
    // written, but typed into since: the hooks module thinks it clean
    if (props.savedSeq === st.pendingSeq && answered.b.isDirty) s.post({ kind: 'dirty', isDirty: true } satisfies EditorMessage)
    st = answered
  }
  // the keys went back to the prompt (a typed key there), or a paste there came here
  if ((props.keysLost ?? 0) !== st.keysLostSeen) st = { ...st, hasKeys: false, keysLostSeen: props.keysLost ?? 0 }
  if (props.paste !== undefined && props.paste.seq !== st.pasteSeen) {
    const b = insert(st.b, props.paste.text.replace(/\r\n?/g, '\n'))
    if (b.isDirty !== st.b.isDirty) s.post({ kind: 'dirty', isDirty: b.isDirty } satisfies EditorMessage)
    st = { ...st, b, pasteSeen: props.paste.seq }
  }
  const inView = scrollIntoView(st.b, size)
  if (inView !== st.b) st = { ...st, b: inView }
  if (st !== s.state) s.setState(st)

  const b = st.b
  const { rows, cols } = textArea(b, size)
  const g = gutterWidth(b)
  const line = b.lines[b.row] ?? ''
  const dcol = displayCol(line, b.col)

  const header = ` ${expand(props.path)}${b.isDirty ? ' [modified]' : ''}${props.isNew ? ' (new file)' : ''}   Ln ${b.row + 1}, Col ${dcol + 1}`
  const foot = ` ${st.hasKeys ? footer(b) : 'click here to type'}`

  // one row per line, each a gutter cell and the line: the engine's highlighter draws a
  // line of code, and a blank or all-space line (which it would drop) is plain text
  const body: RenderElement[] = []
  const first = b.top
  const last = Math.min(b.lines.length, b.top + rows)
  const gutter = (r: number) => Text({ dimColor: true, children: String(r + 1).padStart(g - 1) })
  for (let r = first; r < last; r++) {
    const text = b.lines[r] ?? ''
    const display = expand(text.slice(0, lineEnd(text))).slice(b.left, b.left + cols)
    let line: RenderElement
    if (r === b.row) {
      const at = dcol - b.left
      line = Box({
        flexDirection: 'row',
        children: [
          Text({ wrap: 'truncate-end', children: display.slice(0, at) }),
          Text({ inverse: true, children: display[at] ?? ' ' }),
          Text({ wrap: 'truncate-end', children: display.slice(at + 1) }),
        ],
      })
    } else if (props.highlight && display.trim() !== '') {
      line = Code({ source: display, path: props.path, wrap: 'truncate-end' })
    } else {
      line = Text({ wrap: 'truncate-end', children: display === '' ? ' ' : display })
    }
    body.push(Box({ flexDirection: 'row', gap: 1, children: [gutter(r), line] }))
  }

  return Box({
    flexDirection: 'column',
    children: [
      Text({ bold: true, wrap: 'truncate-end', children: header }),
      Box({ flexDirection: 'column', height: rows, overflow: 'hidden', children: body }),
      Text({ dimColor: true, wrap: 'truncate-end', children: foot }),
    ],
  })
}

export default Editor
