import type { EngineInterface } from 'claude-code'

import type { ShellRow } from '../../types'
import type { Solo } from '../core/lanes'
import { SHELL_TAIL_TEXTS as T, heldBack, nextRead, outputFor, shownLines, withChunk } from './tail'
import type { TailLines, TailShown } from './tail'

export type ShellTailDeps = {
  solo: Solo
  // The shells of Now › Shells, and the one selected there ('' for none).
  shells: () => Promise<ShellRow[]>
  selected: () => Promise<string>
  // Called when what shown() gives has changed, so the pane draws it again.
  changed: () => Promise<unknown>
}

export type ShellTail = {
  // Reads what the selected shell's file added; `isPick` picks its file afresh (a press, opening Shells, `r`).
  refresh: (opts?: { isPick?: boolean }) => Promise<void>
  // What the pane shows under the selected shell, or null.
  shown: () => TailShown | null
}

const EMPTY: TailLines = { lines: [], partial: '' }
const baseName = (path: string) => path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1)

// The end of the selected shell's output. The lines stay here, in memory, and in the pane: never in state, the store,
// a file, a log or a note for Claude, as a command's output can hold secrets. An error shows a fixed note and is never
// passed on, so no output text leaves through it.
export function createShellTail($: EngineInterface, deps: ShellTailDeps): ShellTail {
  type Follow = { id: string; path: string; file: string; offset: number; size: number; tail: TailLines; changedAt: number; hasRead: boolean; note: string }
  let follow: Follow | null = null
  const decoder = new TextDecoder('utf-8')

  const shown = (): TailShown | null =>
    follow && { id: follow.id, lines: shownLines(follow.tail), changedAt: follow.changedAt, file: follow.file, note: follow.note }

  // The file to follow, picked once per selection: the one the command writes to while it is a file written since the
  // shell started (a file left from an earlier run isn't this one's), else the shell's own.
  const pick = async (row: ShellRow, rows: ShellRow[]): Promise<Follow> => {
    const redirected = row.follows ? await $.fs.stat(row.follows).catch(() => null) : null
    const isFollowed = !!row.follows && redirected?.kind === 'file' && redirected.mtimeMs >= row.startedAt
    const path = isFollowed ? (row.follows ?? '') : outputFor(row, rows)
    return { id: row.id, path, file: isFollowed ? baseName(path) : '', offset: 0, size: -1, tail: EMPTY, changedAt: 0, hasRead: false, note: path ? '' : T.noFile }
  }

  // One stat; a read only when the size differs from the last one seen, of what was added (at most TAIL_BYTES), with
  // an unfinished UTF-8 character held back for the next read.
  const step = async (f: Follow): Promise<void> => {
    if (!f.path) return
    const stat = await $.fs.stat(f.path).catch(() => null)
    if (stat?.kind !== 'file') {
      f.note = f.hasRead ? T.gone : T.noFile
      return
    }
    f.changedAt = stat.mtimeMs
    if (stat.size !== f.size) {
      f.size = stat.size
      const range = nextRead(f.offset, stat.size)
      if (range.length > 0) {
        const read = await $.fs.read(f.path, { as: 'bytes', offset: range.from, length: range.length })
        const bytes = Uint8Array.from(atob(read.base64), c => c.charCodeAt(0))
        const kept = bytes.length - heldBack(bytes)
        f.tail = withChunk(f.tail, decoder.decode(bytes.subarray(0, kept)), range.isFresh, range.isFresh && range.from > 0)
        f.offset = range.from + kept
        f.hasRead = true
      } else if (range.isFresh) {
        f.tail = EMPTY
        f.offset = 0
      }
    }
    f.note = f.tail.lines.length || f.tail.partial ? '' : T.empty
  }

  const refresh = (opts: { isPick?: boolean } = {}) =>
    deps.solo('shellTail', async () => {
      const before = JSON.stringify(shown())
      try {
        const [id, rows] = await Promise.all([deps.selected(), deps.shells()])
        const row = rows.find(r => r.id === id)
        if (!row) follow = null
        else {
          if (opts.isPick || follow?.id !== row.id) follow = await pick(row, rows)
          await step(follow)
        }
      } catch {
        if (follow) follow.note = T.failed
      }
      if (JSON.stringify(shown()) !== before) await deps.changed().catch(() => undefined)
    })

  return { refresh, shown }
}
