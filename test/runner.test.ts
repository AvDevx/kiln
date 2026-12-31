// The factory runner, driven from outside: a stand-in GitHub, scripted agents
// and a throwaway repo. Each test checks what a person would see afterwards:
// the events in the log, and what was or was not done on GitHub.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { afterEach, expect, test } from 'bun:test'
import { BASE, CONFIG, everyonePasses, makeFactory, readyTicket, REPO_KEY, type Factory } from './harness/factory.ts'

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

test('a ticket that names a base branch is built on it, and its pull request goes to it', () => {
  factory = makeFactory({ issues: [readyTicket(1, { body: 'Tidy the line.\n\nBase branch: feat/edit-qty\n\n## Acceptance criteria\n\n- [ ] The line is tidy' })], stages: everyonePasses() })
  // The feature branch is on GitHub, one commit ahead of the repo's base branch.
  const git = (...a: string[]) => execFileSync('git', a, { cwd: factory.repoPath, stdio: 'pipe' })
  git('checkout', '--quiet', '-b', 'feat/edit-qty')
  writeFileSync(join(factory.repoPath, 'feature.txt'), 'only on the feature branch\n')
  git('add', '-A')
  git('commit', '--quiet', '-m', 'feature work')
  git('push', '--quiet', 'origin', 'feat/edit-qty')
  git('checkout', '--quiet', BASE)

  const run = factory.run()

  expect(run.code).toBe(0)
  expect(factory.agents().sandboxes[0]).toMatchObject({ branch: 'agent/issue-1', baseBranch: 'origin/feat/edit-qty' })
  expect(factory.repo().pulls[0]).toMatchObject({ head: 'agent/issue-1', base: 'feat/edit-qty' })
})

