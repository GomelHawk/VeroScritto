import { describe, expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'
import type { CommandInfo, On, PromptEditInput, PromptEditResult } from 'claude-code'

// The plugin's own behaviour, driven through the engine: the command opens the pane over
// the file, the editor takes keys and draws the lines, a save writes the file (with its
// backup when asked), a close is refused while the text is unsaved, the options, the
// stopped copy. Hooks beneath the plugin stand for the disk, the panes and the toasts.

type Disk = Record<string, string | 'dir'>

type World = {
  env?: Record<string, string>
  settings?: Partial<Record<'user' | 'project' | 'local', Record<string, unknown>>>
  // the files on disk, by name: the engine resolves a path against the working
  // directory, so a fake looks the file up by its last segment
  disk?: Disk
  // every file's modification time, bumped by a write or by a test
  mtime?: Record<string, number>
  noRoom?: boolean
  // every write fails
  cannotWrite?: boolean
  // symbolic links that lead nowhere, by name: listed in their folder, yet not there to
  // `exists`, and a write goes through them
  danglingLinks?: string[]
  // a folder's listing fails
  cannotList?: boolean
  // every pane open is refused
  refuseOpen?: boolean
  // the slash commands of the session; by default VeroInserto's own
  commands?: CommandInfo[]
}

const INSERTO: CommandInfo = { name: 'vero-inserto', description: 'VeroInserto', source: 'plugin', plugin: 'vero-inserto' }

const nameOf = (path: string) => path.split(/[\\/]/).pop() ?? path

function fakeWorld(on: On, world: World = {}) {
  const disk: Disk = { ...(world.disk ?? { 'notes.txt': 'one\ntwo\nthree' }) }
  const mtime: Record<string, number> = { ...(world.mtime ?? {}) }
  const seen = {
    toasts: [] as string[],
    opened: [] as Record<string, unknown>[],
    closed: [] as string[],
    written: [] as { path: string; text: string }[],
    disk,
    mtime,
    clock: undefined as unknown as ReturnType<typeof mock.clock>,
    commands: world.commands ?? [INSERTO],
  }
  mock.store(on, {})
  seen.clock = mock.clock(on)
  on('env.get', ($, e) => ({ value: world.env?.[e.name] }))
  on('settings.read', ($, e) => ({ value: (e.source && world.settings?.[e.source as 'user']) ?? {} }))
  on('fs.exists', ($, e) => ({ value: nameOf(e.path) in disk }))
  on('fs.stat', ($, e) => {
    const name = nameOf(e.path)
    const one = disk[name]
    if (one === undefined) throw new Error(`ENOENT: ${e.path}`)
    return { value: { kind: one === 'dir' ? 'dir' : 'file', size: one === 'dir' ? 0 : one.length, mtimeMs: mtime[name] ?? 1, isLink: false } }
  })
  on('fs.list', ($, e) => {
    if (world.cannotList) throw new Error(`EACCES: ${e.path}`)
    const files = Object.entries(disk).map(([name, one]) => ({ name, kind: one === 'dir' ? ('dir' as const) : ('file' as const), size: one === 'dir' ? 0 : one.length, mtimeMs: mtime[name] ?? 1, isLink: false }))
    const links = (world.danglingLinks ?? []).map(name => ({ name, kind: 'other' as const, size: 0, mtimeMs: 0, isLink: true }))
    return { value: [...files, ...links] }
  })
  on('fs.read', ($, e) => {
    const one = disk[nameOf(e.path)]
    if (one === undefined || one === 'dir') throw new Error(`cannot read ${e.path}`)
    return { value: one }
  })
  on('fs.write', ($, e) => {
    if (world.cannotWrite) throw new Error('EACCES')
    const name = nameOf(e.path)
    seen.written.push({ path: name, text: e.text })
    disk[name] = e.text
    mtime[name] = (mtime[name] ?? 1) + 1
    return { value: undefined }
  })
  on('command.list', () => ({ value: seen.commands }))
  on('ui.open', ($, e) => {
    // the engine refuses a title holding a control or format character
    if (world.refuseOpen || /[\p{Cc}\p{Cf}]/u.test(e.title ?? '')) return { deny: 'the title holds a control character' }
    seen.opened.push({ id: e.id, title: e.title, focus: e.focus, closeOnEscape: e.closeOnEscape, rows: e.rows })
    return { value: world.noRoom ? { isPlaced: false, reason: '60 columns; 80 needed' } : { isPlaced: true } }
  })
  on('ui.close', ($, e) => {
    seen.closed.push(e.id)
    return { value: undefined }
  })
  on('ui.render', { component: 'AbovePrompt' }, ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine: band</Text>
  })
  // the engine's own editor of the prompt box: the splice applied, the cursor after it
  on('prompt.edit', ($, e) => ({ text: e.text.slice(0, e.start) + e.inputText + e.text.slice(e.end), cursor: e.start + e.inputText.length }))
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('session.end', () => ({ sessionId: 'S1' }))
  on('turn.start', () => ({ turnId: 'T1' }))
  on('command.register', () => ({ value: { command: 'vero-scritto' } }))
  on('ui.toast', ($, e) => {
    seen.toasts.push(e.text)
    return { value: undefined }
  })
  return seen
}

