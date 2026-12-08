import type { ShellRow } from '../../types'
import { commandDir } from './classify'

// The end of a background shell's output, for Now › Shells: where its output is, which bytes to read next, and the
// lines to show. Plain logic; env/tail-run.ts reads the files. The lines never leave the pane: nothing here stores them.

export const TAIL_LINES = 20
// The most bytes one read takes: a first read, or one after a bigger jump, starts this far before the file's end.
export const TAIL_BYTES = 65536
// The most of an unfinished last line kept (a line a tool redraws with \r and never ends).
export const PARTIAL_CHARS = 4096

export type TailLines = { lines: string[]; partial: string }

// What the pane shows under the selected shell: its lines, when its file last changed, the file it follows when the
// command redirects its output (its base name, '' for the shell's own file), and a note.
export type TailShown = { id: string; lines: string[]; changedAt: number; file: string; note: string }

export const SHELL_TAIL_TEXTS = {
  noFile: 'No output file is known for this shell.',
  gone: 'Its output file is gone.',
  empty: 'No output yet.',
  failed: "Couldn't read its output.",
}

const OUTPUT_SUFFIX = '.output'

// The output file a background call's text names (`Output is being written to: <path>`), found by the task id it ends
// in and taken back to the `: ` before it, so a path with spaces survives; '' when the text names none.
export const outputPathOf = (text: string, id: string): string => {
  if (!id) return ''
  const end = text.indexOf(id + OUTPUT_SUFFIX)
  if (end < 1 || !'/\\'.includes(text[end - 1] ?? '')) return ''
  const start = text.lastIndexOf(': ', end)
  const path = start < 0 ? '' : text.slice(start + 2, end + id.length + OUTPUT_SUFFIX.length)
  return path.includes('\n') ? '' : path
}

// A row's output file. A Monitor's text names none, but it writes `<id>.output` beside the others, so it takes the
// folder of the newest row that has one; no other row borrows.
export const outputFor = (row: ShellRow, rows: ShellRow[]): string => {
  if (row.output) return row.output
  if (row.tool !== 'Monitor') return ''
  const donor = rows.filter(r => r.id !== row.id && r.output).sort((a, b) => b.startedAt - a.startedAt)[0]?.output ?? ''
  const cut = Math.max(donor.lastIndexOf('/'), donor.lastIndexOf('\\'))
  return cut < 0 ? '' : donor.slice(0, cut + 1) + row.id + OUTPUT_SUFFIX
}

// A stdout redirect (`>`, `>>`, `1>`, `&>`, `&>>`; not `2>`) or a `| tee [-a]`, and its target: quoted, or up to a
// space or a shell operator.
const REDIRECT = /(?:\|\s*tee\s+(?:(?:-a|--append)\s+)?|(?<![\w&>])(?:1|&)?>>?\s*)("[^"]+"|'[^']+'|[^\s;&|<>]+)/g
const isAbsolute = (path: string) => /^([a-z]:|\/)/i.test(path)

// The file a Bash command writes its output to, from its last line: a path, or '' when it redirects nowhere a file can
// be named (a variable, a command substitution, the home folder, /dev/...). A relative one is under the folder a leading
// `cd <dir> &&` names, else the session folder; with a Windows session folder, Git Bash's `/c/...` is `C:/...`.
export const followedFile = (command: string, cwd: string): string => {
  const lines = command.split('\n').map(l => l.replace(/\r$/, '')).filter(l => l.trim())
  const last = lines[lines.length - 1] ?? ''
  const found = [...last.matchAll(REDIRECT)].pop()?.[1] ?? ''
  const target = found.replace(/^(["'])(.*)\1$/, '$2')
  if (!target || /[$`]/.test(target) || target.startsWith('~') || target.startsWith('/dev/')) return ''
  const isWindows = /^[a-z]:/i.test(cwd)
  const native = (path: string) => (isWindows ? path.replace(/^\/([a-z])(?=\/|$)/i, (_, drive: string) => drive.toUpperCase() + ':') : path)
  const file = native(target)
  if (isAbsolute(file)) return file
  const dir = native(commandDir(command))
  const base = !dir ? cwd : isAbsolute(dir) ? dir : cwd && cwd + '/' + dir
  return base ? base + '/' + file : ''
}

// The range to read next: from where the last read ended while the file grew by at most TAIL_BYTES, else (a first
// read, a bigger jump, a file that shrank) from TAIL_BYTES before its end, fresh.
export const nextRead = (offset: number, size: number): { from: number; length: number; isFresh: boolean } => {
  if (offset > 0 && size >= offset && size - offset <= TAIL_BYTES) return { from: offset, length: size - offset, isFresh: false }
  const from = Math.max(0, size - TAIL_BYTES)
  return { from, length: size - from, isFresh: true }
}

// How many bytes at the end start a UTF-8 character that isn't whole yet (0 to 3): the next read starts there.
export const heldBack = (bytes: Uint8Array): number => {
  for (let i = bytes.length - 1; i >= Math.max(0, bytes.length - 4); i--) {
    const b = bytes[i] ?? 0
    if ((b & 0xc0) === 0x80) continue
    const size = b >= 0xf0 ? 4 : b >= 0xe0 ? 3 : b >= 0xc0 ? 2 : 1
    const have = bytes.length - i
    return have < size ? have : 0
  }
  return 0
}

// CSI sequences (colours, cursor moves), OSC sequences (a window title) and other two-character escapes.
const ANSI = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]/g

// A line as shown: its last redraw (a trailing \r dropped first, so a CRLF line keeps its text), without colour codes
// or control characters, a tab as two spaces.
export const cleanLine = (line: string): string => {
  const ended = line.replace(/\r+$/, '')
  return ended
    .slice(ended.lastIndexOf('\r') + 1)
    .replace(ANSI, '')
    .replace(/\t/g, '  ')
    .replace(/[\u0000-\u001f\u007f]/g, '')
}

// An unfinished line, from its last \r that has text after it (a trailing \r stays, so a CRLF or a redraw split between
// two reads comes out right), at most its first PARTIAL_CHARS.
const keepPartial = (partial: string): string => {
  const ended = partial.replace(/\r+$/, '')
  return partial.slice(ended.lastIndexOf('\r') + 1).slice(0, PARTIAL_CHARS)
}

// The tail with a decoded chunk added: a fresh read starts over, and one that started mid-file drops the text before
// its first line break (nothing when it has none).
export const withChunk = (tail: TailLines, text: string, isFresh: boolean, isMidFile: boolean): TailLines => {
  const at = isMidFile ? text.indexOf('\n') : -1
  const body = at < 0 ? text : text.slice(at + 1)
  const base = isFresh ? { lines: [], partial: '' } : tail
  const parts = (base.partial + body).split('\n')
  const partial = keepPartial(parts.pop() ?? '')
  return { lines: [...base.lines, ...parts.map(cleanLine)].slice(-TAIL_LINES), partial }
}

// The lines to show: the complete ones, then the unfinished one when it has text, at most TAIL_LINES.
export const shownLines = (tail: TailLines): string[] => {
  const partial = cleanLine(tail.partial)
  return (partial ? [...tail.lines, partial] : tail.lines).slice(-TAIL_LINES)
}
