import { expect, mock } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'
import { test } from './kit'

const PANE = {
  plugin: 'ccinformer',
  component: 'Pane',
  requestId: 'ccinformer',
  props: { title: 'CCInformer', isFocused: true, bodyColumns: 100, placement: 'dock', scroll: { offset: 0, bodyRows: 120 }, view: {} },
} as const
const TYPED = { origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 160 } } as const

const posix = (path: string) => path.replace(/\\/g, '/').replace(/^[a-z]:/i, '')
const utf8 = (text: string) => new TextEncoder().encode(text)
const base64Of = (bytes: Uint8Array) => {
  let binary = ''
  for (const b of bytes) binary += String.fromCharCode(b)
  return btoa(binary)
}
// The output files the engine serves, by POSIX path: the shells' own (`.output`) and the files their commands write
// to (`.log`). Any other file reads as before: nothing there.
const isServed = (path: string) => /\.(output|log)$/.test(path)
const TASKS = '/tmp/t/tasks/'

// A plain repo. A Bash or PowerShell call asked into the background answers with a background task id (`bg-1`,
// `bg-2`, ...) and, as the model reads it, a text naming its output file under TASKS (none when the command holds
// `# no file`); a Monitor with a task id (`mon-1`, ...) and no file named. `ends: true` on a call marks its command as
// one its caller's final response terminates. A tool named in `refused` is denied.
const engine = (on: Parameters<TestBody>[1]) => {
  const refused: string[] = []
  let background = 0
  let monitors = 0
  const clock = mock.clock(on, { now: 1_000_000 })
  const files: Record<string, { text: string; mtimeMs: number }> = {}
  const seen = { stats: [] as string[], reads: [] as { path: string; as: string; offset?: number; length?: number }[], stored: [] as string[], toasts: [] as string[] }
  const put = (path: string, text: string, mtimeMs = clock.now()) => void (files[path] = { text, mtimeMs })
  // An install from before 0.24.0 (it ran at the defaults), so every switch keeps its old default. Kept here rather
  // than by mock.store, so what the mod stores can be looked at.
  const store = new Map<string, unknown>([['permissions', { base: 'defaults', set: {} }]])
  on('store.get', (_, e) => ({ value: store.get(e.key) }) as never)
  on('store.set', (_, e) => {
    store.set(e.key, e.value)
    seen.stored.push(JSON.stringify(e.value) ?? '')
    return { value: undefined } as never
  })
  on('store.delete', (_, e) => {
    store.delete(e.key)
    return { value: undefined } as never
  })
  on('store.keys', () => ({ value: [...store.keys()] }) as never)
  mock.env(on, { HOME: '/home/test' })
  on('session.id', () => ({ value: 'self-session-id' }))
  on('session.cwd', () => ({ value: '/repo' }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { tokens: 20, window: 100, percent: 20 }, rateLimits: [], cost: { usd: 0 } } }))
  on('agent.list', () => ({ value: [] }))
  on('fs.exists', () => ({ value: false }))
  // A served file that isn't there rejects, as the host does.
  on('fs.read', (_, e) => {
    const path = posix(e.path)
    if (!isServed(path)) return { value: null } as never
    seen.reads.push({ path, as: e.as, offset: e.offset, length: e.length })
    const file = files[path]
    if (!file) throw new Error('no such file: ' + path)
    const all = utf8(file.text)
    const from = e.offset ?? 0
    return { value: { base64: base64Of(all.slice(from, e.length === undefined ? undefined : from + e.length)) } } as never
  })
  on('fs.stat', (_, e) => {
    const path = posix(e.path)
    if (!isServed(path)) return { value: null } as never
    seen.stats.push(path)
    const file = files[path]
    if (!file) throw new Error('no such file: ' + path)
    return { value: { kind: 'file', size: utf8(file.text).length, mtimeMs: file.mtimeMs, isLink: false } } as never
  })
  on('fs.list', () => ({ value: [] }) as never)
  on('process.run', () => ({ value: { exitCode: 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('tool.call', (_, e) => {
    if (refused.includes(String(e.tool))) return { deny: 'refused in this test' } as never
    const call = e as { run_in_background?: boolean; ends?: boolean; command?: string }
    if (e.tool === 'Monitor') return { result: { taskId: 'mon-' + ++monitors, timeoutMs: 300000 }, text: 'Monitor started.' } as never
    if (e.tool !== 'Bash' && e.tool !== 'PowerShell') return { result: {}, text: 'ok' }
    if (!call.run_in_background) return { result: { stdout: '', stderr: '', interrupted: false }, text: 'ok' } as never
    const id = 'bg-' + ++background
    const said = call.command?.includes('# no file')
      ? 'ok'
      : `Command running in background with ID: ${id}. Output is being written to: ${TASKS}${id}.output. You will be notified when it completes.`
    const result = { stdout: '', stderr: '', interrupted: false, backgroundTaskId: id, ...(call.ends ? { backgroundEndsWithFinalResponse: true } : {}) }
    return { result, text: said } as never
  })
  on('prompt.submit', (_, e) => ({ text: e.text }) as never)
  on('turn.complete', () => ({ text: '' }) as never)
  on('ui.status', () => ({ value: undefined }))
  on('ui.toast', (_, e) => {
    seen.toasts.push((e as { text: string }).text)
    return { value: undefined }
  })
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.close', () => ({ value: undefined }))
  on('ui.render', { component: 'AbovePrompt' }, ($, e) => {
    const { Box } = $.ui.resolve(e)
    return <Box key="nothing" />
  })
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  return { clock, refused, files, seen, put }
}

const notification = (id: string, status = 'completed') =>
  `<task-notification>\n<task-id>${id}</task-id>\n<tool-use-id>toolu_x</tool-use-id>\n<status>${status}</status>\n<summary>done</summary>\n</task-notification>`
const eventLine = (id: string) => `<task-notification>\n<task-id>${id}</task-id>\n<event>a line it printed</event>\n</task-notification>`
const notify = { origin: { kind: 'task-notification' }, wait: false } as const
const agentEnd = (agentId: string) => ({ answer: '', durationMs: 1, isAborted: false, turnId: 't-' + agentId, reason: 'answer', agentId }) as never

const start = async ($: Parameters<TestBody>[0], on: Parameters<TestBody>[1]) => {
  const env = engine(on)
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await env.clock.settle()
  await $.command.run({ ...TYPED, command: 'ccinformer', args: 'shells' })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  return { ...env, ui }
}

test('/ccinformer shells opens Now › Shells, empty at first; `e` and `h` switch between Env and Shells', async ($, on) => {
  const { ui } = await start($, on)
  expect(await ui.find({ type: 'Text', text: '  No background shell is open in this session.' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '▍ENDED' })).toBeUndefined()
  expect((await ui.find({ type: 'Button', key: 'view-shells' }))?.props.hotkey).toBe('h')

  await ui.press({ key: 'view-env' })
  expect(await ui.find({ type: 'Text', text: '▍STARTED HERE' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '▍OPEN' })).toBeUndefined()
  await ui.press({ key: 'view-shells' })
  expect(await ui.find({ type: 'Text', text: '▍OPEN' })).toBeDefined()
  await ui.unmount()
})

test('a background Bash or PowerShell call and a Monitor are listed with their command; a foreground or denied call is not', async ($, on) => {
  const { ui, refused } = await start($, on)
  await $.tool.call({ tool: 'Bash', command: 'npm run build' })
  expect(await ui.find({ type: 'Text', text: 'npm run build' })).toBeUndefined()

  await $.tool.call({ tool: 'Bash', command: 'npm run dev\necho second line', run_in_background: true })
  await $.tool.call({ tool: 'PowerShell', command: 'Start-Sleep 600', run_in_background: true } as never)
  await $.tool.call({ tool: 'Monitor', description: 'the build log', timeout_ms: 300000, command: 'tail -f build.log' } as never)
  await $.tool.call({ tool: 'Bash', command: 'npm run watch', run_in_background: true, agentId: 'helper-1' } as never)
  expect(await ui.find({ type: 'Text', text: 'npm run dev' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'Start-Sleep 600' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'tail -f build.log' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'npm run watch' })).toBeDefined()
  expect(await ui.findAll({ type: 'Text', text: /^Bash · / })).toHaveLength(2)
  expect(await ui.find({ type: 'Text', text: /^PowerShell · / })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^Monitor · / })).toBeDefined()
  expect(await ui.find({ text: /second line/ })).toBeUndefined()

  // A Monitor on a WebSocket shows its description: the URL, which can carry a token, is never drawn.
  await $.tool.call({ tool: 'Monitor', description: 'the price feed', timeout_ms: 300000, ws: { url: 'wss://feed.example.test/?token=fake' } } as never)
  expect(await ui.find({ type: 'Text', text: 'the price feed' })).toBeDefined()
  expect(await ui.find({ text: /fake/ })).toBeUndefined()

  refused.push('Bash')
  await $.tool.call({ tool: 'Bash', command: 'npm run refused', run_in_background: true })
  expect(await ui.find({ type: 'Text', text: 'npm run refused' })).toBeUndefined()
  await ui.unmount()
})

test('a shell stays open, counting, until its own notification ends it; an event line or another task ends nothing', async ($, on) => {
  const { ui: first, clock } = await start($, on)
  await $.tool.call({ tool: 'Bash', command: 'npm run dev', run_in_background: true })
  await $.tool.call({ tool: 'Monitor', description: 'the build log', timeout_ms: 300000, command: 'tail -f build.log' } as never)

  // The two minutes pass with the pane off screen: drawn at every tick, they took more real time than the rest of the
  // file. Drawn again, it shows how long the shell has run.
  await first.unmount()
  await clock.advance(125_000)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: 'Bash · 2m05s' })).toBeDefined()

  await $.prompt.submit({ text: eventLine('mon-1'), ...notify })
  await $.prompt.submit({ text: notification('bg-9'), ...notify })
  expect(await ui.find({ type: 'Text', text: /^Monitor · / })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^Bash · / })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '▍ENDED' })).toBeUndefined()

  await $.prompt.submit({ text: notification('bg-1'), ...notify })
  expect(await ui.find({ type: 'Text', text: /^Bash · / })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: '▍ENDED' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'completed · ran 2m05s · just now' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'npm run dev' })).toBeDefined()

  await $.prompt.submit({ text: notification('mon-1', 'failed'), ...notify })
  expect(await ui.find({ type: 'Text', text: /^failed · ran / })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '  No background shell is open in this session.' })).toBeDefined()
  await ui.unmount()
})

