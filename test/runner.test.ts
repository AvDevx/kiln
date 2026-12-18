// The factory runner, driven from outside: a stand-in GitHub, scripted agents
// and a throwaway repo. Each test checks what a person would see afterwards:
// the events in the log, and what was or was not done on GitHub.

import { afterEach, expect, test } from 'bun:test'
import { BASE, CONFIG, everyonePasses, makeFactory, readyTicket, type Factory } from './harness/factory.ts'

const READY = CONFIG.labels.ready
const HAND_BACK = CONFIG.labels.handBack

let factory: Factory | undefined
afterEach(() => {
  factory?.cleanup()
  factory = undefined
})

test('a ready ticket that every agent passes gets a pull request', () => {
  factory = makeFactory({ issues: [readyTicket(1)], stages: everyonePasses() })

  const run = factory.run()

  expect(run.output).toContain('pick #1')
  expect(run.code).toBe(0)
  const events = factory.events().filter((e) => e.issue === 1)
  expect(events.filter((e) => e.kind === 'stage').map((e) => e.stage)).toEqual(CONFIG.flow.map((s) => s.id))
  const { issues, pulls } = factory.repo()
  expect(pulls).toHaveLength(1)
  expect(pulls[0]).toMatchObject({ head: 'agent/issue-1', base: BASE, draft: false, state: 'open' })
  expect(events.at(-1)).toMatchObject({ kind: 'pr', detail: pulls[0]!.url })
  expect(factory.pushedBranches()).toContain('agent/issue-1')
  expect(issues[0]!.labels).toContain(READY)
})

test('a reviewer who keeps asking for changes ends in a draft pull request, handed back', () => {
  factory = makeFactory({ issues: [readyTicket(1)], stages: { ...everyonePasses(), review: { verdict: 'changes', findings: 'The empty case is not handled.' } } })

  const run = factory.run()

  expect(run.code).toBe(0)
  // The first pass, then one more for each send-back the config allows.
  const built = factory.events().filter((e) => e.kind === 'stage' && e.stage === 'build')
  expect(built.map((e) => e.round)).toEqual(Array.from({ length: CONFIG.team.sendBacks + 1 }, (_, i) => i + 1))
  const { issues, pulls } = factory.repo()
  expect(pulls).toHaveLength(1)
  expect(pulls[0]).toMatchObject({ head: 'agent/issue-1', draft: true })
  expect(issues[0]!.labels).toContain(HAND_BACK)
  expect(issues[0]!.labels).not.toContain(READY)
})

test('a developer who is blocked hands the ticket back with no pull request', () => {
  factory = makeFactory({ issues: [readyTicket(1)], stages: { ...everyonePasses(), build: { blocked: 'The ticket names a table that does not exist.' } } })

  const run = factory.run()

  expect(run.code).toBe(0)
  const { issues, pulls } = factory.repo()
  expect(pulls).toHaveLength(0)
  expect(issues[0]!.comments).toHaveLength(1)
  expect(issues[0]!.comments[0]!.body).toContain('The ticket names a table that does not exist.')
  expect(issues[0]!.labels).toContain(HAND_BACK)
  expect(issues[0]!.labels).not.toContain(READY)
  const events = factory.events()
  expect(events.some((e) => e.kind === 'handback' && e.issue === 1)).toBe(true)
  expect(events.some((e) => e.kind === 'pr')).toBe(false)
})

test('a dry run says what it would pick and changes nothing', () => {
  factory = makeFactory({ issues: [readyTicket(1)], stages: everyonePasses() })
  const before = factory.github()

  const run = factory.run(['--dry-run'])

  expect(run.output).toContain('pick #1')
  expect(run.code).toBe(0)
  expect(factory.github()).toEqual(before)
  expect(factory.events().filter((e) => e.kind === 'stage')).toEqual([])
  expect(factory.agents().runs).toEqual([])
  expect(factory.pushedBranches()).toEqual([BASE])
})

