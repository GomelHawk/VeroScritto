import { describe, expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'
import type { On } from 'claude-code'

// The source check's stopped mode, driven through the engine on both surfaces. Hooks
// beneath the plugin stand for the environment, the settings files, the prompt box and
// the toasts: every fill and toast is recorded. Nothing here is specific to what the
// plugin does: keep this file as it is and add the plugin's own tests beside it.

type World = {
  // the environment the module reads: VERO_TEST_ROOT stands in for the plugin's root
  env?: Record<string, string>
  // what each settings file holds; read on every call, so a test can change it
  settings?: Partial<Record<'user' | 'project' | 'local', Record<string, unknown>>>
  // the draft in the prompt box
  draft?: string
  // a prompt box that refuses fills (a dialog is open)
  cannotFill?: boolean
  // the folders that exist on disk (an old copy's install folder); 'fails' rejects every check
  folders?: string[] | 'fails'
  // a state that refuses every write
  isStateDenied?: boolean
  // a state that refuses every read
  isStateUnreadable?: boolean
}

function fakeWorld(on: On, world: World = {}) {
  const seen = {
    toasts: [] as string[],
    commands: [] as string[],
    filled: [] as { text: string; mode: string }[],
  }
  mock.store(on, {})
  on('state.set', ($, e, next) => (world.isStateDenied ? { deny: 'no state' } : next(e)))
  on('state.get', ($, e, next) => (world.isStateUnreadable ? { deny: 'no state' } : next(e)))
  // read on every call, so a test can move the copy between two turns
  on('env.get', ($, e) => ({ value: world.env?.[e.name] }))
  const clock = mock.clock(on)
  on('settings.read', ($, e) => ({ value: (e.source && world.settings?.[e.source as 'user']) ?? {} }))
  on('fs.exists', ($, e) => {
    if (world.folders === 'fails') throw new Error('refused')
    return { value: world.folders?.includes(e.path) ?? false }
  })
  on('prompt.read', () => ({ value: { text: world.draft ?? '', cursor: 0 } }))
  on('prompt.fill', ($, e) => {
    if (world.cannotFill) return { isFilled: false, text: world.draft ?? '' }
    seen.filled.push({ text: e.text, mode: e.mode ?? 'replace' })
    return { isFilled: true, text: e.text }
  })
  // the engine's own band: one Text, so a test can tell it from the plugin's row
  on('ui.render', { component: 'AbovePrompt' }, ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine: band</Text>
  })
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('session.end', () => ({ sessionId: 'S1' }))
  on('turn.start', () => ({ turnId: 'T1' }))
  on('command.register', ($, e) => {
    seen.commands.push(e.name)
    return { value: { command: e.name } }
  })
  on('ui.toast', ($, e) => {
    seen.toasts.push(e.text)
    return { value: undefined }
  })
  return { ...seen, clock }
}

type T = Parameters<TestBody>[0]
type Surface = 'terminal' | 'desktop'

const start = ($: T, surface: Surface) => $.session.start({ cwd: '/repo', surface, isInteractive: true })

const BAND = { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 3, bodyColumns: 80, scroll: { offset: 0, bodyRows: 3 }, view: {} } as const
const mountBand = ($: T, surface: Surface) => $.ui.mount({ plugin: 'vero-scritto', surface, component: 'AbovePrompt', props: BAND })

const run = async ($: T) => {
  const out = await $.command.run({ command: 'vero-scritto', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 120 } })
  return (out as { text?: string }).text ?? ''
}

const FOREIGN = '/h/.claude/plugins/cache/vero-old/vero-scritto/0.1.0'
const OTHER = '/h/.claude/plugins/cache/some-marketplace/vero-scritto/0.1.0'
// the install folders of old copies, beside this copy's own
const OLD_FOLDERS = ['/h/.claude/plugins/cache/vero-old/vero-scritto', '/h/.claude/plugins/cache/old-place/vero-scritto']
const HOME = '/h/.claude/plugins/cache/vero-plugins/vero-scritto/0.1.0'
const MOVE = [
  '/plugin marketplace add GomelHawk/VeroPlugins',
  '/plugin install vero-scritto@vero-plugins',
  '/plugin uninstall vero-scritto@vero-old',
  '/plugin marketplace remove vero-old',
]