test('a ticket that names a base branch GitHub does not have is left alone, and says why', () => {
  factory = makeFactory({ issues: [readyTicket(1, { body: 'Base branch: feat/gone' })], stages: everyonePasses() })

  const run = factory.run()

  expect(run.output).toContain('it names the base branch feat/gone, which is not on GitHub')
  expect(factory.repo().pulls).toHaveLength(0)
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
  // The board shows what the agent is doing in plain words; the command itself is kept beside it.
  expect(steps[0]).toMatchObject({ text: 'Running the tests', raw: 'Bash bun test' })
  expect(steps[1]!.text).toBe('Calling a web address')
  expect(steps[1]!.raw).toContain('[hidden]')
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

test('a ticket that waits for something only you can do is left until you tick it off', () => {
  factory = makeFactory({ issues: [readyTicket(1)], stages: everyonePasses() })
  const file = join(factory.dir, 'home', 'state', 'chores.json')
  const chore = { id: 'g1:C1', feature: 'Gift wrapping', text: 'Create the courier API key.', done: false, blocks: [{ repo: REPO_KEY, number: 1 }], at: '2026-01-01T00:00:00.000Z' }
  mkdirSync(join(factory.dir, 'home', 'state'), { recursive: true })
  writeFileSync(file, JSON.stringify([chore]))

  const held = factory.run()
  expect(held.output).toMatch(/skip #1 .*waits for you: Create the courier API key\./)
  expect(factory.agents().runs).toEqual([])

  writeFileSync(file, JSON.stringify([{ ...chore, done: true }]))
  factory.run()
  expect(factory.repo().pulls).toHaveLength(1)
})

test('a published spec is never built as one piece, and its ticket is built with the spec to read', () => {
  factory = makeFactory({ issues: [readyTicket(1, { title: 'The spec' }), { ...readyTicket(2), parent: 'acme/demo#1' }], stages: everyonePasses() })

  const out = factory.run()

  expect(out.output).toMatch(/skip #1 .*a spec with 1 ticket under it/)
  expect(factory.repo().pulls.map((p) => p.head)).toEqual(['agent/issue-2'])
})

test('sent work back, the developer and the reviewer each carry on in the session they had', () => {
  factory = makeFactory({ issues: [readyTicket(1)], stages: { ...everyonePasses(), review: [{ verdict: 'changes', findings: 'The empty case is not handled.' }, { verdict: 'pass' }] } })

  factory.run()

  const runs = factory.agents().runs
  const of = (name: string) => runs.find((r) => r.name === name)
  // The first time round, nobody has a session to carry on from.
  expect(of('build-1')?.resumed).toBeUndefined()
  expect(of('review-1')?.resumed).toBeUndefined()
  expect(of('build-1-r2')?.resumed).toBe('session-of-build-1')
  expect(of('review-1-r2')?.resumed).toBe('session-of-review-1')
})

test('the workspace is set up while the manager plans, not after', () => {
  factory = makeFactory({ issues: [readyTicket(1)], stages: everyonePasses() })

  factory.run()

  const mine = factory.events().filter((e) => e.issue === 1)
  const at = (find: (e: (typeof mine)[number]) => boolean) => mine.findIndex(find)
  expect(at((e) => e.kind === 'wait' && e.what === 'sandbox')).toBeGreaterThanOrEqual(0)
  expect(at((e) => e.kind === 'wait' && e.what === 'sandbox')).toBeLessThan(at((e) => e.kind === 'planned'))
})

test('a run the board started does no housekeeping: merges and handed-back tickets are dealt with apart from it', () => {
  factory = makeFactory({ issues: [readyTicket(1), { ...readyTicket(2), labels: [HAND_BACK] }], stages: everyonePasses() })

  factory.run([], { KILN_TIDY: 'done' })

  const waits = factory.events().filter((e) => e.kind === 'wait').map((e) => e.what)
  expect(waits).not.toContain('merges')
  expect(waits).not.toContain('handbacks')
  expect(factory.events().some((e) => e.kind === 'assigned')).toBe(false)
  expect(factory.repo().pulls).toHaveLength(1)

  // The housekeeping run, which the board starts on its own, is where the manager decides on #2.
  factory.run(['--sync'])
  expect(factory.events().filter((e) => e.kind === 'assigned').map((e) => e.issue)).toEqual([2])
})

const workspace = (f: Factory, issue: number) => join(f.repoPath, '.sandcastle', 'worktrees', `agent-issue-${issue}`)

test('a ticket prepared ahead starts with nothing to install and no question to the manager', () => {
  factory = makeFactory({ issues: [readyTicket(1)], stages: everyonePasses() })

  // The housekeeping run, which the board starts on its own, prepares the ticket.
  factory.run(['--sync'])
  expect(factory.agents().sandboxes).toEqual([expect.objectContaining({ branch: 'agent/issue-1', installed: true, reused: false })])
  expect(factory.agents().asked).toBe(1)
  expect(factory.agents().runs).toEqual([])
  expect(existsSync(workspace(factory, 1))).toBe(true)

  // Preparing again changes nothing.
  factory.run(['--sync'])
  expect(factory.agents().sandboxes).toHaveLength(1)
  expect(factory.agents().asked).toBe(1)

  const out = factory.run([], { KILN_TIDY: 'done' })
  expect(factory.agents().sandboxes[1]).toMatchObject({ installed: false, reused: true })
  expect(factory.agents().asked).toBe(1)
  expect(factory.events().some((e) => e.kind === 'wait' && e.what === 'planning')).toBe(false)
  expect(out.output).toContain('using the plan the manager made ahead')
  expect(factory.repo().pulls).toHaveLength(1)
})

test('a plan made ahead is not used once the ticket has been rewritten', () => {
  factory = makeFactory({ issues: [readyTicket(1)], stages: everyonePasses() })
  factory.run(['--sync'])

  const file = join(factory.dir, 'github.json')
  const state = JSON.parse(readFileSync(file, 'utf8'))
  state.repos['acme/demo'].issues[0].body += '\n\nAlso handle the empty basket.'
  writeFileSync(file, JSON.stringify(state))

  factory.run([], { KILN_TIDY: 'done' })
  expect(factory.agents().asked).toBe(2)
})

test('a ticket keeps its workspace until it is merged or closed, and loses it then', () => {
  factory = makeFactory({ issues: [readyTicket(1)], stages: everyonePasses() })
  factory.run()
  expect(existsSync(workspace(factory, 1))).toBe(true)

  // Still open, with a pull request waiting: housekeeping leaves it.
  factory.run(['--sync'])
  expect(existsSync(workspace(factory, 1))).toBe(true)

  const file = join(factory.dir, 'github.json')
  const state = JSON.parse(readFileSync(file, 'utf8'))
  state.repos['acme/demo'].issues[0].state = 'closed'
  writeFileSync(file, JSON.stringify(state))
  factory.run(['--sync'])
  expect(existsSync(workspace(factory, 1))).toBe(false)
})

const designDir = (f: Factory, issue: number) => join(f.env.KILN_HOME!, 'state', 'designs', REPO_KEY, String(issue))

test('a clickable design stops the ticket for approval, even on a repo with no browser, and is marked as not checked in one', () => {
  factory = makeFactory({ issues: [readyTicket(1)], stages: { ...everyonePasses(), ui: { note: 'A totals row.', design: '<!doctype html><title>v1</title>' } } })

  factory.run()

  expect(factory.events().filter((e) => e.issue === 1).at(-1)).toMatchObject({ kind: 'design' })
  expect(factory.repo().pulls).toHaveLength(0)
  expect(readFileSync(join(designDir(factory, 1), 'v1.html'), 'utf8')).toContain('v1')
  const index = JSON.parse(readFileSync(join(designDir(factory, 1), 'index.json'), 'utf8'))
  expect(index.design).toEqual({ versions: [1], checked: false })
  expect(index.note).toBe('A totals row.')
})

test('a redrawn design is a new version, and the earlier one is kept to compare', () => {
  factory = makeFactory({ issues: [readyTicket(1)], stages: { ...everyonePasses(), ui: { note: 'A totals row.', design: '<title>a design</title>' } } })
  factory.run()
  // The person asks for changes, as the board records it.
  const review = join(factory.env.KILN_HOME!, 'state', 'design-reviews', REPO_KEY, '1.json')
  writeFileSync(review, JSON.stringify({ ...JSON.parse(readFileSync(review, 'utf8')), state: 'changes', changes: 'Make the total bold.' }))

  factory.run(['--issue', '1'])

  expect(existsSync(join(designDir(factory, 1), 'v1.html'))).toBe(true)
  expect(existsSync(join(designDir(factory, 1), 'v2.html'))).toBe(true)
  expect(JSON.parse(readFileSync(join(designDir(factory, 1), 'index.json'), 'utf8')).design.versions).toEqual([1, 2])
})

/** A feature's design as the board keeps it: the page, the person's answer, and the tickets that wait for it. */
function featureDesign(f: Factory, state: 'drawing' | 'waiting' | 'approved' | 'skipped', tickets: { number: number; screen: boolean }[]) {
  const home = f.env.KILN_HOME!
  const dir = join(home, 'state', 'designs', '_features', 'g1')
  mkdirSync(dir, { recursive: true })
  mkdirSync(join(home, 'state', 'design-reviews', '_features'), { recursive: true })
  if (state !== 'drawing') {
    writeFileSync(join(dir, 'v1.html'), '<title>the feature</title>')
    writeFileSync(join(dir, 'index.json'), JSON.stringify({ at: 'now', live: false, note: '', shots: [], design: { versions: [1], checked: false } }))
  }
  writeFileSync(join(dir, 'tickets.json'), JSON.stringify(tickets.map((t) => ({ repo: REPO_KEY, ...t }))))
  writeFileSync(join(home, 'state', 'design-reviews', '_features', 'g1.json'), JSON.stringify({ state, at: 'now', title: 'Discount codes', notes: ['Version 1: a code box above the total.'], ...(state === 'approved' ? { version: 1 } : {}) }))
  return dir
}

test('while a feature’s design waits for you, its screen ticket is left and its other tickets are built', () => {
  factory = makeFactory({ issues: [readyTicket(1), readyTicket(2)], stages: everyonePasses() })
  featureDesign(factory, 'waiting', [{ number: 1, screen: true }, { number: 2, screen: false }])

  const run = factory.run()

  expect(run.output).toContain('the design of its feature waits for you to approve it')
  const pulls = factory.repo().pulls
  expect(pulls.map((p) => p.head)).toEqual(['agent/issue-2'])
  expect(factory.agents().runs.some((r) => r.branch === 'agent/issue-1')).toBe(false)
})

test('a screen ticket is built to its feature’s approved design: the designer does not draw it again, and the developer and tester are given the design', () => {
  factory = makeFactory({ issues: [readyTicket(1)], stages: everyonePasses() })
  const dir = featureDesign(factory, 'approved', [{ number: 1, screen: true }])

  const run = factory.run()

  expect(run.code).toBe(0)
  expect(factory.repo().pulls).toHaveLength(1)
  const runs = factory.agents().runs
  expect(runs.some((r) => r.stage === 'ui')).toBe(false)
  expect(runs.find((r) => r.stage === 'build')).toMatchObject({ design: dir, featureNote: true })
  expect(runs.find((r) => r.stage === 'test')).toMatchObject({ design: dir })
  // The approved design is still there, untouched.
  expect(readFileSync(join(dir, 'v1.html'), 'utf8')).toContain('the feature')
})

test('a feature whose design you skipped is built with no design at all', () => {
  factory = makeFactory({ issues: [readyTicket(1)], stages: { ...everyonePasses(), ui: { note: 'A row.', design: '<title>drawn anyway</title>' } } })
  featureDesign(factory, 'skipped', [{ number: 1, screen: true }])

  factory.run()

  expect(factory.repo().pulls).toHaveLength(1)
  expect(factory.agents().runs.some((r) => r.stage === 'ui')).toBe(false)
})

// ---- Proof: what a pull request must carry before it is opened as ready ----

const CRITERIA = 'Add a delivery charge to `src/basket.ts`.\n\n## Acceptance criteria\n\n- [ ] The basket shows a delivery row\n- [ ] Orders of 50 or more have free delivery\n'
const withCriteria = (n: number) => ({ ...readyTicket(n), body: CRITERIA })
const proofOf = (f: Factory, issue = 1) => f.events().findLast((e) => e.issue === issue && e.kind === 'proof')?.proof

test('with a result for every criterion and checks that pass when the runner runs them, the pull request is ready and says so at the top', () => {
  factory = makeFactory({ issues: [withCriteria(1)], checks: ['true'], stages: { ...everyonePasses(), review: { verdict: 'pass', findings: 'Reads well.', criteria: '1 | met | basket.ts:14', riskiest: 'The rounding.' }, test: { verdict: 'pass', findings: 'Held.', criteria: '1 | met | bun test "delivery row"\n2 | not checked | needs an order of 50' } } })

  factory.run()

  const pull = factory.repo().pulls[0]!
  expect(pull.draft).toBe(false)
  expect(factory.agents().checked).toBe(1)
  expect(proofOf(factory)).toMatchObject({ missing: [], checks: [{ command: 'true', ok: true }], riskiest: 'The rounding.', criteria: [{ result: 'met', by: 'Tester' }, { result: 'not checked', how: 'needs an order of 50' }] })
  expect(pull.body).toContain('## Look at this first')
  expect(pull.body).toContain('`true` passed. The runner ran them itself after the last commit, with no agent.')
  expect(pull.body).toContain('| 1 | The basket shows a delivery row | ✅ Met | bun test "delivery row" _(tester)_ |')
  expect(pull.body).toContain('**Riskiest part:** The rounding.')
  // The scripted developer's file is not one the ticket named, nor beside one.
  expect(pull.body).toContain("**Outside the ticket's area:** `build-1.txt`")
})

test('a criterion nobody gave a result for makes the pull request a draft that says which one', () => {
  factory = makeFactory({ issues: [withCriteria(1)], stages: { ...everyonePasses(), test: { verdict: 'pass', findings: 'Held.', criteria: '1 | met | ran it' } } })

  factory.run()

  const { pulls, issues } = factory.repo()
  expect(pulls[0]!.draft).toBe(true)
  expect(pulls[0]!.body).toContain('No result for 1 of the ticket\'s 2 acceptance criteria: "Orders of 50 or more have free delivery"')
  expect(pulls[0]!.body).toContain('❔ No result')
  expect(issues[0]!.labels).toContain(HAND_BACK)
})

/** A check that passes on the base and fails once the scripted developer's file is there. */
const BROKE = 'test ! -f build-1.txt || { echo two tests failed; false; }'

test('checks that fail when the runner runs them make a draft, whatever the agents said', () => {
  factory = makeFactory({ issues: [readyTicket(1)], checks: ['true', BROKE], stages: everyonePasses() })

  factory.run()

  const pull = factory.repo().pulls[0]!
  expect(pull.draft).toBe(true)
  expect(pull.body).toContain(`The check \`${BROKE}\` failed when the runner ran it after the last commit`)
  expect(pull.body).toContain('two tests failed')
  expect(proofOf(factory)!.checks).toMatchObject([{ ok: true }, { ok: false, tail: 'two tests failed' }])
  // What the runner's checks printed is not left in the work.
  expect(factory.pushedBranches()).toContain('agent/issue-1')
})

// ---- Fewer stops: a check that found nothing, and a design on a routine ticket ----

const CHECK_PLAN = '{"design": false, "ui": false, "test": true, "check": true, "why": "It asks for existing work to be tried, not for code."}'
const heldUp = { ...everyonePasses(), test: { verdict: 'pass' as const, findings: 'Every step held.' } }

test('a check that found nothing and left nothing unchecked closes its own ticket', () => {
  factory = makeFactory({ issues: [readyTicket(1)], manager: CHECK_PLAN, stages: heldUp })

  factory.run()

  const issue = factory.repo().issues[0]!
  expect(issue.state).toBe('closed')
  expect(issue.labels).not.toContain(HAND_BACK)
  expect(issue.comments.map((c) => c.body).join('\n')).toContain('Everything the ticket lists was checked and nothing had to change.')
  expect(factory.events().filter((e) => e.issue === 1).map((e) => e.kind).slice(-2)).toEqual(['report', 'closed'])
  expect(factory.events().findLast((e) => e.kind === 'closed')!.detail).toBe('Checked: everything held. Closed by the runner.')
})

test('a check that could not check everything is left for you to read', () => {
  factory = makeFactory({ issues: [readyTicket(1)], manager: CHECK_PLAN, stages: { ...everyonePasses(), test: { verdict: 'unchecked', findings: 'The export needs a real printer.' } } })

  factory.run()

  const issue = factory.repo().issues[0]!
  expect(issue.state).toBe('open')
  expect(issue.labels).toContain(HAND_BACK)
  expect(factory.events().some((e) => e.kind === 'closed')).toBe(false)
})

test('a closed check ticket no longer carries the ready label, so reopening it does not start the check again', () => {
  factory = makeFactory({ issues: [readyTicket(1)], manager: CHECK_PLAN, stages: heldUp })

  factory.run()

  expect(factory.repo().issues[0]!.labels).not.toContain(READY)
})

test('a check whose tester never gave a verdict is not closed, and its report does not say everything held', () => {
  factory = makeFactory({ issues: [readyTicket(1)], manager: CHECK_PLAN, stages: { ...everyonePasses(), test: { findings: 'I looked at it.' } } })

  factory.run()

  const issue = factory.repo().issues[0]!
  expect(issue.state).toBe('open')
  expect(issue.labels).toContain(HAND_BACK)
  expect(issue.comments.map((c) => c.body).join('\n')).not.toContain('Everything the ticket lists was checked')
  expect(issue.comments.map((c) => c.body).join('\n')).toContain('gave no clear verdict')
})

test('a check that left one of the ticket\'s criteria without a result is not closed', () => {
  const listed = { ...readyTicket(1), body: 'Check the basket.\n\n## Acceptance criteria\n\n- [ ] The basket shows a delivery row\n- [ ] The total includes delivery' }
  factory = makeFactory({ issues: [listed], manager: CHECK_PLAN, stages: { ...everyonePasses(), test: { verdict: 'pass', findings: 'Held.', criteria: '1 | met | saw it' } } })

  factory.run()

  expect(factory.repo().issues[0]).toMatchObject({ state: 'open' })
  expect(factory.repo().issues[0]!.labels).toContain(HAND_BACK)
})

test('with the policy off, a clean check is left for you to read and close, as before', () => {
  factory = makeFactory({ issues: [readyTicket(1)], manager: CHECK_PLAN, stages: heldUp, policy: { closeCleanReports: false } })

  factory.run()

  expect(factory.repo().issues[0]).toMatchObject({ state: 'open' })
  expect(factory.repo().issues[0]!.labels).toContain(HAND_BACK)
})

const DRAWN = { ...everyonePasses(), ui: { note: 'A totals row.', design: '<!doctype html><title>v1</title>' } }
const routine = (n: number) => ({ ...readyTicket(n), body: 'Add a totals row.\n\nCriticality: routine. Display only.' })

test('when design approval follows criticality, a routine ticket is built to its design in the same run', () => {
  factory = makeFactory({ issues: [routine(1)], stages: DRAWN, policy: { designApproval: 'careful' } })

  factory.run()

  expect(factory.repo().pulls).toHaveLength(1)
  const design = factory.events().find((e) => e.issue === 1 && e.kind === 'design')!
  expect(design.detail).toBe('Drawn. Built without waiting for you: the ticket is rated routine.')
  const review = JSON.parse(readFileSync(join(factory.env.KILN_HOME!, 'state', 'design-reviews', REPO_KEY, '1.json'), 'utf8'))
  expect(review).toMatchObject({ state: 'approved', by: 'runner' })
})

test('a design built without waiting is never said to be approved by you', () => {
  factory = makeFactory({ issues: [routine(1)], stages: DRAWN, policy: { designApproval: 'careful' } })

  factory.run()

  const review = JSON.parse(readFileSync(join(factory.env.KILN_HOME!, 'state', 'design-reviews', REPO_KEY, '1.json'), 'utf8'))
  expect(review.by).toBe('runner')
  // Nothing is kept as the person's words, so no later run hands the team "what the person said when approving".
  expect(review.changes).toBeUndefined()
})

test('a design you asked to be redrawn waits for you again, even on a routine ticket', () => {
  factory = makeFactory({ issues: [routine(1)], stages: DRAWN })
  factory.run()
  const file = join(factory.env.KILN_HOME!, 'state', 'design-reviews', REPO_KEY, '1.json')
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), state: 'changes', changes: 'Make the total bold.' }))
  writeFileSync(join(factory.env.KILN_HOME!, 'kiln.config.json'), JSON.stringify({ ...JSON.parse(readFileSync(join(factory.env.KILN_HOME!, 'kiln.config.json'), 'utf8')), policy: { designApproval: 'careful' } }))

  factory.run()

  expect(factory.repo().pulls).toHaveLength(0)
  expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ state: 'waiting', round: 2 })
})

