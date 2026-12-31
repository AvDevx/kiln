// What a person sends back, point by point: how the points are numbered, read back and shown.

import { expect, test } from 'bun:test'
import { conflictText, leftOpen, notYetSettled, numberedPoints, openIn, pointsFrom, pointsTable, pointsToCheck, raisedFrom, withAnswers, withChecks } from '../points.ts'

const raised = { said: 'Make the limit a setting.', open: 'The tester could not see the preview.', comments: [{ author: 'ana', body: 'Round half up.' }, { author: 'ben', body: '  ' }, { author: 'cy', body: 'Unclear name.', at: 'src/a.ts:3' }] }

test('the person’s own words come first, then what was left open, then each comment that says something', () => {
  const points = pointsFrom(raised)
  expect(points.map((p) => [p.n, p.from])).toEqual([[1, 'You'], [2, 'Left open by the first try'], [3, 'ana'], [4, 'cy']])
  expect(numberedPoints(points)).toContain('**Point 4**, from cy, on src/a.ts:3:\n\n> Unclear name.')
  expect(numberedPoints([])).toContain('Nothing was sent back')
})

test('the developer’s answers and the reviewer’s checks are matched to their points by number', () => {
  let points = withAnswers(pointsFrom(raised), '1 | done | config.ts:3\n- 2 | **Disagreed** | the preview needs a backend\n9 | done | no such point\n3 | maybe | not a word that counts')
  expect(points.map((p) => p.answer)).toEqual(['done', 'disagreed', undefined, undefined])
  points = withChecks(points, '1 | confirmed | seen in the diff\n2 | not done | a stub would have shown it')
  expect(points.map((p) => p.check)).toEqual(['confirmed', 'not done', undefined, undefined])
  // Unanswered, or answered and not found in the work: neither is settled.
  expect(openIn(points).map((p) => p.n)).toEqual([2, 3, 4])
  expect(pointsToCheck(points)).toContain("The developer's answer: `disagreed`. the preview needs a backend")
  expect(pointsToCheck(points)).toContain("The developer's answer: none given.")
})

test('a new answer from the developer clears the reviewer’s earlier word on that point', () => {
  let points = withChecks(withAnswers(pointsFrom(raised), '1 | done | first go'), '1 | not done | nothing changed')
  points = withAnswers(points, '1 | done | second go')
  expect(points[0]).toMatchObject({ answer: 'done', say: 'second go' })
  expect(points[0]!.check).toBeUndefined()
})

test('a conflict, from the developer or the reviewer, is put to the person with both sides', () => {
  const none = withAnswers(pointsFrom(raised), '1 | done | ok')
  expect(conflictText(none)).toBeUndefined()
  const byDeveloper = withAnswers(pointsFrom(raised), '3 | conflict | the ticket says "round down"')
  expect(conflictText(byDeveloper)).toContain('A point that was sent back contradicts the ticket.')
  expect(conflictText(byDeveloper)).toContain('**Point 3, from ana:** "Round half up."')
  expect(conflictText(byDeveloper)).toContain('**Against the ticket:** the ticket says "round down"')
  // The developer built it and said nothing; the reviewer caught it.
  const byReviewer = withChecks(withAnswers(pointsFrom(raised), '3 | done | rounds up now'), '3 | conflict | the ticket says "round down"; the diff rounds up')
  expect(conflictText(byReviewer)).toContain('the diff rounds up')
  expect(openIn(byReviewer).map((p) => p.n)).not.toContain(3)
})

test('the pull request’s table has a row for every point, and a pipe in a point does not break it', () => {
  const rows = pointsTable(withAnswers(pointsFrom({ comments: [{ author: 'ana', body: 'Use a | b\nnot a & b' }] }), '1 | done | swapped'))
  expect(rows).toContain('| 1 | ana | Use a \\| b not a & b | Done: swapped | Not checked |')
  expect(pointsTable([])).toEqual([])
})

test('what the first try left open is read from its pull request, and line comments keep their place', () => {
  expect(leftOpen('## Summary\n\nx\n\n## Unresolved\n\nThe preview was never seen.\n\n## Review\n\ny')).toBe('The preview was never seen.')
  expect(leftOpen('## Summary\n\nx')).toBeUndefined()
  expect(raisedFrom({ comments: [{ author: { login: 'ana' }, body: 'One' }], reviews: [{ author: { login: 'ben' }, body: '' }] }, [{ author: 'cy', body: 'Two', path: 'a.ts', line: 7 }])).toEqual([{ author: 'ana', body: 'One' }, { author: 'cy', body: 'Two', at: 'a.ts:7' }])
})

test('a comment the team answered and the reviewer confirmed is not sent again; one in conflict or unconfirmed is', () => {
  const comments = [{ author: 'ana', body: 'Round half up.' }, { author: 'ben', body: 'Name it.' }, { author: 'cy', body: 'Make it 60.' }]
  const earlier = withChecks(withAnswers(pointsFrom({ comments }), '1 | done | ok\n2 | done | ok\n3 | conflict | the ticket says 30'), '1 | confirmed | seen\n3 | conflict | 30 against 60')
  expect(notYetSettled(comments, earlier).map((c) => c.author)).toEqual(['ben', 'cy'])
  expect(notYetSettled(comments, undefined)).toHaveLength(3)
})
