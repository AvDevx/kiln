// The one list of everything that waits for the person: grouped by what they have to do, oldest first, with why.

import { expect, test } from 'bun:test'
import { GROUP_TITLES, inboxOf, type InboxInput } from '../inbox.ts'
import type { Stop } from '../stop.ts'

const stop = (kind: Stop['kind'], more: Partial<Stop> = {}): Stop => ({ kind, by: 'Runner', reason: 'Because.', next: { do: 'send-back', text: 'Send it back.' }, since: '2026-01-02T00:00:00.000Z', times: 1, ...more })
const ticket = (number: number, more: Partial<InboxInput['tickets'][number]> = {}): InboxInput['tickets'][number] => ({ repo: 'app', github: 'acme/app', number, title: `Ticket ${number}`, stage: 'needs-you', ...more })
const input = (more: Partial<InboxInput> = {}): InboxInput => ({ tickets: [], grills: [], designs: [], reviews: [], chores: [], held: [], health: [], needs: {}, ...more })

test('with nothing pending the list is empty', () => {
  expect(inboxOf(input())).toEqual([])
  expect(inboxOf(input({ tickets: [ticket(1, { stage: 'merged' }), ticket(2, { stage: 'queued' }), ticket(3, { stage: 'building' })] }))).toEqual([])
})

test('a stopped ticket goes in the group for what its stop asks of the person, with the reason and a link to its page', () => {
  const kinds: [Stop['kind'], string][] = [['decision', 'decide'], ['work', 'decide'], ['design', 'approve'], ['unchecked', 'check'], ['environment', 'fix'], ['kiln', 'fix'], ['limit', 'fix'], ['report', 'read']]
  for (const [kind, group] of kinds) {
    const [item] = inboxOf(input({ tickets: [ticket(7, { stop: stop(kind, { reason: `Why ${kind}.` }) })] }))
    expect(item).toMatchObject({ group, why: `Why ${kind}.`, href: '#ticket/app/7', repo: 'app', issue: 7, since: '2026-01-02T00:00:00.000Z' })
    expect(item!.title).toBe('#7 Ticket 7')
  }
})

test('a ticket that has stopped before for the same reason says how many times', () => {
  expect(inboxOf(input({ tickets: [ticket(7, { stop: stop('work', { times: 3 }) })] }))[0]).toMatchObject({ times: 3 })
})

test('a handed-back ticket the log says nothing about is still listed, to decide', () => {
  expect(inboxOf(input({ tickets: [ticket(7, { since: '2026-01-03T00:00:00.000Z' })] }))[0]).toMatchObject({ group: 'decide', why: 'The team handed this to you and the log does not say why. Its pull request or its ticket on GitHub does.', since: '2026-01-03T00:00:00.000Z' })
})

test('a run that died and an agent that is stuck are things to fix, each with its one action', () => {
  const items = inboxOf(input({ tickets: [ticket(1, { stage: 'stopped', since: '2026-01-01T00:00:00.000Z' }), ticket(2, { stage: 'building', stuck: true, since: '2026-01-02T00:00:00.000Z' })] }))
  expect(items).toMatchObject([{ group: 'fix', issue: 1, action: 'Start it again' }, { group: 'fix', issue: 2, action: 'Restart the agent', why: 'The agent on it has taken no step for a long time.' }])
})

test('pull requests to review come in the order to merge them: the one other work is built on first, then the oldest', () => {
  const items = inboxOf(input({ tickets: [
    ticket(10, { stage: 'pr-open', pr: { number: 30, url: 'u30' }, since: '2026-01-01T00:00:00.000Z' }),
    ticket(11, { stage: 'pr-open', pr: { number: 31, url: 'u31' }, since: '2026-01-02T00:00:00.000Z' }),
    ticket(12, { stage: 'pr-open', pr: { number: 32, url: 'u32' }, waits: ['acme/app#11'], since: '2026-01-03T00:00:00.000Z' })
  ] }))
  expect(items.map((i) => [i.issue, i.order])).toEqual([[11, 1], [10, 2], [12, 3]])
  expect(items[0]).toMatchObject({ group: 'review', why: '1 other ticket is built on it, so it goes first.', action: 'Open PR #31' })
  expect(items[2]!.why).toBe('Built on #11: merge that one first.')
})

test('a grilling waits for an answer or a publish, and one whose turn failed is a thing to fix', () => {
  const items = inboxOf(input({ grills: [
    { id: 'g1', title: 'Gift wrap', state: 'questions', since: '2026-01-01T00:00:00.000Z' },
    { id: 'g2', title: 'Discounts', state: 'proposal', since: '2026-01-02T00:00:00.000Z' },
    { id: 'g3', title: 'Returns', state: 'failed', since: '2026-01-03T00:00:00.000Z', error: 'The board was restarted.' }
  ] }))
  expect(items).toMatchObject([
    { group: 'answer', href: '#grill/g1', action: 'Answer' },
    { group: 'answer', href: '#grill/g2', action: 'Look them over' },
    { group: 'fix', href: '#grill/g3', why: 'The board was restarted.' }
  ])
})