type T = Parameters<TestBody>[0]

// The main prompt box's editor, as the engine raises it.
const boxEdit = ($: T, e: Omit<PromptEditInput, 'box'>) => ($.prompt as unknown as { edit: (e: PromptEditInput) => Promise<PromptEditResult> }).edit(e as PromptEditInput)

const start = ($: T) => $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })

const PANE = { title: 'VeroScritto: notes.txt', isFocused: true as boolean, bodyColumns: 60, placement: 'inline' as const, scroll: { offset: 0, bodyRows: 10 }, view: {} }
const mountPane = ($: T, props: Partial<typeof PANE> = {}) =>
  $.ui.mount({ plugin: 'vero-scritto', surface: 'terminal', component: 'Pane', props: { ...PANE, ...props }, requestId: 'vero-scritto' })

// The command, then the moment the pane waits for the box to be emptied.
const run = async ($: T, args: string, seen?: { clock: { advance: (ms: number) => Promise<void> } }) => {
  const out = await $.command.run({ command: 'vero-scritto', args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 120 } })
  if (seen !== undefined) await seen.clock.advance(50)
  return (out as { text?: string }).text ?? ''
}

// The editor's drawing as one string, its rows joined.
async function shown(pane: Awaited<ReturnType<typeof mountPane>>, key = 'editor-1'): Promise<string> {
  const texts = await pane.findAll({ in: key })
  return texts.map(one => one.text).join('\n')
}

const keys = async (pane: Awaited<ReturnType<typeof mountPane>>, ...list: ({ key: string; ctrl?: true } | string)[]) => {
  for (const one of list) {
    const presses = typeof one === 'string' ? [...one].map(key => ({ key })) : [one]
    for (const press of presses) await pane.key({ ...press, in: 'editor-1' })
  }
}

const ctrl = (key: string) => ({ key, ctrl: true as const })

