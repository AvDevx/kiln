// What the factory used, the two limits, and the plan's own limit read as a pause.

import { expect, test } from 'bun:test'
import { dailyStop, estimate, figures, memberFigures, pausedUntil, planLimit, ticketFigures, ticketStop } from '../cost.ts'
import type { FactoryEvent } from '../state.ts'

const NOW = new Date(2026, 11, 18, 15, 0, 0)
const at = (h: number, day = 18) => new Date(2026, 11, day, h, 0, 0).toISOString()
const M = { in: 1_000_000, out: 0, cacheRead: 0, cacheWrite: 0 }
const staged = (issue: number, stage: string, role: string, round: number, usage = M, ts = at(10)): FactoryEvent => ({ ts, repo: 'app', kind: 'staged', issue, stage, role, round, usage })
const used = (what: string, usage = M, ts = at(11)): FactoryEvent => ({ ts, repo: 'app', kind: 'used', what, usage })

test('the estimate prices each kind of token at list price for the model, with cache reads far cheaper than new input', () => {
  expect(estimate({ in: 1_000_000, out: 1_000_000, cacheRead: 1_000_000, cacheWrite: 1_000_000 }, 'sonnet')).toBeCloseTo(2 + 10 + 0.1 + 2.5)
  expect(estimate(M, 'claude-opus-5-5')).toBeCloseTo(4)
  expect(estimate(M, 'claude-haiku-5-5')).toBeCloseTo(0.1)
  expect(estimate(M, 'something-new')).toBeCloseTo(2)
})

test('today’s figures keep the team’s work apart from the manager, prepared-ahead work and chats, and yesterday is its own day', () => {
  const f = figures([staged(1, 'build', 'Developer', 1), staged(1, 'review', 'Reviewer', 1), used('manager'), used('prepare'), used('chat'), staged(2, 'build', 'Developer', 1, M, at(10, 17))], 'sonnet', NOW)
  expect(f.today.team).toMatchObject({ tokens: 2_000_000, sessions: 2 })
  expect(f.today.team.dollars).toBeCloseTo(4)
  expect([f.today.manager.sessions, f.today.prepare.sessions, f.today.chat.sessions]).toEqual([1, 1, 1])
  expect(f.today.all.dollars).toBeCloseTo(10)
  expect(f.days.map((d) => [d.day, d.all.sessions, d.overhead.sessions])).toEqual([['2026-12-18', 5, 3], ['2026-12-17', 1, 0]])
})

test('usage by role, and what being sent back cost', () => {
  const f = figures([staged(1, 'build', 'Developer', 1), staged(1, 'review', 'Reviewer', 1), staged(1, 'build', 'Developer', 2), staged(1, 'review', 'Reviewer', 2)], 'sonnet', NOW)
  expect(f.roles.map((r) => [r.role, r.line.sessions])).toEqual([['Developer', 2], ['Reviewer', 2]])
  expect(f.sendBacks).toMatchObject({ sessions: 2, tokens: 2_000_000 })
  expect(f.firstRounds.sessions).toBe(2)
})

test('one ticket’s figures are its own stages, each with its line', () => {
  const t = ticketFigures([staged(1, 'build', 'Developer', 1), staged(2, 'build', 'Developer', 1), staged(1, 'test', 'Tester', 1), used('chat')], 'app', 1, 'sonnet')
  expect(t.all).toMatchObject({ sessions: 2, tokens: 2_000_000 })
  expect(t.stages.map((s) => s.role)).toEqual(['Developer', 'Tester'])
})

test('the daily limit stops new work once today’s usage reaches it, counting overhead too, and not before', () => {
  const events = [staged(1, 'build', 'Developer', 1), used('manager'), staged(9, 'build', 'Developer', 1, M, at(10, 17))]
  expect(dailyStop(events, { daily: 5 }, 'sonnet', NOW)).toBeUndefined()
  expect(dailyStop(events, { daily: 4 }, 'sonnet', NOW)).toContain("Today's limit is reached: about $4.00 used at list price, and the limit is $4.00.")
  expect(dailyStop(events, {}, 'sonnet', NOW)).toBeUndefined()
})

test('the per-ticket limit stops a ticket that has passed it, and says where it stopped', () => {
  const events = [staged(1, 'build', 'Developer', 1), staged(1, 'review', 'Reviewer', 1), staged(1, 'build', 'Developer', 2), staged(2, 'build', 'Developer', 1)]
  expect(ticketStop(events, 'app', 2, { ticket: 5 }, 'sonnet')).toBeUndefined()
  const why = ticketStop(events, 'app', 1, { ticket: 5 }, 'sonnet')!
  expect(why).toContain('about $6.00 used at list price (3,000,000 tokens) over 3 sessions')
  expect(why).toContain('It stopped after the developer, round 2.')
})

test('the plan’s own limit is told from a failure of the work, with the time it lifts', () => {
  expect(planLimit('npm ERR! install failed', NOW)).toBeUndefined()
  expect(planLimit('The tests failed: expected 3, got 4', NOW)).toBeUndefined()
  expect(planLimit('Claude AI usage limit reached|1797600000', NOW)).toEqual({ until: new Date(1797600000_000).toISOString(), guessed: false })
  expect(planLimit("You've hit your limit · resets 6pm", NOW)).toEqual({ until: new Date(2026, 11, 18, 18, 0, 0).toISOString(), guessed: false })
  // A time already past today is tomorrow's.
  expect(planLimit('usage limit reached, resets at 9:30 am', NOW)!.until).toBe(new Date(2026, 11, 19, 9, 30, 0).toISOString())
  expect(planLimit('{"usage_limit":{"resets_at":"2026-12-18T20:00:00Z"}}', NOW)).toEqual({ until: '2026-12-18T20:00:00.000Z', guessed: false })
  // No time given: an hour, and it says it is a guess.
  expect(planLimit('Usage limit reached.', NOW)).toEqual({ until: new Date(NOW.getTime() + 3_600_000).toISOString(), guessed: true })
})

test('a pause holds until its time, then is over', () => {
  const events: FactoryEvent[] = [{ ts: at(14), repo: 'app', kind: 'paused', issue: 1, until: at(18) }]
  expect(pausedUntil(events, NOW)).toBe(at(18))
  expect(pausedUntil(events, new Date(2026, 11, 18, 18, 0, 1))).toBeUndefined()
})

test('each member’s lifetime figures: developers by role, others by stage, the manager, the studio and the chats apart', () => {
  const f = memberFigures([staged(1, 'build', 'Developer 1', 1), staged(2, 'build', 'Developer 2', 1), staged(1, 'build', 'Developer 1', 2), staged(1, 'review', 'Reviewer', 1), used('manager'), used('prepare'), used('design'), used('chat')], 'sonnet')
  expect(f.byRole.get('Developer 1')!.sessions).toBe(2)
  expect(f.byRole.get('Developer 2')!.sessions).toBe(1)
  expect(f.byStage.get('review')!.sessions).toBe(1)
  expect(f.manager.sessions).toBe(2)
  expect(f.studio.sessions).toBe(1)
  expect(f.chats.sessions).toBe(1)
  expect(f.byRole.get('Developer 1')!.dollars).toBeCloseTo(2 * f.byRole.get('Developer 2')!.dollars)
})
