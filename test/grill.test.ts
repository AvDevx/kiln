// What a session on the board may run: a grilling can read GitHub and nothing more.

import { afterAll, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'kiln-grill-'))
process.env.KILN_HOME = dir
const { CONFIG } = await import('./harness/factory.ts')
writeFileSync(join(dir, 'kiln.config.json'), JSON.stringify(CONFIG))
writeFileSync(join(dir, 'kiln.local.json'), JSON.stringify({ tracker: null, repos: {} }))
const { allowedTools, closeGrill, designFromApp, getGrill, openChat, proposeFromApp, publishProposal, replyGrill, stopGrill } = await import('../grill.ts')
const { heedCritical, parseDesignCall } = await import('../manager.ts')
const { featureDir, featureReview, saveFeatureReview, versionsIn } = await import('../studio.ts')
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

const MATE = { kind: 'mate', role: 'review', title: 'Reviewer' } as const
const settle = () => new Promise((r) => setTimeout(r, 20))

test('a second message goes to the session that is already open: nothing is started again', async () => {
  const fake = fakeSessions((_, n) => `Answer ${n}.`)
  useSessions(fake)
  const chat = openChat(MATE)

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
  const chat = openChat(MATE)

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
  const chat = openChat(MATE)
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
  const chat = openChat(MATE)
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

test('a feature gets a short name from its session, and the name the person gives it is kept over any other', async () => {
  const { nameOf, renameGrill, startGrill } = await import('../grill.ts')
  const { featureReview } = await import('../studio.ts')
  const { repos } = await import('../config.ts')
  ;(repos as Record<string, unknown>).app = { path: process.env.KILN_HOME, github: 'acme/app', baseBranch: 'main' }
  const idea = 'when a shopper has a code we should take money off the basket and it must work for percent codes and for fixed amounts and also expire'
  const proposal = { tickets: [{ id: 'T1', repo: 'app', title: 'Code box in the basket', body: 'A box and a button.', screen: true }] }
  const fake = fakeSessions((text, n) => (text.includes('You are the UI designer') ? 'Drawn.' : n === 1 ? 'KILN-NAME: "Discount codes at checkout."\n\nHere is what I found.' : 'KILN-NAME: Something else\n\nTickets.\n\n```kiln-proposal\n' + JSON.stringify(proposal) + '\n```'), true)
  useSessions(fake)

  // Before the session has said anything, the name is the start of what the person typed, cut at a word.
  expect(nameOf({ card: idea })).toBe('when a shopper has a code we should take money off the…')
  expect(nameOf({ card: 'AT-12' })).toBe('AT-12')
  const g = startGrill(idea, 'app')
  await settle()
  // The name shows as soon as it is written, and its line is never part of the message.
  expect(nameOf(g)).toBe('Discount codes at checkout')
  expect(g.turns.at(-1)!.text).toBe('Here is what I found.')
  fake.opened[0]!.finish()
  await settle()
  expect(g.turns.at(-1)!.text).toBe('Here is what I found.')
  // What the person typed is kept as it was: the session is carried on from it.
  expect(g.card).toBe(idea)

  expect(renameGrill(g.id, '  Promo   codes ')).toBeUndefined()
  expect(nameOf(g)).toBe('Promo codes')
  replyGrill(g.id, 'Go on.')
  await settle()
  fake.opened[0]!.finish()
  await settle()
  await settle()
  expect(nameOf(g)).toBe('Promo codes')
  // The design that was started for it carries the name the person gave.
  expect(featureReview(g.id)!.title).toBe('Promo codes')
  expect(renameGrill(g.id, 'Money off with a code')).toBeUndefined()
  expect(featureReview(g.id)!.title).toBe('Money off with a code')
  expect(getGrill(`f-${g.id}`)!.card).toBe('Design for Money off with a code')

  expect(renameGrill(g.id, '   ')).toBe('Give it a name.')
  expect(renameGrill('nobody', 'A name')).toBe('No such session.')
  expect(renameGrill(openChat(MATE).id, 'A name')).toBe('Only a feature can be renamed.')
  for (const s of fake.opened) s.finish()
  closeGrill(`f-${g.id}`)
  closeGrill(g.id)
})

test('a session that gave no name takes the title of what it proposes', async () => {
  const { nameOf, startGrill } = await import('../grill.ts')
  const proposal = { spec: { repo: 'app', title: 'Gift wrapping', body: 'Wrap it.' }, tickets: [{ id: 'T1', repo: 'app', title: 'A wrap option', body: 'A tick box.' }, { id: 'T2', repo: 'app', title: 'Charge for wrap', body: 'Sums.' }] }
  useSessions(fakeSessions(() => 'Tickets.\n\n```kiln-proposal\n' + JSON.stringify(proposal) + '\n```'))
  const g = startGrill('let people pay a little more to have the parcel wrapped, with a note inside it', 'app')
  await settle()
  await settle()
  expect(nameOf(g)).toBe('Gift wrapping')
  closeGrill(g.id)
})

test('a message can carry pictures: the session gets them, the conversation keeps them, and closing it removes them', async () => {
  const { grillImage } = await import('../grill.ts')
  const fake = fakeSessions(() => 'I see it.')
  useSessions(fake)
  const png = { type: 'image/png', data: Buffer.from('not really a png').toString('base64') }
  const chat = openChat({ kind: 'mate', role: 'review', title: 'Reviewer' })

  // What cannot be sent is refused in plain words, and nothing reaches the session.
  expect(replyGrill(chat.id, 'look', [{ type: 'image/svg+xml', data: png.data }])).toMatch(/PNG, JPEG, GIF and WebP/)
  expect(replyGrill(chat.id, 'look', Array(6).fill(png))).toMatch(/5 pictures at most/)
  expect(replyGrill(chat.id, 'look', [{ type: 'image/png', data: 'A'.repeat(7_000_000) }])).toMatch(/5 MB at most/)
  expect(fake.opened).toHaveLength(0)

  // Pictures alone are a message.
  expect(replyGrill(chat.id, '', [png])).toBeUndefined()
  await settle()
  expect(fake.opened[0]!.seen[0]).toEqual([png])
  const kept = getGrill(chat.id)!.turns[0]!.images!
  expect(kept).toHaveLength(1)
  const file = grillImage(chat.id, kept[0]!)!
  expect(file.type).toBe('image/png')
  expect(readFileSync(file.file).toString()).toBe('not really a png')
  // A name that climbs out of the folder finds nothing.
  expect(grillImage(chat.id, '../' + kept[0]!)).toBeUndefined()

  // A message without pictures sends none.
  expect(replyGrill(chat.id, 'thanks')).toBeUndefined()
  await settle()
  expect(fake.opened[0]!.seen[1]).toEqual([])

  closeGrill(chat.id)
  expect(existsSync(file.file)).toBe(false)
})

// ---------------------------------------------------------------------------
// A feature grilled in the Claude app
// ---------------------------------------------------------------------------

const sent = (more: object = {}) => ({ tickets: [{ id: 'T1', repo: 'app', title: 'Reorder a past basket', body: 'Build it.', blockedBy: [], waitsFor: [], criticality: 'careful', criticalityWhy: 'It writes orders.', ...more }], forYou: [] })

test('a feature sent from the Claude app is a record on the board with its proposal, and nothing is published', () => {
  const out = proposeFromApp({ idea: 'Reorder a past basket', summary: 'Already half built in the app.', proposal: sent({ repo: 'nowhere' }) }, 'Ava') as { id: string; problems: string[] }
  const g = getGrill(out.id)!
  expect(g).toMatchObject({ from: 'app', status: 'waiting', card: 'Reorder a past basket' })
  expect(g.proposal!.tickets[0]).toMatchObject({ title: 'Reorder a past basket', criticality: 'careful' })
  expect(g.turns.at(-1)!.text).toContain('**Ava, from the Claude app:**')
  expect(g.published).toBeUndefined()
  // The board has no repo by that name, so it says the proposal cannot be published, and Publish holds to it.
  expect(out.problems.join(' ')).toContain('names a repo the board does not have')
  expect(publishProposal(out.id)).toContain('names a repo the board does not have')
  // Nobody is behind it to answer a message.
  expect(replyGrill(out.id, 'fewer tickets')).toContain('Claude app')
  closeGrill(out.id)
})

test('sent again with its id it replaces the proposal; a missing rating is a problem; another session cannot be replaced', () => {
  const first = proposeFromApp({ idea: 'Gift notes', summary: 'One.', proposal: sent() }, 'Ava') as { id: string; problems: string[] }
  const again = proposeFromApp({ id: first.id, idea: 'Gift notes', summary: 'Two.', proposal: sent({ title: 'Gift notes at checkout', criticality: undefined }) }, 'Ava') as { id: string; problems: string[] }
  expect(again.id).toBe(first.id)
  expect(getGrill(first.id)!.proposal!.tickets[0]!.title).toBe('Gift notes at checkout')
  expect(again.problems.join(' ')).toContain('has no criticality')
  expect(getGrill(first.id)!.turns.map((t) => t.text)).toEqual(['**Ava, from the Claude app:**\n\nTwo.'])
  expect(proposeFromApp({ id: 'nope', idea: 'x', summary: 'x', proposal: sent() }, 'Ava')).toMatchObject({ error: expect.stringContaining('no feature with the id') })
  const chat = openChat({ kind: 'mate', role: 'tester', title: 'Tester' })
  expect(proposeFromApp({ id: chat.id, idea: 'x', summary: 'x', proposal: sent() }, 'Ava')).toMatchObject({ error: expect.stringContaining('cannot be replaced') })
  expect(proposeFromApp({ idea: 'x', summary: 'x', proposal: { tickets: [] } }, 'Ava')).toMatchObject({ error: expect.stringContaining('at least one ticket') })
  closeGrill(first.id); closeGrill(chat.id)
})

test('a critical ticket keeps the roles marked for critical work, whatever was planned', () => {
  const optional = [{ id: 'design', role: 'Architect', critical: true }, { id: 'ui', role: 'UI designer' }, { id: 'test', role: 'Tester', critical: true }]
  const plan = { use: { design: false, ui: false, test: true }, why: 'A small change.' }
  expect(heedCritical(plan, false, optional)).toBe(plan)
  const kept = heedCritical(plan, true, optional)
  expect(kept.use).toEqual({ design: true, ui: false, test: true })
  expect(kept.why).toBe('A small change. The ticket is rated critical, so the architect was added.')
})

test('a design made in the Claude app becomes the feature\'s design, waiting for the person; a page that loads something is refused', () => {
  const f = proposeFromApp({ idea: 'Gift wrap', summary: 'One.', proposal: sent({ screen: true }) }, 'Ava') as { id: string }
  expect(designFromApp(f.id, '<main><img src="https://example.com/a.png"></main>', 'x')).toMatchObject({ problems: [expect.stringContaining('picture or media')] })
  expect(versionsIn(featureDir(f.id))).toEqual([])
  expect(featureReview(f.id)).toBeUndefined()

  expect(designFromApp(f.id, '<main>Gift wrap, v1</main>', 'One screen with a tick box.')).toEqual({ version: 1 })
  expect(readFileSync(join(featureDir(f.id), 'v1.html'), 'utf8')).toBe('<main>Gift wrap, v1</main>')
  expect(featureReview(f.id)).toMatchObject({ state: 'waiting', title: 'Reorder a past basket', notes: ['Version 1, made in the Claude app: One screen with a tick box.'] })
  // The same page again is not a new version; a changed one is, and the notes of both are kept.
  expect(designFromApp(f.id, '<main>Gift wrap, v1</main>', 'again')).toMatchObject({ error: expect.stringContaining('same as the latest') })
  expect(designFromApp(f.id, '<main>Gift wrap, v2</main>', 'Now with a price.')).toEqual({ version: 2 })
  expect(featureReview(f.id)!.notes.length).toBe(2)

  // Once the person approved it, it is theirs.
  saveFeatureReview(f.id, { ...featureReview(f.id)!, state: 'approved', version: 2 })
  expect(designFromApp(f.id, '<main>v3</main>', 'x')).toMatchObject({ error: expect.stringContaining('approved') })
  expect(designFromApp('nope', '<main></main>', 'x')).toMatchObject({ error: expect.stringContaining('no feature with the id') })
  closeGrill(f.id)
})

test('the manager\'s call on a design: a clear no is a no, and anything unclear means it is drawn', () => {
  expect(parseDesignCall('{"design": false, "why": "One label changes."}')).toEqual({ draw: false, why: 'One label changes.' })
  expect(parseDesignCall('Sure: {"design": true, "why": "A new screen."}')).toEqual({ draw: true, why: 'A new screen.' })
  expect(parseDesignCall(undefined)).toMatchObject({ draw: true, unreached: true })
  expect(parseDesignCall('{"design": "no"}')).toMatchObject({ draw: true, unreached: true })
})

// ---- Four questions a round, and each answer kept with its question ----

test('a round shows at most four questions, and says how many were held back', async () => {
  const { splitQuestions, QUESTIONS_MOST } = await import('../grill.ts')
  const six = Array.from({ length: 6 }, (_, i) => ({ id: `Q${i + 1}`, title: `Question ${i + 1}?`, options: [{ label: 'Yes' }, { label: 'No' }] }))
  const out = splitQuestions('What I found.\n\n```kiln-questions\n' + JSON.stringify(six) + '\n```')
  expect(QUESTIONS_MOST).toBe(4)
  expect(out.questions!.map((q) => q.id)).toEqual(['Q1', 'Q2', 'Q3', 'Q4'])
  expect(out.held).toBe(2)
  // Four or fewer: nothing is held.
  expect(splitQuestions('```kiln-questions\n' + JSON.stringify(six.slice(0, 4)) + '\n```').held).toBeUndefined()
})

test('an answer is kept with the question it answers, whatever the person typed after it', async () => {
  const { answersTo } = await import('../grill.ts')
  const questions = [{ id: 'Q1', title: 'Who may remove a lane?', options: [{ label: 'Yes' }] }, { id: 'Q2', title: 'Keep the old route?', options: [{ label: 'No' }] }, { id: 'Q3', title: 'Unanswered?', options: [] }]
  expect(answersTo(questions, 'Q1: Yes — but only for admins\nQ2: No\nAnd one more thing.')).toEqual([{ title: 'Who may remove a lane?', answer: 'Yes — but only for admins' }, { title: 'Keep the old route?', answer: 'No' }])
  // The page sends a note on the line under its answer.
  expect(answersTo(questions, 'Q1: Yes\n  Note: and log who did it\nQ2: No')).toEqual([{ title: 'Who may remove a lane?', answer: 'Yes. Note: and log who did it' }, { title: 'Keep the old route?', answer: 'No' }])
  expect(answersTo(questions, 'Just do what you think is best.')).toEqual([])
})

test('the rules of a grilling are the same text on the board and in the Claude app', async () => {
  const { GRILL_END } = await import('../grill.ts')
  const { GRILL_RULES, FROM_THE_APP } = await import('../proposal.ts')
  expect(GRILL_RULES).toContain('Four questions a round, at most')
  expect(GRILL_RULES).toContain('One check ticket, only across projects')
  expect(GRILL_END).toContain(GRILL_RULES)
  expect(FROM_THE_APP).toContain(GRILL_RULES)
  // The two never disagree about a ticket only to check.
  expect(GRILL_END).not.toContain('No ticket only to check.')
})

test('the person\'s reply carries its answers, and a session whose questions were held back is told to ask the rest', async () => {
  const { startGrill } = await import('../grill.ts')
  const { repos } = await import('../config.ts')
  ;(repos as Record<string, unknown>).app = { path: process.env.KILN_HOME, github: 'acme/app', baseBranch: 'main' }
  const six = Array.from({ length: 6 }, (_, i) => ({ id: `Q${i + 1}`, title: `Question ${i + 1}?`, options: [{ label: 'Yes' }, { label: 'No' }] }))
  const fake = fakeSessions((_, n) => (n === 1 ? 'Found it.\n\n```kiln-questions\n' + JSON.stringify(six) + '\n```' : 'Thanks.'))
  useSessions(fake)
  const g = startGrill('Lane removal', 'app')
  await settle()
  expect(getGrill(g.id)!.turns.at(-1)).toMatchObject({ who: 'team', held: 2 })

  expect(replyGrill(g.id, 'Q1: Yes\nQ2: No — keep it')).toBeUndefined()
  await settle()

  const mine = getGrill(g.id)!.turns.find((t) => t.who === 'you')!
  expect(mine.answers).toEqual([{ title: 'Question 1?', answer: 'Yes' }, { title: 'Question 2?', answer: 'No — keep it' }])
  expect(fake.opened[0]!.heard.at(-1)).toStartWith('[From the board: only your first 4 questions were shown. Ask the rest now if they still matter.]')
  closeGrill(g.id)
})

test('a proposal sent from the Claude app comes back with what to look at before publishing, and so does one changed on the page', async () => {
  const { editProposal } = await import('../grill.ts')
  const out = proposeFromApp({ idea: 'Reorder', summary: 'One ticket.', proposal: sent() }, 'Ava') as { id: string; problems: string[]; cautions: string[] }
  expect(out.problems).toEqual([])
  expect(out.cautions).toEqual(['"Reorder a past basket" has no acceptance criteria. Nobody can say when it is done, and its pull request will be a draft.'])

  expect(editProposal(out.id, sent({ body: 'Build it.\n\n## Acceptance criteria\n\n- [ ] A past basket can be ordered again' }))).toBeUndefined()
  expect(getGrill(out.id)!.cautions).toEqual([])
  closeGrill(out.id)
})