test('a ticket that is not rated routine still waits for you, whatever the policy', () => {
  factory = makeFactory({ issues: [readyTicket(1)], stages: DRAWN, policy: { designApproval: 'careful' } })

  factory.run()

  expect(factory.repo().pulls).toHaveLength(0)
  expect(factory.events().filter((e) => e.issue === 1).at(-1)).toMatchObject({ kind: 'design' })
})

test('by default every drawn design waits for you, a routine ticket\'s too', () => {
  factory = makeFactory({ issues: [routine(1)], stages: DRAWN })

  factory.run()

  expect(factory.repo().pulls).toHaveLength(0)
})

// ---- Recovery: a run that died partway, a gate that said nothing, and counting the tries ----

test('a run that failed after the developer committed is carried on by the next run, from those commits', () => {
  factory = makeFactory({ issues: [readyTicket(1)], stages: { ...everyonePasses(), review: { fail: 'the session was cut off' } } })
  const first = factory.run()
  expect(first.code).toBe(1)
  expect(factory.repo().pulls).toHaveLength(0)

  writeFileSync(join(factory.dir, 'agents.json'), JSON.stringify({ stages: everyonePasses() }))
  const second = factory.run()

  expect(second.output).not.toContain('skip #1')
  expect(second.code).toBe(0)
  expect(factory.repo().pulls).toMatchObject([{ head: 'agent/issue-1', draft: false }])
  const events = factory.events().filter((e) => e.issue === 1)
  expect(events.find((e) => e.kind === 'resumed')?.detail).toBe('Carried on from 1 commit an earlier run left on agent/issue-1.')
  // The developer is told the work is there, and both commits are in the pull request's branch.
  expect(factory.agents().runs.findLast((r) => r.stage === 'build')!.given!.FEEDBACK).toContain('An earlier run on this ticket stopped partway')
  const log = execFileSync('git', ['log', '--format=%s', `${BASE}..agent/issue-1`], { cwd: factory.repoPath, encoding: 'utf8' })
  expect(log.trim().split('\n')).toHaveLength(2)
})

