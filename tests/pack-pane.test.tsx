import { expect, mock } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'
import { test } from './kit'

const PANE = {
  plugin: 'ccinformer',
  component: 'Pane',
  requestId: 'ccinformer',
  props: { title: 'CCInformer', isFocused: true, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 200 }, view: {} },
} as const

const TYPED = { origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 160 } } as const

const PACKS = '/home/test/.claude/ccinformer/packs'
const VITE_PKG = JSON.stringify({ name: 'shop', devDependencies: { vite: '^5.0.0' } })
const USER_PACK = `{
  "schema": 1, "id": "acme-shop", "version": "1",
  "match": { "remote": ["github.com/acme/*"] },
  "extends": ["node-vite"],
  "noise": [{ "id": "storybook", "glob": "storybook-static/**", "kind": "generated" }],
  "checks": [{ "id": "eslint", "label": "ESLint (shop rules)", "on": ["src/**/*.ts"], "analyzer": "eslint-json", "cost": "turn", "class": "ci" }],
}`

// The engine hands file hooks native paths (C:\repo\x on Windows); the files are keyed as /repo/x.
const posix = (path: string) => path.replace(/\\/g, '/').replace(/^[a-z]:/i, '')

// A Vite repo at /repo with an acme remote, its files in memory: `files` maps a path to its text, and `mtimes`
// to when it last changed, so a test can change a file. `asked` collects each question put to the person, and
// `answer` is what they pick. With `trustFails`, the store is one of the test's own whose first that many reads of a
// repo's trust fail, so the pack can't be read.
const engine = (on: Parameters<TestBody>[1], files: Record<string, string>, trustFails = 0) => {
  const mtimes: Record<string, number> = Object.fromEntries(Object.keys(files).map(p => [p, 1]))
  const asked: string[] = []
  const state = { answer: 'Allow' }
  const clock = mock.clock(on, { now: 1_000_000 })
  // An install from before 0.24.0 (it ran at the defaults), so every switch keeps its old default.
  const seed = { permissions: { base: 'defaults', set: {} } }
  if (!trustFails) mock.store(on, seed)
  else {
    const store = new Map<string, unknown>(Object.entries(seed))
    let failsLeft = trustFails
    on('store.get', (_, e) => {
      if (!e.key.startsWith('trust:') || failsLeft-- <= 0) return { value: store.get(e.key) } as never
      throw new Error('the store could not be read')
    })
    on('store.set', (_, e) => {
      store.set(e.key, e.value)
      return { value: undefined } as never
    })
    on('store.delete', (_, e) => {
      store.delete(e.key)
      return { value: undefined } as never
    })
    on('store.keys', () => ({ value: [...store.keys()] }) as never)
  }
  mock.env(on, { HOME: '/home/test' })
  on('session.id', () => ({ value: 'self-session-id' }))
  on('session.cwd', () => ({ value: '/repo' }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { tokens: 20, window: 100, percent: 20 }, rateLimits: [], cost: { usd: 0 } } }))
  on('agent.list', () => ({ value: [] }))
  on('fs.exists', (_, e) => ({ value: posix(e.path) in files }))
  on('fs.read', (_, e) => ({ value: files[posix(e.path)] ?? null }) as never)
  on('fs.stat', (_, e) => {
    const path = posix(e.path)
    return { value: path in files ? { kind: 'file', size: files[path]!.length, mtimeMs: mtimes[path] ?? 1 } : null } as never
  })
  on('fs.list', (_, e) => {
    const dir = posix(e.path) + '/'
    const names = Object.keys(files).filter(p => p.startsWith(dir) && !p.slice(dir.length).includes('/'))
    return { value: names.map(p => ({ name: p.slice(dir.length), kind: 'file', mtimeMs: mtimes[p] ?? 1 })) } as never
  })
  on('process.run', (_, e) => {
    const line = (e as { argv: string[] }).argv.join(' ')
    const out = (stdout: string, exitCode = 0) => ({ value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })
    if (line === 'git rev-parse --show-toplevel --git-common-dir') return out('/repo\n.git\n')
    if (line === 'git config --get remote.origin.url') return out('git@github.com:acme/shop.git\n')
    if (line.startsWith('git check-ignore')) return out('', 0)
    if (line.startsWith('git status')) return out('# branch.oid abc123\n# branch.head main\n1 .M N... 1 1 1 a b src/app.ts\n')
    if (line.startsWith('git rev-parse')) return out('/repo/.git\n/repo\n')
    return out('', line.startsWith('git ') ? 0 : 1)
  })
  on('tool.call', (_, e) => {
    if (e.tool !== 'AskUserQuestion') return { result: {}, text: 'ok' }
    const question = (e as unknown as { questions: { question: string }[] }).questions[0]!.question
    asked.push(question)
    return { result: { questions: [], answers: { [question]: state.answer } }, text: state.answer } as never
  })
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }) as never)
  const change = (path: string, text: string) => {
    files[path] = text
    mtimes[path] = (mtimes[path] ?? 1) + 1
  }
  return { asked, state, change, clock }
}

