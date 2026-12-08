import type { ShellRow } from '../types'
import { closedShells, openShells, shellFacts } from './env/shells'
import type { TailShown } from './env/tail'
import { ago, spinner } from './format'
import { ACCENT, Empty, Line, Section } from './ui'
import type { Glyph, Kit } from './ui'

// The selected shell (Now's selected row), a press that selects or clears one, and what shows under it.
export type ShellsNav = { selected: string; pick: (id: string) => void; tail: TailShown | null }

const shellGlyph = (status: string, now: number): Glyph =>
  status === 'running' ? { char: spinner(now), color: ACCENT }
  : status === 'completed' ? { char: '✓', color: 'success', dim: true }
  : status === 'failed' ? { char: '✗', color: 'error' }
  : { char: '⊘', color: 'inactive', dim: true }

// The background shells this session started: the open ones with how long each has been open, then the ended ones
// with how each ended. A press on one shows the end of its output under it.
export const ShellsView = (k: Kit, shells: ShellRow[], now: number, nav: ShellsNav): JSX.Element => {
  const { Box } = k
  const open = openShells(shells)
  const ended = closedShells(shells)
  return (
    <Box flexDirection="column">
      {Section(k, 'Open', open.length ? String(open.length) : '')}
      {open.length === 0 && Empty(k, 'No background shell is open in this session.')}
      {open.map(s => Shell(k, s, now, nav))}
      {ended.length > 0 && Section(k, 'Ended', String(ended.length))}
      {ended.map(s => Shell(k, s, now, nav))}
    </Box>
  )
}

const Shell = (k: Kit, s: ShellRow, now: number, nav: ShellsNav): JSX.Element => {
  const { Box, Button, Text } = k
  const isSelected = nav.selected === s.id
  const press = (
    <Button key={'shell-press-' + s.id} plain onPress={() => nav.pick(isSelected ? '' : s.id)}>
      <Text color={isSelected ? ACCENT : 'text'} wrap="truncate-end">
        {s.command || s.tool}
      </Text>
    </Button>
  )
  // A tail read for another shell is never drawn here: a press shows nothing until this one's read lands.
  const tail = isSelected && nav.tail?.id === s.id ? nav.tail : null
  return (
    <Box key={'shell-' + s.id} flexDirection="column">
      {Line(k, shellGlyph(s.status, now), press, shellFacts(s, now))}
      {tail && Tail(k, tail, now)}
    </Box>
  )
}

// When its output last changed (and the file it follows, when its command writes to one), its last lines, and a note.
const Tail = (k: Kit, tail: TailShown, now: number): JSX.Element => {
  const { Box, Text } = k
  return (
    <Box key="shell-tail" flexDirection="column" paddingLeft={2}>
      {tail.changedAt > 0 && (
        <Text dimColor wrap="truncate-end">
          {'output ' + ago(Math.max(0, now - tail.changedAt)) + (tail.file ? ' · ' + tail.file : '')}
        </Text>
      )}
      {tail.lines.map((line, i) => (
        <Text key={'shell-tail-' + i} dimColor wrap="truncate-end">
          {line}
        </Text>
      ))}
      {tail.note && (
        <Text dimColor italic>
          {tail.note}
        </Text>
      )}
    </Box>
  )
}
