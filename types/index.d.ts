// The pane's five areas, switched with 1-5; an area with nothing built yet isn't drawn.
export type Area = 'now' | 'code' | 'work' | 'timeline' | 'debug'
export type DebugView = 'tools' | 'requests' | 'context' | 'pack' | 'settings'
// The Debug › Settings choices: Deny all as a base (so a permission added later starts off too), and each switch set by
// hand. Kept in the store all sessions share.
export type PermissionChoices = { base: 'defaults' | 'off'; set: Record<string, boolean> }
// What the person set for one kind of workflow agent; a field left out is the script's default.
export type AgentChoice = { model?: string; effort?: string }
// Script name, then role: only the values that differ from the default.
export type AgentSettings = Record<string, Record<string, AgentChoice>>
// The planning skills' own settings (~/.claude/ccinformer/skills.json): whether they save plan files into the repo,
// and the model and effort their workflow agents run on.
export type SkillsSettings = { planFiles: boolean; agents: AgentSettings }

// `noise`: the pack's noise kind for a file that is generated output or only an editor's rewrite; absent otherwise.
export type FileChange = { path: string; code: string; added: number; removed: number; noise?: 'generated' | 'editor-rewrite' }
export type Commit = { sha: string; subject: string; age: string }
export type Worktree = { path: string; branch: string }
// Another local branch: how long since its last commit, and how it stands against its upstream ("↑2, ↓1").
export type Branch = { name: string; age: string; track: string }
export type GitSnapshot = {
  branch: string
  upstream: string
  head: string
  ahead: number
  behind: number
  files: FileChange[]
  commits: Commit[]
  // The commits a push would send, and those waiting on the upstream since the last fetch.
  unpushed: Commit[]
  incoming: Commit[]
  branches: Branch[]
  worktrees: Worktree[]
  stashes: number
  stashList: string[]
  // The git folder (a worktree has its own), what git is in the middle of ('' for nothing), and the last fetch.
  gitDir: string
  // The repository's top folder: the changed files' paths are from here.
  root: string
  operation: string
  fetchedAt: number
  at: number
  error: string
}
// The file the Git tab shows a diff of, and that diff.
export type DiffPreview = { path: string; text: string; isLoading: boolean }

export type CheckBucket = 'pass' | 'fail' | 'pending' | 'skipping' | 'cancel'
// `flaky`: how many other runs this check's job failed in and then passed on a rerun lately (a failed PR check only;
// absent for none). Display only: no comparison between polls reads it.
export type CiCheck = { name: string; workflow: string; bucket: CheckBucket; startedAt: string; completedAt: string; link: string; flaky?: number }
export type PullRequest = {
  number: number
  title: string
  url: string
  base: string
  isDraft: boolean
  state: string
  // APPROVED, CHANGES_REQUESTED, REVIEW_REQUIRED or ''.
  review: string
  // CLEAN, DIRTY (conflicts), BLOCKED, BEHIND, UNSTABLE, ... as GitHub says.
  mergeState: string
  additions: number
  deletions: number
  changedFiles: number
}
// The newest runs on the branch this one merges into (the PR's base).
export type BaseCi = { branch: string; checks: CiCheck[]; error: string }
export type CiSnapshot = {
  branch: string
  head: string
  pr: PullRequest | null
  checks: CiCheck[]
  source: 'pr' | 'runs'
  base: BaseCi | null
  at: number
  error: string
}

export type AgentState = 'running' | 'waiting' | 'done' | 'failed' | 'killed'
export type AgentRow = {
  id: string
  description: string
  type: string
  model: string
  status: AgentState
  startedAt: number
  endedAt: number
  toolUseId: string
  runId: string
  // The workflow phase the run's record puts it in; '' while only its label says.
  phase: string
  tools: number
  // Its latest request's context, as the workflow bar counts it.
  tokens: number
  // What it generated over all its requests (thinking, text, tool calls): what its time mostly goes to.
  output: number
  // The effort it runs on: its first request's while this session watches it, else what its workflow script says
  // it asked for. Absent or '' while unknown, and on a row from before the mod kept it.
  effort?: string
}
export type WorkflowRun = {
  // The Workflow call that started it in this session, or `rec:<runId>` for a run read from its record.
  toolUseId: string
  runId: string
  name: string
  phases: string[]
  startedAt: number
  // `running` until the run's record says how it ended (completed, failed, killed).
  status: string
  endedAt: number
  // The record's own total, as the workflow bar shows it; 0 while running.
  totalTokens: number
  // The session that ran it, by the first 8 characters of its id; '' for this one.
  session: string
}

