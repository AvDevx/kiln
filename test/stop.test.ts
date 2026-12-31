// The one rule that says why a ticket waits for the person: what kind of stop it is, who stopped it, the reason in
// a sentence and the one thing to do next. Worked out from the ticket's events as they are in the log.

import { expect, test } from 'bun:test'
import type { FactoryEvent } from '../state.ts'
import { failureKind, noteOf, oneSentence, stopOf, waitLine, worthAnotherTry } from '../stop.ts'

const T0 = Date.parse('2026-01-01T10:00:00.000Z')
const at = (minutes: number) => new Date(T0 + minutes * 60_000).toISOString()
const ev = (minutes: number, kind: FactoryEvent['kind'], more: Partial<FactoryEvent> = {}): FactoryEvent => ({ ts: at(minutes), repo: 'demo', pid: 7, issue: 1, kind, ...more })

const LINT = 'Not met: "`npm run lint` and the existing tests pass."'
/** One try that every gate passed and whose proof was not complete, as the log has it for a real ticket. */
const proofGap = (m: number): FactoryEvent[] => [
  ev(m, 'planned', { role: 'Manager' }),
  ev(m + 1, 'stage', { stage: 'build', role: 'Developer 1', round: 1 }),
  ev(m + 2, 'staged', { stage: 'build', role: 'Developer 1', round: 1, verdict: 'done' }),
  ev(m + 3, 'staged', { stage: 'review', role: 'Reviewer', round: 1, verdict: 'pass' }),
  ev(m + 4, 'staged', { stage: 'test', role: 'Tester', round: 1, verdict: 'pass' }),
  ev(m + 5, 'proof', { by: 'runner', detail: `The proof is not complete: ${LINT}.`, proof: { criteria: [], changed: [], missing: [LINT] } }),
  ev(m + 6, 'shipping', { role: 'Manager' }),
  ev(m + 7, 'pr', { role: 'Manager', detail: 'https://github.com/acme/demo/pull/2' })
]

test('a ticket with no events, or one an agent is working on, has no stop', () => {
  expect(stopOf([])).toBeUndefined()
  expect(stopOf([ev(0, 'planned'), ev(1, 'stage', { stage: 'build', role: 'Developer 1' })])).toBeUndefined()
})

test('a merged ticket has no stop', () => {
  expect(stopOf([...proofGap(0), ev(20, 'merged')])).toBeUndefined()
})

test('a pull request the team passed with a complete proof is yours to review', () => {
  const events = [ev(0, 'planned'), ev(1, 'staged', { stage: 'review', role: 'Reviewer', verdict: 'pass' }), ev(2, 'proof', { proof: { criteria: [], changed: [], missing: [] } }), ev(3, 'pr', { detail: 'https://x/pull/1' })]
  expect(stopOf(events)).toMatchObject({ kind: 'review', next: { do: 'review' }, since: at(3), times: 1 })
})

test('a pull request whose proof is not complete was stopped by the runner, and says which part', () => {
  const stop = stopOf(proofGap(0))!
  expect(stop).toMatchObject({ kind: 'work', by: 'Runner', next: { do: 'send-back' }, times: 1 })
  expect(stop.reason).toContain('npm run lint')
  expect(stop.reason).not.toContain('"`')
})

test('stopping twice in a row for the same reason is counted', () => {
  expect(stopOf([...proofGap(0), ...proofGap(30)])!.times).toBe(2)
  expect(stopOf([...proofGap(0), ...proofGap(30), ...proofGap(60)])!.times).toBe(3)
})

test('a different reason the time before does not count', () => {
  const blocked = [ev(0, 'planned'), ev(1, 'handback', { role: 'Manager', detail: 'The developer made no commits and gave no reason.' })]
  expect(stopOf([...blocked, ...proofGap(30)])!.times).toBe(1)
})

