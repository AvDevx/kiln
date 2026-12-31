// What the pipeline manager tells the person when they come back, read from the log.
import { expect, test } from 'bun:test'
import { sinceThen } from '../catchup.ts'
import type { FactoryEvent } from '../state.ts'

const at = (minute: number) => `2026-12-22T10:${String(minute).padStart(2, '0')}:00.000Z`
const e = (minute: number, rest: Partial<FactoryEvent>): FactoryEvent => ({ ts: at(minute), pid: 1, repo: 'app', kind: 'action', ...rest })

test('only what happened after she last told the person is given', () => {
  const out = sinceThen([e(1, { by: 'manager', unasked: true, detail: 'old' }), e(5, { by: 'manager', unasked: true, detail: 'new' })], at(3))
  expect(out.managerDid.map((l) => l.text)).toEqual(['new'])
})

test('it is sorted into what the manager did unasked, what she did herself, and what came of the work', () => {
  const out = sinceThen(
    [
      e(1, { by: 'manager', unasked: true, issue: 12, detail: 'tried #12 again after a failed run' }),
      e(2, { by: 'pipeline', detail: 'looked at the board on a schedule', repo: '*' }),
      e(3, { by: 'person', detail: 'approved the design of #12' }),
      e(4, { kind: 'pr', issue: 12, detail: 'https://github.com/o/app/pull/30' }),
      e(5, { kind: 'handback', issue: 14, detail: 'the tests need a real device' }),
      e(6, { kind: 'stage', issue: 15, stage: 'build' }),
      e(7, { kind: 'fallback', detail: 'The manager could not be reached.', did: 'Every role was used.' })
    ],
    at(0)
  )
  expect(out.managerDid).toEqual([{ at: at(1), repo: 'app', issue: 12, text: 'tried #12 again after a failed run' }])
  expect(out.youDid).toEqual([{ at: at(2), text: 'looked at the board on a schedule' }])
  expect(out.happened.map((l) => l.text)).toEqual(['A pull request was opened: https://github.com/o/app/pull/30', 'The team handed it back: the tests need a real device', 'The manager could not be reached. Every role was used.'])
})

test('a long stretch is cut to the newest lines, and a long line is cut short', () => {
  const many = Array.from({ length: 45 }, (_, i) => e(i, { by: 'manager', unasked: true, detail: `did ${i}` }))
  const out = sinceThen([...many, e(50, { kind: 'failed', detail: 'x'.repeat(900) })], '2026-12-22T09:00:00.000Z')
  expect(out.managerDid).toHaveLength(30)
  expect(out.managerDid.at(-1)!.text).toBe('did 44')
  expect(out.happened[0]!.text.length).toBeLessThanOrEqual(320)
})
