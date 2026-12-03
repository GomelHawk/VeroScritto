import { describe, expect, test } from 'claude-code/testing'

import type { Buffer, Key } from '../hooks/buffer'
import { closeAnswer, colAt, displayCol, expand, footer, join, open, press, scrollIntoView } from '../hooks/buffer'

// The text model, key by key: what each one does to the lines, the cursor and the window.

const SIZE = { rows: 8, cols: 30 }

const ctrl = (key: string): Key => ({ key, ctrl: true })

// Presses every key in turn; a string is typed character by character.
function type(b: Buffer, ...keys: (Key | string)[]): Buffer {
  let out = b
  for (const one of keys) {
    const list: Key[] = typeof one === 'string' ? [...one].map(key => ({ key })) : [one]
    for (const key of list) out = press(out, key, SIZE).buffer
  }
  return out
}

const effectOf = (b: Buffer, key: Key) => press(b, key, SIZE).effect

describe('columns', () => {
  test('a tab is drawn to the next stop, control characters as ?', () => {
    expect(expand('\ta')).toBe('    a')
    expect(expand('ab\tc')).toBe('ab  c')
    expect(expand('x\u0001y')).toBe('x?y')
  })

  test('C1 controls and format characters are drawn as ?, one cell each; the text keeps them', () => {
    const table: [string, string][] = [
      ['x\u0085y', 'x?y'], // NEL, C1
      ['x\u009by', 'x?y'], // CSI, C1
      ['x\u0080\u009fy', 'x??y'],
      ['x\u202ey', 'x?y'], // right-to-left override
      ['x\u2066y\u2069', 'x?y?'], // isolates
      ['x\u200by', 'x?y'], // zero-width space
      ['x\u200dy', 'x?y'], // zero-width joiner
      ['\ufeffx', '?x'], // byte-order mark
      ['x\u00ady', 'x?y'], // soft hyphen
      ['x\u{e0041}y', 'x?y'], // tag character, above the BMP
      ['\u00e9\u00a0', '\u00e9\u00a0'], // a letter and a no-break space are drawn as they are
    ]
    for (const [line, drawn] of table) expect(expand(line)).toBe(drawn)
    expect(join(type(open('a\u202eb'), { key: 'end' }, 'c'))).toBe('a\u202ebc')
  })

  test('a placeholder is one cell: columns and positions agree around it', () => {
    expect(displayCol('a\u202eb', 2)).toBe(2)
    expect(colAt('a\u202eb', 2)).toBe(2)
    expect(displayCol('a\u{e0041}b', 3)).toBe(2)
    expect(colAt('a\u{e0041}b', 2)).toBe(3)
  })

  test('display columns and positions map both ways', () => {
    expect(displayCol('ab\tc', 3)).toBe(4)
    expect(colAt('ab\tc', 4)).toBe(3)
    expect(colAt('ab\tc', 3)).toBe(2)
    expect(colAt('abc', 10)).toBe(3)
  })
})