describe('opening', () => {
  test('the command alone describes the plugin and opens nothing', async ($, on) => {
    const seen = fakeWorld(on)
    await start($)
    const text = await run($, '')
    expect(text).toContain('**VeroScritto** - *Edit in place.*')
    expect(text).toContain('- `backup`: **off**')
    expect(text).toContain('- `highlight`: **on**')
    expect(seen.opened).toEqual([])
  })

  test('with a path: the file is read, the pane opens focused, the editor shows the lines', async ($, on) => {
    const seen = fakeWorld(on)
    await start($)
    const text = await run($, 'notes.txt', seen)
    expect(text).toBe('VeroScritto: editing notes.txt. ^S saves, ^Q closes.')
    expect(seen.opened).toEqual([{ id: 'vero-scritto', title: 'VeroScritto: notes.txt', focus: true, closeOnEscape: undefined, rows: 24 }])
    const pane = await mountPane($)
    const client = await pane.find({ type: 'Client' })
    expect(client?.key).toBe('editor-1')
    expect(client?.props.module).toBe('hooks/editor.ts')
    const drawn = await shown(pane)
    expect(drawn).toContain('notes.txt')
    expect(drawn).toContain('Ln 1, Col 1')
    expect(drawn).toContain('two')
    expect(drawn).toContain('three')
  })

  test('a mention or quotes around the path are dropped', async ($, on) => {
    const seen = fakeWorld(on)
    await start($)
    expect(await run($, '@notes.txt', seen)).toContain('editing notes.txt')
    await run($, '')
    expect(await run($, ' "notes.txt" ', seen)).toContain('editing notes.txt')
  })

  test('inside quotes the path is taken as it stands: a file named @notes.md is that file', async ($, on) => {
    const seen = fakeWorld(on, { disk: { '@notes.md': 'at', 'notes.md': 'plain' } })
    await start($)
    expect(await run($, '"@notes.md" --back vero-inserto', seen)).toBe('VeroScritto: editing @notes.md. ^S saves, ^Q closes.')
    const pane = await mountPane($)
    expect(await shown(pane)).toContain('at')
    expect(await shown(pane)).not.toContain('plain')
  })

  test('a file whose line breaks take it past the cap, as Claude Code counts them, is refused', async ($, on) => {
    const seen = fakeWorld(on, { disk: { 'lines.txt': 'a\n'.repeat(30_001) } })
    await start($)
    expect(await run($, 'lines.txt', seen)).toBe('VeroScritto could not open lines.txt: over 90,000 characters as Claude Code counts them (a line break, tab, quote or backslash counts two); the editor opens smaller files.')
    expect(seen.opened).toEqual([])
  })

  test('a CRLF file is drawn without its line endings', async ($, on) => {
    const seen = fakeWorld(on, { disk: { 'win.txt': 'one\r\ntwo\r\nthree' } })
    await start($)
    await run($, 'win.txt', seen)
    const pane = await mountPane($)
    await keys(pane, { key: 'end' }, 'x', ctrl('s'))
    expect(await shown(pane)).not.toContain('?')
    expect(seen.written).toEqual([{ path: 'win.txt', text: 'onex\r\ntwo\r\nthree' }])
  })

  test('--line <n>: the cursor starts on that line, the window scrolled to it', async ($, on) => {
    const long = Array.from({ length: 40 }, (_, i) => `row-${String(i + 1).padStart(2, '0')}`).join('\n')
    const seen = fakeWorld(on, { disk: { 'my notes.txt': long } })
    await start($)
    expect(await run($, '"my notes.txt" --line 30', seen)).toBe('VeroScritto: editing my notes.txt. ^S saves, ^Q closes.')
    const pane = await mountPane($)
    const drawn = await shown(pane)
    expect(drawn).toContain('Ln 30, Col 1')
    expect(drawn).toContain('row-30')
    expect(drawn).not.toContain('row-01')
  })

  test('--line past the end goes to the last line; no number, or a bad one, opens at the top', async ($, on) => {
    const seen = fakeWorld(on)
    await start($)
    const pane = await mountPane($)
    for (const [args, at] of [
      ['notes.txt --line 99', 'Ln 3, Col 1'],
      ['"notes.txt" --line', 'Ln 1, Col 1'],
      ['"notes.txt" --line x', 'Ln 1, Col 1'],
      ['"notes.txt" --line 0', 'Ln 1, Col 1'],
    ] as const) {
      expect(await run($, args, seen)).toContain('editing notes.txt.')
      const key = (await pane.find({ type: 'Client' }))?.key ?? ''
      expect(await shown(pane, key)).toContain(at)
    }
  })

  test('--line and --back together, in either order', async ($, on) => {
    const seen = fakeWorld(on)
    const ran: string[] = []
    on('command.run', { command: 'vero-inserto' }, ($, e) => {
      ran.push(e.args)
      return { text: '' }
    })
    await start($)
    const pane = await mountPane($)
    for (const args of ['"notes.txt" --line 2 --back vero-inserto', '"notes.txt" --back vero-inserto --line 2']) {
      expect(await run($, args, seen)).toContain('editing notes.txt.')
      const key = (await pane.find({ type: 'Client' }))?.key ?? ''
      expect(await shown(pane, key)).toContain('Ln 2, Col 1')
      await pane.key({ ...ctrl('q'), in: key })
    }
    expect(ran).toEqual(['--back', '--back'])
  })

  test('a file that is not there opens empty as a new file', async ($, on) => {
    const seen = fakeWorld(on)
    await start($)
    expect(await run($, 'fresh.md', seen)).toContain('editing fresh.md')
    const pane = await mountPane($)
    expect(await shown(pane)).toContain('(new file)')
    expect(seen.toasts).toEqual([])
  })

  test('a folder, a file too large, a UTF-16 file and a binary are refused, with the reason in the answer and a toast', async ($, on) => {
    const seen = fakeWorld(on, {
      disk: { src: 'dir', 'big.bin': 'x'.repeat(4 * 1024 * 1024 + 1), 'log.txt': 'x'.repeat(90_001), 'desktop.ini': '\uFFFD\uFFFD[\u0000.\u0000', 'a.png': 'PNG\u0000\uFFFD' },
    })
    await start($)
    expect(await run($, 'src', seen)).toBe('VeroScritto could not open src: it is a folder.')
    expect(await run($, 'big.bin', seen)).toBe('VeroScritto could not open big.bin: over 90,000 characters as Claude Code counts them (a line break, tab, quote or backslash counts two); the editor opens smaller files.')
    expect(await run($, 'log.txt', seen)).toBe('VeroScritto could not open log.txt: over 90,000 characters as Claude Code counts them (a line break, tab, quote or backslash counts two); the editor opens smaller files.')
    expect(await run($, 'desktop.ini', seen)).toBe('VeroScritto could not open desktop.ini: UTF-16, and VeroScritto edits UTF-8 files.')
    expect(await run($, 'a.png', seen)).toBe('VeroScritto could not open a.png: not a UTF-8 text file.')
    expect(seen.toasts.length).toBe(5)
    expect(seen.toasts[3]).toBe('VeroScritto could not open desktop.ini: UTF-16, and VeroScritto edits UTF-8 files.')
    expect(seen.opened).toEqual([])
  })

  test('blank lines are drawn as text, so the gutter and the lines stay in step', async ($, on) => {
    const seen = fakeWorld(on, { disk: { 'app.ts': 'const a = 1\n\n   \nconst b = 2' } })
    await start($)
    await run($, 'app.ts', seen)
    const pane = await mountPane($)
    const code = await pane.findAll({ type: 'Code', in: 'editor-1' })
    expect(code.map(one => one.text)).toEqual(['const b = 2'])
    const texts = (await pane.findAll({ type: 'Text', in: 'editor-1' })).map(one => one.text)
    expect(texts.filter(one => one === ' ' || one === '   ').length).toBe(2)
  })

  test('no room for the pane: a toast, the document still open', async ($, on) => {
    const seen = fakeWorld(on, { noRoom: true })
    await start($)
    await run($, 'notes.txt', seen)
    expect(seen.toasts).toEqual(['VeroScritto: no room for the editor pane (60 columns; 80 needed).'])
  })

  test('a name holding a control or format character is drawn with ? in the title and the header', async ($, on) => {
    const seen = fakeWorld(on, { disk: { 'a\u0007b\u202E.txt': 'bell' } })
    await start($)
    expect(await run($, '"a\u0007b\u202E.txt"', seen)).toContain('VeroScritto: editing ')
    expect(seen.opened.map(one => one.title)).toEqual(['VeroScritto: a?b?.txt'])
    const pane = await mountPane($)
    const drawn = await shown(pane)
    expect(drawn).toContain(' a?b?.txt')
    expect(drawn).not.toMatch(/[\u0007\u202E]/u)
  })

  test('a pane that cannot open leaves no document behind', async ($, on) => {
    const seen = fakeWorld(on, { refuseOpen: true })
    await start($)
    expect(await run($, 'notes.txt', seen)).toContain('VeroScritto could not open notes.txt: ')
    expect(await run($, '')).toContain('**VeroScritto** - *Edit in place.*')
    const pane = await mountPane($)
    expect(await pane.find({ type: 'Client' })).toBe(undefined)
  })

  test('a pane that cannot be drawn: one dim line, never a blank pane', async ($, on) => {
    let isUnreadable = false
    const seen = fakeWorld(on)
    on('state.get', ($, e, next) => (isUnreadable ? { deny: 'no state' } : next(e)))
    await start($)
    await run($, 'notes.txt', seen)
    isUnreadable = true
    const pane = await mountPane($)
    expect((await pane.findAll({ type: 'Text' })).map(one => one.text)).toEqual(['VeroScritto could not draw the editor.'])
  })

  test('a second file while the first is unsaved: refused until it is saved or closed', async ($, on) => {
    const seen = fakeWorld(on, { disk: { 'a.txt': 'a', 'b.txt': 'b' } })
    await start($)
    await run($, 'a.txt', seen)
    const pane = await mountPane($)
    await keys(pane, 'x')
    expect(await run($, 'b.txt', seen)).toBe('VeroScritto: a.txt has unsaved changes; save or close it first.')
    expect(seen.toasts).toEqual(['VeroScritto: unsaved changes. ctrl+s saves; closing the pane again closes without saving.'])
    await keys(pane, ctrl('s'))
    expect(await run($, 'b.txt', seen)).toContain('editing b.txt')
    expect((await pane.find({ type: 'Client' }))?.key).toBe('editor-2')
  })
})

