import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type {
  AgentRow, Area, BudgetState, CheckRun, PermissionChoices, CiActiveState, CiSnapshot, PlansState, SkillsSettings, UsageReading, CodeView, Compaction, DebugView, DiffPreview, EnvTask, FileChange, Finding, GateRules, GitSnapshot, MemoryReading,
  NowView, PackReport, ProcessList, RunSummary, SessionBeat, ShellRow, StepRow, TelemetryState, ToolOutcome, ToolRow, WorkView, WorkflowRun,
} from '../types'
import { areaDef, areaFor, areaNames, shownView, viewsFor } from './areas'
import { createBudgets } from './budgets/run'
import { createChecks } from './checks/run'
import { programCandidates, skipReason } from './checks/tools'
import { createPlans } from './plans/run'
import { telemetryStatus } from './env/telemetry'
import { createShellTail } from './env/tail-run'
import type { ShellTail } from './env/tail-run'
import { createTelemetry } from './env/telemetry-run'
import { CI_IDLE, CI_TEXTS, isGuardedTurn, isReadOnlyTool } from './ci/investigate'
import { createCiActive } from './ci/run'
import type { CiActive } from './ci/run'
import type { Exec } from './collect'
import { createLanes, createSolo } from './core/lanes'
import { EXPLAIN_TEXTS, NEW_INSTALL, allSet, choicesFrom, explainPrompt, isAllowed, startingChoices, toggled } from './core/permissions'
import type { May, PermissionId } from './core/permissions'
import { DEFAULT_SKILLS, SKILLS_FILE, cycled, readSkills, skillsFrom, skillsRest, skillsText, withoutAgents } from './core/skills'
import type { AgentField } from './core/skills'
import { commandDir, endedTaskIds, envTaskFor, taskEnds } from './env/classify'
import { memoryQuery, parseMemory, parseProcesses, processQuery } from './env/procs'
import type { Platform } from './env/procs'
import { classifyCommand, scriptsAt } from './env/read'
import { endedShells, ownedEnds, shellFrom, withShell } from './env/shells'
import { appendEvent } from './gates/ledger'
import { answerOf, askFor, couldApply, denyText, eventScript, gateCall, gateRulesOf, isApproved, isShell, ledgerDir, pickGate, sessionKey } from './gates/match'
import type { Answer } from './gates/match'
import { manifestVersion, paneTitle } from './format'
import { readUsage } from './usage'
import { createGit } from './git/run'
import { parseWorkflowMeta } from './parse'
import { PACK_TEMPLATE, PACK_TOOL, PACK_TOOL_SCHEMA, PACK_TOOL_TEXT, checkDraft } from './packs/check'
import type { PackToolReport } from './packs/check'
import { askTrust, forgetTrust, loadPack, packSignature, readPackInput, userPackDir } from './packs/load'
import type { ResolvedPack } from './packs/types'
import { readText } from './read-records'
import { readBeats, readBranch } from './read-sessions'
import { projectDirName, upgradeRun, withEffort } from './records'
import { TOUCHING_TOOLS, capped, contextTokens, endedState, isPush, summarize, taskOf, toolLabel } from './rows'
import { MAX_AGENTS, MAX_RUNS, createRuns } from './runs/run'
import type { Kit } from './ui'
import { EnvBand, bandTasks, collapsedToast } from './view-band'
import { PaneView, scrolledTop } from './view-pane'
import { PLAN_SELECTED } from './view-plans'

const PANE = 'ccinformer'
const TITLE = 'CCInformer'
// The command, and a short alias that runs the same handler.
const COMMAND = 'ccinformer'
const ALIAS = 'side'
const ARGUMENT_HINT = '[' + [...areaNames(), 'ci'].join('|') + ']'
// The pane asks for a quarter of the terminal, never less than this; a width the person drags to wins.
const SHARE = 0.25
const MIN_COLUMNS = 40
const STORE_AREA = 'area'
// Where versions before the areas kept the tab; read when there's no area yet.
const STORE_OLD_TAB = 'tab'
const STORE_OPEN = 'isOpen'
const STORE_COLUMNS = 'columns'
const STORE_SESSION = 'session:'
// The Debug › Settings choices, one value for every session.
const STORE_PERMISSIONS = 'permissions'
// On a new install, true until Debug › Settings has been shown: a bare /ccinformer opens there.
const STORE_SETTINGS_FIRST = 'settingsFirst'

// Everything below counts in ticks of a second.
const TICK_MS = 1000
const GIT_EVERY_TICKS = 5
const AGENTS_EVERY_TICKS = 2
// CI is polled fast while checks run and for a while after a push (even with the pane closed, for the ping),
// slowly while the Git tab shows, and not at all otherwise.
const CI_LIVE_EVERY_TICKS = 8
const CI_IDLE_EVERY_TICKS = 60
const CI_HOT_MS = 3 * 60_000
const RECORDS_EVERY_TICKS = 10
const HISTORY_EVERY_TICKS = 60
const BEAT_EVERY_TICKS = 15
const SESSIONS_EVERY_TICKS = 5
// A session counts as active while a turn runs and this long after one, or after the person used the pane.
// Mods can't tell whether the terminal is in front, so this stands in for it: git is polled only while active.
const ACTIVE_MS = 3 * 60_000
const TOUCH_SETTLE_MS = 400
const RECORD_SETTLE_MS = 3000
const FETCH_TIMEOUT_MS = 60_000
const BEAT_FORGOTTEN_MS = 24 * 60 * 60_000
const STATS_EVERY_TICKS = 120
// The plan files while Work › Plans shows, so a checkpoint marked done shows without a refresh. GitHub is asked again
// about the open PRs they name every minute while it shows, and every 10 minutes otherwise in an active session (pane
// open or closed), so a PR merged under an open checkpoint raises Work's badge and a toast.
const PLANS_EVERY_TICKS = 5
const PLANS_RECHECK_SHOWN_TICKS = 60
const PLANS_RECHECK_TICKS = 600
// The pack's processes on this machine while Now › Env shows; free memory while a heavy task of this session runs.
const PROCESSES_EVERY_TICKS = 30
const MEMORY_EVERY_TICKS = 30
// The Settings choices are read again this often, so a change made in another session lands here too.
const PERMISSIONS_EVERY_TICKS = 5
// The tools that write a file the inline checks read.
const WRITING_TOOLS = ['Edit', 'Write']

// What the pane draws from. Kept in $.state, so a write redraws the pane and a hot reload keeps it.
const areaAtom = atom({ plugin: 'ccinformer', key: 'area' } as const, 'code' as Area)
const debugViewAtom = atom({ plugin: 'ccinformer', key: 'debugView' } as const, 'tools' as DebugView)
const workViewAtom = atom({ plugin: 'ccinformer', key: 'workView' } as const, 'runs' as WorkView)
const codeViewAtom = atom({ plugin: 'ccinformer', key: 'codeView' } as const, 'git' as CodeView)
const findingsAtom = atom({ plugin: 'ccinformer', key: 'findings' } as const, [] as Finding[])
const dismissedAtom = atom({ plugin: 'ccinformer', key: 'dismissed' } as const, [] as string[])
const checkRunsAtom = atom({ plugin: 'ccinformer', key: 'checkRuns' } as const, [] as CheckRun[])
const budgetsAtom = atom({ plugin: 'ccinformer', key: 'budgets' } as const, null as BudgetState | null)
const plansAtom = atom({ plugin: 'ccinformer', key: 'plans' } as const, null as PlansState | null)
const usageAtom = atom({ plugin: 'ccinformer', key: 'usage' } as const, null as UsageReading | null)
// Active CI mode: the repo's mode, the investigation and the main turn kept read-only while it brings the report.
const ciActiveAtom = atom({ plugin: 'ccinformer', key: 'ciActive' } as const, CI_IDLE)
// How far the pane has scrolled its own content: it does its own scrolling so the footer never moves.
const paneTopAtom = atom({ plugin: 'ccinformer', key: 'paneTop' } as const, 0)
const NOTHING_SELECTED: Record<Area, string> = { now: '', code: '', work: '', timeline: '', debug: '' }
const selectedAtom = atom({ plugin: 'ccinformer', key: 'selected' } as const, NOTHING_SELECTED)
const phaseAtom = atom({ plugin: 'ccinformer', key: 'phase' } as const, '')
const statsNameAtom = atom({ plugin: 'ccinformer', key: 'statsName' } as const, '')
const statsAtom = atom({ plugin: 'ccinformer', key: 'stats' } as const, [] as RunSummary[])
const showAllFilesAtom = atom({ plugin: 'ccinformer', key: 'showAllFiles' } as const, false)
const diffAtom = atom({ plugin: 'ccinformer', key: 'diff' } as const, null as DiffPreview | null)
const isOpenAtom = atom({ plugin: 'ccinformer', key: 'isOpen' } as const, false)
// The Debug › Settings choices (the store holds them for every session; see applyChoices).
const permissionsAtom = atom({ plugin: 'ccinformer', key: 'permissions' } as const, NEW_INSTALL as PermissionChoices)
// The version the pane shows in its top right, read from plugin.json at session start.
const versionAtom = atom({ plugin: 'ccinformer', key: 'version' } as const, '')
// The planning skills' settings, from their file: read at session start and with Debug.
const skillsAtom = atom({ plugin: 'ccinformer', key: 'skills' } as const, DEFAULT_SKILLS as SkillsSettings)
const isActiveAtom = atom({ plugin: 'ccinformer', key: 'isActive' } as const, true)
// The clock elapsed times and spinners draw from, ticked once a second while the pane is open.
const nowAtom = atom({ plugin: 'ccinformer', key: 'now' } as const, 0)
const gitAtom = atom({ plugin: 'ccinformer', key: 'git' } as const, null as GitSnapshot | null)
const ciAtom = atom({ plugin: 'ccinformer', key: 'ci' } as const, null as CiSnapshot | null)
const agentsAtom = atom({ plugin: 'ccinformer', key: 'agents' } as const, [] as AgentRow[])
const runsAtom = atom({ plugin: 'ccinformer', key: 'runs' } as const, [] as WorkflowRun[])
const toolsAtom = atom({ plugin: 'ccinformer', key: 'tools' } as const, [] as ToolRow[])
const stepsAtom = atom({ plugin: 'ccinformer', key: 'steps' } as const, [] as StepRow[])
const compactionsAtom = atom({ plugin: 'ccinformer', key: 'compactions' } as const, [] as Compaction[])
const sessionsAtom = atom({ plugin: 'ccinformer', key: 'sessions' } as const, [] as SessionBeat[])
const packAtom = atom({ plugin: 'ccinformer', key: 'pack' } as const, null as PackReport | null)
const packFailedAtom = atom({ plugin: 'ccinformer', key: 'packFailed' } as const, '')
const gateRulesAtom = atom({ plugin: 'ccinformer', key: 'gateRules' } as const, null as GateRules | null)
const sessionApprovalsAtom = atom({ plugin: 'ccinformer', key: 'sessionApprovals' } as const, [] as string[])
const envTasksAtom = atom({ plugin: 'ccinformer', key: 'envTasks' } as const, [] as EnvTask[])
// The background shells this session started, for Now › Shells. Each holds its command's first line and the paths of
// its output file and of the file its command redirects to, which stay here: nothing writes a row to the store, a file,
// a toast, the status line or a note for Claude.
const shellsAtom = atom({ plugin: 'ccinformer', key: 'shells' } as const, [] as ShellRow[])
// Bumped when the selected shell's shown output changed, so the pane draws it again; the output stays in env/tail-run.ts.
const shellTailAtAtom = atom({ plugin: 'ccinformer', key: 'shellTailAt' } as const, 0)
const nowViewAtom = atom({ plugin: 'ccinformer', key: 'nowView' } as const, 'env' as NowView)
const processesAtom = atom({ plugin: 'ccinformer', key: 'processes' } as const, null as ProcessList | null)
const memoryAtom = atom({ plugin: 'ccinformer', key: 'memory' } as const, null as MemoryReading | null)
const telemetryAtom = atom({ plugin: 'ccinformer', key: 'telemetry' } as const, null as TelemetryState | null)

