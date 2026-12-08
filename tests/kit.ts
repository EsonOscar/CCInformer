import { test as kitTest } from 'claude-code/testing'
import type { TestBody, TestOptions } from 'claude-code/testing'

// Every test file takes `test` from here. The kit gives a test 5 s of real time, but it loads the whole mod again for
// each test and runs the files side by side, so on a busy or throttled machine an ordinary pane test took several
// times as long as it does alone, and tests failed at random. A hang still fails, only later. A test that needs more
// still says so with its own timeoutMs.
const TIMEOUT_MS = 20_000

export const test = (name: string, ...rest: readonly [TestBody] | readonly [TestOptions, TestBody]): void => {
  const [options, body] = rest.length === 1 ? [{}, rest[0]] : rest
  kitTest(name, { timeoutMs: TIMEOUT_MS, ...options }, body)
}