describe('editing and saving', () => {
  test('typing changes the lines and marks the text modified; ctrl+s writes the file', async ($, on) => {
    const seen = fakeWorld(on)
    await start($)
    await run($, 'notes.txt', seen)
    const pane = await mountPane($)
    await keys(pane, { key: 'down' }, { key: 'end' }, ' more')
    let drawn = await shown(pane)
    expect(drawn).toContain('[modified]')
    expect(drawn).toContain('two more')
    expect(drawn).toContain('Ln 2, Col 9')
    await keys(pane, ctrl('s'))
    expect(seen.written).toEqual([{ path: 'notes.txt', text: 'one\ntwo more\nthree' }])
    drawn = await shown(pane)
    expect(drawn).not.toContain('[modified]')
    expect(drawn).toContain('Saved.')
  })

  test('with backup on, the first save puts the content from before it into <file>.bak; later saves, a /clear between, leave it', { options: { backup: true } }, async ($, on) => {
    const seen = fakeWorld(on)
    await start($)
    expect(await run($, '')).toContain('- `backup`: **on** - keep the file as it was before you edited it in `<file>.bak`; an existing `<file>.bak` is never replaced')
    await run($, 'notes.txt', seen)
    const pane = await mountPane($)
    await keys(pane, 'X', ctrl('s'))
    expect(seen.written).toEqual([
      { path: 'notes.txt.bak', text: 'one\ntwo\nthree' },
      { path: 'notes.txt', text: 'Xone\ntwo\nthree' },
    ])
    expect(await shown(pane)).toContain('Saved.')
    await keys(pane, 'Y', ctrl('s'))
    await $.session.end({ reason: 'clear', sessionId: 'S1', resume: { id: 'S1' } })
    await keys(pane, 'Z', ctrl('s'))
    expect(seen.written.slice(2)).toEqual([
      { path: 'notes.txt', text: 'XYone\ntwo\nthree' },
      { path: 'notes.txt', text: 'XYZone\ntwo\nthree' },
    ])
    expect(seen.disk['notes.txt.bak']).toBe('one\ntwo\nthree')
  })

  test('with backup on, a <file>.bak already there is never replaced: the save goes through and the footer says so', { options: { backup: true } }, async ($, on) => {
    const seen = fakeWorld(on, { disk: { 'notes.txt': 'one', 'notes.txt.bak': 'mine' } })
    await start($)
    await run($, 'notes.txt', seen)
    const pane = await mountPane($)
    await keys(pane, 'X', ctrl('s'))
    expect(seen.written).toEqual([{ path: 'notes.txt', text: 'Xone' }])
    expect(await shown(pane)).toContain('Saved; the existing .bak was left as it was.')
    // the next save says nothing of it
    await keys(pane, 'Y', ctrl('s'))
    expect(seen.written.slice(1)).toEqual([{ path: 'notes.txt', text: 'XYone' }])
    expect(await shown(pane)).not.toContain('.bak')
    expect(seen.disk['notes.txt.bak']).toBe('mine')
  })

  test('with backup on, a <file>.bak that is a link leading nowhere counts as there: nothing is written through it', { options: { backup: true } }, async ($, on) => {
    const seen = fakeWorld(on, { disk: { 'notes.txt': 'one' }, danglingLinks: ['notes.txt.bak'] })
    await start($)
    await run($, 'notes.txt', seen)
    const pane = await mountPane($)
    await keys(pane, 'X', ctrl('s'))
    expect(seen.written).toEqual([{ path: 'notes.txt', text: 'Xone' }])
    expect(await shown(pane)).toContain('Saved; the existing .bak was left as it was.')
  })

  test('with backup on, a folder that cannot be listed gets no .bak: the save goes through and the footer says so', { options: { backup: true } }, async ($, on) => {
    const seen = fakeWorld(on, { disk: { 'notes.txt': 'one' }, cannotList: true })
    await start($)
    await run($, 'notes.txt', seen)
    const pane = await mountPane($)
    await keys(pane, 'X', ctrl('s'))
    expect(seen.written).toEqual([{ path: 'notes.txt', text: 'Xone' }])
    expect(await shown(pane)).toContain('Saved; no .bak written: its folder could not be listed.')
  })

  test('with backup on, opening the file again starts again: the .bak from before is left as it was', { options: { backup: true } }, async ($, on) => {
    const seen = fakeWorld(on)
    await start($)
    await run($, 'notes.txt', seen)
    const pane = await mountPane($)
    await keys(pane, 'X', ctrl('s'), ctrl('q'))
    await run($, 'notes.txt', seen)
    await pane.unmount()
    const again = await mountPane($)
    await keys(again, 'Y', ctrl('s'))
    expect(seen.written.slice(2)).toEqual([{ path: 'notes.txt', text: 'YXone\ntwo\nthree' }])
    expect(await shown(again)).toContain('Saved; the existing .bak was left as it was.')
    expect(seen.disk['notes.txt.bak']).toBe('one\ntwo\nthree')
  })

  test('a new file has no backup to make, on its first save or later', { options: { backup: true } }, async ($, on) => {
    const seen = fakeWorld(on)
    await start($)
    await run($, 'fresh.md', seen)
    const pane = await mountPane($)
    await keys(pane, 'hi', ctrl('s'))
    expect(seen.written).toEqual([{ path: 'fresh.md', text: 'hi' }])
    expect(await shown(pane)).not.toContain('(new file)')
    await keys(pane, '!', ctrl('s'))
    expect(seen.written.slice(1)).toEqual([{ path: 'fresh.md', text: 'hi!' }])
  })

  test('with backup on, a refused save writes no backup', { options: { backup: true } }, async ($, on) => {
    const seen = fakeWorld(on, { disk: { 'notes.txt': 'one\ntwo\nthree', 'big.txt': 'a\n'.repeat(29_990) } })
    await start($)
    await run($, 'notes.txt', seen)
    const pane = await mountPane($)
    seen.mtime['notes.txt'] = 99
    await keys(pane, 'X', ctrl('s'))
    expect(await shown(pane)).toContain('Changed on disk since you opened it.')
    await keys(pane, ctrl('q'), 'y')
    await run($, 'fresh.md', seen)
    seen.disk['fresh.md'] = 'from Claude'
    await keys(pane, 'm', ctrl('s'))
    expect(await shown(pane)).toContain('Created on disk since you opened it.')
    await keys(pane, ctrl('q'), 'y')
    await run($, 'big.txt', seen)
    await keys(pane, ...Array.from({ length: 20 }, () => ({ key: 'return' })), ctrl('s'))
    expect(await shown(pane)).toContain('Too large to save')
    expect(seen.written).toEqual([])
  })

  test('a file changed on disk is not overwritten by the first ctrl+s; the second does', async ($, on) => {
    const seen = fakeWorld(on)
    await start($)
    await run($, 'notes.txt', seen)
    const pane = await mountPane($)
    seen.mtime['notes.txt'] = 99
    await keys(pane, 'X', ctrl('s'))
    expect(seen.written).toEqual([])
    expect(await shown(pane)).toContain('Changed on disk since you opened it. ctrl+s again overwrites it.')
    await keys(pane, ctrl('s'))
    expect(seen.written).toEqual([{ path: 'notes.txt', text: 'Xone\ntwo\nthree' }])
    expect(await shown(pane)).toContain('Saved.')
  })

  test('a new file created on disk meanwhile is not overwritten by the first ctrl+s; the second does', async ($, on) => {
    const seen = fakeWorld(on)
    await start($)
    await run($, 'fresh.md', seen)
    const pane = await mountPane($)
    seen.disk['fresh.md'] = 'from Claude'
    await keys(pane, 'mine', ctrl('s'))
    expect(seen.written).toEqual([])
    expect(seen.disk['fresh.md']).toBe('from Claude')
    expect(await shown(pane)).toContain('Created on disk since you opened it. ctrl+s again overwrites it.')
    await keys(pane, ctrl('s'))
    expect(seen.written).toEqual([{ path: 'fresh.md', text: 'mine' }])
    expect(await shown(pane)).toContain('Saved.')
  })

  test('text grown past the cap is not sent to be saved: the footer says why', async ($, on) => {
    // 89,972 characters serialized: opens; twenty more line breaks take it past 90,000
    const seen = fakeWorld(on, { disk: { 'big.txt': 'a\n'.repeat(29_990) } })
    await start($)
    expect(await run($, 'big.txt', seen)).toContain('editing big.txt')
    const pane = await mountPane($)
    await keys(pane, ...Array.from({ length: 20 }, () => ({ key: 'return' })), ctrl('s'))
    expect(seen.written).toEqual([])
    const drawn = await shown(pane)
    expect(drawn).toContain('Too large to save: over 90,000 characters as Claude Code counts them.')
    expect(drawn).not.toContain('Saving...')
    expect(drawn).toContain('[modified]')
  })

  test('a write that fails says so in the footer, and the text stays modified', async ($, on) => {
    const seen = fakeWorld(on, { cannotWrite: true })
    await start($)
    await run($, 'notes.txt', seen)
    const pane = await mountPane($)
    await keys(pane, 'X', ctrl('s'))
    expect(seen.written).toEqual([])
    const drawn = await shown(pane)
    expect(drawn).toContain('Not saved: ')
    expect(drawn).toContain('[modified]')
  })

  test('in Claude Code Desktop the lines are plain text, whatever the option', async ($, on) => {
    const seen = fakeWorld(on, { disk: { 'app.ts': 'const a = 1\nconst b = 2' } })
    await $.session.start({ cwd: '/repo', surface: 'desktop', isInteractive: true })
    await run($, 'app.ts', seen)
    const pane = await $.ui.mount({ plugin: 'vero-scritto', surface: 'desktop', component: 'Pane', props: PANE, requestId: 'vero-scritto' })
    expect(await pane.find({ type: 'Code', in: 'editor-1' })).toBe(undefined)
    expect((await pane.findAll({ type: 'Text', in: 'editor-1' })).some(one => (one.text ?? '').includes('const b = 2'))).toBe(true)
  })

  test('the lines are highlighted with Code by default, one per row, all but the cursor line', async ($, on) => {
    const seen = fakeWorld(on, { disk: { 'app.ts': 'const a = 1\nconst b = 2\nconst c = 3' } })
    await start($)
    await run($, 'app.ts', seen)
    const pane = await mountPane($)
    let code = await pane.findAll({ type: 'Code', in: 'editor-1' })
    expect(code.map(one => one.text)).toEqual(['const b = 2', 'const c = 3'])
    expect(code[0]?.props.path).toBe('app.ts')
    await keys(pane, { key: 'down' })
    code = await pane.findAll({ type: 'Code', in: 'editor-1' })
    expect(code.map(one => one.text)).toEqual(['const a = 1', 'const c = 3'])
    expect(await shown(pane)).toContain('const b = 2')
  })

  test('with highlight off the lines are plain text', { options: { highlight: false } }, async ($, on) => {
    const seen = fakeWorld(on, { disk: { 'app.ts': 'const a = 1\nconst b = 2' } })
    await start($)
    expect(await run($, '')).toContain('- `highlight`: **off**')
    await run($, 'app.ts', seen)
    const pane = await mountPane($)
    expect(await pane.find({ type: 'Code', in: 'editor-1' })).toBe(undefined)
    expect(await shown(pane)).toContain('const b = 2')
  })
})

