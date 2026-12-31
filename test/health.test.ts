// What a repo's base branch fails before any ticket touches it, kept per repo so it is checked once per commit.

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, test } from 'bun:test'

const home = mkdtempSync(join(tmpdir(), 'kiln-health-'))
process.env.KILN_HOME = home
const { readHealth, saveHealth, failingOn } = await import('../health.ts')
afterAll(() => rmSync(home, { recursive: true, force: true }))

test('a repo nobody has checked has no health', () => {
  expect(readHealth('demo')).toBeUndefined()
})

test('what was run on the base is kept and read back', () => {
  const h = { repo: 'demo', base: 'develop', sha: 'abc', at: '2026-01-01T00:00:00.000Z', ran: [{ command: 'npm test', ok: false, tail: '2 failed' }, { command: 'npm run lint', ok: true }] }
  saveHealth(h)
  expect(readHealth('demo')).toEqual(h)
  expect(failingOn(h)).toEqual(['npm test'])
})