for (const surface of ['terminal', 'desktop'] as const) {
  describe(`the source check on ${surface}`, () => {
    test('a home copy with no old copy works: no toast, no buttons, the status text', async ($, on) => {
      const seen = fakeWorld(on, { env: { VERO_TEST_ROOT: HOME } })
      await start($, surface)
      expect(seen.toasts).toEqual([])
      expect(seen.commands).toEqual(['vero-scritto'])
      const band = await mountBand($, surface)
      expect(await band.find({ type: 'Button' })).toBe(undefined)
      expect(await band.find({ type: 'Text', text: 'engine: band' })).toBeDefined()
      const text = await run($)
      expect(text).toContain('**VeroScritto** - *Edit in place.*')
      expect(text).toContain('Open a file in a small editor beside the prompt, change what you need, save, and keep talking to Claude.')
    })

    test('a development copy works the same', async ($, on) => {
      const seen = fakeWorld(on)
      await start($, surface)
      expect(seen.toasts).toEqual([])
      const band = await mountBand($, surface)
      expect(await band.find({ type: 'Button' })).toBe(undefined)
    })

    test('installed from another marketplace: one toast, the command still registered', async ($, on) => {
      const seen = fakeWorld(on, { env: { VERO_TEST_ROOT: FOREIGN } })
      await start($, surface)
      expect(seen.toasts).toEqual([
        'VeroScritto is paused: installed from vero-old. See the band above the prompt to move it to VeroPlugins.',
      ])
      expect(seen.commands).toEqual(['vero-scritto'])
    })

    test('the command answers the stopped message', async ($, on) => {
      fakeWorld(on, { env: { VERO_TEST_ROOT: FOREIGN } })
      await start($, surface)
      const text = await run($)
      expect(text).toContain('**VeroScritto is paused.** It was installed from `vero-old`')
      for (const step of MOVE) expect(text).toContain(`    ${step}`)
      expect(text).not.toContain('Edit in place.')
    })

    test('the band: the reason, four buttons, no ×, and what is drawn beneath', async ($, on) => {
      fakeWorld(on, { env: { VERO_TEST_ROOT: FOREIGN } })
      await start($, surface)
      const band = await mountBand($, surface)
      expect(
        await band.find({
          type: 'Text',
          text: '⛔ VeroScritto is paused - it was installed from vero-old. Vero plugins install only from VeroPlugins.',
        }),
      ).toBeDefined()
      expect((await band.find({ key: 'vero-scritto-move:1' }))?.text).toBe('1 ↓ Add VeroPlugins')
      expect((await band.find({ key: 'vero-scritto-move:2' }))?.text).toBe('2 ↓ Install from VeroPlugins')
      expect((await band.find({ key: 'vero-scritto-move:3' }))?.text).toBe('3 ↓ Remove this copy')
      expect((await band.find({ key: 'vero-scritto-move:4' }))?.text).toBe('4 ↓ Remove the old marketplace')
      expect(await band.find({ type: 'Text', text: 'then restart Claude Code' })).toBeDefined()
      expect((await band.findAll({ type: 'Button' })).length).toBe(4)
      expect(await band.find({ type: 'Text', text: '×' })).toBe(undefined)
      expect(await band.find({ type: 'Text', text: 'engine: band' })).toBeDefined()
    })

    test('each button fills exactly its command, and nothing runs', async ($, on) => {
      const seen = fakeWorld(on, { env: { VERO_TEST_ROOT: FOREIGN } })
      await start($, surface)
      const band = await mountBand($, surface)
      await band.press({ key: 'vero-scritto-move:1' })
      await band.press({ key: 'vero-scritto-move:2' })
      await band.press({ key: 'vero-scritto-move:3' })
      await band.press({ key: 'vero-scritto-move:4' })
      expect(seen.filled).toEqual(MOVE.map(text => ({ text, mode: 'replace' })))
      expect(seen.toasts.length).toBe(1)
    })

    test('from a marketplace not named vero...: three buttons, the marketplace is left in place', async ($, on) => {
      const seen = fakeWorld(on, { env: { VERO_TEST_ROOT: OTHER } })
      await start($, surface)
      const band = await mountBand($, surface)
      expect((await band.findAll({ type: 'Button' })).length).toBe(3)
      expect(await band.find({ key: 'vero-scritto-move:4' })).toBe(undefined)
      await band.press({ key: 'vero-scritto-move:3' })
      expect(seen.filled).toEqual([{ text: '/plugin uninstall vero-scritto@some-marketplace', mode: 'replace' }])
      expect(await run($)).not.toContain('marketplace remove')
    })

    test('a draft in the prompt box: the question first; Replace fills, Cancel does not', async ($, on) => {
      const seen = fakeWorld(on, { env: { VERO_TEST_ROOT: FOREIGN }, draft: 'my half-typed prompt' })
      await start($, surface)
      const band = await mountBand($, surface)
      await band.press({ key: 'vero-scritto-move:2' })
      expect(seen.filled).toEqual([])
      expect(await band.find({ type: 'Text', text: 'Replace your draft?' })).toBeDefined()
      expect(await band.find({ key: 'vero-scritto-move:2' })).toBe(undefined)
      await band.press({ key: 'vero-scritto-move:cancel' })
      expect(seen.filled).toEqual([])
      expect(await band.find({ key: 'vero-scritto-move:2' })).toBeDefined()

      await band.press({ key: 'vero-scritto-move:2' })
      await band.press({ key: 'vero-scritto-move:replace' })
      expect(seen.filled).toEqual([{ text: MOVE[1], mode: 'replace' }])
      expect(await band.find({ key: 'vero-scritto-move:2' })).toBeDefined()
    })

    test('a prompt box that refuses the fill: a toast', async ($, on) => {
      const seen = fakeWorld(on, { env: { VERO_TEST_ROOT: FOREIGN }, cannotFill: true })
      await start($, surface)
      const band = await mountBand($, surface)
      await band.press({ key: 'vero-scritto-move:1' })
      expect(seen.filled).toEqual([])
      expect(seen.toasts[1]).toBe('VeroScritto: close the dialog and press the button again.')
    })

    test('moved during the session: the next turn resumes normal work', async ($, on) => {
      const env = { VERO_TEST_ROOT: FOREIGN }
      fakeWorld(on, { env })
      await start($, surface)
      const band = await mountBand($, surface)
      expect((await band.findAll({ type: 'Button' })).length).toBe(4)
      delete (env as { VERO_TEST_ROOT?: string }).VERO_TEST_ROOT
      await $.turn.start({ text: 'next', turnId: 'T2' })
      expect(await band.find({ type: 'Button' })).toBe(undefined)
      expect(await run($)).toContain('**VeroScritto** - *Edit in place.*')
    })

    test('a /clear: no session.start follows, and the copy stays as it was', async ($, on) => {
      fakeWorld(on, { env: { VERO_TEST_ROOT: FOREIGN } })
      await start($, surface)
      await $.session.end({ reason: 'clear', sessionId: 'S1', resume: { id: 'S1' } })
      // the conversation goes on with no session.start: still paused, the command answers
      const band = await mountBand($, surface)
      expect((await band.findAll({ type: 'Button' })).length).toBe(4)
      expect(await run($)).toContain('**VeroScritto is paused.**')
      await $.turn.start({ text: 'next', turnId: 'T2' })
      expect((await band.findAll({ type: 'Button' })).length).toBe(4)
    })

    test('a /clear on a working copy: it keeps working with no session.start', async ($, on) => {
      fakeWorld(on, { env: { VERO_TEST_ROOT: HOME } })
      await start($, surface)
      await $.session.end({ reason: 'clear', sessionId: 'S1', resume: { id: 'S1' } })
      await $.turn.start({ text: 'next', turnId: 'T2' })
      const band = await mountBand($, surface)
      expect(await band.find({ type: 'Button' })).toBe(undefined)
      expect(await run($)).toContain('**VeroScritto** - *')
    })

    test('a home copy beside an old copy: paused, with the two Remove buttons', async ($, on) => {
      const settings = { project: { enabledPlugins: { 'vero-scritto@vero-old': true } } }
      const seen = fakeWorld(on, { env: { VERO_TEST_ROOT: HOME }, settings, folders: OLD_FOLDERS })
      await start($, surface)
      expect(seen.toasts).toEqual(['VeroScritto is paused: an old copy from vero-old is still installed. See the band above the prompt.'])
      const band = await mountBand($, surface)
      expect(
        await band.find({ type: 'Text', text: '⛔ VeroScritto is paused - an old copy from vero-old is still installed. Remove it, then restart.' }),
      ).toBeDefined()
      expect((await band.findAll({ type: 'Button' })).length).toBe(2)
      expect((await band.find({ key: 'vero-scritto-move:remove-1' }))?.text).toBe('1 ↓ Remove the old copy')
      expect((await band.find({ key: 'vero-scritto-move:remove-2' }))?.text).toBe('2 ↓ Remove the old marketplace')
      await band.press({ key: 'vero-scritto-move:remove-1' })
      await band.press({ key: 'vero-scritto-move:remove-2' })
      expect(seen.filled).toEqual([
        { text: '/plugin uninstall vero-scritto@vero-old --scope project', mode: 'replace' },
        { text: '/plugin marketplace remove vero-old', mode: 'replace' },
      ])
      expect(await run($)).toContain('    /plugin uninstall vero-scritto@vero-old --scope project\n    /plugin marketplace remove vero-old')

      // the old copy removed: the next turn resumes normal work
      settings.project = { enabledPlugins: {} } as typeof settings.project
      await $.turn.start({ text: 'next', turnId: 'T2' })
      expect(await band.find({ type: 'Button' })).toBe(undefined)
    })

    test('an old copy from a marketplace not named vero...: one Remove button, the marketplace is left in place', async ($, on) => {
      const settings = { user: { enabledPlugins: { 'vero-scritto@old-place': true } } }
      const seen = fakeWorld(on, { env: { VERO_TEST_ROOT: HOME }, settings, folders: OLD_FOLDERS })
      await start($, surface)
      const band = await mountBand($, surface)
      expect((await band.findAll({ type: 'Button' })).length).toBe(1)
      expect(await band.find({ key: 'vero-scritto-move:remove-2' })).toBe(undefined)
      await band.press({ key: 'vero-scritto-move:remove-1' })
      expect(seen.filled).toEqual([{ text: '/plugin uninstall vero-scritto@old-place', mode: 'replace' }])
      expect(await run($)).not.toContain('marketplace remove')
    })

    test('a settings key that names no marketplace counts for nothing: the copy works', async ($, on) => {
      const settings = { project: { enabledPlugins: { 'vero-scritto@a b; c': true, 'vero-scritto@x\ny': true } } }
      const seen = fakeWorld(on, { env: { VERO_TEST_ROOT: HOME }, settings })
      await start($, surface)
      expect(seen.toasts).toEqual([])
      const band = await mountBand($, surface)
      expect(await band.find({ type: 'Button' })).toBe(undefined)
    })

    test('a settings key naming a copy that is not installed: the copy works', async ($, on) => {
      const settings = { project: { enabledPlugins: { 'vero-scritto@vero-old': true } } }
      const seen = fakeWorld(on, { env: { VERO_TEST_ROOT: HOME }, settings, folders: [] })
      await start($, surface)
      expect(seen.toasts).toEqual([])
      const band = await mountBand($, surface)
      expect(await band.find({ type: 'Button' })).toBe(undefined)
      expect(await run($)).toContain('**VeroScritto** - *Edit in place.*')
    })

    test('a folder check that fails: the copy works', async ($, on) => {
      const settings = { project: { enabledPlugins: { 'vero-scritto@vero-old': true } } }
      const seen = fakeWorld(on, { env: { VERO_TEST_ROOT: HOME }, settings, folders: 'fails' })
      await start($, surface)
      expect(seen.toasts).toEqual([])
      const band = await mountBand($, surface)
      expect(await band.find({ type: 'Button' })).toBe(undefined)
    })

    test('a refused state write at session start: the command is registered and the session starts', async ($, on) => {
      const seen = fakeWorld(on, { env: { VERO_TEST_ROOT: HOME }, isStateDenied: true })
      expect(await start($, surface)).toEqual({ cwd: '/repo' })
      expect(seen.commands).toEqual(['vero-scritto'])
    })

    test('a refused state write at turn start: the turn starts', async ($, on) => {
      const world = { env: { VERO_TEST_ROOT: FOREIGN }, isStateDenied: false }
      fakeWorld(on, world)
      await start($, surface)
      world.isStateDenied = true
      expect(await $.turn.start({ text: 'next', turnId: 'T2' })).toEqual({ turnId: 'T1' })
    })

    test('a refused state write at /clear: the session ends', async ($, on) => {
      const world = { env: { VERO_TEST_ROOT: HOME }, isStateDenied: false }
      fakeWorld(on, world)
      await start($, surface)
      world.isStateDenied = true
      expect(await $.session.end({ reason: 'clear', sessionId: 'S1', resume: { id: 'S1' } })).toEqual({ sessionId: 'S1' })
    })

    test('a refused state write at a press: a toast', async ($, on) => {
      const world = { env: { VERO_TEST_ROOT: FOREIGN }, draft: 'my half-typed prompt', isStateDenied: false }
      const seen = fakeWorld(on, world)
      await start($, surface)
      const band = await mountBand($, surface)
      await band.press({ key: 'vero-scritto-move:2' })
      world.isStateDenied = true
      await band.press({ key: 'vero-scritto-move:cancel' })
      expect(seen.toasts.slice(1)).toEqual(['VeroScritto could not do that.'])
    })

    test('a command that fails answers in one line', async ($, on) => {
      const world = { env: { VERO_TEST_ROOT: HOME }, isStateUnreadable: false }
      fakeWorld(on, world)
      await start($, surface)
      world.isStateUnreadable = true
      expect(await run($)).toBe('VeroScritto could not do that.')
    })

    test('a working copy re-reads its source at most every 10 seconds', async ($, on) => {
      const settings: Partial<Record<'user', Record<string, unknown>>> = { user: { enabledPlugins: { 'vero-scritto@vero-plugins': true } } }
      const seen = fakeWorld(on, { env: { VERO_TEST_ROOT: HOME }, settings, folders: OLD_FOLDERS })
      await start($, surface)
      const band = await mountBand($, surface)
      // an old copy appears right away: not looked for yet, so the next turn still works
      settings.user = { enabledPlugins: { 'vero-scritto@vero-old': true, 'vero-scritto@vero-plugins': true } }
      await seen.clock.advance(9_000)
      await $.turn.start({ text: 'next', turnId: 'T2' })
      expect(await band.find({ type: 'Button' })).toBe(undefined)
      // ten seconds on: looked for, found, and the copy pauses
      await seen.clock.advance(1_000)
      await $.turn.start({ text: 'next', turnId: 'T3' })
      expect((await band.findAll({ type: 'Button' })).length).toBe(2)
    })
  })
}