const MAX_TOOLS = 150
const MAX_STEPS = 200
const MAX_COMPACTIONS = 30

// What the hooks learn about this session as it goes. Module variables: a hot reload starts them over.
let selfId = ''
// The ids this process had before a /clear or /resume, newest first: a run started under one has its record there.
let pastIds: string[] = []
let cwd = ''
let lastActive = 0
let isTurnRunning = false
let lastTask = ''
let lastModel = ''
let contextWindow = 0
// The processes this session started that the pack places, kept here as well as in state: hooks that run at
// once each write the whole list from here, so none overwrites another's change.
let envTasks: EnvTask[] = []
// Whether the person has collapsed the band above the prompt, as its last render said (false on a host without it).
let isBandCollapsed = false
// What the status line says, so it is written only when that changes.
let shownStatus: string | undefined
// When Claude last wrote a file: a build older than that no longer measures the tree.
let lastWriteAt = 0
// The pane's own scroll position, kept here as well as in state: scroll events that arrive together each move it from
// here, so none undoes another. A reload starts this module over while state keeps its value, so session.start reads
// it back; otherwise a write equal to this 0 would be skipped and the pane would stay where state left it.
let paneTop = 0
// The surface the pane was last drawn for. A scroll event names none, so the scroll hook reads it here: only the
// terminal's pane scrolls its own content; any other surface scrolls the pane itself.
let paneSurface = 'terminal'

// The Code views the repo's pack draws (Rules and Budgets need its data), as the pane decides them.
async function codeViews($: EngineInterface) {
  const [pack, findings, dismissed] = await Promise.all([read($, packAtom), read($, findingsAtom), read($, dismissedAtom)])
  return viewsFor(areaDef('code'), pack, findings.some(f => !dismissed.includes(f.id)))
}

async function setPaneTop($: EngineInterface, top: number): Promise<void> {
  if (top === paneTop) return
  paneTop = top
  await update($, paneTopAtom, () => top)
}

// Shows a view in the area that has it; a name no area has changes nothing.
async function writeView($: EngineInterface, view: string): Promise<void> {
  if (view === 'runs' || view === 'stats' || view === 'plans') await update($, workViewAtom, () => view)
  if (view === 'env' || view === 'sessions' || view === 'shells') await update($, nowViewAtom, () => view)
  if (view === 'git' || view === 'rules' || view === 'budgets') await update($, codeViewAtom, () => view)
  if (view === 'tools' || view === 'requests' || view === 'context' || view === 'pack' || view === 'settings') await update($, debugViewAtom, () => view)
}

// Ends the running shells that `endsOf` names in the latest list. No read comes first: a hook reads state as it stood
// when its event began, and the update's callback gets the list as it is now.
async function endShells($: EngineInterface, endsOf: (list: ShellRow[]) => { id: string; status: string }[]): Promise<void> {
  const at = await $.clock.now()
  await update($, shellsAtom, list => endedShells(list, endsOf(list), at))
}

// Writes the tracked processes; the status line names a production one too, as a backup for the band.
async function saveEnvTasks($: EngineInterface, tasks: EnvTask[]): Promise<void> {
  envTasks = tasks
  await update($, envTasksAtom, () => tasks)
  const prod = tasks.find(t => t.tone === 'prod')
  const status = prod && may('safety.prodStatus') ? `⚠ PROD · ${prod.label || prod.envLabel}` : undefined
  if (status !== shownStatus) $.ui.status(status)
  shownStatus = status
}

// The approval gates' rules and this session's approvals, kept here as well as in state: a hook reads state as it
// stood when its event began, so one that answers after another's approval reads that approval from here. State
// keeps both over a hot reload, which starts these over.
let gateMirror: GateRules | null = null
let approvedMirror = new Set<string>()
// Asks of the gate still open, so a question the host refuses at once while another is open reads as busy.
let openAsks = 0
const BUSY_MS = 1000
// The refused user packs this session has warned about, by file and reasons.
const warnedPacks = new Set<string>()

async function readGateRules($: EngineInterface): Promise<GateRules | null> {
  return (await read($, gateRulesAtom)) ?? gateMirror
}

async function saveGateRules($: EngineInterface, rules: GateRules): Promise<void> {
  gateMirror = rules
  await update($, gateRulesAtom, () => rules)
}

async function approveForSession($: EngineInterface, key: string): Promise<void> {
  approvedMirror.add(key)
  await update($, sessionApprovalsAtom, list => (list.includes(key) ? list : [...list, key]))
}

async function forgetSessionApprovals($: EngineInterface): Promise<void> {
  approvedMirror = new Set()
  await update($, sessionApprovalsAtom, () => [])
}

// What the approval gate says about one call: null lets it run, a text refuses it. It never calls next, so a throw
// here is the gate's own (gateFailure decides then), and nothing that fails once the call ran refuses it.
async function decideGate($: EngineInterface, tool: string, input: Record<string, unknown>): Promise<string | null> {
  const rules = await readGateRules($)
  // A routine call no rule could name costs this one state read.
  if (!rules?.rules.some(g => couldApply(g.rule, tool, input))) return null
  const command = isShell(tool) && typeof input.command === 'string' ? input.command : ''
  const dir = commandDir(command)
  const scripts = command ? await scriptsAt($, !dir ? cwd : /^([a-z]:|\/)/i.test(dir) ? dir : cwd + '/' + dir) : {}
  for (const key of await read($, sessionApprovalsAtom)) approvedMirror.add(key)
  const call = gateCall(tool, input, scripts, rules.root)
  const picked = pickGate(rules.rules, call, approvedMirror)
  if (!picked) return null
  const { gate } = picked
  let answer: Answer = picked.isSessionApproved ? 'session' : 'logged'
  if (!picked.isSessionApproved && (gate.rule.mode ?? 'ask') === 'ask') {
    const ask = askFor(gate, call)
    const isAnotherOpen = openAsks > 0
    openAsks += 1
    const askedAt = await $.clock.now()
    const reply = await $.ui.ask(ask.question, { options: ask.options, header: ask.header }).catch(() => null) // may: safety.approvalGates
    openAsks -= 1
    answer = answerOf(reply, ask.options)
    if (reply === null && isAnotherOpen && (await $.clock.now()) - askedAt < BUSY_MS) answer = 'busy'
    if (answer === 'approved-session') await approveForSession($, sessionKey(gate))
  }
  const head = await readBranch($).catch(() => '')
  const event = { t: await $.clock.now(), env: gate.env, rule: gate.rule.id, tool, script: eventScript(call, gate.rule), cwd, head: head || undefined, answer }
  // No event, no call: the log is part of the gate.
  const isLogged = await appendEvent($, rules.ledgerDir, await $.session.id(), event).then(
    () => true,
    () => false,
  )
  if (!isLogged) return denyText(gate, 'error')
  return isApproved(answer) ? null : denyText(gate, answer)
}

// A gate that failed refuses what a rule could name, logging it when it can, and lets the rest run; with no rules
// to read, it refuses only shell and MCP calls. It never throws. The log write isn't awaited: in a .catch only `$`
// calls are free, and a write waiting its turn could outlast the grace.
async function gateFailure($: EngineInterface, tool: string, input: Record<string, unknown>): Promise<string | null> {
  const isRisky = isShell(tool) || /^mcp__/i.test(tool)
  try {
    const stored = await read($, gateRulesAtom).then(
      r => r ?? gateMirror,
      () => undefined,
    )
    const rules = stored === undefined ? gateMirror : stored
    if (!rules) return stored === undefined && isRisky ? denyText(null, 'error') : null
    const gate = rules.rules.find(g => couldApply(g.rule, tool, input))
    if (!gate) return null
    const t = await $.clock.now().catch(() => 0)
    const sessionId = await $.session.id().catch(() => '')
    if (sessionId) void appendEvent($, rules.ledgerDir, sessionId, { t, env: gate.env, rule: gate.rule.id, tool, cwd, answer: 'error' }).catch(() => undefined)
    return denyText(gate, 'error')
  } catch {
    return isRisky ? denyText(null, 'error') : null
  }
}

// The Debug › Settings choices, kept here as well as in state so every gate decides at once with no `$` call. Only
// applyChoices changes them. Quiet until the stored choices are read.
let choices: PermissionChoices = NEW_INSTALL
const may: May = id => isAllowed(choices, id)

// A session decides the starting choices once when none are stored, and stores them: the first-open marker first on a
// new install, then the choices (startingChoices says why that order tells a new install from an older one). These
// writes are the Settings' own record, like the area and the open pane, so they take no permission. When the store
// can't be read or the choices can't be stored, the session starts quiet and decides again later (isStartPending).
let isStartPending = false
async function readStartingChoices($: EngineInterface): Promise<PermissionChoices> {
  let keys: string[]
  let stored: unknown
  try {
    keys = await $.store.keys()
    stored = await $.store.get(STORE_PERMISSIONS)
  } catch {
    isStartPending = true
    return NEW_INSTALL
  }
  isStartPending = false
  if (stored !== undefined) return choicesFrom(stored)
  const start = startingChoices(
    keys.includes(STORE_SETTINGS_FIRST),
    keys.some(k => k !== STORE_SETTINGS_FIRST && k !== STORE_PERMISSIONS),
  )
  if (start.isNew) await $.store.set(STORE_SETTINGS_FIRST, true).catch(() => undefined)
  // Another session may have decided, or its person chosen, since the read above: theirs stands.
  const now = await $.store.get(STORE_PERMISSIONS).catch(() => undefined)
  if (now !== undefined) return choicesFrom(now)
  isStartPending = !(await $.store.set(STORE_PERMISSIONS, start.choices).then(
    () => true,
    () => false,
  ))
  return start.choices
}