// One agent of a finished run, as the statistics count it.
// `effort`: absent or '' when the run's record doesn't say.
export type AgentSample = { phase: string; family: string; effort?: string; ms: number; tokens: number; tools: number }
// A finished run's record, boiled down for the Stats view.
export type RunSummary = {
  runId: string
  name: string
  session: string
  startedAt: number
  ms: number
  tokens: number
  status: string
  phases: string[]
  // The phases that had agents: fewer than `phases` for a partial run, such as a re-check.
  phasesRan: string[]
  spans: { title: string; ms: number }[]
  agents: AgentSample[]
}
export type WorkView = 'runs' | 'stats' | 'plans'
// A checkpoint a plan file defines (an id at the start of a heading, a table row or a bold label), with the status
// the markers on its line give and the PR numbers named there; `line` is where it is defined.
export type PlanStatus = 'done' | 'partly' | 'dropped' | 'open'
export type PlanCheckpoint = { id: string; title: string; status: PlanStatus; prs: number[]; line: number }
// A plan file the pack names: its path from the repo's top folder, its first heading, and its checkpoints.
export type PlanFile = { path: string; title: string; checkpoints: PlanCheckpoint[] }
// `merged`: the PRs GitHub reported merged, for the board to warn about on checkpoints that still read open.
// `archiveDir`: the pack's archive folder ('' for none), where a plan outside .local/plans/ is archived.
export type PlansState = { plans: PlanFile[]; merged: number[]; archiveDir: string; at: number; error: string }

// A process this session started (a Bash, PowerShell or Monitor call, foreground or background) that the pack
// places in an environment. Only a short label is kept, never the command line or an env file's values.
export type EnvTone = 'local' | 'shared' | 'prod'
export type EnvTask = {
  // The background task's id once the call returns one; the call's tool_use_id until then.
  id: string
  toolUseId: string
  // The script or process it ran, e.g. `npm run dev:staging`.
  label: string
  envId: string
  envLabel: string
  tone: EnvTone
  isHeavy: boolean
  startedAt: number
  // The agent whose final response ends a background command, which then gets no notification; absent or '' for none
  // (and on a task kept from before 0.43.1).
  owner?: string
}

// A background shell this session started (Bash, PowerShell or Monitor). `command` is its first line, capped; the
// mod never writes it outside session state. `status`: 'running', or the word that ended it. `endedAt`: 0 while it
// runs. `owner`: the agent whose turn's end ends it ('' for none).
// `output`: the shell's own output file, as its call's result named it; `follows`: the file its command redirects its
// output to. Both optional: a row an older version stored has neither.
export type ShellRow = { id: string; tool: string; command: string; startedAt: number; endedAt: number; status: string; owner: string; output?: string; follows?: string }

// Now's views: what runs and where it points, the other sessions, and the background shells.
export type NowView = 'env' | 'sessions' | 'shells'
// A process on this machine that a pack matcher knows, started by Claude or not. Only these fields are kept: never
// its command line.
export type MachineProcess = {
  matcherId: string
  label: string
  kind: string
  pid: number
  ramMb: number
  // The matcher's own warning level, 0 when it has none.
  ramWarnMb: number
  envLabel: string
  tone: EnvTone | ''
}
export type ProcessList = { list: MachineProcess[]; at: number; ms: number; error: string }
export type MemoryReading = { freeMb: number; totalMb: number; at: number; isLow: boolean }
// A Godot game's telemetry, as its autoload writes it into the repo's .local/telemetry/telemetry.json (schema 1). Times
// are Unix ms. `screenshot` is the answer to the latest request: a file, or why there is none. `note` says why a
// reading is broken; `mtimeMs` is the file's, so an unchanged file isn't read again.
export type TelemetrySample = { t: number; fps: number; slowestFrameMs: number; slowestPhysicsMs: number; drawCalls: number; objects: number; memMb: number }
export type TelemetryError = { t: number; kind: 'error' | 'script' | 'shader' | 'stderr'; msg: string }
export type TelemetryShot = { id: string; file: string; t: number; width?: number; height?: number; error?: string }
export type TelemetryReading = {
  mtimeMs: number
  schema: number
  startedAt: number
  errorSource: 'logger' | 'none'
  errorCount: number
  samples: TelemetrySample[]
  errors: TelemetryError[]
  screenshot: TelemetryShot | null
  note: string
}
// Telemetry as Now › Env shows it for a Godot game: the latest reading (null while there is no file) and the id of a
// screenshot asked for and not yet answered ('' for none).
export type TelemetryState = { reading: TelemetryReading | null; pendingShot: string }