test('a feature design, a held request, a chore, a red base branch and a limit each have their place', () => {
  const items = inboxOf(input({
    designs: [{ id: 'g1', title: 'Gift wrap', since: '2026-01-01T00:00:00.000Z', screens: [4, 5] }],
    held: [{ id: 'h1', says: 'Rewrite ticket #4', at: '2026-01-01T00:00:00.000Z' }],
    chores: [{ id: 'g1:Y1', feature: 'Gift wrap', text: 'Deploy to staging.', at: '2026-01-01T00:00:00.000Z', blocks: [{ repo: 'app', number: 9 }] }],
    health: [{ repo: 'app', base: 'develop', sha: 'abc', at: '2026-01-01T00:00:00.000Z', ran: [{ command: 'npm test', ok: false }, { command: 'npm run lint', ok: true }] }, { repo: 'api', base: 'main', sha: 'def', at: '2026-01-01T00:00:00.000Z', ran: [{ command: 'go vet', ok: true }] }],
    hold: 'Today\'s limit is reached.'
  }))
  expect(items.map((i) => [i.group, i.id])).toEqual([['approve', 'held:h1'], ['approve', 'design:g1'], ['check', 'chore:g1:Y1'], ['fix', 'hold'], ['fix', 'health:app']])
  expect(items.find((i) => i.id === 'design:g1')).toMatchObject({ href: '#design/_features/g1', why: '#4, #5 wait for it.' })
  expect(items.find((i) => i.id === 'chore:g1:Y1')).toMatchObject({ title: 'Deploy to staging.', why: 'Only you can do this, for "Gift wrap". #9 waits for it.', action: 'I have done it' })
  expect(items.find((i) => i.id === 'health:app')).toMatchObject({ title: 'develop is red in app', why: '`npm test` fails before any ticket touches it. Tickets are not blamed for it, and nobody is fixing it.' })
})

test('what the manager left with the person is on the list once, with her words, not twice', () => {
  const items = inboxOf(input({ tickets: [ticket(7, { stop: stop('work') })], needs: { 'app#7': '#7 failed again after I tried it again once.', 'app#8': '#8 failed and it looks like the work itself.' } }))
  expect(items.map((i) => i.issue)).toEqual([7, 8])
  expect(items[1]).toMatchObject({ group: 'decide', why: '#8 failed and it looks like the work itself.', href: '#ticket/app/8' })
})

test('groups come in a fixed order, the oldest first inside each, and no row is cut', () => {
  const many = Array.from({ length: 20 }, (_, i) => ticket(i + 1, { stop: stop('decision', { since: `2026-01-${String(20 - i).padStart(2, '0')}T00:00:00.000Z` }) }))
  const items = inboxOf(input({ tickets: [...many, ticket(99, { stop: stop('design') })] }))
  expect(items).toHaveLength(21)
  expect(items[0]!.issue).toBe(20)
  expect(items.at(-1)!.group).toBe('approve')
  expect(Object.keys(GROUP_TITLES)).toEqual(['decide', 'approve', 'answer', 'check', 'fix', 'review', 'read'])
})

test('a review of a whole feature that found something is a thing to decide, on the ticket it is about', () => {
  const [item] = inboxOf(input({ reviews: [{ id: 'r1', title: 'Gift wrap', at: '2026-01-01T00:00:00.000Z', findings: 2, repo: 'app', issue: 4 }] }))
  expect(item).toMatchObject({ id: 'review:r1', group: 'decide', title: 'The review of "Gift wrap"', why: 'Every pull request of the feature was read together and 2 things were found. Read them and send back what should change.', href: '#ticket/app/4', action: 'Read the findings' })
})

test('a handed-back ticket whose log only knows a pull request was opened is not called passed', () => {
  const [item] = inboxOf(input({ tickets: [ticket(7, { stop: { kind: 'review', by: 'Manager', reason: 'The team passed this and opened its pull request.', next: { do: 'review', text: 'Review it.' }, since: '2026-01-02T00:00:00.000Z', times: 1 } })] }))
  expect(item).toMatchObject({ group: 'decide', why: 'The team handed this to you and the log does not say why. Its pull request or its ticket on GitHub does.' })
})

test('a grilling that asks in plain words, and a publish that stopped partway, are both on the list', () => {
  const items = inboxOf(input({ grills: [
    { id: 'g1', title: 'Gift wrap', state: 'asks', since: '2026-01-01T00:00:00.000Z' },
    { id: 'g2', title: 'Discounts', state: 'publish-failed', since: '2026-01-02T00:00:00.000Z', error: 'GitHub refused the third ticket.' }
  ] }))
  expect(items).toMatchObject([
    { group: 'answer', href: '#grill/g1', why: 'It is your move: the session wrote to you and waits for your answer.', action: 'Answer' },
    { group: 'fix', href: '#grill/g2', why: 'Publishing stopped partway: GitHub refused the third ticket. What was made is kept. Publish again to finish.', action: 'Publish again' }
  ])
})
