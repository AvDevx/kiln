// What a session on the board may run: a grilling can read GitHub and nothing more.

import { afterAll, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'kiln-grill-'))
process.env.KILN_HOME = dir
const { CONFIG } = await import('./harness/factory.ts')
writeFileSync(join(dir, 'kiln.config.json'), JSON.stringify(CONFIG))
writeFileSync(join(dir, 'kiln.local.json'), JSON.stringify({ tracker: null, repos: {} }))
const { allowedTools, closeGrill, getGrill, openChat, replyGrill, stopGrill } = await import('../grill.ts')
const { useSessions } = await import('../sessions.ts')
const { fakeSessions } = await import('./fake-sessions.ts')
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const tools = (about?: Parameters<typeof allowedTools>[0]) => allowedTools(about).split(',')

test('a grilling session can read tickets and pull requests but has no way to create or change one', () => {
  const t = tools()
  expect(t).toContain('Bash(gh issue list:*)')
  expect(t).toContain('Bash(gh issue view:*)')
  expect(t).toContain('Bash(gh pr list:*)')
  // Any of these would let it publish: the whole of `gh issue`, the raw API, or the write subcommands.
  for (const door of ['Bash(gh issue:*)', 'Bash(gh api:*)', 'Bash(gh issue create:*)', 'Bash(gh issue edit:*)', 'Bash(gh label:*)', 'Bash(gh:*)', 'Bash']) expect(t).not.toContain(door)
})

test('a chat about a ticket can edit and comment on tickets, but cannot create one', () => {
  const t = tools({ kind: 'ticket', repo: 'app', number: 1, title: 'A ticket' })
  expect(t).toContain('Bash(gh issue edit:*)')
  expect(t).toContain('Bash(gh issue comment:*)')
  for (const door of ['Bash(gh issue:*)', 'Bash(gh api:*)', 'Bash(gh issue create:*)']) expect(t).not.toContain(door)
})

const MANAGER = { kind: 'mate', role: 'manager', title: 'Manager' } as const
const settle = () => new Promise((r) => setTimeout(r, 20))

test('a second message goes to the session that is already open: nothing is started again', async () => {
  const fake = fakeSessions((_, n) => `Answer ${n}.`)
  useSessions(fake)
  const chat = openChat(MANAGER)

  replyGrill(chat.id, 'Where is ticket 12?')
  await settle()
  replyGrill(chat.id, 'And 13?')
  await settle()

  expect(fake.opened).toHaveLength(1)
  // The first message carries what the session is told about itself; the second is only what was typed.
  expect(fake.opened[0]!.heard[0]).toContain('Where is ticket 12?')
  expect(fake.opened[0]!.heard[1]).toBe('And 13?')
  expect(getGrill(chat.id)!.turns.filter((t) => t.who === 'team').map((t) => t.text)).toEqual(['Answer 1.', 'Answer 2.'])
  expect(getGrill(chat.id)!.status).toBe('waiting')
  closeGrill(chat.id)
})

test('the answer shows on the page while it is still being written', async () => {
  const fake = fakeSessions(() => 'It is with the tester now.', true)
  useSessions(fake)
  const chat = openChat(MANAGER)

  replyGrill(chat.id, 'Where is ticket 12?')
  await settle()
  // The turn has not ended, and the words so far are already there.
  expect(getGrill(chat.id)!.status).toBe('working')
  expect(getGrill(chat.id)!.turns.at(-1)!.text).toBe('It is with the tester now.')

  fake.opened[0]!.finish()
  await settle()
  expect(getGrill(chat.id)!.status).toBe('waiting')
  closeGrill(chat.id)
})

test('stopping cuts the turn short and keeps the session, and what was written, for the next message', async () => {
  const fake = fakeSessions((_, n) => `Answer ${n}.`, true)
  useSessions(fake)
  const chat = openChat(MANAGER)
  replyGrill(chat.id, 'Tell me everything.')
  await settle()

  stopGrill(chat.id)
  await settle()

  expect(fake.opened[0]).toMatchObject({ interrupted: 1, closed: false })
  expect(getGrill(chat.id)!.status).toBe('waiting')
  expect(getGrill(chat.id)!.turns.at(-1)!.text).toBe('Answer 1.')
  closeGrill(chat.id)
  expect(fake.opened[0]!.closed).toBe(true)
})

test('a conversation whose session has gone is carried on from where it was, not started over', async () => {
  const fake = fakeSessions((_, n) => `Answer ${n}.`)
  useSessions(fake)
  const chat = openChat(MANAGER)
  replyGrill(chat.id, 'Where is ticket 12?')
  await settle()

  // As after a long quiet spell: the session ended on its own.
  fake.opened[0]!.closed = true
  replyGrill(chat.id, 'And 13?')
  await settle()

  expect(fake.opened).toHaveLength(2)
  expect(fake.opened[1]!.options.resume).toBe('session-1')
  expect(fake.opened[1]!.heard).toEqual(['And 13?'])
  closeGrill(chat.id)
})