describe('typing', () => {
  test('characters, Enter, Backspace and Delete', () => {
    let b = type(open(''), 'ab', { key: 'return' }, 'cd')
    expect(b.lines).toEqual(['ab', 'cd'])
    expect([b.row, b.col]).toEqual([1, 2])
    expect(b.isDirty).toBe(true)
    b = type(b, { key: 'backspace' }, { key: 'backspace' }, { key: 'backspace' })
    expect(b.lines).toEqual(['ab'])
    expect([b.row, b.col]).toEqual([0, 2])
    b = type(b, { key: 'home' }, { key: 'delete' })
    expect(b.lines).toEqual(['b'])
  })

  test('a pasted run of characters is inserted whole; special key names are not', () => {
    const b = type(open('x'), { key: 'end' }, { key: 'hello world' }, { key: 'f5' }, { key: 'insert' })
    expect(b.lines).toEqual(['xhello world'])
  })

  test('the space bar, named, is a space - in the text and in a prompt', () => {
    expect(type(open('a'), { key: 'end' }, { key: 'space' }, 'b').lines).toEqual(['a b'])
    const b = type(open('a b'), ctrl('w'), 'a', { key: 'space' }, 'b')
    expect(b.mode).toEqual({ kind: 'search', text: 'a b' })
  })

  test('the file keeps its lines: join is the inverse of open', () => {
    const text = 'one\ntwo\n\nfour\n'
    expect(join(open(text))).toBe(text)
    expect(open('').lines).toEqual([''])
  })

  test('a CRLF file: the cursor never passes a line\'s \\r, and new lines end as the file does', () => {
    const crlf = 'one\r\ntwo\r\nthree'
    for (const [keys, want] of [
      [[{ key: 'end' }, 'x', { key: 'return' }], 'onex\r\n\r\ntwo\r\nthree'],
      [[ctrl('e'), { key: 'right' }, 'x'], 'one\r\nxtwo\r\nthree'],
      [[{ key: 'end' }, { key: 'delete' }], 'onetwo\r\nthree'],
      [[{ key: 'down' }, { key: 'backspace' }], 'onetwo\r\nthree'],
      [[ctrl('end'), { key: 'return' }, 'four'], 'one\r\ntwo\r\nthree\r\nfour'],
      [[{ key: 'down' }, { key: 'down' }, { key: 'end' }, { key: 'up' }, 'x'], 'one\r\ntwox\r\nthree'],
      [[ctrl('right'), ctrl('right'), 'x'], 'one\r\nxtwo\r\nthree'],
    ] as const) {
      expect(join(type(open(crlf), ...(keys as readonly (Key | string)[])))).toBe(want)
    }
    const b = type(open(crlf), { key: 'end' })
    expect([b.row, b.col]).toEqual([0, 3])
    expect(colAt('one\r', 10)).toBe(3)
    expect(join(type(open('a\nb'), { key: 'end' }, { key: 'return' }))).toBe('a\n\nb')
  })

  test('Tab inserts a tab', () => {
    expect(type(open(''), { key: 'tab' }, 'a').lines).toEqual(['\ta'])
  })
})