// The pack this repo resolved to, as Debug › Pack shows it: each layer's file and how it went, every value with the
// layer that set it, and whether the repo's own tools may run.
export type PackLayer = 'built-in' | 'user'
export type PackLayerRow = {
  layer: PackLayer
  source: string
  state: 'loaded' | 'absent' | 'refused' | 'broken' | 'skipped'
  note: string
  reasons: string[]
}
export type PackEntryRow = {
  section: string
  id: string
  label: string
  layer: PackLayer
  changedBy: PackLayer[]
  removedBy?: PackLayer
  needsTrust: boolean
  // An approval rule's environment, and what the gate does with a live one. A report kept by an older version has
  // neither.
  env?: string
  approval?: PackApprovalRow
}
// A loosened rule is a prod one that only logs or asks once a session: only a person's own pack can make it so.
export type PackApprovalRow = { tone: EnvTone; envLabel: string; tool: string; mode: 'ask' | 'log'; scope: 'once' | 'session'; isLoosened: boolean }
export type PackTrust = { isTrusted: boolean; by: 'user pack' | 'you' | ''; at: number }
export type PackReport = {
  id: string
  root: string
  remote: string
  repoKey: string
  layers: PackLayerRow[]
  entries: PackEntryRow[]
  trust: PackTrust
  at: number
}

// Code's views: git and CI, what the pack's checks found, and its budgets.
export type CodeView = 'git' | 'rules' | 'budgets'
// A budget's latest reading: the value (null when no source gave one), its limit (and the baseline a relative limit
// is a share of), which source it came from and when. `staleWhy` says why it doesn't measure what's in the tree now
// ('' when it does); `error` why there's no value.
export type BudgetReading = {
  id: string
  label: string
  unit: 'bytes' | 'ms' | 'fps' | 'mb' | 'count' | 'lines'
  direction: 'max' | 'min'
  value: number | null
  limit: number | null
  baseline: number | null
  from: 'json' | 'command' | 'ci-log' | 'telemetry' | 'dir-size' | 'file-lines' | ''
  at: number
  staleWhy: string
  error: string
}
// The budgets as Code › Budgets shows them, and what the gauge is doing now ('' for nothing): reading the sources,
// or building first after `m`.
export type BudgetState = { readings: BudgetReading[]; doing: string; at: number; error: string }
// Something a check found in a file: a file over its size limit, a lint error, a suppression nothing needs any more.
// `ci` is a rule the repo's CI enforces, `advise` one only the project asks for; `ciWouldFail` says pushing the file
// as it is fails CI. `line` is 0 for a finding about the whole file.
export type Finding = {
  id: string
  check: string
  file: string
  line: number
  rule: string
  severity: 'error' | 'warn' | 'info'
  class: 'ci' | 'advise'
  message: string
  ciWouldFail: boolean
}
// The latest run of a check that runs the repo's own tools after a turn, one per such check: over how many files, how
// long it took, what went wrong ('' for nothing), and how many findings the tool reported in files the turn didn't
// write (counted, not listed). `waitsForTrust` while the repo's tools may not run yet.
// `skipped`: why the check didn't run (its program isn't on this machine), absent when it did. `note`: what a passed run
// left out, as `1 scene too large`.
export type CheckRun = { check: string; label: string; at: number; ms: number; files: number; isRunning: boolean; waitsForTrust: boolean; error: string; elsewhere: number; skipped?: string; note?: string }

// The pane's footer: how full the context window is, and how much of the subscription's 5-hour and 7-day windows is
// used, each a percentage; null where there's no reading (before the first response, or without a subscription).
export type UsageReading = {
  contextPercent: number | null
  fiveHour: number | null
  sevenDay: number | null
  // When each window resets, in ms since the epoch.
  fiveHourResetsAt: number | null
  sevenDayResetsAt: number | null
}

// Active CI mode: this repo's mode, the main turn that is read-only while it looks into a failed check ('' for none),
// and the latest look: its logs being read, its turn waiting for an idle moment, handed over, or failed.
export type CiRunState = 'investigating' | 'waiting' | 'sent' | 'failed'
export type CiActiveState = {
  mode: 'passive' | 'active'
  guardedTurn: string
  run: { head: string; state: CiRunState; why: string; marker: string; at: number } | null
}