test('a TaskStop that went through ends its row as killed, and that stands; a denied one leaves the row open', async ($, on) => {
  const { ui, refused } = await start($, on)
  await $.tool.call({ tool: 'Bash', command: 'npm run dev', run_in_background: true })
  await $.tool.call({ tool: 'Bash', command: 'npm run watch', run_in_background: true })

  refused.push('TaskStop')
  await $.tool.call({ tool: 'TaskStop', task_id: 'bg-1' })
  expect(await ui.findAll({ type: 'Text', text: /^Bash · / })).toHaveLength(2)
  expect(await ui.find({ type: 'Text', text: /^killed/ })).toBeUndefined()

  refused.length = 0
  await $.tool.call({ tool: 'TaskStop', task_id: 'bg-1' })
  expect(await ui.findAll({ type: 'Text', text: /^Bash · / })).toHaveLength(1)
  expect(await ui.find({ type: 'Text', text: /^killed · ran / })).toBeDefined()

  await $.prompt.submit({ text: notification('bg-1', 'completed'), ...notify })
  expect(await ui.find({ type: 'Text', text: /^killed · ran / })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^completed/ })).toBeUndefined()
  await ui.unmount()
})

test("a command that ends with its agent's final response ends when that agent's turn does; other shells stay", async ($, on) => {
  const { ui } = await start($, on)
  await $.tool.call({ tool: 'Bash', command: 'npm run serve', run_in_background: true, ends: true, agentId: 'helper-1' } as never)
  await $.tool.call({ tool: 'Bash', command: 'npm run watch', run_in_background: true, ends: true, agentId: 'helper-2' } as never)
  await $.tool.call({ tool: 'Bash', command: 'npm run dev', run_in_background: true, agentId: 'helper-1' } as never)
  expect(await ui.findAll({ type: 'Text', text: /^Bash · / })).toHaveLength(3)

  await $.turn.complete(agentEnd('helper-1'))
  expect(await ui.findAll({ type: 'Text', text: /^Bash · / })).toHaveLength(2)
  expect(await ui.findAll({ type: 'Text', text: /^ended · ran / })).toHaveLength(1)
  await ui.unmount()
})

