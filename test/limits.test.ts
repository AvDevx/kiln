// How long Kiln waits when GitHub says "too many requests".
import { expect, test } from 'bun:test'
import { about, changes, isRateLimit, waitFor } from '../limits.ts'

const NOW = Date.parse('2026-12-30T14:38:34.000Z')
const at = (iso: string) => Date.parse(iso) / 1000

test('what gh prints for either kind of limit is recognised, and an ordinary failure is not', () => {
  expect(isRateLimit('GraphQL: API rate limit already exceeded for user ID 15875795.')).toBe(true)
  expect(isRateLimit('HTTP 403: You have exceeded a secondary rate limit. Please wait a few minutes before you try again.')).toBe(true)
  expect(isRateLimit('HTTP 429: too many requests')).toBe(true)
  expect(isRateLimit('pull request create failed: GraphQL: was submitted too quickly (createPullRequest)')).toBe(true)
  expect(isRateLimit('HTTP 422: Validation Failed (a pull request already exists)')).toBe(false)
  expect(isRateLimit('could not resolve host: api.github.com')).toBe(false)
})

test('when an hourly allowance is used up, the wait runs until GitHub gives it back, and a little past', () => {
  const allowances = [{ remaining: 4935, reset: at('2026-12-30T15:33:08.000Z') }, { remaining: 0, reset: at('2026-12-30T14:56:46.000Z') }]
  expect(waitFor(allowances, 0, NOW)).toEqual({ ms: 18 * 60_000 + 12_000 + 5_000, known: true })
})

test('when both allowances are used up, the wait covers the later one', () => {
  const allowances = [{ remaining: 0, reset: at('2026-12-30T15:33:08.000Z') }, { remaining: 0, reset: at('2026-12-30T14:56:46.000Z') }]
  expect(waitFor(allowances, 3, NOW).ms).toBe(54 * 60_000 + 34_000 + 5_000)
})

test('when allowance is left, it is the short-burst limit: a minute, then twice as long each time, up to fifteen minutes', () => {
  const left = [{ remaining: 4935, reset: at('2026-12-30T15:33:08.000Z') }, { remaining: 3045, reset: at('2026-12-30T14:56:46.000Z') }]
  expect([0, 1, 2, 3, 4, 9].map((attempt) => waitFor(left, attempt, NOW))).toEqual([60_000, 120_000, 240_000, 480_000, 900_000, 900_000].map((ms) => ({ ms, known: false })))
})

test('when GitHub cannot be asked what is left, the wait is the same as for the short-burst limit', () => {
  expect(waitFor(undefined, 0, NOW)).toEqual({ ms: 60_000, known: false })
})

test('a reset already past still leaves the margin to wait', () => {
  expect(waitFor([{ remaining: 0, reset: at('2026-12-30T14:38:00.000Z') }], 0, NOW)).toEqual({ ms: 5_000, known: true })
})

test('only requests that change something on GitHub are spaced out', () => {
  expect(changes(['pr', 'create', '--repo', 'o/r'])).toBe(true)
  expect(changes(['issue', 'comment', '12', '--repo', 'o/r', '--body', 'x'])).toBe(true)
  expect(changes(['api', '-X', 'POST', 'repos/o/r/pulls'])).toBe(true)
  expect(changes(['api', 'repos/o/r/issues/12'])).toBe(false)
  expect(changes(['pr', 'list', '--repo', 'o/r', '--head', 'create'])).toBe(false)
  expect(changes(['api', 'graphql', '-f', 'query=query{viewer{login}}'])).toBe(false)
})

test('a wait is told in words a person reads', () => {
  expect(about(60_000)).toBe('about 60 seconds')
  expect(about(18 * 60_000 + 17_000)).toBe('about 18 minutes')
})