test('a gate that gives no verdict is asked once more, and its answer then stands', () => {
  factory = makeFactory({ issues: [readyTicket(1)], stages: { ...everyonePasses(), review: [{ findings: 'I looked at it.' }, { verdict: 'pass', findings: 'Reads well.' }] } })

  factory.run()

  const pull = factory.repo().pulls[0]!
  expect(factory.agents().runs.filter((r) => r.stage === 'review')).toHaveLength(2)
  expect(pull.body).not.toContain('gave no clear verdict')
  expect(pull.draft).toBe(false)
})

test('a gate that gives no verdict twice is let through with a note, as before', () => {
  factory = makeFactory({ issues: [readyTicket(1)], stages: { ...everyonePasses(), review: { findings: 'I looked at it.' } } })

  factory.run()

  expect(factory.agents().runs.filter((r) => r.stage === 'review')).toHaveLength(2)
  expect(factory.repo().pulls[0]!.body).toContain('gave no clear verdict')
})

test('each try of a ticket is numbered, and the third is called the third', () => {
  factory = makeFactory({ issues: [readyTicket(1)], stages: { ...everyonePasses(), review: { verdict: 'changes', findings: 'The empty case is not handled.' } } })
  factory.run()
  factory.run(['--issue', '1', '--again'])
  factory.run(['--issue', '1', '--again'])

  const planned = factory.events().filter((e) => e.issue === 1 && e.kind === 'planned')
  expect(planned.map((e) => e.try)).toEqual([1, 2, 3])
  expect(planned[1]!.why).toContain('Second try')
  expect(planned[2]!.why).toContain('Try 3')
})