// Numbered lines, each ended: `line 1\nline 2\n...`.
const lines = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `line ${from + i}\n`).join('')
const shows = async (ui: { find: (q: { type: string; text: RegExp }) => Promise<unknown> }, text: string) => (await ui.find({ type: 'Text', text: new RegExp('^' + text + '$') })) !== undefined

test('a pressed shell shows when its output last changed and its last 20 lines, then what is added, read from where the last read ended', async ($, on) => {
  const { ui, clock, files, seen, put } = await start($, on)
  await $.tool.call({ tool: 'Bash', command: 'npm run dev', run_in_background: true })
  put(TASKS + 'bg-1.output', lines(1, 30))
  await ui.press({ key: 'shell-press-bg-1' })
  expect(await shows(ui, 'line 30')).toBe(true)
  expect(await shows(ui, 'line 11')).toBe(true)
  expect(await shows(ui, 'line 10')).toBe(false)
  expect(await shows(ui, 'output just now')).toBe(true)

  const firstEnd = utf8(files[TASKS + 'bg-1.output']!.text).length
  put(TASKS + 'bg-1.output', lines(1, 31))
  await clock.advance(1000)
  expect(await shows(ui, 'line 31')).toBe(true)
  expect(await shows(ui, 'line 11')).toBe(false)
  expect(seen.reads.at(-1)).toEqual({ path: TASKS + 'bg-1.output', as: 'bytes', offset: firstEnd, length: utf8('line 31\n').length })

  // A jump of more than 64 KiB reads only its last 64 KiB.
  put(TASKS + 'bg-1.output', lines(1, 31) + 'x'.repeat(100 * 1024) + '\n' + lines(32, 33))
  await clock.advance(1000)
  expect(seen.reads.at(-1)?.length).toBe(65536)
  expect(await shows(ui, 'line 33')).toBe(true)
  expect(seen.reads.every(r => r.as === 'bytes' && (r.length ?? Infinity) <= 65536)).toBe(true)

  // Nothing of the output is stored or toasted.
  expect(seen.stored.some(v => v.includes('line 3'))).toBe(false)
  expect(seen.toasts.some(t => t.includes('line 3'))).toBe(false)
  await ui.unmount()
})