export type ToolOutcome ='running' | 'ok' | 'error' | 'denied'
export type ToolRow = { id: string; tool: string; summary: string; agent: string; startedAt: number; ms: number; outcome: ToolOutcome }
export type StepRow = {
  key: string
  model: string
  effort: string
  agent: string
  startedAt: number
  ms: number
  input: number
  cacheRead: number
  cacheWrite: number
  output: number
  stop: string
  // The session's context window when the request was made.
  window: number
}
export type Compaction = { at: number; trigger: string; before: number; after: number; agent: string }

// What each session running the mod says about itself, through the store all sessions share.
export type SessionBeat = {
  id: string
  cwd: string
  branch: string
  task: string
  isBusy: boolean
  model: string
  contextPercent: number
  startedAt: number
  updatedAt: number
}

// An approval rule as the gate keeps it in state (hooks/packs/types.ts ApprovalRule, which tsc holds this to), with
// the environment it belongs to. Written on every pack resolve, so a hot reload gates at once.
export type GateApproval = {
  id: string
  tool: string
  commandRegex?: string
  inputRegex?: string
  pathGlob?: string
  label: string
  mode?: 'ask' | 'log'
  scope: 'once' | 'session'
}
export type GateRule = { env: string; envLabel: string; tone: EnvTone; rule: GateApproval }
export type GateRules = { root: string; ledgerDir: string; rules: GateRule[] }

declare module 'claude-code' {
  interface PluginState {
    ccinformer: {
      area: Area
      debugView: DebugView
      workView: WorkView
      // Each area's selected row, '' for none: Work's run shown in full ('' shows the running one), Code's file
      // whose diff shows, Now's shell whose output shows. Per-row actions act on it.
      selected: Record<Area, string>
      // The workflow phase Work shows; '' follows the live one.
      phase: string
      pack: PackReport | null
      // Why the last read of the pack failed; '' once one succeeds.
      packFailed: string
      // The approval rules the gate reads (null until the pack is first read), and the rules approved for this
      // session (hooks/gates/match.ts sessionKey).
      gateRules: GateRules | null
      sessionApprovals: string[]
      // The processes this session started that target an environment; the band shows the shared and prod ones.
      envTasks: EnvTask[]
      // The background shells this session started, the ended ones too (hooks/env/shells.ts).
      shells: ShellRow[]
      // A counter bumped when what Now › Shells shows of a shell's output changed, so the pane draws it again. A number
      // only: the output itself stays in env/tail-run.ts's memory.
      shellTailAt: number
      nowView: NowView
      // The pack's processes on this machine, read while Now › Env shows; free memory, read with them and while a
      // heavy task of this session runs.
      processes: ProcessList | null
      memory: MemoryReading | null
      // A Godot game's telemetry, read while Now › Env shows; null when the repo isn't a Godot game (or before
      // the first read), and from an older version that had none.
      telemetry: TelemetryState | null
      codeView: CodeView
      // What the pack's checks found, newest run per check and file; the ids the person dismissed this session; the
      // latest run of each check that runs the repo's own tools.
      findings: Finding[]
      dismissed: string[]
      checkRuns: CheckRun[]
      budgets: BudgetState | null
      plans: PlansState | null
      usage: UsageReading | null
      ciActive: CiActiveState
      // How far the pane has scrolled its own content (it scrolls itself, so the footer stays put).
      paneTop: number
      // Code's Git view: whether it lists every changed file, and the diff it shows.
      showAllFiles: boolean
      diff: DiffPreview | null
      // The workflow the Stats view sums up; '' takes the one with the most runs.
      statsName: string
      stats: RunSummary[]
      isOpen: boolean
      // The Debug › Settings choices, as the store holds them.
      permissions: PermissionChoices
      // The planning skills' settings, as their file holds them; the defaults until read.
      skills: SkillsSettings
      // The mod's own version, from its plugin.json; '' until read, or when it names none.
      version: string
      // False while the session has been idle a while: git polling pauses.
      isActive: boolean
      now: number
      git: GitSnapshot | null
      ci: CiSnapshot | null
      agents: AgentRow[]
      runs: WorkflowRun[]
      tools: ToolRow[]
      steps: StepRow[]
      compactions: Compaction[]
      sessions: SessionBeat[]
    }
  }
}