test('/ccinformer pack shows both layers and every value with the layer that set it; repo config files are not read', async ($, on) => {
  engine(on, {
    '/repo/package.json': VITE_PKG,
    [PACKS + '/shop.pack.jsonc']: USER_PACK,
    '/repo/.ccinformer.jsonc': '{ "envHosts": { "prod": ["db.example.test"] } }',
    '/repo/.ccinformer.local.jsonc': '{ "plans": { "globs": ["notes/*.md"] } }',
  })
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await $.command.run({ ...TYPED, command: 'ccinformer', args: 'pack' })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  expect(await ui.find({ type: 'Text', text: /PACK · ACME-SHOP/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /extended by acme-shop/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /matched git@github.com:acme\/shop.git/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'ESLint (shop rules) · eslint' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'built-in → user pack' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'storybook-static/** · storybook' })).toBeDefined()
  // Packs are personal: no repo or local layer, and nothing from the repo's files.
  const layerNames = (await ui.findAll({ type: 'Text', text: /^(built-in|user pack|repo|local)$/ })).filter(t => (t.props as { weight?: string }).weight === 'semibold')
  expect(layerNames.map(t => t.text)).toEqual(['built-in', 'user pack'])
  expect(await ui.find({ type: 'Text', text: /db\.example\.test|notes\/\*\.md|ccinformer\.(local\.)?jsonc/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /a user pack matches this repo/ })).toBeDefined()
  // A user pack's trust is withdrawn in the pack, not here.
  expect(await ui.find({ key: 'pack-trust' })).toBeUndefined()
  await ui.unmount()
})