test("a Monitor's output sits beside the other shells'; pressing it shows only its own", async ($, on) => {
  const { ui, seen, put } = await start($, on)
  await $.tool.call({ tool: 'Bash', command: 'npm run dev', run_in_background: true })
  put(TASKS + 'bg-1.output', lines(1, 30))
  await ui.press({ key: 'shell-press-bg-1' })
  expect(await shows(ui, 'line 30')).toBe(true)

  await $.tool.call({ tool: 'Monitor', description: 'the build log', timeout_ms: 300000, command: 'tail -f build.log' } as never)
  put(TASKS + 'mon-1.output', 'built in 3s\n')
  await ui.press({ key: 'shell-press-mon-1' })
  expect(seen.stats).toContain(TASKS + 'mon-1.output')
  expect(await shows(ui, 'built in 3s')).toBe(true)
  expect(await shows(ui, 'line 30')).toBe(false)
  await ui.unmount()
})

test('a command that writes its output to a file is followed there while that file is from this run; else its own file shows', async ($, on) => {
  const { ui, clock, files, put } = await start($, on)
  await $.tool.call({ tool: 'Bash', command: 'npm test > out.log 2>&1', run_in_background: true })
  put(TASKS + 'bg-1.output', '')
  put('/repo/out.log', 'passed 1\npassed 2\n')
  await ui.press({ key: 'shell-press-bg-1' })
  expect(await shows(ui, 'passed 2')).toBe(true)
  expect(await shows(ui, 'output just now · out.log')).toBe(true)

  // Removed after it was read: its lines stay, with a note.
  delete files['/repo/out.log']
  await clock.advance(1000)
  expect(await shows(ui, 'passed 2')).toBe(true)
  expect(await shows(ui, 'Its output file is gone.')).toBe(true)

  // A file left from an earlier run isn't followed, and a missing one leaves the shell's own file.
  await $.tool.call({ tool: 'Bash', command: 'npm test > old.log 2>&1', run_in_background: true })
  put(TASKS + 'bg-2.output', 'fresh\n')
  put('/repo/old.log', 'stale\n', 1)
  await ui.press({ key: 'shell-press-bg-2' })
  expect(await shows(ui, 'fresh')).toBe(true)
  expect(await shows(ui, 'stale')).toBe(false)
  await $.tool.call({ tool: 'Bash', command: 'npm test > none.log', run_in_background: true })
  put(TASKS + 'bg-3.output', 'its own line\n')
  await ui.press({ key: 'shell-press-bg-3' })
  expect(await shows(ui, 'its own line')).toBe(true)
  await ui.unmount()
})