test("the manager's chat alone gets the board's tools, and has no way to GitHub but through them", async () => {
  const fake = fakeSessions(() => 'Hello.')
  useSessions(fake)
  const { useBoard } = await import('../grill.ts')
  useBoard({ repos: () => ['app'], roles: () => ['developer'] } as never)
  const manager = openChat(MANAGER)
  const reviewer = openChat({ kind: 'mate', role: 'review', title: 'Reviewer' })
  replyGrill(manager.id, 'Hi')
  replyGrill(reviewer.id, 'Hi')
  await settle()

  const [hers, theirs] = fake.opened
  expect(hers!.options.tools!.map((t) => t.name)).toContain('change_tickets')
  expect(theirs!.options.tools).toBeUndefined()
  expect(hers!.options.allowedTools.filter((t) => /gh api|control\.ts/.test(t) || ['Write', 'Edit'].includes(t) || (/gh (issue|label)/.test(t) && !/gh (issue view|issue list|label list)/.test(t)))).toEqual([])
  closeGrill(manager.id)
  closeGrill(reviewer.id)
})

test('what she asks to do is kept with her chat, done only on a yes, and she is told the answer either way', async () => {
  const fake = fakeSessions((_, n) => `Answer ${n}.`)
  useSessions(fake)
  const { answerAsk, useBoard } = await import('../grill.ts')
  const closed: number[] = []
  useBoard({ repos: () => ['app'], roles: () => ['developer'], issue: () => ({ title: 'Old', body: 'old text', state: 'open' }), closeIssue: (_: string, n: number) => void closed.push(n), did: () => {} } as never)
  const chat = openChat(MANAGER)
  replyGrill(chat.id, 'Close 12 and 13, they are done another way.')
  await settle()
  const change = fake.opened[0]!.options.tools!.find((t) => t.name === 'change_tickets')!
  for (const issue of [12, 13]) await change.run({ repo: 'app', why: `Close #${issue}.`, changes: [{ do: 'close', issue, why: 'Done another way.' }] })
  const [first, second] = getGrill(chat.id)!.asks!
  expect(closed).toEqual([])

  expect(await answerAsk(chat.id, first!.id, true)).toBeUndefined()
  await settle()
  expect(closed).toEqual([12])
  expect(first!.state).toBe('yes')
  expect(fake.opened[0]!.heard.at(-1)).toContain('The user said yes on the page to: Close #12.')
  // A second click does nothing.
  expect(await answerAsk(chat.id, first!.id, true)).toBe('That was already answered.')

  expect(await answerAsk(chat.id, second!.id, false)).toBeUndefined()
  await settle()
  expect(closed).toEqual([12])
  expect(second!.state).toBe('no')
  expect(fake.opened[0]!.heard.at(-1)).toContain('The user said no')
  closeGrill(chat.id)
})

test('in the design studio the designer only reads and writes, and a page it writes becomes the next version', async () => {
  const { writeFileSync } = await import('node:fs')
  const { join } = await import('node:path')
  const { designDir, versionsIn } = await import('../studio.ts')
  const { repos } = await import('../config.ts')
  const key = 'app'
  ;(repos as Record<string, unknown>)[key] = { path: process.env.KILN_HOME, github: 'acme/app', baseBranch: 'main' }
  // The scripted designer writes a page on its second reply only.
  const fake = fakeSessions((_, n) => (n === 2 ? 'Made the total bold.' : 'It is a basket with a total.'))
  useSessions({ opened: fake.opened, open(options) { const s = fake.open(options); return { ...s, get closed() { return s.closed }, async send(text, hear) { if (fake.opened[0]!.heard.length === 1) writeFileSync(join(options.cwd, 'design.html'), '<p>bold</p>'); return s.send(text, hear) } } } } as never)
  const made: number[] = []
  const { onStudioVersion } = await import('../grill.ts')
  onStudioVersion((_, __, version) => void made.push(version))
  const chat = openChat({ kind: 'design', repo: key, number: 14, title: 'Basket' })

  replyGrill(chat.id, 'What is this screen?')
  await settle()
  expect(getGrill(chat.id)!.version).toBeUndefined()
  replyGrill(chat.id, 'Make the total bold.')
  await settle()

  expect(fake.opened[0]!.options.allowedTools).toEqual(['Read', 'Glob', 'Grep', 'Write', 'Edit'])
  expect(fake.opened[0]!.options.only).toEqual(['Read', 'Glob', 'Grep', 'Write', 'Edit'])
  expect(fake.opened[0]!.options.cwd).toBe(designDir(key, 14))
  expect(getGrill(chat.id)!.version).toBe(1)
  expect(versionsIn(designDir(key, 14))).toEqual([1])
  expect(made).toEqual([1])
  closeGrill(chat.id)
})

