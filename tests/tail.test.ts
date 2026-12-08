import { describe, expect } from 'claude-code/testing'

import { PARTIAL_CHARS, TAIL_BYTES, cleanLine, followedFile, heldBack, nextRead, outputFor, outputPathOf, shownLines, withChunk } from '../hooks/env/tail'
import type { TailLines } from '../hooks/env/tail'
import type { ShellRow } from '../types'
import { test } from './kit'

// Invented paths and commands throughout. The wording is a background Bash call's result as the model reads it.
const said = (path: string) =>
  `Command running in background with ID: bg-1. Output is being written to: ${path}. You will be notified when it completes \u2014 do not poll it.`
const row = (id: string, over: Partial<ShellRow> = {}): ShellRow => ({ id, tool: 'Bash', command: 'npm run dev', startedAt: 1000, endedAt: 0, status: 'running', owner: '', ...over })
const EMPTY: TailLines = { lines: [], partial: '' }
const numbered = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `line ${from + i}`)

describe('where a shell writes its output', () => {
  test("a background call's text names its file; a text that names none gives nothing", async () => {
    expect(outputPathOf(said('C:\\Temp\\claude\\abc\\s-1\\tasks\\bg-1.output'), 'bg-1')).toBe('C:\\Temp\\claude\\abc\\s-1\\tasks\\bg-1.output')
    expect(outputPathOf(said('C:\\Users\\A Dev\\Temp\\tasks\\bg-1.output'), 'bg-1')).toBe('C:\\Users\\A Dev\\Temp\\tasks\\bg-1.output')
    expect(outputPathOf(said('/tmp/claude-1000/s-1/tasks/bg-1.output'), 'bg-1')).toBe('/tmp/claude-1000/s-1/tasks/bg-1.output')
    expect(outputPathOf('ok', 'bg-1')).toBe('')
    expect(outputPathOf(said('/tmp/t/tasks/bg-1.output'), 'bg-2')).toBe('')
    expect(outputPathOf(said('/tmp/t/tasks/bg-1.output'), '')).toBe('')
  })

  test("a row's own file; only a Monitor borrows the folder of the newest row that has one", async () => {
    const bash = row('bg-1', { output: '/tmp/a/tasks/bg-1.output', startedAt: 1 })
    const newer = row('bg-2', { output: 'C:\\t\\b\\tasks\\bg-2.output', startedAt: 2 })
    const monitor = row('mon-1', { tool: 'Monitor', startedAt: 3 })
    expect(outputFor(bash, [bash])).toBe('/tmp/a/tasks/bg-1.output')
    expect(outputFor(monitor, [bash, newer, monitor])).toBe('C:\\t\\b\\tasks\\mon-1.output')
    expect(outputFor(monitor, [monitor])).toBe('')
    expect(outputFor(row('bg-3'), [bash, row('bg-3')])).toBe('')
  })

  test('the file a Bash command redirects its output to, from its last line, resolved where the command runs', async () => {
    const win = 'C:\\repo'
    expect(followedFile('npm test > out.log 2>&1', win)).toBe('C:\\repo/out.log')
    expect(followedFile('cd /c/work/app && npm run ci > ci.log', win)).toBe('C:/work/app/ci.log')
    expect(followedFile('npm test | tee -a run.log', win)).toBe('C:\\repo/run.log')
    expect(followedFile('make >> "build out.log"', win)).toBe('C:\\repo/build out.log')
    expect(followedFile('cd sub && npm test > out.log', win)).toBe('C:\\repo/sub/out.log')
    expect(followedFile('npm test > C:\\logs\\x.log', win)).toBe('C:\\logs\\x.log')
    expect(followedFile('npm test &> all.log', win)).toBe('C:\\repo/all.log')
    expect(followedFile('npm test 1>> more.log', win)).toBe('C:\\repo/more.log')
    for (const command of ['npm test 2> err.log', 'npm test > /dev/null', 'npm test > $LOG', 'npm test > ~/x.log', 'npm test > `date`.log', 'npm test', 'npm test >&2'])
      expect(followedFile(command, win), command).toBe('')
    expect(followedFile('cd /c/x && npm ci\nnpm test > t.log', win)).toBe('C:/x/t.log')
    expect(followedFile('> out.log', '/home/dev/app')).toBe('/home/dev/app/out.log')
    expect(followedFile('npm test > /var/log/x.log', '/home/dev/app')).toBe('/var/log/x.log')
    expect(followedFile('npm test > out.log', '')).toBe('')
  })
})