describe('moving', () => {
  const doc = () => open('short\na much longer line\n\nend')

  test('the arrows, with the wanted column kept across short lines', () => {
    let b = type(doc(), { key: 'down' }, { key: 'end' })
    expect([b.row, b.col]).toEqual([1, 18])
    b = type(b, { key: 'up' })
    expect([b.row, b.col]).toEqual([0, 5])
    b = type(b, { key: 'down' })
    expect([b.row, b.col]).toEqual([1, 18])
    b = type(b, { key: 'down' }, { key: 'down' })
    expect([b.row, b.col]).toEqual([3, 3])
  })

  test('Left and Right cross line ends', () => {
    let b = type(doc(), { key: 'end' }, { key: 'right' })
    expect([b.row, b.col]).toEqual([1, 0])
    b = type(b, { key: 'left' })
    expect([b.row, b.col]).toEqual([0, 5])
  })

  test('ctrl+a and ctrl+e, ctrl+Home and ctrl+End', () => {
    let b = type(doc(), { key: 'down' }, ctrl('e'))
    expect([b.row, b.col]).toEqual([1, 18])
    b = type(b, ctrl('a'))
    expect([b.row, b.col]).toEqual([1, 0])
    b = type(b, ctrl('end'))
    expect([b.row, b.col]).toEqual([3, 3])
    b = type(b, ctrl('home'))
    expect([b.row, b.col]).toEqual([0, 0])
  })

  test('ctrl+Right and ctrl+Left step by word', () => {
    let b = type(open('foo bar-baz qux'), ctrl('right'))
    expect(b.col).toBe(4)
    b = type(b, ctrl('right'))
    expect(b.col).toBe(8)
    b = type(b, ctrl('left'))
    expect(b.col).toBe(4)
  })

  test('PgDn and PgUp move the cursor and the window by a page less two', () => {
    const lines = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`).join('\n')
    let b = type(open(lines), { key: 'pagedown' })
    expect(b.row).toBe(4)
    expect(b.top).toBe(4)
    b = type(b, { key: 'pagedown' }, { key: 'pagedown' })
    expect(b.row).toBe(12)
    b = type(b, { key: 'pageup' })
    expect(b.row).toBe(8)
    expect(b.top).toBe(8)
  })

  test('ctrl+l goes to a line', () => {
    const b = type(doc(), ctrl('l'), '3', { key: 'return' })
    expect(b.mode.kind).toBe('edit')
    expect([b.row, b.col]).toEqual([2, 0])
    expect(type(doc(), ctrl('l'), 'x', { key: 'return' }).status).toBe('A line number, please.')
  })

  test('the window follows the cursor, down and to the right', () => {
    const lines = Array.from({ length: 20 }, (_, i) => `${i}`.repeat(20)).join('\n')
    let b = type(open(lines), ...Array.from({ length: 10 }, () => ({ key: 'down' })))
    expect(b.row).toBe(10)
    expect(b.top).toBe(5)
    b = type(b, { key: 'end' })
    // line 11 is 40 cells wide; the text area is 30 less a 3-cell gutter
    expect(b.left).toBe(40 - 27 + 1)
    b = type(b, { key: 'home' })
    expect(b.left).toBe(0)
    expect(scrollIntoView(b, SIZE)).toBe(b)
  })
})

describe('find', () => {
  const doc = () => open('The cat sat.\nAnother Cat here.\ncat at the end')

  test('ctrl+w takes a query, Enter finds from the cursor; Enter again goes on and wraps', () => {
    let b = type(doc(), ctrl('w'), 'cat', { key: 'return' })
    expect(b.mode.kind).toBe('edit')
    expect([b.row, b.col]).toEqual([0, 4])
    b = type(b, ctrl('w'), { key: 'return' })
    expect([b.row, b.col]).toEqual([1, 8])
    b = type(b, ctrl('w'), { key: 'return' })
    expect([b.row, b.col]).toEqual([2, 0])
    b = type(b, ctrl('w'), { key: 'return' })
    expect([b.row, b.col]).toEqual([0, 4])
    expect(b.status).toBe('found (wrapped)')
  })

  test('the prompt starts from the last query', () => {
    const b = type(doc(), ctrl('w'), 'cat', { key: 'return' }, ctrl('w'))
    expect(b.mode).toEqual({ kind: 'search', text: 'cat' })
  })

  test('a query that is nowhere says so and stays put', () => {
    const b = type(doc(), ctrl('w'), 'dog', { key: 'return' })
    expect(b.status).toBe('not found: dog')
    expect([b.row, b.col]).toEqual([0, 0])
  })

  test('ctrl+q leaves a prompt; Backspace edits it', () => {
    let b = type(doc(), ctrl('w'), 'cax', { key: 'backspace' })
    expect(b.mode).toEqual({ kind: 'search', text: 'ca' })
    b = type(b, ctrl('q'))
    expect(b.mode.kind).toBe('edit')
    expect(b.status).toBe('Cancelled.')
  })

  test('a chord the editor does not use is named', () => {
    expect(type(doc(), ctrl('x')).status).toBe('ctrl+x: not a key here')
  })
})

describe('save and close', () => {
  test('ctrl+s asks for a save; ctrl+q closes a clean buffer at once', () => {
    expect(effectOf(open('x'), ctrl('s'))).toEqual({ kind: 'save' })
    expect(effectOf(open('x'), ctrl('q'))).toEqual({ kind: 'close' })
  })

  test('ctrl+q on unsaved text asks: y discards, s saves, anything else stays', () => {
    const dirty = type(open('x'), { key: 'end' }, 'y')
    const asked = type(dirty, ctrl('q'))
    expect(asked.mode.kind).toBe('confirm-close')
    expect(footer(asked)).toContain('unsaved:')
    expect(effectOf(asked, { key: 'y' })).toEqual({ kind: 'close' })
    expect(effectOf(asked, { key: 's' })).toEqual({ kind: 'save' })
    const stayed = press(asked, { key: 'n' }, SIZE)
    expect(stayed.effect).toBe(undefined)
    expect(stayed.buffer.mode.kind).toBe('edit')
    expect(stayed.buffer.status).toBe('Not closed.')
  })

  test('the footer says the keys unless there is news', () => {
    expect(footer(open(''))).toBe('^S save ^Q close ^W find ^L line')
    expect(footer(type(open('a'), ctrl('k')))).toBe('ctrl+k: not a key here')
  })
})

describe('closing the pane', () => {
  test("the person's close of unsaved text is refused once, then closes without saving", () => {
    expect(closeAnswer(true, true, false)).toBe('ask')
    expect(closeAnswer(true, true, true)).toBe('close')
  })

  test('saved text closes at once; so does a close that is not the person\'s', () => {
    expect(closeAnswer(true, false, false)).toBe('close')
    expect(closeAnswer(false, true, false)).toBe('close')
  })
})