test('a pack that could not be read says so instead of "Reading", and Debug tries again', async ($, on) => {
  // The read at start and the one /ccinformer pack starts both fail; r's succeeds.
  const { clock } = engine(on, { '/repo/package.json': VITE_PKG, [PACKS + '/shop.pack.jsonc']: USER_PACK }, 2)
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await $.command.run({ ...TYPED, command: 'ccinformer', args: 'pack' })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await clock.settle()
  expect(await ui.find({ type: 'Text', text: /Couldn't read the pack: .+\. r tries again\.$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Reading the pack/ })).toBeUndefined()

  await ui.press({ key: 'refresh' })
  await clock.settle()
  expect(await ui.find({ type: 'Text', text: /PACK · ACME-SHOP/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Couldn't read the pack/ })).toBeUndefined()
  await ui.unmount()
})

test('a broken file adds nothing, the Pack view says why, and the rest of the pane still draws', async ($, on) => {
  engine(on, {
    '/repo/package.json': VITE_PKG,
    [PACKS + '/shop.pack.jsonc']: '{ "schema": 1, ',
    [PACKS + '/old.pack.jsonc']: '{ "schema": 1, "id": "old", "version": "1", "locks": [] }',
  })
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  await ui.press({ key: 'area-code' })
  expect(await ui.find({ type: 'Text', text: /Unstaged · 1/ })).toBeDefined()
  // Debug's badge says something needs a look.
  expect(await ui.find({ key: 'area-debug', text: /•/ })).toBeDefined()

  await ui.press({ key: 'area-debug' })
  await ui.press({ key: 'view-pack' })
  expect(await ui.find({ type: 'Text', text: /PACK · NODE-VITE/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'broken' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'refused' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /"locks" isn't a pack setting \(it takes schema, id, version/ })).toBeDefined()
  await ui.unmount()
})

// The repo trust question, word for word: it says Claude is told what the tools find, and that it is asked once.
const QUESTION =
  "Let CCInformer run this repo's own tools (linters, builds) for git@github.com:acme/shop.git? What they find is also passed to " +
  "Claude with your next message. CCInformer won't ask about this repo again: change it any time with a in Debug › Pack."

test('repo tools wait until the person allows them, once, and can be stopped again', async ($, on) => {
  const { asked, state } = engine(on, { '/repo/package.json': VITE_PKG })
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await $.command.run({ ...TYPED, command: 'ccinformer', args: 'pack' })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /repo tools wait until you allow them/ })).toBeDefined()

  state.answer = "Don't allow"
  const no = await $.command.run({ ...TYPED, command: 'side', args: 'pack trust' })
  expect(no.text).toMatch(/Not allowed/)
  expect(await ui.find({ type: 'Text', text: /repo tools wait until you allow them/ })).toBeDefined()

  state.answer = 'Allow'
  const yes = await $.command.run({ ...TYPED, command: 'ccinformer', args: 'pack trust' })
  expect(yes.text).toMatch(/may run here/)
  expect(asked).toEqual([
    QUESTION,
    QUESTION,
  ])
  expect(await ui.find({ type: 'Text', text: /repo tools may run: allowed by you/ })).toBeDefined()

  // The key in the view withdraws it, with no question.
  await ui.press({ key: 'pack-trust' })
  expect(await ui.find({ type: 'Text', text: /repo tools wait until you allow them/ })).toBeDefined()
  expect(asked.length).toBe(2)
  const odd = await $.command.run({ ...TYPED, command: 'ccinformer', args: 'pack maybe' })
  expect(odd.text).toMatch(/takes no "maybe": try trust, untrust or install-telemetry/)
  await ui.unmount()
})

test('a changed user pack is read again on the next turn', async ($, on) => {
  const { change } = engine(on, { '/repo/package.json': VITE_PKG, [PACKS + '/shop.pack.jsonc']: USER_PACK })
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await $.command.run({ ...TYPED, command: 'ccinformer', args: 'pack' })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: 'storybook-static/** · storybook' })).toBeDefined()

  change(PACKS + '/shop.pack.jsonc', USER_PACK.replace('"storybook-static/**"', '"storybook-out/**"'))
  await $.turn.start({ text: 'go on', turnId: 'turn-1' })
  expect(await ui.find({ type: 'Text', text: 'storybook-out/** · storybook' })).toBeDefined()
  await ui.unmount()
})

test("the trust line says Claude is told nothing while the turn checks or their notes are switched off", async ($, on) => {
  engine(on, { '/repo/package.json': VITE_PKG, [PACKS + '/shop.pack.jsonc']: USER_PACK })
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await $.command.run({ ...TYPED, command: 'ccinformer', args: 'debug' })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'view-pack' })
  expect(await ui.find({ type: 'Text', text: /a user pack matches this repo\. Claude is told what they find\./ })).toBeDefined()
  await ui.press({ key: 'view-settings' })
  await ui.press({ key: 'perm-claude.turnNotes' })
  await ui.press({ key: 'view-pack' })
  expect(await ui.find({ type: 'Text', text: /Claude is told nothing: Turn checks or Turn check notes is off in Debug › Settings\./ })).toBeDefined()
  await ui.unmount()
})

// A user pack with one check and no budgets, and the same pack once the check is taken out.
const CHECK_PACK = JSON.stringify({
  schema: 1,
  id: 'acme-shop',
  version: '1',
  match: { remote: ['github.com/acme/*'] },
  checks: [{ id: 'max-lines', label: 'File length', on: ['src/**/*.ts'], analyzer: 'size-lines', cost: 'edit', class: 'ci', options: { max: 3 } }],
})
const NO_CHECK_PACK = JSON.stringify({ schema: 1, id: 'acme-shop', version: '1', match: { remote: ['github.com/acme/*'] } })
// The view tabs a mounted pane draws.
const viewTabs = async (ui: { findAll: (query: { type: 'Button' }) => Promise<{ key?: unknown }[]> }) =>
  [...new Set((await ui.findAll({ type: 'Button' })).map(b => String(b.key ?? '')).filter(k => k.startsWith('view-')))]

test('Code draws only the views the pack has data for: Git alone with no pack, and no view bar in its header', async ($, on) => {
  engine(on, {})
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await $.command.run({ ...TYPED, command: 'ccinformer', args: 'code' })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await viewTabs(ui)).toEqual([])
  expect((await ui.find({ key: 'content' }))?.props.paddingTop).toBe(3)
  await ui.unmount()
})