describe('reading what was added', () => {
  test('from where the last read ended while the file grew by at most 64 KiB; else from 64 KiB before its end', async () => {
    expect(nextRead(0, 100)).toEqual({ from: 0, length: 100, isFresh: true })
    expect(nextRead(0, 200_000)).toEqual({ from: 200_000 - TAIL_BYTES, length: TAIL_BYTES, isFresh: true })
    expect(nextRead(100, 150)).toEqual({ from: 100, length: 50, isFresh: false })
    expect(nextRead(100, 100 + TAIL_BYTES)).toEqual({ from: 100, length: TAIL_BYTES, isFresh: false })
    expect(nextRead(100, 101 + TAIL_BYTES)).toEqual({ from: 101, length: TAIL_BYTES, isFresh: true })
    expect(nextRead(500, 80)).toEqual({ from: 0, length: 80, isFresh: true })
  })

  test('the bytes at the end that start an unfinished UTF-8 character', async () => {
    // é is C3 A9; ✓ is E2 9C 93.
    expect(heldBack(new Uint8Array([0x61, 0xc3]))).toBe(1)
    expect(heldBack(new Uint8Array([0x61, 0xc3, 0xa9]))).toBe(0)
    expect(heldBack(new Uint8Array([0xe2, 0x9c]))).toBe(2)
    expect(heldBack(new Uint8Array([0xe2, 0x9c, 0x93]))).toBe(0)
    expect(heldBack(new Uint8Array([0x61, 0x0a]))).toBe(0)
    expect(heldBack(new Uint8Array([]))).toBe(0)
  })
})

describe('the lines shown', () => {
  test('a line keeps its last redraw, without colour codes or control characters; a CRLF line keeps its text', async () => {
    expect(cleanLine('\u001b[32m\u2713 lint\u001b[0m')).toBe('\u2713 lint')
    expect(cleanLine('10%\r50%\r100%')).toBe('100%')
    expect(cleanLine('ok\r')).toBe('ok')
    expect(cleanLine('10%\r50%\r')).toBe('50%')
    expect(cleanLine('\u001b]0;title\u0007a\tb\u0000')).toBe('a  b')
  })

  test('the last 20 complete lines, and the unfinished one carried into the next read', async () => {
    const thirty = withChunk(EMPTY, numbered(1, 30).join('\n') + '\n', true, false)
    expect(thirty.lines).toEqual(numbered(11, 30))
    const half = withChunk(EMPTY, 'one\ntw', true, false)
    expect(half).toEqual({ lines: ['one'], partial: 'tw' })
    expect(withChunk(half, 'o\nthree\n', false, false).lines).toEqual(['one', 'two', 'three'])
    expect(withChunk(withChunk(EMPTY, 'abc\r', true, false), '\nnext\n', false, false).lines).toEqual(['abc', 'next'])
    expect(withChunk(withChunk(EMPTY, '10%\r', true, false), '50%\n', false, false).lines).toEqual(['50%'])
    // A fresh read starts over.
    expect(withChunk(thirty, 'new\n', true, false).lines).toEqual(['new'])
  })

  test('a read that started mid-file drops its cut first line, but keeps a chunk with no line break', async () => {
    expect(withChunk(EMPTY, 'ut line\nwhole\n', true, true).lines).toEqual(['whole'])
    expect(withChunk(EMPTY, 'a long unfinished line', true, true)).toEqual({ lines: [], partial: 'a long unfinished line' })
  })

  test('a line redrawn ten thousand times with no line break keeps its last state, within 4 KiB', async () => {
    const redraws = Array.from({ length: 10_000 }, (_, i) => `${i}%\r`).join('')
    const tail = withChunk(EMPTY, redraws, true, false)
    expect(tail.partial.length).toBeLessThanOrEqual(PARTIAL_CHARS)
    expect(shownLines(tail)).toEqual(['9999%'])
    expect(withChunk(EMPTY, 'x'.repeat(10_000), true, false).partial).toBe('x'.repeat(PARTIAL_CHARS))
  })

  test('at most 20 shown, the unfinished line last; a bare carriage return adds nothing', async () => {
    const full = withChunk(EMPTY, numbered(1, 20).join('\n') + '\nrunning', true, false)
    expect(shownLines(full)).toEqual([...numbered(2, 20), 'running'])
    expect(shownLines(withChunk(EMPTY, numbered(1, 3).join('\n') + '\n\r', true, false))).toEqual(numbered(1, 3))
  })
})