// ---- A check that already fails on the base branch is the repo's, not the ticket's ----

/** Put a file on the base branch, on GitHub's copy too. */
const onBase = (f: Factory, name: string, text: string) => {
  const git = (...a: string[]) => execFileSync('git', a, { cwd: f.repoPath, stdio: 'pipe' })
  writeFileSync(join(f.repoPath, name), text)
  git('add', '-A')
  git('commit', '--quiet', '-m', `add ${name}`)
  git('push', '--quiet', 'origin', BASE)
}
const CHECKED = (file: string) => ({ ...readyTicket(1), body: `Add a row.\n\n## Acceptance criteria\n\n- [ ] The basket shows a delivery row\n- [ ] \`bun ${file}\` passes` })
const saysNotMet = { ...everyonePasses(), test: { verdict: 'pass' as const, findings: 'Held.', criteria: '1 | met | ran it\n2 | not met | it fails, the developer says on the base too' } }

test('a check the ticket asks for that already fails on the base does not make a draft: the pull request says so and the repo is marked', () => {
  factory = makeFactory({ issues: [CHECKED('fails.ts')], stages: saysNotMet })
  onBase(factory, 'fails.ts', 'process.exit(1)\n')

  factory.run()

  const pull = factory.repo().pulls[0]!
  expect(pull.draft).toBe(false)
  expect(pull.body).toContain('**Already failing on the base:** `bun fails.ts`')
  expect(proofOf(factory)).toMatchObject({ missing: [], criteria: [{ result: 'met' }, { result: 'not checked', base: true, by: 'Runner' }] })
  expect(factory.events().filter((e) => e.kind === 'health')).toMatchObject([{ detail: `${BASE} is red before any ticket touches it: \`bun fails.ts\` fails.` }])
  expect(factory.repo().issues[0]!.labels).toContain(READY)
})

