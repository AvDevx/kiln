// What the manager does when nobody asked: two repairs, once each, then the ticket is the person's.
import { expect, test } from 'bun:test'
import { decide, freshMemory, type Now } from '../watch.ts'
import type { FactoryEvent } from '../state.ts'

let n = 0
const ev = (kind: FactoryEvent['kind'], more: Partial<FactoryEvent> = {}): FactoryEvent => ({ ts: '2026-12-18T10:00:00.000Z', n: ++n, repo: 'app', kind, pid: 1, by: 'runner', ...more })
const now = (more: Partial<Now> = {}): Now => ({ at: new Date('2026-12-18T12:00:00.000Z'), idle: false, ready: [], waiting: [], remindAfterMs: 4 * 3600_000, ...more })
/** A memory that has already had its first look, so what follows is news. */
const awake = (mode: 'asked' | 'watch' | 'build' = 'watch') => Object.assign(freshMemory(), { mode, seen: n })

test('what is already in the log when she starts watching is history: she does nothing about it', () => {
  const m = freshMemory()
  expect(decide([ev('failed', { issue: 12, detail: 'npm install failed' })], m, now())).toEqual([])
})

test('a failure that was not the work is tried again once, with the reason', () => {
  const m = awake()
  const steps = decide([ev('failed', { issue: 12, detail: 'Command failed (exit 1): npm install' })], m, now())
  expect(steps).toEqual([{ do: 'retry', repo: 'app', issue: 12, why: 'Tried #12 again: it failed for a reason that was not the work (Command failed (exit 1): npm install).' }])
})

test('when the repair does not hold she stops, leaves the ticket with the person and says what she tried', () => {
  const m = awake()
  decide([ev('failed', { issue: 12, detail: 'fetch failed' })], m, now())
  const steps = decide([ev('failed', { issue: 12, detail: 'fetch failed' })], m, now())
  expect(steps.map((s) => s.do)).toEqual(['needs', 'notify'])
  expect(m.needs['app#12']).toContain('failed again after I tried it again once')
  // And never a third time.
  expect(decide([ev('failed', { issue: 12, detail: 'fetch failed' })], m, now()).some((s) => s.do === 'retry')).toBe(false)
})

test('a failure that is the work itself is not tried again: it goes to the person', () => {
  const m = awake()
  const steps = decide([ev('failed', { issue: 12, detail: 'The tester found the total is wrong after 3 rounds' })], m, now())
  expect(steps.map((s) => s.do)).toEqual(['needs', 'notify'])
})

test('a failure about the login or the usage limit is not tried again', () => {
  const m = awake()
  expect(decide([ev('failed', { issue: 12, detail: 'Command failed: 401 OAuth token is invalid' })], m, now())[0]!.do).toBe('needs')
})

test('a stuck agent is restarted once', () => {
  const m = awake()
  expect(decide([ev('stuck', { issue: 7, pid: 4242, detail: 'no step for 12 min' })], m, now())[0]).toMatchObject({ do: 'restart', issue: 7, pid: 4242 })
  expect(decide([ev('stuck', { issue: 7, pid: 4243 })], m, now()).map((s) => s.do)).toEqual(['needs', 'notify'])
})

test('a ticket that reached a pull request may be repaired again later', () => {
  const m = awake()
  decide([ev('failed', { issue: 12, detail: 'fetch failed' })], m, now())
  decide([ev('pr', { issue: 12 })], m, now())
  expect(decide([ev('failed', { issue: 12, detail: 'fetch failed' })], m, now())[0]!.do).toBe('retry')
})

test('in "only when asked" she does nothing at all', () => {
  const m = awake('asked')
  expect(decide([ev('failed', { issue: 12, detail: 'npm install failed' }), ev('stuck', { issue: 7 })], m, now({ idle: true, ready: ['app'] }))).toEqual([])
})

test('she does not act on what she started herself failing to start', () => {
  const m = awake()
  expect(decide([ev('failed', { issue: 12, by: 'manager', detail: 'npm install failed' })], m, now())).toEqual([])
})

test('a hand-back and a fallback that needs the person are told; a fallback that does not is only noted', () => {
  const m = awake()
  const steps = decide([ev('handback', { issue: 3, detail: 'could not pass the tests' }), ev('fallback', { detail: 'The card was not updated.', did: 'The work went on.', act: false }), ev('fallback', { detail: 'No login.', did: 'Stopped.', act: true })], m, now())
  expect(steps.map((s) => s.do)).toEqual(['notify', 'note', 'note', 'notify'])
})

test('something that has waited on the person past the set time is told once', () => {
  const m = awake()
  const waiting = [{ key: 'design app#9', since: '2026-12-18T07:00:00.000Z', text: 'the design for #9' }, { key: 'design app#10', since: '2026-12-18T11:30:00.000Z', text: 'the design for #10' }]
  expect(decide([], m, now({ waiting }))).toEqual([{ do: 'notify', text: 'Still waiting for you: the design for #9' }])
  expect(decide([], m, now({ waiting }))).toEqual([])
})