test('a pack with checks and no budgets draws Git and Rules; /ccinformer budgets says why it opens on Git', async ($, on) => {
  const { clock } = engine(on, { [PACKS + '/shop.pack.jsonc']: CHECK_PACK })
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await clock.settle()
  const reply = await $.command.run({ ...TYPED, command: 'ccinformer', args: 'budgets' })
  expect(reply).toEqual({ text: "This repo's pack has no budgets." })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await viewTabs(ui)).toEqual(['view-git', 'view-rules'])
  expect(await ui.find({ type: 'Text', text: /CHANGES · 1/ })).toBeDefined()
  await ui.unmount()
  await clock.settle()
})

test("findings stay reachable: Rules is still drawn after the pack's checks are taken out", async ($, on) => {
  const { change } = engine(on, { [PACKS + '/shop.pack.jsonc']: CHECK_PACK, '/repo/src/app.ts': 'a\nb\nc\nd\ne\n' })
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Write', file_path: '/repo/src/app.ts', content: 'a\nb\nc\nd\ne\n' })
  change(PACKS + '/shop.pack.jsonc', NO_CHECK_PACK)
  await $.turn.start({ text: 'go on', turnId: 't2' })
  await $.command.run({ ...TYPED, command: 'ccinformer', args: 'code' })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await viewTabs(ui)).toEqual(['view-git', 'view-rules'])
  await ui.unmount()
})

// A user pack with approval rules on staging and production, one of them loosened (a prod rule that only logs).
const RULES_PACK = JSON.stringify({
  schema: 1,
  id: 'acme-shop',
  version: '1',
  match: { remote: ['github.com/acme/*'] },
  environments: [
    { id: 'staging', label: 'staging', tone: 'shared', approvals: [{ id: 'migrate', tool: 'Bash', commandRegex: '^npm run db:migrate\\b', label: 'staging migration', scope: 'once' }] },
    { id: 'prod', label: 'production', tone: 'prod', approvals: [{ id: 'check', tool: 'Bash', commandRegex: '^npm run db:check\\b', label: 'prod check', mode: 'log', scope: 'once' }] },
  ],
})

test('Debug › Pack lists each approval rule with its environment and what the gate does; a loosened prod rule is amber', async ($, on) => {
  engine(on, { '/repo/package.json': VITE_PKG, [PACKS + '/shop.pack.jsonc']: RULES_PACK })
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await $.command.run({ ...TYPED, command: 'ccinformer', args: 'pack' })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /APPROVALS/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'staging · asks each time · user pack' })).toBeDefined()
  const loosened = await ui.find({ type: 'Text', text: 'production · logs, no prompt, loosened · user pack' })
  expect(loosened?.props.color).toBe('warning')
  expect(await ui.find({ type: 'Text', text: '!' })).toBeDefined()
  // The gates are on with nothing stored, so nothing says they're off.
  expect(await ui.find({ type: 'Text', text: /Approval gates are off/ })).toBeUndefined()
  await ui.unmount()
})

test('with the Approval gates switch off, Debug › Pack says the rules neither ask nor log', async ($, on) => {
  engine(on, { '/repo/package.json': VITE_PKG, [PACKS + '/shop.pack.jsonc']: RULES_PACK })
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await $.command.run({ ...TYPED, command: 'ccinformer', args: 'settings' })
  const settings = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await settings.press({ key: 'perm-safety.approvalGates' })
  await settings.unmount()
  await $.command.run({ ...TYPED, command: 'ccinformer', args: 'pack' })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: 'Approval gates are off in Debug › Settings (Safety): these rules neither ask nor log.' })).toBeDefined()
  await ui.unmount()
})

test('a rule switched off with its environment is drawn off, with the layer that switched it off', async ($, on) => {
  const pack = { ...JSON.parse(RULES_PACK), disable: ['prod'] }
  engine(on, { '/repo/package.json': VITE_PKG, [PACKS + '/shop.pack.jsonc']: JSON.stringify(pack) })
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await $.command.run({ ...TYPED, command: 'ccinformer', args: 'pack' })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: 'prod · off in user pack' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'staging · asks each time · user pack' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '!' })).toBeUndefined()
  await ui.unmount()
})