test('a check that passes on the base and fails on the ticket\'s branch makes a draft, whatever the tester said', () => {
  const passes = { ...everyonePasses(), test: { verdict: 'pass' as const, findings: 'Held.', criteria: '1 | met | ran it\n2 | met | ran it' } }
  factory = makeFactory({ issues: [CHECKED('guard.ts')], stages: passes })
  // Passes until the scripted developer's file is there.
  onBase(factory, 'guard.ts', "process.exit(require('node:fs').existsSync('build-1.txt') ? 1 : 0)\n")

  factory.run()

  expect(factory.repo().pulls[0]!.draft).toBe(true)
  expect(proofOf(factory)!.criteria[1]).toMatchObject({ result: 'not met', by: 'Runner' })
  expect(factory.events().some((e) => e.kind === 'health')).toBe(false)
})

test('when the install fails on the copy of the base, nothing is said about the base and the ticket answers for its check', () => {
  const passes = { ...everyonePasses(), test: { verdict: 'pass' as const, findings: 'Held.', criteria: '1 | met | ran it\n2 | met | ran it' } }
  // The install works everywhere but on the base copy, and the check needs what the install leaves.
  factory = makeFactory({ issues: [CHECKED('guard.ts')], stages: passes, install: 'test "$(git rev-parse --abbrev-ref HEAD)" != kiln/base-check && touch .installed' })
  onBase(factory, 'guard.ts', "const fs = require('node:fs'); process.exit(fs.existsSync('build-1.txt') || !fs.existsSync('.installed') ? 1 : 0)\n")
  onBase(factory, '.gitignore', '.installed\n')

  factory.run()

  expect(factory.repo().pulls[0]!.draft).toBe(true)
  expect(proofOf(factory)!.criteria[1]).toMatchObject({ result: 'not met', by: 'Runner' })
  expect(factory.events().some((e) => e.kind === 'health')).toBe(false)
})

test('the base is checked once per commit of the base, not once per ticket', () => {
  factory = makeFactory({ issues: [CHECKED('fails.ts'), { ...CHECKED('fails.ts'), number: 2, title: 'Ticket 2' }], stages: saysNotMet })
  onBase(factory, 'fails.ts', 'process.exit(1)\n')

  factory.run()

  // Each ticket's own branch is checked, and the base once for both.
  expect(factory.agents().checked).toBe(3)
  expect(factory.events().filter((e) => e.kind === 'health')).toHaveLength(1)
})

// ---- Cost: what was used is recorded, and the limits stop work ----

const BIG = { in: 1_000_000, out: 0 }
const everyoneUses = () => Object.fromEntries(Object.entries(everyonePasses()).map(([stage, step]) => [stage, { ...(step as object), usage: BIG }]))

test('each session’s usage is kept with its stage, and the manager’s own on a line of its own', () => {
  factory = makeFactory({ issues: [readyTicket(1)], stages: everyoneUses(), managerUsage: { in: 2000, out: 100, cacheRead: 0, cacheWrite: 0 } })

  factory.run()

  const events = factory.events()
  expect(events.filter((e) => e.kind === 'staged' && e.issue === 1).every((e) => e.usage?.in === 1_000_000)).toBe(true)
  expect(events.find((e) => e.kind === 'used')).toMatchObject({ what: 'manager', usage: { in: 2000, out: 100 } })
})

test('past the daily limit nothing new starts: the ticket in hand is finished and the next is left, with the reason', () => {
  factory = makeFactory({ issues: [readyTicket(1), readyTicket(2)], stages: everyoneUses(), limits: { daily: 3 } })

  const run = factory.run()

  expect(factory.repo().pulls.map((p) => p.head)).toEqual(['agent/issue-1'])
  expect(run.output).toContain("leave #2: Today's limit is reached")
  expect(factory.events().findLast((e) => e.issue === 2)).toMatchObject({ kind: 'skipped' })
  expect(factory.agents().runs.some((r) => r.branch === 'agent/issue-2')).toBe(false)
})

test('a ticket that passes the per-ticket limit stops before its next session and is handed to the person with what it used', () => {
  factory = makeFactory({ issues: [readyTicket(1)], stages: everyoneUses(), limits: { ticket: 5 } })

  factory.run()

  const { issues, pulls } = factory.repo()
  expect(pulls).toHaveLength(0)
  expect(issues[0]!.labels).toContain(HAND_BACK)
  expect(issues[0]!.comments.at(-1)!.body).toContain('This ticket passed its limit: about $6.00 used at list price')
  const last = factory.events().findLast((e) => e.issue === 1)!
  expect(last).toMatchObject({ kind: 'handback' })
  // Three sessions at $2 each reach $6; the fourth never starts.
  expect(factory.agents().runs).toHaveLength(3)
})

test('Claude’s own limit is a pause with the time it lifts: not a failure, and the ticket is not handed back', () => {
  factory = makeFactory({ issues: [readyTicket(1), readyTicket(2)], stages: { ...everyonePasses(), build: { fail: 'Claude AI usage limit reached|1900000000' } } })

  const run = factory.run()

  const events = factory.events()
  expect(events.find((e) => e.kind === 'paused')).toMatchObject({ issue: 1, until: new Date(1900000000_000).toISOString() })
  expect(events.some((e) => e.kind === 'failed' || e.kind === 'handback')).toBe(false)
  expect(run.code).toBe(0)
  const { issues } = factory.repo()
  expect(issues[0]!.labels).toContain(READY)
  // Nothing else is started while it holds.
  expect(factory.agents().runs.some((r) => r.branch === 'agent/issue-2')).toBe(false)
  expect(run.output).toContain("leave #2: Claude's own limit was reached")
})

