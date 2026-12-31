// The one rule that turns a ticket's events into its status: a state and a reason.

import { expect, test } from 'bun:test'
import type { FactoryEvent } from '../state.ts'
import { statusOf, type Facts } from '../status.ts'

const T0 = Date.parse('2026-01-01T10:00:00.000Z')
const at = (minutes: number) => new Date(T0 + minutes * 60_000).toISOString()
const ev = (minutes: number, kind: FactoryEvent['kind'], more: Partial<FactoryEvent> = {}): FactoryEvent => ({ ts: at(minutes), repo: 'demo', pid: 7, issue: 1, kind, ...more })
const facts = (minutes: number, more: Partial<Facts> = {}): Facts => ({ now: T0 + minutes * 60_000, alive: () => true, lastStep: () => undefined, quietMs: 5 * 60_000, stuckMs: 15 * 60_000, ...more })

test('a ticket with no events has no status', () => {
  expect(statusOf([], facts(0))).toBeUndefined()
})

test('an agent at a stage is working, and its latest step is shown', () => {
  const stage = ev(0, 'stage', { stage: 'build', role: 'Developer 1', round: 2 })
  const status = statusOf([ev(-1, 'planned'), stage], facts(2, { lastStep: () => ({ ts: at(1), text: 'Edit src/basket.ts' }) }))
  expect(status).toMatchObject({ state: 'working', role: 'Developer 1', stage: 'build', round: 2, step: 'Edit src/basket.ts', since: at(0) })
  expect(status!.quiet).toBeUndefined()
})

test('a wait says what the ticket is waiting for, and is the factory’s to end', () => {
  const status = statusOf([ev(0, 'planned'), ev(1, 'wait', { what: 'desk', detail: 'Waiting for the reviewer. The desk is taken by #4.' })], facts(2))
  expect(status).toMatchObject({ state: 'waiting', for: 'factory', reason: 'Waiting for the reviewer. The desk is taken by #4.', since: at(1) })
})

test('a design to approve and a pull request to review wait for you', () => {
  expect(statusOf([ev(0, 'design')], facts(1))).toMatchObject({ state: 'waiting', for: 'you', reason: 'Design to approve' })
  expect(statusOf([ev(0, 'pr', { detail: 'https://example.test/pr/1' })], facts(1))).toMatchObject({ state: 'waiting', for: 'you', reason: 'Pull request to review' })
})

test('a hand-back and a failure are stopped, with the reason in full', () => {
  expect(statusOf([ev(0, 'handback', { detail: 'The ticket names a table that does not exist.' })], facts(1))).toMatchObject({ state: 'stopped', for: 'you', reason: 'The ticket names a table that does not exist.' })
  expect(statusOf([ev(0, 'stage', { stage: 'build' }), ev(1, 'failed', { detail: 'git push was refused' })], facts(2))).toMatchObject({ state: 'stopped', reason: 'git push was refused' })
})

test('a merged ticket is done', () => {
  expect(statusOf([ev(0, 'pr'), ev(5, 'merged')], facts(6))).toMatchObject({ state: 'done' })
})

test('an agent with no step for five minutes is quiet, and still working', () => {
  const status = statusOf([ev(0, 'stage', { stage: 'build', role: 'Developer 1' })], facts(9, { lastStep: () => ({ ts: at(3), text: 'Run: bun add x' }) }))
  expect(status).toMatchObject({ state: 'working', quiet: true })
  expect(status!.reason).toContain('5 minutes')
})

test('an agent with no step for fifteen minutes is stuck, which is stopped', () => {
  const status = statusOf([ev(0, 'stage', { stage: 'build', role: 'Developer 1' })], facts(16))
  expect(status).toMatchObject({ state: 'stopped', stuck: true })
})

test('a step after a quiet spell makes the agent working again', () => {
  const status = statusOf([ev(0, 'stage', { stage: 'build' }), ev(15, 'stuck')], facts(17, { lastStep: () => ({ ts: at(16), text: 'Run: bun test' }) }))
  expect(status).toMatchObject({ state: 'working' })
  expect(status!.stuck).toBeUndefined()
})

test('when the run’s process is gone, work in hand is stopped at once', () => {
  const status = statusOf([ev(0, 'stage', { stage: 'review', role: 'Reviewer' })], facts(1, { alive: () => false }))
  expect(status).toMatchObject({ state: 'stopped' })
  expect(status!.reason).toContain('run ended')
  // What waits for a person does not depend on a process.
  expect(statusOf([ev(0, 'pr')], facts(1, { alive: () => false }))).toMatchObject({ state: 'waiting', for: 'you' })
})

test('a note that something failed and was worked around does not hide what the ticket is doing', () => {
  const status = statusOf([ev(0, 'stage', { stage: 'build' }), ev(1, 'fallback', { detail: 'The tracker could not be updated.' })], facts(2))
  expect(status).toMatchObject({ state: 'working', stage: 'build' })
})

test('a check ticket the runner closed is done, and says it was checked', () => {
  expect(statusOf([ev(0, 'planned'), ev(1, 'report', { verdict: 'pass' }), ev(1, 'closed', { detail: 'Checked: everything held. Closed by the runner.' })], facts(2))).toMatchObject({ state: 'done', reason: 'Checked and closed' })
})