test('a shell with no file named, an empty file, and a file removed after a read each say so', async ($, on) => {
  const { ui, clock, files, put } = await start($, on)
  await $.tool.call({ tool: 'Bash', command: 'npm run dev # no file', run_in_background: true })
  await ui.press({ key: 'shell-press-bg-1' })
  expect(await shows(ui, 'No output file is known for this shell.')).toBe(true)

  await $.tool.call({ tool: 'Bash', command: 'npm run watch', run_in_background: true })
  put(TASKS + 'bg-2.output', '')
  await ui.press({ key: 'shell-press-bg-2' })
  expect(await shows(ui, 'No output yet.')).toBe(true)
  expect(await shows(ui, 'No output file is known for this shell.')).toBe(false)

  put(TASKS + 'bg-2.output', 'watching\n')
  await clock.advance(1000)
  expect(await shows(ui, 'watching')).toBe(true)
  delete files[TASKS + 'bg-2.output']
  await clock.advance(1000)
  expect(await shows(ui, 'watching')).toBe(true)
  expect(await shows(ui, 'Its output file is gone.')).toBe(true)
  await ui.unmount()
})

test('nothing is read while Env shows, while nothing is selected, or once the pane is closed', async ($, on) => {
  const { ui, clock, seen, put } = await start($, on)
  await $.tool.call({ tool: 'Bash', command: 'npm test > out.log 2>&1', run_in_background: true })
  put(TASKS + 'bg-1.output', 'own\n')
  put('/repo/out.log', 'passed\n')
  await ui.press({ key: 'shell-press-bg-1' })
  expect(await shows(ui, 'passed')).toBe(true)
  const quiet = async () => {
    seen.stats.length = 0
    seen.reads.length = 0
    for (let i = 0; i < 10; i++) await clock.advance(1000)
    expect([...seen.stats, ...seen.reads.map(r => r.path)]).toEqual([])
  }

  await ui.press({ key: 'view-env' })
  await quiet()
  await ui.press({ key: 'view-shells' })
  await ui.press({ key: 'shell-press-bg-1' })
  expect(await shows(ui, 'passed')).toBe(false)
  await quiet()
  await ui.press({ key: 'shell-press-bg-1' })
  await $.command.run({ ...TYPED, command: 'ccinformer', args: '' })
  await quiet()
  await ui.unmount()
})
