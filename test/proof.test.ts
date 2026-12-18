// The proof rules, as a person would rely on them: what counts as a criterion, whose word stands, what is outside
// the ticket's area, and what stops a pull request from being opened as ready.

import { expect, test } from 'bun:test'
import { areaOf, changedFrom, criteriaOf, criteriaTable, lookFirst, mergeResults, missingFrom, outsideArea, resultsFrom } from '../proof.ts'

const TICKET = `Add a delivery charge.

## Acceptance criteria

- [ ] The basket shows a delivery row
- [ ] Orders of 50 or more have free delivery
- [x] The total includes delivery

## Notes

- [ ] not a criterion: tidy \`src/basket.ts\` and \`docs/\`
`

test('the criteria are the checklist under the acceptance heading, and every checklist item when there is no such heading', () => {
  expect(criteriaOf(TICKET)).toEqual(['The basket shows a delivery row', 'Orders of 50 or more have free delivery', 'The total includes delivery'])
  expect(criteriaOf('Do it.\n\n- [ ] One\n- [ ] Two')).toEqual(['One', 'Two'])
  expect(criteriaOf('Do thing 1.')).toEqual([])
})

test('a gate’s results are matched to the ticket’s criteria by number, and a line that fits none is left out', () => {
  const criteria = criteriaOf(TICKET)
  const got = resultsFrom('1 | met | test/basket.test.ts "shows delivery"\n2. | **Not met** | free delivery starts at 60\n3 | not verifiable | needs the live shop\n9 | met | no such criterion\n2 | maybe | no result', criteria, 'Tester')
  expect([...got.values()].map((c) => c.result)).toEqual(['met', 'not met', 'not checked'])
  expect(got.get(0)).toMatchObject({ how: 'test/basket.test.ts "shows delivery"', by: 'Tester' })
})

test('one gate’s failure stands over another’s pass, and a criterion nobody marked has no result', () => {
  const criteria = ['A', 'B', 'C']
  const merged = mergeResults(criteria, [resultsFrom('1 | not met | wrong sum\n2 | met | read it', criteria, 'Reviewer'), resultsFrom('1 | met | ran it\n2 | met | ran it', criteria, 'Tester')])
  expect(merged.map((c) => [c.result, c.by])).toEqual([['not met', 'Reviewer'], ['met', 'Tester'], [undefined, undefined]])
})

test('a pull request is ready only with a result for every criterion, none of them failed, and passing checks', () => {
  const met = { text: 'A', result: 'met' as const }
  expect(missingFrom({ criteria: [met, { text: 'B', result: 'not checked' }], checks: [{ command: 'bun test', ok: true }], changed: [] })).toEqual([])
  expect(missingFrom({ criteria: [], changed: [] })).toEqual([])
  expect(missingFrom({ criteria: [met, { text: 'B' }], changed: [] })).toEqual(['No result for 1 of the ticket\'s 2 acceptance criteria: "B"'])
  expect(missingFrom({ criteria: [{ text: 'A', result: 'not met' }], changed: [] })).toEqual(['Not met: "A"'])
  expect(missingFrom({ criteria: [met], checks: [{ command: 'bun test', ok: false }], changed: [] })).toEqual(['The check `bun test` failed when the runner ran it after the last commit'])
})

test('a file is outside the ticket’s area unless the ticket names it, its folder or a file beside it, or it is a test', () => {
  expect(areaOf(TICKET)).toEqual(['src/basket.ts', 'docs/'])
  const changed = ['src/basket.ts', 'src/delivery.ts', 'docs/guide/delivery.md', 'test/basket.test.ts', 'package.json', 'scripts/release.sh']
  expect(outsideArea(changed, areaOf(TICKET))).toEqual(['package.json', 'scripts/release.sh'])
  // A ticket that names nothing has no area, which is not the same as nothing being outside it.
  expect(outsideArea(changed, areaOf('Do thing 1.'))).toBeUndefined()
  // Words in backticks that are not paths are not an area.
  expect(areaOf('Call `total()` with `SAVE5` and run `bun test`.')).toEqual([])
})

test('the top of the pull request says what changed, what was not checked, the riskiest part and what is outside the area', () => {
  const changed = changedFrom('40\t2\tsrc/basket.ts\n3\t0\tpackage.json\n-\t-\tlogo.png')
  const proof = { criteria: [{ text: 'A', result: 'met' as const, how: 'bun test', by: 'Tester' }, { text: 'B', result: 'not checked' as const, how: 'needs a real card' }], checks: [{ command: 'bun test', ok: true }], changed, outside: ['package.json'], riskiest: 'The rounding in total().', missing: [] }
  const top = lookFirst(proof, { unchecked: [], boardLink: 'http://127.0.0.1:4180/#ticket/app/1' }).join('\n')
  expect(top).toContain('3 files, 43 lines added and 2 removed')
  expect(top).toContain('`bun test` passed. The runner ran them itself after the last commit, with no agent.')
  expect(top).toContain('**Not checked:** "B" (needs a real card)')
  expect(top).toContain('**Riskiest part:** The rounding in total().')
  expect(top).toContain("**Outside the ticket's area:** `package.json`")
  const table = criteriaTable(proof).join('\n')
  expect(table).toContain('| 1 | A | ✅ Met | bun test _(tester)_ |')
  expect(table).toContain('| 2 | B | ⚠️ Not checked | needs a real card |')
})