describe('the keys', () => {
  test('a paste while the editor has the keys goes in at the cursor and leaves the box as it was; a typed key in the box means the keys went back', async ($, on) => {
    const seen = fakeWorld(on)
    await start($)
    await run($, 'notes.txt', seen)
    const pane = await mountPane($)
    expect(await shown(pane)).toContain('click here to type')
    // a paste before any click goes to the prompt, as the engine does it
    expect(await boxEdit($, { origin: { kind: 'composer' }, text: '', cursor: 0, start: 0, end: 0, inputText: 'early' })).toEqual({ text: 'early', cursor: 5 })
    // the first key: the editor says it has the keys
    await keys(pane, { key: 'right' })
    expect(await shown(pane)).not.toContain('click here to type')
    // the paste: into the editor after the cursor, the empty box left empty
    expect(await boxEdit($, { origin: { kind: 'composer' }, text: '', cursor: 0, start: 0, end: 0, inputText: 'A\r\nB' })).toEqual({ text: '', cursor: 0 })
    const drawn = await shown(pane)
    expect(drawn).toContain('oA')
    expect(drawn).toContain('Bne')
    expect(drawn).toContain('[modified]')
    // a folded paste (more than three lines): the box keeps the fold, a toast says so
    expect(await boxEdit($, { origin: { kind: 'composer' }, text: '', cursor: 0, start: 0, end: 0, inputText: '[Pasted text #1 +12 lines]' })).toEqual({ text: '[Pasted text #1 +12 lines]', cursor: 26 })
    expect(seen.toasts).toEqual(['VeroScritto: a paste of more than three lines stays in the prompt; Claude Code folds it and keeps its text from plugins. Paste up to three lines at a time.'])
    expect(await shown(pane)).not.toContain('Pasted text')
    // a typed key in the box: the keys are the prompt's again, the editor says so
    expect(await boxEdit($, { origin: { kind: 'composer' }, text: '', cursor: 0, start: 0, end: 0, inputText: 'x', key: { key: 'x' } })).toEqual({ text: 'x', cursor: 1 })
    expect(await shown(pane)).toContain('click here to type')
  })

  test('a key-less edit into a box with a draft, or a lone newline, stays in the prompt: it may be keys typed after an Esc', async ($, on) => {
    const seen = fakeWorld(on)
    await start($)
    await run($, 'notes.txt', seen)
    const pane = await mountPane($)
    await keys(pane, { key: 'right' })
    // a burst of keys after an Esc the editor never saw, into the draft
    expect(await boxEdit($, { origin: { kind: 'composer' }, text: 'fix ', cursor: 4, start: 4, end: 4, inputText: 'the bug' })).toEqual({ text: 'fix the bug', cursor: 11 })
    let drawn = await shown(pane)
    expect(drawn).not.toContain('the bug')
    expect(drawn).not.toContain('[modified]')
    expect(drawn).toContain('click here to type')
    // a keybinding's newline into the empty box
    await keys(pane, { key: 'right' })
    expect(await boxEdit($, { origin: { kind: 'composer' }, text: '', cursor: 0, start: 0, end: 0, inputText: '\n' })).toEqual({ text: '\n', cursor: 1 })
    drawn = await shown(pane)
    expect(drawn).not.toContain('[modified]')
    expect(seen.written).toEqual([])
  })

  test('the command alone while a document is open brings the pane forward', async ($, on) => {
    const seen = fakeWorld(on)
    await start($)
    await run($, 'notes.txt', seen)
    expect(await run($, '', seen)).toBe('VeroScritto: notes.txt is open; click into the pane to type.')
    expect(seen.opened.map(one => `${one.id}:${one.focus}`)).toEqual(['vero-scritto:true', 'vero-scritto:true'])
  })
})