test('in "keep building" she starts the next ready ticket when nothing is going, up to the day\'s limit, then says so once', () => {
  const m = Object.assign(awake('build'), { dailyStarts: 2 })
  const idle = now({ idle: true, ready: ['app'] })
  expect(decide([], m, now({ idle: false, ready: ['app'] }))).toEqual([])
  expect(decide([], m, idle)[0]).toMatchObject({ do: 'start', repo: 'app' })
  expect(decide([], m, idle)[0]).toMatchObject({ do: 'start' })
  expect(decide([], m, idle).map((s) => s.do)).toEqual(['notify'])
  expect(decide([], m, idle)).toEqual([])
  // In "watch" she never starts work on her own.
  expect(decide([], awake('watch'), idle)).toEqual([])
})

test('a ticket paused by Claude’s own limit is started again by itself when the limit lifts, in every mode, and it is not a repair', () => {
  for (const mode of ['asked', 'watch'] as const) {
    const m = awake(mode)
    const paused = ev('paused', { issue: 12, until: '2026-12-18T13:00:00.000Z' })
    expect(decide([paused], m, now({ idle: true }))).toEqual([])
    // Not yet at its time; then at its time but with a run going; then free.
    expect(decide([paused], m, now({ idle: true, at: new Date('2026-12-18T12:59:00.000Z') }))).toEqual([])
    expect(decide([paused], m, now({ idle: false, at: new Date('2026-12-18T13:01:00.000Z') }))).toEqual([])
    expect(decide([paused], m, now({ idle: true, at: new Date('2026-12-18T13:01:00.000Z') }))).toEqual([{ do: 'retry', repo: 'app', issue: 12, why: "Started #12 again: Claude's own limit has lifted. Nothing had failed." }])
    // Once.
    expect(decide([paused], m, now({ idle: true, at: new Date('2026-12-18T13:02:00.000Z') }))).toEqual([])
    expect(m.repairs).toEqual({})
  }
})

test('in keep building she starts nothing while a limit holds', () => {
  const m = awake('build')
  expect(decide([], m, now({ idle: true, ready: ['app'], hold: "Today's limit is reached." }))).toEqual([])
  expect(decide([], m, now({ idle: true, ready: ['app'] })).map((s) => s.do)).toEqual(['start'])
})

test('a ticket stopped by GitHub\'s request limit is left with the person as a limit, not as failed work', () => {
  const m = awake()
  const steps = decide([ev('failed', { issue: 31, detail: 'Command failed: gh pr create --repo o/r\nGraphQL: API rate limit already exceeded for user ID 1.' })], m, now())
  expect(steps.map((s) => s.do)).toEqual(['needs', 'notify'])
  expect(m.needs['app#31']).toContain("stopped on GitHub's request limit, not on the work")
  expect(m.needs['app#31']).not.toContain('looks like the work itself')
})

// ---- An incomplete proof goes to the developer once before it is the person's ----

const GAP = 'No result for 1 of the ticket\'s 2 acceptance criteria: "Orders of 50 or more have free delivery"'
const gap = (issue: number): FactoryEvent[] => [ev('planned', { issue }), ev('staged', { issue, stage: 'test', role: 'Tester', verdict: 'pass' }), ev('proof', { issue, proof: { criteria: [], changed: [], missing: [GAP] } }), ev('pr', { issue, detail: 'https://x/pull/3' })]

test('a pull request whose proof is not complete is sent to the developer once, with the reason', () => {
  const m = awake()
  const steps = decide(gap(12), m, now())
  expect(steps).toEqual([{ do: 'again', repo: 'app', issue: 12, why: `Sent #12 back to the developer once: The proof is not complete: ${GAP}` }])
})

test('when the proof is still not complete after that, it is left with the person and she says so', () => {
  const m = awake()
  const first = gap(12)
  decide(first, m, now())
  const steps = decide([...first, ...gap(12)], m, now())
  expect(steps.map((s) => s.do)).toEqual(['needs', 'notify'])
  expect(m.needs['app#12']).toContain('stopped again for the same reason after I sent it back once')
  expect(decide([...first, ...gap(12), ...gap(12)], m, now()).some((s) => s.do === 'again')).toBe(false)
})

test('a pull request with a complete proof is not sent anywhere', () => {
  const m = awake()
  expect(decide([ev('planned', { issue: 12 }), ev('proof', { issue: 12, proof: { criteria: [], changed: [], missing: [] } }), ev('pr', { issue: 12, detail: 'https://x/pull/3' })], m, now())).toEqual([])
})

test('in "only when asked" an incomplete proof is left as it is', () => {
  const m = awake('asked')
  expect(decide(gap(12), m, now())).toEqual([])
})