test('a ticket waits for its blocker to be built, then is built on top of it', () => {
  factory = makeFactory({ issues: [readyTicket(1), readyTicket(2, { blockedBy: [1] })], stages: everyonePasses() })

  // One ticket per run: the blocker is built, the ticket behind it is left alone.
  const first = factory.run(['--max', '1'])

  expect(first.code).toBe(0)
  expect(first.output).toMatch(/skip #2 .*blocked by #1, which is not built yet/)
  // Nothing was done to it. The log says only that it was looked at and left, and why.
  expect(factory.events().filter((e) => e.issue === 2).map((e) => e.kind)).toEqual(['skipped'])
  expect(factory.repo().pulls.map((p) => p.head)).toEqual(['agent/issue-1'])

  // The blocker now has a pull request the team passed. It is not merged, and that is enough.
  const second = factory.run(['--max', '1'])

  expect(second.code).toBe(0)
  expect(second.output).toContain('pick #2')
  expect(factory.events().some((e) => e.issue === 2 && e.kind === 'pr')).toBe(true)
  expect(factory.repo().pulls.find((p) => p.head === 'agent/issue-2')).toMatchObject({ base: 'agent/issue-1', draft: false })
})

test('a run records each slow step it takes, from start to end, under one run id', () => {
  factory = makeFactory({ issues: [readyTicket(1)], stages: everyonePasses() })

  factory.run()

  const events = factory.events()
  expect(events[0]).toMatchObject({ kind: 'run' })
  expect(events.at(-1)).toMatchObject({ kind: 'ran', verdict: 'ok' })
  expect(new Set(events.map((e) => e.run)).size).toBe(1)
  expect(events[0]!.run).toBeTruthy()
  // Every wait that started also ended.
  const waits = events.filter((e) => e.kind === 'wait').map((e) => e.what)
  expect(waits).toEqual(expect.arrayContaining(['merges', 'finding', 'planning', 'sandbox']))
  expect(events.filter((e) => e.kind === 'waited').map((e) => e.what).sort()).toEqual([...waits].sort())
  // The ticket's own waits name the ticket; the run's own do not.
  expect(events.find((e) => e.kind === 'wait' && e.what === 'sandbox')).toMatchObject({ issue: 1 })
  expect(events.find((e) => e.kind === 'wait' && e.what === 'merges')!.issue).toBeUndefined()
})

test('each tool call an agent makes is kept as a step, with nothing from .env in it', () => {
  factory = makeFactory({ issues: [readyTicket(1)], stages: { ...everyonePasses(), build: { commit: true, summary: 'Built it.', steps: ['Bash bun test', 'Bash curl -H "Authorization: not-a-real-token-for-tests" example.test'] } } })

  factory.run()

  const steps = factory.steps(1, 'build')
  expect(steps.map((s) => s.tool)).toEqual(['Bash', 'Bash'])
  expect(steps[0]!.text).toBe('Bash bun test')
  expect(steps[1]!.text).toContain('[hidden]')
  expect(JSON.stringify(steps)).not.toContain('not-a-real-token-for-tests')
  // Steps are kept apart from the main log.
  expect(JSON.stringify(factory.events())).not.toContain('Bash bun test')
})

test('a reviewer’s findings are kept in full when the work is sent back', () => {
  const findings = `The total is wrong for an empty basket. ${'More detail. '.repeat(60)}End of findings.`
  factory = makeFactory({ issues: [readyTicket(1)], stages: { ...everyonePasses(), review: [{ verdict: 'changes', findings }, { verdict: 'pass' }] } })

  factory.run()

  const sentBack = factory.events().find((e) => e.kind === 'staged' && e.stage === 'review' && e.verdict === 'changes')
  expect(sentBack!.detail).toContain('End of findings.')
})

test('a manager who cannot be reached is recorded, with what the factory did instead', () => {
  factory = makeFactory({ issues: [readyTicket(1)], stages: everyonePasses(), manager: 'I am not sure.' })

  factory.run()

  expect(factory.events().find((e) => e.kind === 'fallback' && e.issue === 1)).toMatchObject({ did: 'The whole team was put on the ticket.' })
})

test('a dry run records nothing', () => {
  factory = makeFactory({ issues: [readyTicket(1)], stages: everyonePasses() })

  factory.run(['--dry-run'])

  expect(factory.events()).toEqual([])
})

test('why a ticket was left is recorded once, not again on every run', () => {
  factory = makeFactory({ issues: [readyTicket(1, { assignees: ['someone-else'] })], stages: everyonePasses() })

  factory.run()
  factory.run()

  const skipped = factory.events().filter((e) => e.kind === 'skipped')
  expect(skipped).toHaveLength(1)
  expect(skipped[0]).toMatchObject({ issue: 1 })
  expect(skipped[0]!.detail).toBeTruthy()
})