test('a gate that still wants changes after the send-backs is named, with its stage, round, reason and log', () => {
  const events = [
    ev(0, 'planned'),
    ev(1, 'stage', { stage: 'test', role: 'Tester', round: 3, log: '/logs/test-1-r3.log' }),
    ev(2, 'staged', { stage: 'test', role: 'Tester', round: 3, verdict: 'changes', why: 'The empty state shows the wrong wording.', detail: '### Findings\n\nThe empty state shows the wrong wording. More below.' }),
    ev(3, 'proof', { proof: { criteria: [], changed: [], missing: [] } }),
    ev(4, 'pr', { detail: 'https://x/pull/1' })
  ]
  expect(stopOf(events)).toMatchObject({ kind: 'work', by: 'Tester', stage: 'test', round: 3, reason: 'The empty state shows the wrong wording.', next: { do: 'send-back' }, log: '/logs/test-1-r3.log' })
})

test('a point that contradicts the ticket is a decision, before anything else that is open', () => {
  const events = [...proofGap(0).slice(0, 6), ev(6, 'points', { points: [{ n: 1, from: 'You', text: 'Hide the total', answer: 'conflict', say: 'The ticket says the total is always shown.' }] }), ev(7, 'pr', { detail: 'https://x/pull/1' })]
  const stop = stopOf(events)!
  expect(stop).toMatchObject({ kind: 'decision', next: { do: 'decide' } })
  expect(stop.reason).toContain('contradicts the ticket')
})

test('a hand-back names the role that reported it, and a conflict it reports is a decision', () => {
  const stop = stopOf([ev(0, 'planned'), ev(1, 'stage', { stage: 'build', role: 'Developer 1', round: 2, log: '/logs/build.log' }), ev(2, 'handback', { role: 'Manager', detail: 'The developer reported:\n\n> Two instructions conflict, and a person has to decide which one stands. The ticket says X.' })])!
  expect(stop).toMatchObject({ kind: 'decision', by: 'Developer', stage: 'build', round: 2, next: { do: 'decide' }, log: '/logs/build.log' })
  expect(stop.reason).toBe('Two instructions conflict, and a person has to decide which one stands.')
})

test('a hand-back for something the sandbox does not have is the environment, not the work', () => {
  const stop = stopOf([ev(0, 'planned'), ev(1, 'handback', { detail: 'The developer reported:\n\n> The code is complete. The remaining evidence needs a machine with Docker, and this sandbox has neither docker nor mongod.' })])!
  expect(stop).toMatchObject({ kind: 'environment', by: 'Developer', next: { do: 'fix-environment' } })
})

test('a role that could not go on is named too', () => {
  expect(stopOf([ev(0, 'handback', { detail: 'The architect could not go on:\n\n> The ticket says vuedraggable is installed. It is not.' })])).toMatchObject({ kind: 'work', by: 'Architect' })
})

test('a failure is sorted by what failed: a limit, Kiln itself, the environment or the work', () => {
  expect(failureKind('Command failed: gh pr create --repo a/b GraphQL: API rate limit already exceeded for user ID 1.')).toBe('limit')
  expect(failureKind("Command failed: gh issue create --repo a/b\ncould not add label: 'ready-for-agent' not found")).toBe('kiln')
  expect(failureKind('Command failed (exit 1): { go build ./... ; } 2>&1 | tee .kiln-install.log')).toBe('environment')
  expect(failureKind('TypeError: cannot read properties of undefined')).toBe('work')
})

test('a failed run is stopped by the runner, with trying again as the next thing', () => {
  expect(stopOf([ev(0, 'planned'), ev(1, 'failed', { by: 'runner', detail: 'Command failed: gh pr create --repo a/b GraphQL: API rate limit already exceeded' })])).toMatchObject({ kind: 'limit', by: 'Runner', next: { do: 'wait' } })
  expect(stopOf([ev(0, 'planned'), ev(1, 'failed', { by: 'runner', detail: 'ECONNRESET while installing' })])).toMatchObject({ kind: 'environment', next: { do: 'try-again' } })
})