// Takes up new choices: the gates, the state the pane draws from and the status line follow. Switched off, this
// session's entry for the other sessions goes too (whichever session made the change).
async function applyChoices($: EngineInterface, next: PermissionChoices): Promise<void> {
  choices = next
  await update($, permissionsAtom, () => next)
  await saveEnvTasks($, envTasks)
  if (selfId && !may('bg.sessionBeat')) await $.store.delete(STORE_SESSION + selfId)
}

// Debug › Settings has been shown, so a new install's bare /ccinformer opens where the pane was left from now on. The
// marker goes only once the choices are stored: until then it is what tells a new install from an older one.
async function markSettingsShown($: EngineInterface): Promise<void> {
  if ((await $.store.get(STORE_SETTINGS_FIRST)) !== true) return
  if ((await $.store.get(STORE_PERMISSIONS)) === undefined) return
  await $.store.delete(STORE_SETTINGS_FIRST)
}

// Reads the stored choices and takes them up, after applying `change` (and storing the result) when one is given. One
// at a time, so two quick presses never undo each other and a read never undoes a press.
let choicesQueue: Promise<unknown> = Promise.resolve()
// The explain prompt was handed over and the session hasn't ended a turn since: another press would only repeat it.
let isExplainSent = false
function queueChoices($: EngineInterface, change?: (c: PermissionChoices) => PermissionChoices): Promise<unknown> {
  choicesQueue = choicesQueue
    .then(async () => {
      // With nothing stored, a start whose decision didn't get stored decides again; otherwise the session keeps its
      // choices, never falling back to the defaults.
      const raw = await $.store.get(STORE_PERMISSIONS)
      const stored = raw !== undefined ? choicesFrom(raw) : isStartPending ? await readStartingChoices($) : choices
      const next = change ? change(stored) : stored
      if (change) await $.store.set(STORE_PERMISSIONS, next)
      if (JSON.stringify(next) !== JSON.stringify(choices)) await applyChoices($, next)
    })
    .catch(() => undefined)
  return choicesQueue
}

// Active CI mode's state, kept here as well as in state: the guard decides from this at once, with no `$` call that
// could fail or wait, and the hooks that change it each write the whole state from here, so none undoes another.
let ciState: CiActiveState = CI_IDLE

async function saveCi($: EngineInterface, change: (s: CiActiveState) => CiActiveState): Promise<void> {
  ciState = change(ciState)
  await update($, ciActiveAtom, () => ciState)
}

// A main turn is read-only while it looks into a failed check: decided at every main turn's start (a turn with no
// text continues the one before), so a missed end never leaves a later turn read-only.
function guardTurn(text: string, turnId: string): CiActiveState {
  if (!text) return ciState
  const marker = ciState.run?.marker ?? ''
  if (!isGuardedTurn(text, marker)) return { ...ciState, guardedTurn: '' }
  return { ...ciState, guardedTurn: turnId, run: ciState.run && { ...ciState.run, state: 'sent', marker: '' } }
}

// The background work, built in session.start over that hook's $; the other hooks reach it here.
type Live = {
  refresh: (area: Area) => Promise<void>
  showArea: (target: { area: Area; view?: string }) => Promise<void>
  touched: () => void
  pushed: () => void
  wake: () => Promise<void>
  recordsSoon: () => void
  openDiff: (file: FileChange) => Promise<void>
  fetch: () => Promise<void>
  checkPack: () => Promise<void>
  checkDraft: (draft: { text?: string; file?: string }) => Promise<PackToolReport>
  pack: () => Promise<ResolvedPack | null>
  setTrust: (isAllowed: boolean) => Promise<string>
  checkFile: (path: string) => Promise<string>
  runChecks: () => Promise<void>
  turnNote: () => Promise<string>
  dismiss: (id: string) => Promise<void>
  measure: () => Promise<void>
  archive: (path: string) => Promise<void>
  ci: CiActive
  setPermissions: (change: (c: PermissionChoices) => PermissionChoices) => Promise<unknown>
  setPlanFiles: (isOn: boolean) => Promise<void>
  cycleAgent: (script: string, role: string, field: AgentField) => Promise<void>
  resetAgents: () => Promise<void>
  explain: () => Promise<void>
  installTelemetry: () => Promise<string>
  screenshot: () => Promise<void>
  offerTelemetry: () => Promise<void>
  shellTail: ShellTail
}
let live: Live | null = null
// The full name of the pack-checking tool as the engine registered it ('' until it has, or if it couldn't).
let packTool = ''

// The pack-checking tool's answer: the report as JSON, or why there is none, as text Claude can act on.
async function answerPackTool(input: Record<string, unknown>): Promise<{ result: string }> {
  if (!live) return { result: 'check_pack: CCInformer is still starting in this session; call it again in a moment.' }
  const draft = { text: typeof input.text === 'string' ? input.text : undefined, file: typeof input.file === 'string' ? input.file : undefined }
  return live
    .checkDraft(draft)
    .then(report => ({ result: JSON.stringify(report, null, 2) }))
    .catch((err: unknown) => ({ result: 'check_pack failed: ' + (err instanceof Error ? err.message : String(err)) }))
}

// A /clear or /resume keeps the process, this module and the open pane, but the session goes on under a new id whose
// state starts empty, and no session.start fires for it. So what isn't the conversation's own is read as the old
// session ends and written back once the new one is there. Left to start over: the tool calls, requests and
// compactions, the findings and what was dismissed, the selections, the open diff and the session approvals.
// Nothing tells a mod that the new session began (the host sends the classic SessionStart hook past a mod of the
// user tier), so the tick and /ccinformer ask whether the session id has moved while something is carried.
// Each atom is named at its own read and write: the validator lists a module's state from those.
async function readCarried($: EngineInterface) {
  return {
    area: await read($, areaAtom),
    nowView: await read($, nowViewAtom),
    codeView: await read($, codeViewAtom),
    workView: await read($, workViewAtom),
    debugView: await read($, debugViewAtom),
    isOpen: await read($, isOpenAtom),
    paneTop: await read($, paneTopAtom),
    showAllFiles: await read($, showAllFilesAtom),
    statsName: await read($, statsNameAtom),
    now: await read($, nowAtom),
    isActive: await read($, isActiveAtom),
    version: await read($, versionAtom),
    permissions: await read($, permissionsAtom),
    skills: await read($, skillsAtom),
    pack: await read($, packAtom),
    packFailed: await read($, packFailedAtom),
    gateRules: await read($, gateRulesAtom),
    ciActive: await read($, ciActiveAtom),
    git: await read($, gitAtom),
    ci: await read($, ciAtom),
    budgets: await read($, budgetsAtom),
    plans: await read($, plansAtom),
    stats: await read($, statsAtom),
    runs: await read($, runsAtom),
    agents: await read($, agentsAtom),
    sessions: await read($, sessionsAtom),
    envTasks: await read($, envTasksAtom),
    shells: await read($, shellsAtom),
    processes: await read($, processesAtom),
    memory: await read($, memoryAtom),
    telemetry: await read($, telemetryAtom),
  }
}
let carried: Awaited<ReturnType<typeof readCarried>> | null = null