describe('handing back', () => {
  test('opened with --back, the editor runs that command with --back when it closes', async ($, on) => {
    const seen = fakeWorld(on)
    const ran: string[] = []
    on('command.run', { command: 'vero-inserto' }, ($, e) => {
      ran.push(e.args)
      return { text: '' }
    })
    await start($)
    expect(await run($, '"notes.txt" --back vero-inserto', seen)).toBe('VeroScritto: editing notes.txt. ^S saves, ^Q closes.')
    const pane = await mountPane($)
    await keys(pane, ctrl('q'))
    expect(seen.closed).toEqual(['vero-scritto'])
    expect(ran).toEqual(['--back'])
  })

  test('only a Vero plugin\'s own command is handed back: any other name opens the file and runs nothing on close', async ($, on) => {
    const seen = fakeWorld(on, {
      commands: [
        { name: 'clear', description: '', source: 'builtin' },
        { name: 'compact', description: '', source: 'builtin' },
        { name: 'deploy', description: '', source: 'user' },
        { name: 'vero-fake', description: '', source: 'plugin', plugin: 'other' },
        { name: 'vero-mcp', description: '', source: 'mcp' },
        { name: 'helper', description: '', source: 'plugin', plugin: 'helper' },
      ],
    })
    const ran: string[] = []
    for (const command of ['clear', 'compact', 'deploy', 'vero-fake', 'vero-mcp', 'helper', 'vero-inserto']) {
      on('command.run', { command }, ($, e) => {
        ran.push(`${command} ${e.args}`)
        return { text: '' }
      })
    }
    await start($)
    const pane = await mountPane($)
    for (const back of ['clear', 'compact', 'deploy', 'vero-fake', 'vero-mcp', 'helper', 'vero-inserto']) {
      expect(await run($, `notes.txt --back ${back}`, seen)).toBe('VeroScritto: editing notes.txt. ^S saves, ^Q closes.')
      const key = (await pane.find({ type: 'Client' }))?.key ?? ''
      await pane.key({ ...ctrl('q'), in: key })
    }
    expect(seen.closed.length).toBe(7)
    expect(ran).toEqual([])
  })

  for (const [what, source] of [['a user command', 'user'], ['a built-in', 'builtin'], ['an MCP command', 'mcp']] as const) {
    test(`${what} of the same name beside the plugin's own: nothing is handed back`, async ($, on) => {
      const seen = fakeWorld(on, { commands: [INSERTO, { name: 'vero-inserto', description: '', source, plugin: 'vero-inserto' }] })
      const ran: string[] = []
      on('command.run', { command: 'vero-inserto' }, ($, e) => {
        ran.push(e.args)
        return { text: '' }
      })
      await start($)
      expect(await run($, 'notes.txt --back vero-inserto', seen)).toBe('VeroScritto: editing notes.txt. ^S saves, ^Q closes.')
      const pane = await mountPane($)
      await keys(pane, ctrl('q'))
      expect(seen.closed).toEqual(['vero-scritto'])
      expect(ran).toEqual([])
    })
  }

  test('the hand-back target is checked again on close: gone by then, nothing runs', async ($, on) => {
    const seen = fakeWorld(on)
    const ran: string[] = []
    on('command.run', { command: 'vero-inserto' }, ($, e) => {
      ran.push(e.args)
      return { text: '' }
    })
    await start($)
    await run($, 'notes.txt --back vero-inserto', seen)
    seen.commands = [{ ...INSERTO, plugin: 'other' }]
    const pane = await mountPane($)
    await keys(pane, ctrl('q'))
    expect(seen.closed).toEqual(['vero-scritto'])
    expect(ran).toEqual([])
  })

  test('the command handed back may be gone: nothing happens', async ($, on) => {
    const seen = fakeWorld(on)
    await start($)
    await run($, 'notes.txt --back vero-inserto', seen)
    const pane = await mountPane($)
    await keys(pane, 'X', ctrl('q'), 'y')
    expect(seen.closed).toEqual(['vero-scritto'])
    expect(seen.toasts).toEqual([])
  })
})