test('a design, a report and a ticket the manager left are stops of their own kinds', () => {
  expect(stopOf([ev(0, 'design', { role: 'UI designer', round: 1 })])).toMatchObject({ kind: 'design', by: 'UI designer', next: { do: 'approve' } })
  expect(stopOf([ev(0, 'report', { role: 'Tester', verdict: 'pass', detail: 'Everything held.' })])).toMatchObject({ kind: 'report', next: { do: 'read' } })
  expect(stopOf([ev(0, 'report', { role: 'Tester', verdict: 'unchecked', detail: 'Nothing failed, but part of this could not be checked.' })])).toMatchObject({ kind: 'unchecked', next: { do: 'check' } })
  expect(stopOf([ev(0, 'assigned', { role: 'Manager', verdict: 'person', detail: 'It needs a physical scanner.' })])).toMatchObject({ kind: 'decision', by: 'Manager', reason: 'It needs a physical scanner.' })
  expect(stopOf([ev(0, 'assigned', { role: 'Manager', verdict: 'team', detail: 'The team can do it.' })])).toBeUndefined()
})

test('notes written after a stop do not hide it', () => {
  expect(stopOf([...proofGap(0), ev(10, 'action', { by: 'manager', detail: 'Still waiting for you' }), ev(11, 'skipped', { detail: 'local branch exists' })])).toMatchObject({ kind: 'work', by: 'Runner' })
})

test('a ticket from before any of this was recorded still gets a reason', () => {
  const stop = stopOf([ev(0, 'handback')])!
  expect(stop.reason).toBe('The team handed this back and left no reason.')
  expect(stop.by).toBe('Manager')
})

test('a reason is one sentence, without markdown, and never runs long', () => {
  expect(oneSentence('> **Not ready.** The `total` is wrong. And more.')).toBe('Not ready.')
  expect(oneSentence('### Findings\n\nThe total is wrong, see `basket.ts`. Second sentence.')).toBe('The total is wrong, see basket.ts.')
  expect(oneSentence('x'.repeat(400)).length).toBeLessThanOrEqual(240)
  expect(oneSentence('See v1.2 of the design. Then more.')).toBe('See v1.2 of the design.')
})

test('a failure of the factory between two tries does not break the count', () => {
  const failed = [ev(20, 'planned'), ev(21, 'failed', { by: 'runner', detail: 'Command failed: gh pr edit 4 --repo a/b\nGraphQL: API rate limit already exceeded for user ID 1.' })]
  expect(stopOf([...proofGap(0), ...failed, ...proofGap(30)])!.times).toBe(2)
})

test('a failed command gives the error it printed as the reason, not the command', () => {
  const stop = stopOf([ev(0, 'failed', { by: 'runner', detail: 'Command failed: gh pr create --repo a/b --title Long title --body-file /var/folders/x.md\nGraphQL: API rate limit already exceeded for user ID 1.' })])!
  expect(stop.reason).toBe('GraphQL: API rate limit already exceeded for user ID 1.')
})

test('a design to approve says that nothing is built until you answer', () => {
  expect(stopOf([ev(0, 'design', { role: 'UI designer', detail: 'Drawn. It waits for you to approve it before anything is built.' })])!.reason).toBe('The design is drawn, and nothing is built until you answer.')
})

test('the note on a card is the reason and what to do next', () => {
  expect(noteOf(stopOf(proofGap(0))!)).toBe('The proof is not complete: Not met: "npm run lint and the existing tests pass." Send it back to the team with what to change, or finish it yourself on the pull request.')
})

test('a note says when the same thing has stopped the ticket before', () => {
  expect(noteOf(stopOf([...proofGap(0), ...proofGap(30)])!)).toContain('It has stopped for this reason 2 times: sending it back as it is will not change that.')
})

test('a reminder names the ticket and says why it waits', () => {
  expect(waitLine(7, 'Basket total', stopOf(proofGap(0)))).toBe('#7 "Basket total": The proof is not complete: Not met: "npm run lint and the existing tests pass."')
  expect(waitLine(7, 'Basket total', undefined)).toBe('#7 "Basket total" (needs you)')
})

test('a handed-back ticket is worth another try by the team unless it stopped twice for the same reason or waits on a decision', () => {
  expect(worthAnotherTry(stopOf(proofGap(0)))).toBe(true)
  expect(worthAnotherTry(stopOf([...proofGap(0), ...proofGap(30)]))).toBe(false)
  expect(worthAnotherTry(stopOf([ev(0, 'handback', { detail: 'The developer reported:\n\n> Two instructions conflict, and a person has to decide which one stands.' })]))).toBe(false)
  // Nothing in the log to go on: as before, it gets its try.
  expect(worthAnotherTry(undefined)).toBe(true)
})