// The new session takes up what was carried, and this session's entry for the others moves to the new id. Answers
// what it wrote, as a hook reads state as it stood when its event began; null when there was nothing to take up.
async function resumeState($: EngineInterface): Promise<typeof carried> {
  if (!carried) return null
  const id = await $.session.id()
  // Read again after the wait: the tick and a command may both be here.
  const kept = carried
  if (!kept || id === selfId) return null
  carried = null
  await update($, areaAtom, () => kept.area)
  await update($, nowViewAtom, () => kept.nowView)
  await update($, codeViewAtom, () => kept.codeView)
  await update($, workViewAtom, () => kept.workView)
  await update($, debugViewAtom, () => kept.debugView)
  await update($, isOpenAtom, () => kept.isOpen)
  await update($, paneTopAtom, () => kept.paneTop)
  await update($, showAllFilesAtom, () => kept.showAllFiles)
  await update($, statsNameAtom, () => kept.statsName)
  await update($, nowAtom, () => kept.now)
  await update($, isActiveAtom, () => kept.isActive)
  await update($, versionAtom, () => kept.version)
  await update($, permissionsAtom, () => kept.permissions)
  await update($, skillsAtom, () => kept.skills)
  await update($, packAtom, () => kept.pack)
  await update($, packFailedAtom, () => kept.packFailed)
  await update($, gateRulesAtom, () => kept.gateRules)
  await update($, ciActiveAtom, () => kept.ciActive)
  await update($, gitAtom, () => kept.git)
  await update($, ciAtom, () => kept.ci)
  await update($, budgetsAtom, () => kept.budgets)
  await update($, plansAtom, () => kept.plans)
  await update($, statsAtom, () => kept.stats)
  await update($, runsAtom, () => kept.runs)
  await update($, agentsAtom, () => kept.agents)
  await update($, sessionsAtom, () => kept.sessions)
  await update($, envTasksAtom, () => kept.envTasks)
  await update($, shellsAtom, () => kept.shells)
  await update($, processesAtom, () => kept.processes)
  await update($, memoryAtom, () => kept.memory)
  await update($, telemetryAtom, () => kept.telemetry)
  if (selfId) {
    pastIds = [selfId, ...pastIds]
    await $.store.delete(STORE_SESSION + selfId)
  }
  selfId = id
  lastTask = ''
  // The context window's fill is the new conversation's.
  const usage = await $.session.usage().catch(() => null)
  if (usage) await update($, usageAtom, () => readUsage(usage.context, usage.rateLimits))
  return kept
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    // Decided before anything else, /ccinformer included: a later session.start (as after /reload-plugins) isn't awaited,
    // and a /ccinformer typed then writes isOpen and columns, which would make a new store look like an older install's.
    const starting = await readStartingChoices($)
    paneTop = await read($, paneTopAtom)
    await $.command.register({
      name: COMMAND,
      description: 'Toggle the CCInformer pane: sessions, git and CI, workflows, debug',
      argumentHint: ARGUMENT_HINT,
      immediate: true,
    })
    await $.command.register({
      name: ALIAS,
      description: `Short for /${COMMAND}: toggle the CCInformer pane`,
      argumentHint: ARGUMENT_HINT,
      immediate: true,
    })
    // The tool the write-pack skill checks a draft with. Claude calls it and it writes nothing, so no Settings switch
    // gates it (CONTRIBUTING); registered, it only lists its name behind ToolSearch. A host that refuses it leaves the
    // pane as it is.
    packTool = await $.tool
      .register({ name: PACK_TOOL, description: PACK_TOOL_TEXT, inputSchema: PACK_TOOL_SCHEMA, isDeferred: true })
      .then(r => r.tool)
      .catch(() => '')
    const stored = (await $.store.get(STORE_AREA)) ?? (await $.store.get(STORE_OLD_TAB))
    const restored = typeof stored === 'string' ? areaFor(stored) : null
    if (restored) await update($, areaAtom, () => restored.area)
    if (restored?.view === 'env' || restored?.view === 'sessions') await update($, nowViewAtom, () => restored.view as NowView)
    if (restored?.view === 'git' || restored?.view === 'rules' || restored?.view === 'budgets') await update($, codeViewAtom, () => restored.view as CodeView)
    // Runs this session recorded with an older version of the mod get a status now.
    const recorded = await read($, agentsAtom)
    await update($, runsAtom, list => list.map(r => upgradeRun(r, recorded)))
    selfId = await $.session.id()
    // A reload keeps the processes already tracked, and active CI mode's state (a read-only turn included). The Settings
    // choices are taken up before anything below can act; taking them up also writes the processes back.
    envTasks = await read($, envTasksAtom)
    await applyChoices($, starting)
    ciState = { ...CI_IDLE, ...(await read($, ciActiveAtom)) }
    cwd = await $.session.cwd()
    // The engine gives a plugin its name and folder but not its version, so the pane reads its own manifest.
    const version = manifestVersion(await readText($, $.plugin.root + '/.claude-plugin/plugin.json'))
    await update($, versionAtom, () => version)
    // The footer's first reading; session.measure keeps it current from here.
    const usage = await $.session.usage().catch(() => null)
    if (usage) await update($, usageAtom, () => readUsage(usage.context, usage.rateLimits))
    const startedAt = await $.clock.now()
    lastActive = startedAt
    const configDir =
      (await $.env.get('CLAUDE_CONFIG_DIR')) || ((await $.env.get('USERPROFILE')) || (await $.env.get('HOME')) || '') + '/.claude'
    const projectsDir = configDir + '/projects/' + projectDirName(cwd)
    // The planning skills' switch is a file, so the skills can read it too.
    const skillsFile = configDir + '/' + SKILLS_FILE
    const loadSkills = async () => {
      const skills = await readSkills($, skillsFile)
      await update($, skillsAtom, () => skills)
    }
    await loadSkills()
    // The person changed a skills setting: the file is read afresh, so what another session wrote in between stays,
    // and the keys this version doesn't know are written back as they were. One change at a time, so two presses
    // close together both count.
    let skillsQueue: Promise<void> = Promise.resolve()
    const changeSkills = (change: (s: SkillsSettings) => SkillsSettings): Promise<void> => {
      skillsQueue = skillsQueue
        .then(async () => {
          const text = (await $.fs.read(skillsFile).catch(() => null)) ?? ''
          await $.fs.write(skillsFile, skillsText(change(skillsFrom(text)), skillsRest(text))).catch(e => $.ui.toast(`Couldn't write ${skillsFile}: ${String(e)}`)) // asked
          await loadSkills()
        })
        .catch(() => {})
      return skillsQueue
    }

    // The one place the mod runs commands: everything else goes through a lane (a CI check holds this).
    const lanes = createLanes((argv, timeoutMs, dir) => $.process.run(argv, dir ? { timeoutMs, cwd: dir } : { timeoutMs }))
    const exec: Exec = lanes.light
    // Each poll below runs alone: one that comes due while its last run is busy is skipped.
    const solo = createSolo()
    // The pack: read at start, and again when a file it comes from has changed. A reload asked for while one
    // runs joins it. The latest report is kept here too: a hook reads state as it stood when its event began, so
    // one that waited for a load reads the load's result from here. A failed read says why in Debug › Pack.
    let packStamp = ''
    let packReport: PackReport | null = null
    let packResolved: ResolvedPack | null = null
    let packLoad: Promise<PackReport> | null = null
    const reloadPack = (): Promise<PackReport> =>
      (packLoad ??= (async () => {
        const { pack, report } = await loadPack($, exec, cwd, configDir).catch(async (err: unknown) => {
          await update($, packFailedAtom, () => (err instanceof Error ? err.message : String(err)))
          throw err
        })
        await update($, packFailedAtom, () => '')
        packReport = report
        packResolved = pack
        await update($, packAtom, () => report)
        await saveGates(pack, report)
        packStamp = await packSignature($, report.root, configDir)
        return report
      })().finally(() => {
        packLoad = null
      }))
    // The approval gates read their rules from state. A remote that couldn't be read matches no user pack, so the
    // rules already known for this folder stay rather than going quietly. A refused user pack is said once, unless
    // this repo has a pack of its own that loaded.
    const saveGates = async (pack: ResolvedPack, report: PackReport) => {
      const known = await readGateRules($)
      const isRemoteLost = !report.remote && !!known?.rules.length && known.root === report.root
      if (!isRemoteLost) await saveGateRules($, gateRulesOf(pack, report.root, ledgerDir(configDir, report.repoKey)))
      const hasOwn = report.layers.some(l => l.layer === 'user' && l.state === 'loaded')
      for (const l of report.layers.filter(l => l.layer === 'user' && (l.state === 'refused' || l.state === 'broken'))) {
        const key = l.source + '\n' + l.reasons.join('\n')
        if (warnedPacks.has(key)) continue
        warnedPacks.add(key)
        const name = l.source.split(/[\\/]/).pop() ?? l.source
        if (!hasOwn && may('safety.approvalGates')) $.ui.toast(`A user pack was refused (${name}), so its approval rules don't apply. Debug › Pack says why.`)
      }
    }
    // Read before the session's first tool call, so the gates have their rules from the start.
    const hadRules = !!(await read($, gateRulesAtom))?.rules.length
    await reloadPack().catch(() => {
      if (hadRules && may('safety.approvalGates')) $.ui.toast("CCInformer couldn't read this repo's pack, so its approval rules don't apply yet (Debug › Pack).")
    })
    // The processes the pack knows on this machine, and the free memory: one query for both, through the light
    // lane. A toast says so once when memory runs low, and again only after it recovered.
    const platform: Platform = (await $.env.get('OS')) === 'Windows_NT' ? 'windows' : 'posix'
    // macOS has no /proc/meminfo, and the environment doesn't tell it from Linux: uname does, once per session, on
    // the first memory read (so only from the reads below, never at start). A failed uname (an exit code, or no run
    // at all) answers posix for that read and is asked again on the next.
    let memoryPlatformRead: Promise<Platform> | null = null
    const memoryPlatform = (): Promise<Platform> =>
      (memoryPlatformRead ??=
        platform === 'windows'
          ? Promise.resolve(platform)
          : exec(['uname', '-s'])
              .then(run => (run.exitCode === 0 ? run.stdout.trim() : null), () => null)
              .then((name): Platform => {
                if (name === null) memoryPlatformRead = null
                return name === 'Darwin' ? 'macos' : 'posix'
              }))
    let isMemoryLow = false
    const noteMemory = async (memory: MemoryReading | null) => {
      if (!memory) return
      await update($, memoryAtom, () => memory)
      if (memory.isLow && !isMemoryLow && may('notify.memory')) $.ui.toast(`Memory is low: ${(memory.freeMb / 1024).toFixed(1)} GB free`)
      isMemoryLow = memory.isLow
    }
    const refreshProcesses = () =>
      solo('processes', async () => {
        const pack = packResolved ?? (await reloadPack(), packResolved)
        if (!pack) return
        const os = await memoryPlatform()
        const started = await $.clock.now()
        const runs = []
        for (const argv of processQuery(pack, os)) runs.push(await exec(argv).catch(() => null))
        const now = await $.clock.now()
        const isFailed = !runs[0] || runs[0].exitCode !== 0
        const parsed = parseProcesses(pack, os, runs.map(r => (r?.exitCode === 0 ? r.stdout : '')), now, now - started)
        const processes = isFailed ? { list: [], at: now, ms: now - started, error: 'the process list could not be read' } : parsed.processes
        await update($, processesAtom, () => processes)
        await noteMemory(parsed.memory)
      })
    const probeMemory = () =>
      solo('memory', async () => {
        const os = await memoryPlatform()
        const run = await exec(memoryQuery(os)).catch(() => null)
        await noteMemory(run?.exitCode === 0 ? parseMemory(os, run.stdout, await $.clock.now()) : null)
      })
    // Whether a check's program is on this machine, by reading files only: PATH read once (Windows may spell it Path;
    // with none, a bare name counts as found, as before), a bare name's answer kept for the session (PATH is fixed
    // for this process), a repo or absolute path looked at each time. A folder never counts as the program.
    let pathEnv: Promise<{ path: string; pathext: string } | null> | null = null
    const programsSeen = new Map<string, boolean>()
    const hasProgram = async (bin: string[], root: string): Promise<string> => {
      const env = await (pathEnv ??= (async () => {
        const path = (await $.env.get('PATH')) ?? (await $.env.get('Path'))
        return path ? { path, pathext: (await $.env.get('PATHEXT')) ?? '' } : null
      })())
      const lookup = programCandidates(bin, root, env ?? { path: '', pathext: '' }, platform)
      if (!lookup || (lookup.kind === 'path' && !env)) return ''
      let isFound = lookup.kind === 'path' ? programsSeen.get(lookup.program) : undefined
      if (isFound === undefined) {
        isFound = false
        for (const path of lookup.paths) {
          const stat = await $.fs.stat(path).catch(() => null)
          if (stat && stat.kind !== 'dir') {
            isFound = true
            break
          }
        }
        if (lookup.kind === 'path') programsSeen.set(lookup.program, isFound)
      }
      return isFound ? '' : skipReason(lookup)
    }
    // The pack's checks (checks/run.ts); the findings and the latest runs are written here, where their atoms are.
    const checks = createChecks($, {
      cwd,
      hasProgram,
      emptySuppressions: configDir + '/ccinformer/empty-suppressions.json',
      outputDir: configDir + '/ccinformer/output',
      sessionId: selfId,
      heavy: lanes.heavy,
      light: lanes.light,
      pack: async () => packResolved ?? (await reloadPack(), packResolved),
      report: () => packReport,
      reload: reloadPack,
      // A check's new findings for these files replace its old ones there.
      saveFindings: (check, files, found) => update($, findingsAtom, list => [...list.filter(f => f.check !== check || !files.includes(f.file)), ...found]),
      // One run per check: a newer one replaces the check's last.
      saveRun: run => update($, checkRunsAtom, runs => [...runs.filter(r => r.check !== run.check), run]),
      dismissed: () => read($, dismissedAtom),
      findingFiles: async check => [...new Set((await read($, findingsAtom)).filter(f => f.check === check).map(f => f.file))],
      may,
    })
    // The pack's budgets (budgets/run.ts), read on opening Code › Budgets, on r, and after a build on m.
    const budgets = createBudgets($, {
      light: lanes.light,
      heavy: lanes.heavy,
      pack: async () => packResolved ?? (await reloadPack(), packResolved),
      report: () => packReport,
      lastWriteAt: () => lastWriteAt,
      save: state => update($, budgetsAtom, () => state),
    })
    // The plan files' checkpoints (plans/run.ts), read on opening Work › Plans, on r, and on the tick (see PLANS_*).
    const plans = createPlans($, {
      light: lanes.light,
      platform,
      pack: async () => packResolved ?? (await reloadPack(), packResolved),
      report: () => packReport,
      memoryDir: projectsDir + '/memory',
      save: state => update($, plansAtom, () => state),
      notify: text => void $.ui.toast(text), // relay
      may,
    })
    // A Godot game's telemetry (env/telemetry-run.ts): read while Now › Env shows; the install and the keys are the
    // person's own, so their toasts and writes need no permission.
    const telemetry = createTelemetry($, {
      light: lanes.light,
      solo,
      pack: async () => packResolved ?? (await reloadPack().catch(() => null), packResolved),
      report: () => packReport,
      cwd,
      save: state => update($, telemetryAtom, () => state),
      toast: text => void $.ui.toast(text), // asked
    })
    // Now › Shells: the end of the selected shell's output (env/tail-run.ts), read while Shells shows with a shell
    // selected. The lines stay in its memory; only a counter goes to state, so the pane draws them again.
    const shellTail = createShellTail($, {
      solo,
      shells: () => read($, shellsAtom),
      selected: async () => (await read($, selectedAtom)).now,
      changed: () => update($, shellTailAtAtom, n => n + 1),
    })

    let ticks = 0
    let wasGameLive = false
    let isGitQueued = false
    let isRecordQueued = false
    let ciHotUntil = 0

    const isActive = (now: number) => isTurnRunning || now - lastActive < ACTIVE_MS

    // The pack's noise rules, for Code › Git and the CI hand-off: the pack is read once if it hasn't been yet, never on
    // every poll in a repo that has none.
    const packNoise = async () => {
      if (!packReport) await reloadPack()
      return packResolved?.noise ?? []
    }
    // Code › Git (git/run.ts): git, CI with its ping, and a file's diff.
    const { refreshGit, refreshCi, loadDiff } = createGit($, {
      exec,
      noise: packNoise,
      git: () => read($, gitAtom),
      saveGit: git => update($, gitAtom, () => git),
      ci: () => read($, ciAtom),
      saveCi: ci => update($, ciAtom, () => ci),
      diff: () => read($, diffAtom),
      saveDiff: diff => update($, diffAtom, () => diff),
      clearSelection: () => update($, selectedAtom, s => ({ ...s, code: '' })),
      onCiFailed: ci => ciActive.onFailed(ci),
      mode: () => ciState.mode,
      may,
    })
    // Active CI mode (ci/run.ts): a failed check looked into read-only, its report handed to this session as a turn.
    const ciActive = createCiActive($, {
      light: lanes.light,
      noise: packNoise,
      report: async () => packReport ?? (await reloadPack()),
      isInteractive: e.isInteractive,
      selfId,
      ci: () => read($, ciAtom),
      refresh: () => refreshGit().then(refreshCi),
      state: () => ciState,
      save: change => saveCi($, change),
      notify: text => void $.ui.toast(text), // relay
      may,
    })
    // Work › Runs and Stats (runs/run.ts): subagents, this session's runs as their records arrive, the history, stats.
    const { pollAgents, checkRecords, loadHistory, loadStats } = createRuns($, {
      projectsDir,
      selfIds: () => [selfId, ...pastIds],
      runs: () => read($, runsAtom),
      saveRuns: change => update($, runsAtom, change),
      saveAgents: change => update($, agentsAtom, change),
      saveStats: stats => update($, statsAtom, () => stats),
    })
    // Tells the other sessions what this one is doing, through the store they all share.
    const beat = async (now: number) => {
      const usage = await $.session.usage()
      contextWindow = usage.context.window || contextWindow
      const row: SessionBeat = {
        id: selfId,
        cwd,
        branch: (await readBranch($)) || (await read($, gitAtom))?.branch || '',
        task: lastTask,
        isBusy: isTurnRunning,
        model: lastModel,
        contextPercent: Math.round(usage.context.percent ?? 0),
        startedAt,
        updatedAt: now,
      }
      // Read up to here even when this session isn't shared: Debug › Context takes the window from it.
      if (may('bg.sessionBeat')) await $.store.set(STORE_SESSION + selfId, row)
    }
    const readSessions = async () => {
      const beats = await readBeats($, STORE_SESSION, await $.clock.now(), BEAT_FORGOTTEN_MS)
      await update($, sessionsAtom, () => beats)
    }
    // Once a second: keep this session's beat and CI pings going, and while the pane is open, poll what it shows.
    // Git and CI run commands, so the tick starts them without waiting: a slow gh call never holds up the next tick.
    const tick = async () => {
      await resumeState($)
      const now = await $.clock.now()
      ticks += 1
      const active = isActive(now)
      if ((await read($, isActiveAtom)) !== active) await update($, isActiveAtom, () => active)
      if (ticks % BEAT_EVERY_TICKS === 0) await beat(now)
      if (ticks % RECORDS_EVERY_TICKS === 0) await checkRecords()
      if (ticks % PERMISSIONS_EVERY_TICKS === 0) void queueChoices($)
      const ci = await read($, ciAtom)
      const isOpen = await read($, isOpenAtom)
      const area = await read($, areaAtom)
      const isOnCode = isOpen && active && area === 'code'
      // Watched fast after a push and while checks run, with Code shown or Watch CI on.
      const isCiLive = (isOnCode || may('bg.ciWatch')) && (now < ciHotUntil || (ci?.checks.some(c => c.bucket === 'pending') ?? false))
      const isGitDue = isOnCode && ticks % GIT_EVERY_TICKS === 0
      const isCiDue = isCiLive ? ticks % CI_LIVE_EVERY_TICKS === 0 : isOnCode && ticks % CI_IDLE_EVERY_TICKS === 0
      // When both are due, git goes first, so CI reads the branch git just found.
      // Each CI poll also reads the repo's CI mode, which another session may have switched.
      if (isGitDue) void refreshGit().then(() => (isCiDue ? refreshCi().then(ciActive.readMode) : undefined))
      else if (isCiDue) void refreshCi().then(ciActive.readMode)
      const isEnvOpen = isOpen && area === 'now' && (await read($, nowViewAtom)) === 'env'
      // A game's telemetry is one file read while Env is open, active or not: a person playing doesn't type. While it is
      // live the processes are read too, and once more whenever it turns live or stops, so the game's row follows it.
      const isGameLive = isEnvOpen && telemetryStatus((await read($, telemetryAtom))?.reading ?? null, now) === 'live'
      const isGameFlipped = isEnvOpen && isGameLive !== wasGameLive
      if (isEnvOpen) wasGameLive = isGameLive
      const isEnvShown = isEnvOpen && (active || isGameLive)
      if (isEnvOpen) void telemetry.refresh()
      // The selected shell's output: one stat a second, a read only when it grew.
      if (isOpen && area === 'now' && (await read($, nowViewAtom)) === 'shells') void shellTail.refresh()
      if (isGameFlipped || (isEnvShown && ticks % PROCESSES_EVERY_TICKS === 0)) void refreshProcesses()
      else if (envTasks.some(t => t.isHeavy) && ticks % MEMORY_EVERY_TICKS === 0 && may('bg.memoryProbe')) void probeMemory()
      const isPlansShown = isOpen && area === 'work' && (await read($, workViewAtom)) === 'plans'
      if (isPlansShown && ticks % PLANS_RECHECK_SHOWN_TICKS === 0) void plans.refresh()
      else if (isPlansShown && ticks % PLANS_EVERY_TICKS === 0) void plans.refresh({ isRecheck: false })
      else if (!isPlansShown && active && ticks % PLANS_RECHECK_TICKS === 0 && may('bg.plansPoll')) void plans.refresh({ isReminder: true })
      if (!isOpen) return
      await update($, nowAtom, () => now)
      if (ticks % AGENTS_EVERY_TICKS === 0) await pollAgents()
      if (area === 'work' && ticks % HISTORY_EVERY_TICKS === 0) await loadHistory()
      if (area === 'work' && ticks % STATS_EVERY_TICKS === 0 && (await read($, workViewAtom)) === 'stats') await loadStats()
      if (area === 'now' && ticks % SESSIONS_EVERY_TICKS === 0) await readSessions()
    }
    const refresh = async (area: Area) => {
      if (area === 'code') await refreshGit().then(refreshCi).then(ciActive.readMode)
      if (area === 'code' && shownView(await codeViews($), await read($, codeViewAtom)) === 'budgets') await budgets.refresh()
      if (area === 'work') await checkRecords().then(loadHistory)
      if (area === 'work' && (await read($, workViewAtom)) === 'stats') await loadStats()
      if (area === 'work' && (await read($, workViewAtom)) === 'plans') await plans.refresh()
      if (area === 'now') await beat(await $.clock.now()).then(readSessions)
      if (area === 'now' && (await read($, nowViewAtom)) === 'env') await Promise.all([refreshProcesses(), telemetry.refresh()])
      if (area === 'now' && (await read($, nowViewAtom)) === 'shells') await shellTail.refresh({ isPick: true })
      if (area === 'debug') await queueChoices($).then(loadSkills)
      // A pack that couldn't be read at start is tried again whenever Debug is shown or refreshed.
      if (area === 'debug' && !packReport) await reloadPack().catch(() => undefined)
    }

    live = {
      refresh,
      // An area, and one of its views when one is named; the area is kept for the next session.
      showArea: async ({ area, view }) => {
        await setPaneTop($, 0)
        await update($, areaAtom, () => area)
        if (view) await writeView($, view)
        if (view === 'settings') void markSettingsShown($).catch(() => undefined)
        await $.store.set(STORE_AREA, area)
        await refresh(area)
      },
      // The main loop changed files: refresh git once the burst of edits settles.
      touched: () => {
        if (isGitQueued || !may('bg.gitOnEdit')) return
        isGitQueued = true
        $.clock.after(TOUCH_SETTLE_MS, () => {
          isGitQueued = false
          void refreshGit()
        })
      },
      // A push or a PR: CI is about to start, so poll it fast for a while.
      pushed: () => {
        if (!may('bg.ciWatch')) return
        void $.clock.now().then(now => {
          ciHotUntil = now + CI_HOT_MS
        })
        void refreshGit().then(refreshCi)
      },
      // Something happened in this session: after a pause, bring the Git tab up to date at once.
      wake: async () => {
        const now = await $.clock.now()
        const wasActive = isActive(now)
        lastActive = now
        if (wasActive) return
        await update($, isActiveAtom, () => true)
        if ((await read($, isOpenAtom)) && (await read($, areaAtom)) === 'code') await refreshGit()
      },
      // Pressing a file selects it and shows its diff under it; pressing it again hides it.
      openDiff: async file => {
        const shown = await read($, diffAtom)
        if (shown?.path === file.path) {
          await update($, diffAtom, () => null)
          await update($, selectedAtom, s => ({ ...s, code: '' }))
          return
        }
        await update($, selectedAtom, s => ({ ...s, code: file.path }))
        await update($, diffAtom, () => ({ path: file.path, text: '', isLoading: true }))
        await loadDiff(file, (await read($, gitAtom))?.root ?? '.')
      },
      // The person asked for a fetch: refresh what the upstream has, then the tab.
      fetch: async () => {
        $.ui.toast('Fetching…') // asked
        const fetched = await lanes.heavy(['git', 'fetch', '--quiet'], FETCH_TIMEOUT_MS).catch(() => null)
        $.ui.toast(fetched?.exitCode === 0 ? 'Fetched' : 'Fetch failed: ' + (fetched?.stderr.trim().split('\n')[0] || 'git did not answer')) // asked
        await refreshGit()
      },
      // A main turn starts: read the pack again if a file it comes from changed.
      checkPack: async () => {
        if (!packReport) await reloadPack()
        else if ((await packSignature($, packReport.root, configDir)) !== packStamp) await reloadPack()
      },
      // A user pack draft, checked against this repo and the packs folder as they are now; nothing is written. The
      // first look (no draft) also carries the skill's template, read from the mod's own folder.
      checkDraft: async draft =>
        checkDraft(
          await readPackInput($, exec, cwd, configDir),
          userPackDir(configDir),
          draft,
          draft.text === undefined ? (await readText($, $.plugin.root + '/' + PACK_TEMPLATE)) || null : null,
        ),
      // The resolved pack, waiting for the first read when a call comes right after the session started.
      pack: async () => packResolved ?? (await reloadPack(), packResolved),
      // Lets the repo's own tools run (asking first) or stops them; says how it went.
      setTrust: async isAllowed => {
        const report = packReport ?? (await reloadPack())
        if (report.trust.by === 'user pack') return 'A user pack matches this repo, so its tools may run; change that in the pack.'
        if (isAllowed && !(await askTrust($, report, may('bg.turnChecks') && may('claude.turnNotes')))) return "Not allowed: the repo's own tools still wait." // asked
        if (!isAllowed) await forgetTrust($, report)
        await reloadPack()
        return isAllowed ? "The repo's own tools may run here." : "The repo's own tools wait again until you allow them."
      },
      // An agent ended: its run's record may be written now, so look for it shortly.
      recordsSoon: () => {
        if (isRecordQueued) return
        isRecordQueued = true
        $.clock.after(RECORD_SETTLE_MS, () => {
          isRecordQueued = false
          void checkRecords()
        })
      },
      checkFile: checks.checkFile,
      runChecks: checks.runChecks,
      turnNote: checks.turnNote,
      // The person asked for a measurement: build, then read the budgets.
      measure: budgets.measure,
      // The person dismissed a finding: hidden for the rest of the session, and never told to the model.
      dismiss: async id => {
        await update($, dismissedAtom, list => (list.includes(id) ? list : [...list, id]))
        await update($, selectedAtom, s => ({ ...s, code: '' }))
      },
      // The person asked to archive the selected plan: it asks first; the selection goes once it's done.
      ci: ciActive,
      archive: async path => {
        await plans.archive(path)
        await update($, selectedAtom, s => ({ ...s, work: s.work === PLAN_SELECTED + path ? '' : s.work }))
      },
      // The person changed the Settings choices.
      setPermissions: change => queueChoices($, change),
      // The person flipped the planning skills' Plan files switch: the file is what the skills read.
      setPlanFiles: isOn => changeSkills(s => ({ ...s, planFiles: isOn })),
      // The person pressed a workflow agent's model or effort, or asked for the defaults back.
      cycleAgent: (script, role, field) => changeSkills(s => cycled(s, script, role, field)),
      resetAgents: () => changeSkills(withoutAgents),
      // The person asked Claude to explain the Settings: one prompt, framed as from CCInformer, run once the session is free.
      explain: async () => {
        if (isExplainSent) return
        isExplainSent = true
        const refused = (why: string) => {
          isExplainSent = false
          $.ui.toast(EXPLAIN_TEXTS.refused(why)) // asked
        }
        $.ui.toast(EXPLAIN_TEXTS.sent) // asked
        void $.prompt.submit({ text: explainPrompt(choices, await read($, skillsAtom)) }) // asked
          .then(result => (result.drop !== undefined ? refused(result.drop) : undefined))
          .catch((err: unknown) => refused(String(err)))
      },
      // /ccinformer pack install-telemetry; c and t in Now › Env.
      installTelemetry: telemetry.install,
      screenshot: telemetry.screenshot,
      offerTelemetry: telemetry.offerFile,
      shellTail,
    }
    $.clock.every(TICK_MS, () => void tick())
    void beat(startedAt)

    // Reopen where it was left; the engine seats a pane opened unasked only in a wide terminal.
    if ((await $.store.get(STORE_OPEN)) === true && may('show.paneReopen')) {
      const columns = Number(await $.store.get(STORE_COLUMNS)) || MIN_COLUMNS
      await $.ui.open({ id: PANE, title: paneTitle(TITLE, $.plugin.root), columns })
      await update($, isOpenAtom, () => true)
      void refresh(await read($, areaAtom))
    }
    return next(e)
  })

  // The context window's fill or a rate-limit window moved: the footer follows, with no polling.
  on('session.measure', async ($, e, next) => {
    await update($, usageAtom, () => readUsage(e.context, e.rateLimits))
    return next(e)
  }).catch(($, e, next) => next(e))

  on('session.end', async ($, e, next) => {
    // A /clear or /resume keeps the session's process; only a real end takes it off the Sessions tab.
    if (selfId && e.reason !== 'clear' && e.reason !== 'resume') await $.store.delete(STORE_SESSION + selfId)
    // The session goes on under a new id: an approval for "this session" doesn't carry over; the pane's own state does.
    if (e.reason === 'clear' || e.reason === 'resume') {
      await forgetSessionApprovals($)
      carried = await readCarried($)
    }
    return next(e)
  })

  // Both names run this; every other command passes through untouched. Bare, it toggles the pane; with an
  // argument it opens the pane, on that area when it names one (or an old tab), and never closes it.
  on('command.run', async ($, e, next) => {
    if (e.command !== COMMAND && e.command !== ALIAS) return next(e)
    // A start that couldn't decide the choices decides now, before the pane or a command writes anything to the store.
    if (isStartPending) await queueChoices($)
    const arg = e.args.trim().toLowerCase()
    void live?.wake()
    // Typed in the second after a /clear, before the tick has taken up the pane's state.
    const resumed = await resumeState($)
    if (!arg && (resumed?.isOpen ?? (await read($, isOpenAtom)))) {
      await $.ui.close({ id: PANE })
      await update($, isOpenAtom, () => false)
      await $.store.set(STORE_OPEN, false)
      return {}
    }
    const [name = '', sub = ''] = arg.split(/\s+/)
    // Active CI mode: switched, or asked for now (which replies at once and tells the rest by toast).
    if (name === 'ci' && live) {
      if (sub === 'active' || sub === 'passive') return { text: await live.ci.setMode(sub) }
      if (sub !== 'investigate') return { text: CI_TEXTS.replyUsage }
      void live.ci.investigateNow()
      return { text: CI_TEXTS.replyStarted }
    }
    // Installing a game's telemetry shows Now › Env, where its section is, rather than Debug › Pack.
    const isTelemetryInstall = name === 'pack' && sub === 'install-telemetry'
    const named = isTelemetryInstall ? { area: 'now' as const, view: 'env' } : name ? areaFor(name) : null
    // A Code view the pack has no data for opens Code as it is drawn, and says why; the stored view is left alone.
    const isHidden = named?.area === 'code' && !!named.view && !(await codeViews($)).some(v => v.id === named.view)
    const target = isHidden ? { area: named!.area } : named
    // A new install's bare /ccinformer opens on Debug › Settings until they have been shown, without keeping that area
    // for the next session. Decided from what is read here, as state this hook writes reads back as it was when it began.
    const isFirstOpen = !arg && (await $.store.get(STORE_SETTINGS_FIRST).catch(() => undefined)) === true
    // The area and view are set before the pane opens, so its first drawing is the right one.
    if (target) await update($, areaAtom, () => target.area)
    if (target?.view) await writeView($, target.view)
    // A pane opened again starts at the top: what it showed may have got shorter while it was closed.
    await setPaneTop($, 0)
    if (isFirstOpen) {
      await update($, areaAtom, () => 'debug')
      await update($, debugViewAtom, () => 'settings')
    }
    const columns = Math.max(MIN_COLUMNS, Math.round(e.presentation.columns * SHARE))
    await $.ui.open({ id: PANE, title: paneTitle(TITLE, $.plugin.root), columns }) // asked
    const now = await $.clock.now()
    await update($, nowAtom, () => now)
    await update($, isOpenAtom, () => true)
    await $.store.set(STORE_OPEN, true)
    await $.store.set(STORE_COLUMNS, columns)
    if (target) void live?.showArea(target)
    else if (isFirstOpen) {
      void live?.refresh('debug')
      void markSettingsShown($).catch(() => undefined)
    } else void live?.refresh(await read($, areaAtom))
    if (!target) return arg ? { text: `CCInformer has no area "${name}". Try: ${areaNames().join(', ')}.` } : {}
    if (isHidden) return { text: named!.view === 'budgets' ? "This repo's pack has no budgets." : "This repo's pack has no checks." }
    if (name === 'pack' && (sub === 'trust' || sub === 'untrust')) return { text: (await live?.setTrust(sub === 'trust')) ?? '' }
    if (isTelemetryInstall) return { text: (await live?.installTelemetry()) ?? '' }
    return sub ? { text: `/${COMMAND} ${name} takes no "${sub}"` + (name === 'pack' ? ': try trust, untrust or install-telemetry.' : '.') } : {}
  }).catch(($, e, next) => next(e))

  on('ui.close', async ($, e, next) => {
    if (e.id === PANE) {
      await update($, isOpenAtom, () => false)
      await $.store.set(STORE_OPEN, false)
    }
    return next(e)
  })

  // Using the pane counts as activity, so a paused Git tab wakes up.
  on('ui.press', async ($, e, next) => {
    void live?.wake()
    return next(e)
  }).catch(($, e, next) => next(e))
  on('ui.focus', async ($, e, next) => {
    void live?.wake()
    return next(e)
  }).catch(($, e, next) => next(e))
  // In the terminal the pane scrolls its own content and keeps Claude Code's window where it is, so the footer drawn over
  // the window's bottom rows never moves. Other sites, and the pane on any other surface, scroll as usual.
  on('ui.scroll', async ($, e, next) => {
    void live?.wake()
    if (e.component !== 'Pane' || e.requestId !== PANE || paneSurface !== 'terminal') return next(e)
    const top = scrolledTop(paneTop, e.by, e.contentRows, e.bodyRows)
    // A move without whole row counts is left to Claude Code, rather than guessed at.
    if (!Number.isFinite(top)) return next(e)
    await setPaneTop($, top)
    return { deny: 'the pane scrolls its own content' }
  }).catch(($, e, next) => next(e))

  // The recorders below watch an event and pass it on unchanged; if one fails, the event goes on without it.

  // A background task's end reaches the session as a task notification: its process no longer runs. A prompt the
  // person typed (not a slash command) carries what the last turn's checks found to the model.
  on('prompt.submit', async ($, e, next) => {
    if (e.origin.kind === 'task-notification') {
      const ended = endedTaskIds(e.text)
      if (envTasks.some(t => ended.includes(t.id))) await saveEnvTasks($, envTasks.filter(t => !ended.includes(t.id)))
      const ends = taskEnds(e.text)
      if (ends.length) await endShells($, () => ends)
    }
    // A prompt the person types into the read-only turn takes that turn over: it is theirs again.
    if ((e.origin.kind === 'composer' || e.origin.kind === 'bridge') && e.turnId && ciState.guardedTurn) await saveCi($, s => ({ ...s, guardedTurn: '' }))
    const isTyped = ['composer', 'bridge', 'sdk'].includes(e.origin.kind) && !e.command && !e.isMeta
    // Read even with Turn check notes off, so findings never wait to be told later.
    const note = isTyped ? await live?.turnNote() : ''
    return next(note && may('claude.turnNotes') ? { ...e, context: [...(e.context ?? []), note] } : e)
  }).catch(($, e, next) => next(e))

  // The band above the prompt: a process of this session aimed at a shared or prod environment. It gives way to a
  // survey, which shares the site.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    isBandCollapsed = e.props.isCollapsed === true
    if (e.props.hasSurvey || !isAllowed(await read($, permissionsAtom), 'safety.envBand')) return next(e)
    const shown = bandTasks(await read($, envTasksAtom))
    if (!shown.length) return next(e)
    const k = $.ui.resolve(e) as unknown as Kit
    return EnvBand(k, shown, id => void saveEnvTasks($, envTasks.filter(t => t.id !== id)))
  })

  on('turn.start', async ($, e, next) => {
    if (!e.agentId) {
      // Whether this is CI's read-only hand-off turn, decided before it starts (see guardTurn).
      await saveCi($, () => guardTurn(e.text, e.turnId))
      isTurnRunning = true
      if (e.text) lastTask = taskOf(e.text)
      void live?.wake()
      void live?.checkPack()
    }
    return next(e)
  }).catch(($, e, next) => {
    if (!next.called && !e.agentId) ciState = guardTurn(e.text, e.turnId)
    return next(e)
  })

  on('tool.call', async ($, e, next) => {
    const input = e as unknown as Record<string, unknown>
    const tool = String(e.tool)
    // CI's read-only hand-off turn: the main loop may only read. Decided first, from ciState, with no `$` call.
    const isReadOnlyTurn = !e.agentId && !!ciState.guardedTurn && !isReadOnlyTool(tool)
    const startedAt = await $.clock.now()
    const row: ToolRow = {
      id: e.tool_use_id ?? tool + startedAt,
      tool: toolLabel(tool),
      summary: summarize(tool, input),
      agent: e.agentId ?? '',
      startedAt,
      ms: 0,
      outcome: 'running',
    }
    await update($, toolsAtom, list => capped(list, row, MAX_TOOLS))
    if (e.agentId) await update($, agentsAtom, list => list.map(a => (a.id === e.agentId ? { ...a, tools: a.tools + 1 } : a)))
    // A shell command the pack places (a dev server, a script aimed at staging, ...) is tracked while it runs, through
    // Bash, PowerShell or a Monitor alike, as the approval gates read them.
    const pack = isShell(tool) && typeof input.command === 'string' ? await live?.pack() : null
    const target = pack ? await classifyCommand($, cwd, input.command as string, pack) : null
    const envTask = target ? envTaskFor(target, row.id, startedAt) : null
    if (envTask) await saveEnvTasks($, [...envTasks, envTask])
    // A collapsed band draws nothing, so a new warning comes as a toast too, once per process.
    if (envTask && bandTasks([envTask]).length && isBandCollapsed && may('safety.envBand')) $.ui.toast(collapsedToast(envTask))
    if (tool === 'Workflow' && e.tool_use_id) {
      const toolUseId = e.tool_use_id
      const path = typeof input.scriptPath === 'string' ? input.scriptPath : ''
      const file = path ? await $.fs.read(path).catch(() => '') : ''
      const script = typeof file === 'string' && file ? file : typeof input.script === 'string' ? input.script : ''
      const meta = script ? parseWorkflowMeta(script) : { name: typeof input.name === 'string' ? input.name : 'workflow', phases: [] }
      const run: WorkflowRun = { toolUseId, runId: '', ...meta, startedAt, status: 'running', endedAt: 0, totalTokens: 0, session: '' }
      await update($, runsAtom, list => capped(list.filter(r => r.toolUseId !== toolUseId), run, MAX_RUNS))
      // A new run: show it, and follow its live phase.
      await update($, phaseAtom, () => '')
      await update($, selectedAtom, s => ({ ...s, work: '' }))
    }

    // The pack-checking tool is the mod's own: answered here, so it is logged and guarded like any other call.
    const result = isReadOnlyTurn
      ? ({ deny: CI_TEXTS.guardDeny } as Awaited<ReturnType<typeof next>>)
      : packTool && tool === packTool
        ? ((await answerPackTool(input)) as Awaited<ReturnType<typeof next>>)
        : await next(e)

    // From the call to its result, so a wait for the person's approval counts too. Claude Code's PostToolUse event has
    // the tool's own time, but a team-org account's built-in security plugin skips other plugins' classic hooks.
    const ms = (await $.clock.now()) - startedAt
    const outcome: ToolOutcome = 'deny' in result && result.deny ? 'denied' : result.isError ? 'error' : 'ok'
    await update($, toolsAtom, list => list.map(r => (r.id === row.id ? { ...r, ms, outcome } : r)))
    // The shell a call left open in the background, if it did: Now › Shells lists it.
    const shell = outcome === 'ok' ? shellFrom(tool, input, result.result, e.agentId ?? '', startedAt, result.text ?? '', cwd) : null
    if (shell) await update($, shellsAtom, list => withShell(list, shell))
    // A call that went to the background keeps its task under the background id, with the agent whose final response
    // ends it (such a command gets no notification); any other one has ended.
    if (envTask)
      await saveEnvTasks($, shell ? envTasks.map(t => (t.id === envTask.id ? { ...t, id: shell.id, owner: shell.owner } : t)) : envTasks.filter(t => t.id !== envTask.id))
    // A stop that went through ends the task and its row; a denied or failed one leaves the process running.
    const stopped = tool === 'TaskStop' && outcome === 'ok' ? String(input.task_id ?? input.shell_id ?? '') : ''
    if (stopped && envTasks.some(t => t.id === stopped)) await saveEnvTasks($, envTasks.filter(t => t.id !== stopped))
    if (stopped) await endShells($, () => [{ id: stopped, status: 'killed' }])
    if (!e.agentId && TOUCHING_TOOLS.includes(tool)) live?.touched()
    if (!e.agentId && isPush(input.command)) live?.pushed()
    // A file written by any agent: the inline checks read it, and the model reads what they found with the result.
    const isWritten = WRITING_TOOLS.includes(tool) && typeof input.file_path === 'string' && !('deny' in result && result.deny) && !result.isError
    if (isWritten) lastWriteAt = await $.clock.now()
    const note = isWritten ? await live?.checkFile(input.file_path as string) : ''
    return note && may('claude.inlineNotes') ? ({ ...result, context: [...(result.context ?? []), note] } as typeof result) : result
    // A failing recorder lets the call run, except in CI's read-only turn, where it is still refused, and a call an
    // approval rule could name: a gate beneath that failed lands here too, so it is refused the way the gate would.
  }).catch(async ($, e, next) => {
    if (next.called) return next(e)
    const tool = String(e.tool)
    if (!e.agentId && ciState.guardedTurn && !isReadOnlyTool(tool)) return { deny: CI_TEXTS.guardDeny }
    const deny = tool !== 'AskUserQuestion' && may('safety.approvalGates') ? await gateFailure($, tool, e as unknown as Record<string, unknown>) : null
    return deny === null ? next(e) : { deny }
  })

  // Approval gates (hooks/gates): a call one of the pack's rules names is asked first, or with a log rule only logged,
  // and either way written to this session's log before it runs. Inside the recorder, so a refused call is recorded
  // as denied; AskUserQuestion, the gate's own question among them, never reaches it. Subagents' calls are gated too.
  // The gate catches its own failures: within one mod a hook beneath that throws fails the hooks above it, the
  // recorder here, whose .catch would let the call run.
  on('tool.call', { tool: /^(?!AskUserQuestion$)/ }, async ($, e, next) => {
    if (!may('safety.approvalGates')) return next(e)
    const tool = String(e.tool)
    const input = e as unknown as Record<string, unknown>
    const deny = await decideGate($, tool, input).catch(() => gateFailure($, tool, input))
    return deny === null ? next(e) : { deny }
  }).catch(async ($, e, next) => {
    if (next.called || !may('safety.approvalGates')) return next(e)
    const deny = await gateFailure($, String(e.tool), e as unknown as Record<string, unknown>)
    return deny === null ? next(e) : { deny }
  })

  on('agent.spawn', async ($, e, next) => {
    const startedAt = await $.clock.now()
    const result = await next(e)
    if (!('agentId' in result) || !result.agentId) return result
    const runId = e.workflow?.runId ?? ''
    // The row is written only now, so the agent's first request may have started already: its effort is taken from
    // the requests recorded so far, and from its next request otherwise.
    const effort = (await read($, stepsAtom)).find(s => s.agent === result.agentId)?.effort ?? ''
    const row: AgentRow = {
      id: result.agentId,
      description: e.description,
      type: e.subagentType,
      model: result.model || e.model || e.parentModel,
      status: 'running',
      startedAt,
      endedAt: 0,
      toolUseId: e.tool_use_id,
      runId,
      phase: '',
      tools: 0,
      tokens: 0,
      output: 0,
      effort,
    }
    await update($, agentsAtom, list => capped(list.filter(a => a.id !== row.id), row, MAX_AGENTS))
    if (runId) await update($, runsAtom, list => list.map(r => (r.toolUseId === e.tool_use_id && !r.runId ? { ...r, runId } : r)))
    return result
  }).catch(($, e, next) => next(e))

  on('turn.complete', async ($, e, next) => {
    // CI's read-only turn is over when it ends.
    if (!e.agentId && ciState.guardedTurn === e.turnId) await saveCi($, s => ({ ...s, guardedTurn: '' }))
    if (e.agentId) {
      const endedAt = await $.clock.now()
      const status = endedState(e.reason)
      await update($, agentsAtom, list => list.map(a => (a.id === e.agentId ? { ...a, status, endedAt } : a)))
      // A background command that ends with this agent's final response gets no notification: its row and its
      // tracked process end here.
      const agentId = e.agentId
      await endShells($, list => ownedEnds(list, agentId))
      if (envTasks.some(t => t.owner === agentId)) await saveEnvTasks($, envTasks.filter(t => t.owner !== agentId))
      live?.recordsSoon()
    } else {
      isTurnRunning = false
      isExplainSent = false
      void live?.wake()
      // Once per main turn, over what every agent wrote in it.
      if (may('bg.turnChecks')) void live?.runChecks()
    }
    return next(e)
  }).catch(($, e, next) => {
    if (!next.called && !e.agentId && ciState.guardedTurn === e.turnId) ciState = { ...ciState, guardedTurn: '' }
    return next(e)
  })

  on('turn.step', async function* ($, e, next) {
    const startedAt = await $.clock.now()
    const key = e.turnId + ':' + e.index
    const effort = e.effort === undefined ? '' : String(e.effort)
    const agent = e.agentId ?? ''
    if (!agent) lastModel = e.model
    const row: StepRow = {
      key, model: e.model, effort, agent, startedAt, ms: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0, stop: '', window: contextWindow,
    }
    await update($, stepsAtom, list => capped(list, row, MAX_STEPS))
    // An agent's row shows the effort of its first request, set before the request is sent; written once per agent.
    if (agent && effort) {
      const rows = await read($, agentsAtom)
      if (withEffort(rows, agent, effort) !== rows) await update($, agentsAtom, list => withEffort(list, agent, effort))
    }
    const result = yield* next(e)
    const ms = (await $.clock.now()) - startedAt
    const usage = result.usage
    const done = {
      ms,
      model: usage?.model ?? e.model,
      input: usage?.input_tokens ?? 0,
      cacheRead: usage?.cache_read_input_tokens ?? 0,
      cacheWrite: usage?.cache_creation_input_tokens ?? 0,
      output: usage?.output_tokens ?? 0,
      stop: result.stopReason ?? '',
    }
    await update($, stepsAtom, list => list.map(r => (r.key === key ? { ...r, ...done } : r)))
    // An agent's tokens are its latest request's context, as the workflow bar counts them (summing every request
    // would count the cached conversation again on each one); its output is summed, as nothing re-reads it.
    if (e.agentId && usage) {
      const context = contextTokens(usage)
      await update($, agentsAtom, list =>
        list.map(a => (a.id === e.agentId ? { ...a, tokens: context, output: (a.output || 0) + usage.output_tokens } : a)),
      )
    }
    return result
  })

  on('session.compact', async ($, e, next) => {
    const result = await next(e)
    if (result.skip === undefined) {
      const at = await $.clock.now()
      const row: Compaction = { at, trigger: e.trigger, before: result.tokensBefore ?? 0, after: result.tokensAfter ?? 0, agent: e.agentId ?? '' }
      await update($, compactionsAtom, list => capped(list, row, MAX_COMPACTIONS))
    }
    return result
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const k = $.ui.resolve(e) as unknown as Kit
    const [area, nowView, workView, debugView, selected, phase, isActive, now, git, ci, showAllFiles, diff, agents, runs, statsName, stats] =
      await Promise.all([
        read($, areaAtom), read($, nowViewAtom), read($, workViewAtom), read($, debugViewAtom), read($, selectedAtom), read($, phaseAtom),
        read($, isActiveAtom), read($, nowAtom), read($, gitAtom), read($, ciAtom), read($, showAllFilesAtom), read($, diffAtom),
        read($, agentsAtom), read($, runsAtom), read($, statsNameAtom), read($, statsAtom),
      ])
    const [tools, steps, compactions, sessions, pack, tasks, processes, memory, codeView, findings, dismissed, checkRuns, budgets, plans, usage, contentTop, ciActive, version, permissions, skills, packFailed, telemetryState] = await Promise.all([
      read($, toolsAtom), read($, stepsAtom), read($, compactionsAtom), read($, sessionsAtom), read($, packAtom), read($, envTasksAtom),
      read($, processesAtom), read($, memoryAtom), read($, codeViewAtom), read($, findingsAtom), read($, dismissedAtom), read($, checkRunsAtom),
      read($, budgetsAtom), read($, plansAtom), read($, usageAtom), read($, paneTopAtom), read($, ciActiveAtom), read($, versionAtom), read($, permissionsAtom), read($, skillsAtom), read($, packFailedAtom), read($, telemetryAtom),
    ])
    const shells = await read($, shellsAtom)
    // Read so a change to the shown output draws the pane again; the output itself comes from the helper's memory.
    await read($, shellTailAtAtom)
    const data = {
      area, nowView, codeView, workView, debugView, selected, phase, isActive, now, git, ci, showAllFiles, diff, agents, runs, statsName, stats,
      tools, steps, compactions, sessions, pack, packFailed, findings, dismissed, checkRuns, budgets, plans, usage, tasks, shells, processes, memory, selfId, cwd, version, permissions, skills,
      shellTail: live?.shellTail.shown() ?? null,
      telemetry: telemetryState ?? null,
      ciActive: { ...CI_IDLE, ...ciActive },
      width: e.props.bodyColumns, rows: e.props.scroll.bodyRows, scrollTop: e.props.scroll.offset, contentTop,
      surface: String(e.surface),
    }
    paneSurface = data.surface
    return PaneView(k, paneTitle(TITLE, $.plugin.root), data, {
      showArea: a => void live?.showArea({ area: a }),
      pickView: view => {
        void setPaneTop($, 0)
        if (area === 'now') void update($, nowViewAtom, () => view as NowView).then(() => live?.refresh('now'))
        if (area === 'code') void update($, codeViewAtom, () => view as CodeView).then(() => (view === 'budgets' ? live?.refresh('code') : undefined))
        if (area === 'work') void update($, workViewAtom, () => view as WorkView).then(() => live?.refresh('work'))
        if (area === 'debug') void update($, debugViewAtom, () => view as DebugView).then(() => live?.refresh('debug'))
        if (area === 'debug' && view === 'settings') void markSettingsShown($).catch(() => undefined)
      },
      // A refresh also scrolls back to the top, so `r` brings back a pane scrolled past its content's end.
      refresh: () => {
        void setPaneTop($, 0)
        void live?.refresh(area)
      },
      toggleAllFiles: () => void update($, showAllFilesAtom, v => !v),
      // Active CI mode on or off for this repo; a toast says which.
      toggleCiMode: () => void live?.ci.setMode(ciState.mode === 'active' ? 'passive' : 'active').then(text => $.ui.toast(text)), // asked
      openDiff: f => void live?.openDiff(f),
      fetch: () => void live?.fetch(),
      openDiffPane: () => void $.command.run({ command: 'diff' }), // asked
      pickPhase: t => void update($, phaseAtom, () => t),
      pickRun: key => {
        void update($, selectedAtom, s => ({ ...s, work: key }))
        void update($, phaseAtom, () => '')
      },
      pickStats: name => void update($, statsNameAtom, () => name),
      // A shell in Now › Shells, or '' to clear it; its file is picked afresh and read at once.
      pickShell: id => void update($, selectedAtom, s => ({ ...s, now: id })).then(() => live?.shellTail.refresh({ isPick: true })),
      // A plan's header: selects it (Work keeps one selected row, so a run's selection gives way), or clears it.
      pickPlan: path => void update($, selectedAtom, s => ({ ...s, work: s.work === PLAN_SELECTED + path ? '' : PLAN_SELECTED + path })),
      archivePlan: path => void live?.archive(path),
      toggleTrust: () => void live?.setTrust(!pack?.trust.isTrusted),
      pickFinding: id => void update($, selectedAtom, s => ({ ...s, code: id })),
      dismissFinding: id => void live?.dismiss(id),
      measure: () => void live?.measure(),
      togglePermission: (id: PermissionId) => void live?.setPermissions(c => toggled(c, id)),
      setAllPermissions: isOn => void live?.setPermissions(c => allSet(c, isOn)),
      explainPermissions: () => void live?.explain(),
      togglePlanFiles: () => void live?.setPlanFiles(!skills.planFiles),
      cycleAgent: (script, role, field) => void live?.cycleAgent(script, role, field),
      resetAgents: () => void live?.resetAgents(),
      screenshot: () => void live?.screenshot(),
      offerTelemetry: () => void live?.offerTelemetry(),
    })
  })
}