test('a grilling that proposes a ticket with a screen starts the designer on its own, and its screen tickets wait until the design is approved', async () => {
  const { writeFileSync } = await import('node:fs')
  const { join } = await import('node:path')
  const { designHold, featureDesignFor, featureReview, linkTickets, versionsIn, featureDir } = await import('../studio.ts')
  const { answerFeatureDesign, startGrill } = await import('../grill.ts')
  const { repos } = await import('../config.ts')
  ;(repos as Record<string, unknown>).app = { path: process.env.KILN_HOME, github: 'acme/app', baseBranch: 'main' }
  const proposal = { spec: { repo: 'app', title: 'Discount codes', body: 'A code takes money off.' }, tickets: [{ id: 'T1', repo: 'app', title: 'Code box in the basket', body: 'A box and a button.', screen: true }, { id: 'T2', repo: 'app', title: 'Work out the discount', body: 'Pure sums.' }] }
  const fake = fakeSessions((text) => (text.includes('You are the UI designer') ? 'A code box above the total.' : 'Here are the tickets.\n\n```kiln-proposal\n' + JSON.stringify(proposal) + '\n```'))
  useSessions({ opened: fake.opened, open(options) { const s = fake.open(options); return { ...s, get closed() { return s.closed }, async send(text, hear) { if (options.cwd.includes('_features')) writeFileSync(join(options.cwd, 'design.html'), '<p>basket</p>'); return s.send(text, hear) } } } } as never)

  const g = startGrill('Discount codes', 'app')
  await settle()
  await settle()

  // Nobody clicked: the designer was given the feature, told which ticket has a screen, and drew it.
  const designer = fake.opened.find((o) => o.options.cwd.includes('_features'))!
  expect(designer.heard[0]).toContain('Code box in the basket')
  expect(designer.heard[0]).not.toContain('Work out the discount')
  expect(designer.options.only).toEqual(['Read', 'Glob', 'Grep', 'Write', 'Edit'])
  expect(versionsIn(featureDir(g.id))).toEqual([1])
  expect(featureReview(g.id)).toMatchObject({ state: 'waiting', notes: ['Version 1: A code box above the total.'] })

  // Once published, only the ticket with a screen waits.
  linkTickets(g.id, [{ repo: 'app', number: 31, screen: true }, { repo: 'app', number: 32, screen: false }])
  expect(designHold('app', 31)).toBe('the design of its feature waits for you to approve it')
  expect(designHold('app', 32)).toBeUndefined()

  expect(answerFeatureDesign(g.id, 'approve')).toBeUndefined()
  expect(featureReview(g.id)).toMatchObject({ state: 'approved', version: 1 })
  expect(designHold('app', 31)).toBeUndefined()
  expect(featureDesignFor('app', 31)!.review.notes[0]).toContain('A code box')
  expect(answerFeatureDesign(g.id, 'approve')).toBe('There is no design waiting for your answer.')
  closeGrill(`f-${g.id}`)
  closeGrill(g.id)
})

test('a feature with no screen gets no designer; skipping a design lets its tickets go; asking draws one after all', async () => {
  const { designHold, featureReview, linkTickets } = await import('../studio.ts')
  const { answerFeatureDesign, startGrill } = await import('../grill.ts')
  const proposal = { tickets: [{ id: 'T1', repo: 'app', title: 'Work out the discount', body: 'Pure sums.' }] }
  const fake = fakeSessions((text) => (text.includes('You are the UI designer') ? 'Drawn.' : 'Tickets.\n\n```kiln-proposal\n' + JSON.stringify(proposal) + '\n```'))
  useSessions(fake)

  const g = startGrill('Sums only', 'app')
  await settle()
  await settle()
  expect(fake.opened).toHaveLength(1)
  expect(featureReview(g.id)).toBeUndefined()

  // The person overrules: a design after all.
  expect(answerFeatureDesign(g.id, 'ask')).toBeUndefined()
  await settle()
  expect(fake.opened).toHaveLength(2)
  linkTickets(g.id, [{ repo: 'app', number: 41, screen: true }])
  expect(designHold('app', 41)).toBeDefined()

  // And overrules again: no design, nothing waits.
  expect(answerFeatureDesign(g.id, 'skip')).toBeUndefined()
  expect(featureReview(g.id)!.state).toBe('skipped')
  expect(designHold('app', 41)).toBeUndefined()
  closeGrill(`f-${g.id}`)
  closeGrill(g.id)
})