test('work that passed but got no pull request is opened by the next run, and nothing is built again', () => {
  factory = makeFactory({ issues: [readyTicket(1)], stages: everyonePasses() })
  const githubFile = join(factory.dir, 'github.json')
  writeFileSync(githubFile, JSON.stringify({ ...factory.github(), refusePullRequests: 1 }))

  const first = factory.run()

  expect(first.code).toBe(1)
  expect(factory.repo().pulls).toHaveLength(0)
  expect(factory.pushedBranches()).toContain('agent/issue-1')
  expect(factory.events().filter((e) => e.issue === 1).at(-1)).toMatchObject({ kind: 'failed' })
  const sessions = factory.agents().runs.length

  const second = factory.run()

  expect(second.output).toContain('opening it now, building nothing again')
  expect(second.code).toBe(0)
  const { pulls } = factory.repo()
  expect(pulls).toHaveLength(1)
  expect(pulls[0]).toMatchObject({ head: 'agent/issue-1', base: BASE, draft: false, state: 'open' })
  expect(pulls[0]!.body).toContain('Closes #1')
  expect(factory.events().filter((e) => e.issue === 1).at(-1)).toMatchObject({ kind: 'pr', detail: pulls[0]!.url })
  expect(factory.agents().runs.length).toBe(sessions)

  // And once it is open, a third run leaves the ticket alone.
  expect(factory.run().output).not.toContain('opening it now')
  expect(factory.repo().pulls).toHaveLength(1)
})

test('a note about unopened work is not used once the branch has moved on from what the team passed', () => {
  factory = makeFactory({ issues: [readyTicket(1)], stages: everyonePasses() })
  writeFileSync(join(factory.dir, 'github.json'), JSON.stringify({ ...factory.github(), refusePullRequests: 1 }))
  factory.run()
  // Somebody commits on the branch after the team passed it.
  const git = (...a: string[]) => execFileSync('git', a, { cwd: factory!.repoPath, stdio: 'pipe' })
  git('update-ref', 'refs/heads/agent/issue-1', `${execFileSync('git', ['commit-tree', 'agent/issue-1^{tree}', '-p', 'agent/issue-1', '-m', 'by hand'], { cwd: factory.repoPath, encoding: 'utf8' }).trim()}`)

  const run = factory.run()

  // The note is for a commit that is no longer the branch's: the team reads what is there now and finishes it.
  expect(run.output).not.toContain('opening it now')
  expect(run.output).toContain('carrying on from 2 commits an earlier run left')
  expect(factory.repo().pulls).toHaveLength(1)
})

/** Put a comment on the test repo's first pull request, as a person would on GitHub. */
function commentOn(f: Factory, comments: { author: string; body: string; at?: string }[]): void {
  const state = f.github()
  state.repos[Object.keys(state.repos)[0]!]!.pulls[0]!.comments = comments
  writeFileSync(join(f.dir, 'github.json'), JSON.stringify(state, null, 2))
}
/** Change what the scripted agents do from the next run on. */
function script(f: Factory, stages: Record<string, unknown>): void {
  writeFileSync(join(f.dir, 'agents.json'), JSON.stringify({ stages }, null, 2))
}

test('a ticket sent back carries every point to the developer, and the pull request says what came of each', () => {
  factory = makeFactory({ issues: [readyTicket(1)], stages: everyonePasses() })
  expect(factory.run().code).toBe(0)
  commentOn(factory, [{ author: 'ana', body: 'Round half up, not down.' }, { author: 'ben', body: 'This name is unclear.', at: 'src/basket.ts:14' }])
  script(factory, { ...everyonePasses(), build: { commit: true, summary: 'Finished it.', points: '1 | done | the limit is now a setting\n2 | done | rounds half up, with a test\n3 | disagreed | the name is the glossary term' }, review: { verdict: 'pass', findings: 'Reads well.', points: '1 | confirmed | config.ts:3\n2 | confirmed | basket.test.ts\n3 | confirmed | GLOSSARY.md has it' } })

  const run = factory.run(['--issue', '1', '--again'], { KILN_SAY: 'Make the limit a setting.' })

  expect(run.code).toBe(0)
  const sessions = factory.agents().runs
  const developer = sessions.findLast((r) => r.stage === 'build')!.given!.FEEDBACK!
  // The person's own words come first, then each comment, each with its number and who wrote it.
  expect(developer).toContain('**Point 1**, from You')
  expect(developer).toContain('Make the limit a setting.')
  expect(developer).toContain('**Point 2**, from ana')
  expect(developer).toContain('**Point 3**, from ben, on src/basket.ts:14')
  // The reviewer is handed the same points with the developer's answers, to check them.
  const reviewer = sessions.findLast((r) => r.stage === 'review')!.given!.POINTS!
  expect(reviewer).toContain("The developer's answer: `disagreed`. the name is the glossary term")
  const { pulls, issues } = factory.repo()
  expect(pulls).toHaveLength(1)
  expect(pulls[0]!.body).toContain('## What was sent back')
  expect(pulls[0]!.body).toContain('| 2 | ana | Round half up, not down. | Done: rounds half up, with a test | Confirmed: basket.test.ts |')
  expect(pulls[0]!.body).toContain('| 3 | ben | This name is unclear. | Disagreed: the name is the glossary term |')
  expect(pulls[0]!.draft).toBe(false)
  expect(issues[0]!.labels).toContain(READY)
  const kept = factory.events().findLast((e) => e.kind === 'points')!
  expect(kept.points!.map((p) => p.answer)).toEqual(['done', 'done', 'disagreed'])
})

