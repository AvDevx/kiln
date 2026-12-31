// The queue of clicks that came while a run was going: who may start, and in what order.

import { afterAll, beforeEach, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'kiln-queue-'))
process.env.KILN_HOME = dir
const { canStart, dequeue, enqueue, queued } = await import('../queue.ts')
type Queued = import('../queue.ts').Queued

beforeEach(() => rmSync(join(dir, 'state'), { recursive: true, force: true }))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const q = (id: string, repo: string): Queued => ({ id, at: '', repo, what: `${repo || 'every repo'}: ${id}`, body: {} })
const busy = (repos: string[] = [], everything = false) => ({ everything, repos: new Set(repos) })
const ids = (list: Queued[]) => list.map((x) => x.id)

test('a click is kept in the order it came, and the same click twice keeps one place', () => {
  const first = enqueue({ repo: 'app', what: 'app: ticket #1', body: { repo: 'app', issue: 1 } })
  enqueue({ repo: 'app', what: 'app: ticket #2', body: { repo: 'app', issue: 2 } })
  const again = enqueue({ repo: 'app', what: 'app: ticket #1', body: { repo: 'app', issue: 1 } })

  expect(first.already).toBe(false)
  expect(again.already).toBe(true)
  expect(queued().map((x) => x.what)).toEqual(['app: ticket #1', 'app: ticket #2'])

  expect(dequeue(first.item.id)).toBe(true)
  expect(dequeue(first.item.id)).toBe(false)
  expect(queued().map((x) => x.what)).toEqual(['app: ticket #2'])
})

test('nothing starts in a repo that has a run going, and one at a time when it is free', () => {
  const list = [q('a', 'app'), q('b', 'app'), q('c', 'api')]
  expect(ids(canStart(list, busy(['app'])))).toEqual(['c'])
  expect(ids(canStart(list, busy()))).toEqual(['a', 'c'])
})

test('a run over every repo waits for all of them, and nothing asked for after it jumps ahead', () => {
  const list = [q('a', 'app'), q('all', ''), q('c', 'api')]
  // "a" may start; the run over everything waits for it; "c" came after and waits behind that run.
  expect(ids(canStart(list, busy()))).toEqual(['a'])
  expect(ids(canStart([q('all', ''), q('c', 'api')], busy()))).toEqual(['all'])
  expect(ids(canStart([q('all', ''), q('c', 'api')], busy(['app'])))).toEqual([])
  expect(ids(canStart([q('c', 'api')], busy([], true)))).toEqual([])
})