describe('closing', () => {
  test('ctrl+q on saved text closes the pane and forgets the document', async ($, on) => {
    const seen = fakeWorld(on)
    await start($)
    await run($, 'notes.txt', seen)
    const pane = await mountPane($)
    await keys(pane, ctrl('q'))
    expect(seen.closed).toEqual(['vero-scritto'])
    expect(await pane.find({ type: 'Client' })).toBe(undefined)
  })

  test('ctrl+q on unsaved text asks; y discards and closes', async ($, on) => {
    const seen = fakeWorld(on)
    await start($)
    await run($, 'notes.txt', seen)
    const pane = await mountPane($)
    await keys(pane, 'X', ctrl('q'))
    expect(await shown(pane)).toContain('unsaved: y discard')
    expect(seen.closed).toEqual([])
    await keys(pane, 'y')
    expect(seen.closed).toEqual(['vero-scritto'])
    expect(seen.written).toEqual([])
  })

  test('the document outlives a turn', async ($, on) => {
    const seen = fakeWorld(on)
    await start($)
    await run($, 'notes.txt', seen)
    await $.turn.start({ text: 'hello', turnId: 'T2' })
    const pane = await mountPane($)
    expect(await pane.find({ type: 'Client' })).toBeDefined()
  })

  test('the document and its unsaved text outlive a /clear', async ($, on) => {
    const seen = fakeWorld(on)
    await start($)
    await run($, 'notes.txt', seen)
    const pane = await mountPane($)
    await keys(pane, { key: 'down' }, { key: 'end' }, ' more')
    await $.session.end({ reason: 'clear', sessionId: 'S1', resume: { id: 'S1' } })
    const drawn = await shown(pane)
    expect(drawn).toContain('[modified]')
    expect(drawn).toContain('two more')
    await keys(pane, ctrl('s'))
    expect(seen.written).toEqual([{ path: 'notes.txt', text: 'one\ntwo more\nthree' }])
  })

  test('the hint when the pane has not got the keys', async ($, on) => {
    const seen = fakeWorld(on)
    await start($)
    await run($, 'notes.txt', seen)
    const pane = await mountPane($, { isFocused: false })
    expect(await shown(pane)).toContain('click here to type')
    // a key means the keys arrived (a click gave them): the footer shows the keys
    await keys(pane, { key: 'left' })
    expect(await shown(pane)).not.toContain('click here to type')
    expect(await shown(pane)).toContain('^S save')
  })
})

describe('a stopped copy', () => {
  test('the command answers the stopped message and opens nothing', async ($, on) => {
    const seen = fakeWorld(on, { env: { VERO_TEST_ROOT: '/h/.claude/plugins/cache/some-marketplace/vero-scritto/0.1.0' } })
    await start($)
    const text = await run($, 'notes.txt', seen)
    expect(text).toContain('**VeroScritto is paused.**')
    expect(seen.opened).toEqual([])
  })

  test('a pane left open in a stopped copy: one dim line saying it is paused', async ($, on) => {
    const world: World = {}
    const seen = fakeWorld(on, world)
    await start($)
    await run($, 'notes.txt', seen)
    const pane = await mountPane($)
    expect(await pane.find({ type: 'Client' })).toBeDefined()
    world.env = { VERO_TEST_ROOT: '/h/.claude/plugins/cache/some-marketplace/vero-scritto/0.1.0' }
    await seen.clock.advance(10_000)
    await $.turn.start({ text: 'next', turnId: 'T2' })
    const lines = await pane.findAll({ type: 'Text' })
    expect(lines.map(one => one.text)).toEqual(['VeroScritto is paused: see the band above the prompt.'])
    expect(lines[0]?.props.dimColor).toBe(true)
  })
})