test('a point that contradicts the ticket is built neither way and stops the ticket for the person, with both sides', () => {
  factory = makeFactory({ issues: [readyTicket(1, { body: 'The limit is 30 seconds.\n\n## Acceptance criteria\n\n- [ ] The limit is 30 seconds' })], stages: { ...everyonePasses(), review: { verdict: 'pass', findings: 'Reads well.', criteria: '1 | met | limit.ts:2' } } })
  expect(factory.run().code).toBe(0)
  expect(factory.repo().pulls[0]!.draft).toBe(false)
  commentOn(factory, [{ author: 'ana', body: 'Make the limit 60 seconds.' }])
  script(factory, { ...everyonePasses(), build: { summary: 'Changed nothing for the limit.', points: '1 | conflict | asks for 60 seconds; the ticket says "The limit is 30 seconds"' }, review: { verdict: 'pass', findings: 'Reads well.', criteria: '1 | met | limit.ts:2', points: '1 | conflict | the ticket says 30 seconds, the comment 60' } })

  const run = factory.run(['--issue', '1', '--again'])

  expect(run.code).toBe(0)
  expect(run.output).toContain('a point that was sent back contradicts the ticket')
  const { pulls, issues } = factory.repo()
  expect(pulls[0]!.body).toContain('> **Not ready to merge.** A point that was sent back contradicts the ticket.')
  expect(pulls[0]!.body).toContain('**Point 1, from ana:** "Make the limit 60 seconds."')
  expect(pulls[0]!.body).toContain('**Against the ticket:** asks for 60 seconds; the ticket says "The limit is 30 seconds"')
  // It was ready before; now it is on the person's side of the board.
  expect(issues[0]!.labels).toContain(HAND_BACK)
  expect(issues[0]!.labels).not.toContain(READY)
  expect(factory.events().findLast((e) => e.kind === 'points')!.detail).toContain('contradicts the ticket')
})

test('a point the developer never answered is shown as having no answer', () => {
  factory = makeFactory({ issues: [readyTicket(1)], stages: everyonePasses() })
  expect(factory.run().code).toBe(0)
  commentOn(factory, [{ author: 'ana', body: 'Handle the empty list.' }])

  expect(factory.run(['--issue', '1', '--again']).code).toBe(0)

  const body = factory.repo().pulls[0]!.body
  expect(body).toContain('| 1 | ana | Handle the empty list. | **No answer** | Not checked |')
  expect(body).toContain('Point 1 of what was sent back has no answer the reviewer confirmed.')
})

/** A feature published from a session, as Kiln keeps it: its tickets by number. */
function publishedFeature(f: Factory, tickets: { number: number; title: string; check?: boolean }[]): void {
  const dir = join(f.dir, 'home', 'state', 'grills')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'f-test.json'), JSON.stringify({ id: 'f-test', card: 'Remove LPs from a lane', status: 'done', proposal: { tickets: tickets.map((t) => ({ id: `T${t.number}`, repo: REPO_KEY, title: t.title, body: '', blockedBy: [], waitsFor: [], ...t })), forYou: [] } }))
}

test('the reviewer of one ticket is told what the rest of its feature asks for', () => {
  factory = makeFactory({ issues: [readyTicket(1, { title: 'Serve the removal', body: 'Answer `not_attempted` for an LP the list did not reach.' }), readyTicket(2, { title: 'Show the removal' })], stages: everyonePasses() })
  publishedFeature(factory, [{ number: 1, title: 'Serve the removal' }, { number: 2, title: 'Show the removal' }])

  expect(factory.run(['--issue', '2']).code).toBe(0)

  const reviewer = factory.agents().runs.find((r) => r.stage === 'review')!.given!.FEATURE!
  expect(reviewer).toContain('one of 2 in the feature "Remove LPs from a lane"')
  expect(reviewer).toContain('acme/demo#1 "Serve the removal"')
  expect(reviewer).toContain('Answer `not_attempted` for an LP the list did not reach.')
  expect(reviewer).toContain('no pull request yet')
  // One ticket alone is not the whole feature: nothing is reviewed together yet.
  expect(factory.agents().studied ?? []).toHaveLength(0)
})

test('once every ticket of a feature that builds has a pull request, they are read together and what is found is kept for the person', () => {
  factory = makeFactory({ issues: [readyTicket(1, { title: 'Serve the removal' }), readyTicket(2, { title: 'Show the removal' }), readyTicket(3, { title: 'Check the removal', labels: [] })], stages: everyonePasses() })
  publishedFeature(factory, [{ number: 1, title: 'Serve the removal' }, { number: 2, title: 'Show the removal' }, { number: 3, title: 'Check the removal', check: true }])
  writeFileSync(join(factory.dir, 'agents.json'), JSON.stringify({ stages: everyonePasses(), featureReview: '```json\n{"verdict": "gaps", "summary": "The screen never shows an LP the list did not reach.", "findings": [{"repo": "demo", "issue": 2, "title": "not_attempted has no wording", "what": "The service answers not_attempted; the screen has no text for it.", "lost": "The user cannot tell which LPs are still in the lane."}]}\n```' }))

  const run = factory.run()

  expect(run.code).toBe(0)
  const studied = factory.agents().studied!
  expect(studied).toHaveLength(1)
  expect(studied[0]).toContain('acme/demo#1 "Serve the removal"')
  expect(studied[0]).toContain('acme/demo#2 "Show the removal"')
  const review = JSON.parse(readFileSync(join(factory.dir, 'home', 'state', 'feature-reviews', 'f-test.json'), 'utf8')) as { verdict: string; findings: { repo?: string; issue?: number; lost: string }[] }
  expect(review.verdict).toBe('gaps')
  expect(review.findings[0]).toMatchObject({ repo: 'demo', issue: 2, lost: 'The user cannot tell which LPs are still in the lane.' })
  expect(factory.events().findLast((e) => e.kind === 'feature-review')!.detail).toContain('found 1 thing for you to read: not_attempted has no wording')
  // Nothing was sent back by the review itself: both pull requests stand as the team left them.
  expect(factory.repo().pulls.map((p) => p.draft)).toEqual([false, false])
  // The same work is not read twice.
  factory.run(['--issue', '2', '--again'])
  expect(factory.agents().studied!.length).toBeLessThanOrEqual(2)
})
