// A proposal becomes GitHub issues only through publish(), and only as the person left it.

import { afterAll, beforeEach, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { FakeGitHubState } from './fake-github.ts'

// Kiln's home is read when its modules load, so it is set first and they are loaded after.
const dir = mkdtempSync(join(tmpdir(), 'kiln-proposal-'))
process.env.KILN_HOME = dir
const { useGitHub } = await import('../github.ts')
const { fakeGitHub } = await import('./fake-github.ts')
const { cautionsFor, choreBlocking, chores, criticalityOf, problemsFromApp, problemsWith, publish, readProposal, setChore, settleRepos, splitProposal } = await import('../proposal.ts')
type Proposal = import('../proposal.ts').Proposal

const file = join(dir, 'github.json')
const github = () => JSON.parse(require('node:fs').readFileSync(file, 'utf8')) as FakeGitHubState
const TO = { repos: { app: { github: 'acme/app' }, api: { github: 'acme/api' } }, readyLabel: 'ready-for-agent', priorityLabel: 'priority', me: 'me', feature: 'Gift wrapping', key: 'g1' }
const ticket = (id: string, more: Partial<Proposal['tickets'][number]> = {}) => ({ id, repo: 'app', title: `Ticket ${id}`, body: `Build ${id}.`, blockedBy: [], waitsFor: [], ...more })

beforeEach(() => {
  writeFileSync(file, JSON.stringify({ login: 'me', repos: { 'acme/app': { issues: [], pulls: [] }, 'acme/api': { issues: [], pulls: [] } }, writes: [] } satisfies FakeGitHubState))
  rmSync(join(dir, 'state'), { recursive: true, force: true })
  useGitHub(fakeGitHub(file))
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

test('a message that ends with a proposal block is split into the words and the proposal', () => {
  const message = 'Here is what I would cut.\n\n```kiln-proposal\n' + JSON.stringify({ tickets: [{ id: 'T1', repo: 'app', title: 'One', body: 'Do it.' }], forYou: [{ id: 'C1', text: 'Create the API key.' }] }) + '\n```'
  const { text, proposal } = splitProposal(message)
  expect(text).toBe('Here is what I would cut.')
  expect(proposal!.tickets).toHaveLength(1)
  expect(proposal!.tickets[0]).toMatchObject({ id: 'T1', blockedBy: [], waitsFor: [] })
  expect(proposal!.forYou).toEqual([{ id: 'C1', text: 'Create the API key.' }])
})

test('a block that cannot be read is left in the message as written', () => {
  const message = 'Oops.\n\n```kiln-proposal\n{not json\n```'
  expect(splitProposal(message)).toEqual({ text: message })
})

test('nothing reaches GitHub until publish is called, and then the spec comes first', () => {
  const p: Proposal = { spec: { repo: 'app', title: 'Gift wrapping', body: 'The spec.' }, tickets: [ticket('T1'), ticket('T2', { blockedBy: ['T1'], why: 'Too large for one go.' })], forYou: [] }
  expect(github().writes).toEqual([])

  const done = publish(p, TO)

  expect(done.error).toBeUndefined()
  expect(done.issues.map((i) => i.title)).toEqual(['Gift wrapping', 'Ticket T1', 'Ticket T2'])
  const issues = github().repos['acme/app']!.issues
  // The spec carries no label, so no agent ever picks it up whole. The tickets are ready and assigned.
  expect(issues[0]).toMatchObject({ number: 1, labels: [], assignees: ['me'] })
  expect(issues[1]).toMatchObject({ number: 2, labels: ['ready-for-agent'], assignees: ['me'], parent: 'acme/app#1' })
  expect(issues[2]).toMatchObject({ number: 3, blockedBy: [2] })
  // The lines the factory reads are written into the ticket too.
  expect(issues[2]!.body).toContain('Spec: acme/app#1')
  expect(issues[2]!.body).toContain('Blocked by: #2')
})

test('a ticket is created after the ticket it waits on, whatever order the list is in', () => {
  const p: Proposal = { tickets: [ticket('T2', { blockedBy: ['T1'] }), ticket('T1')], forYou: [] }
  publish(p, TO)
  expect(github().repos['acme/app']!.issues.map((i) => i.title)).toEqual(['Ticket T1', 'Ticket T2'])
})

test('a blocker in another repo is named in full, and a link GitHub refuses is noted, not fatal', () => {
  const p: Proposal = { tickets: [ticket('T1', { repo: 'api' }), ticket('T2', { blockedBy: ['T1'] })], forYou: [] }
  const done = publish(p, TO)
  expect(done.error).toBeUndefined()
  expect(github().repos['acme/app']!.issues[0]!.body).toContain('Blocked by: acme/api#1')
  expect(done.notes.join(' ')).toContain('blocked by')
})

test('a change to a ticket that exists edits that ticket and creates none', () => {
  publish({ tickets: [ticket('T1')], forYou: [] }, TO)
  const p: Proposal = { tickets: [ticket('T1', { title: 'Ticket T1, with gift notes', body: 'Build T1 and the note field.', change: { number: 1, summary: 'Adds the note field.' } })], forYou: [] }

  const done = publish(p, TO)

  expect(done.issues).toEqual([expect.objectContaining({ number: 1, changed: true })])
  const issues = github().repos['acme/app']!.issues
  expect(issues).toHaveLength(1)
  expect(issues[0]).toMatchObject({ title: 'Ticket T1, with gift notes', body: 'Build T1 and the note field.' })
})

test('what only the person can do becomes a chore, not a ticket, and holds back the ticket that waits for it', () => {
  const p: Proposal = { tickets: [ticket('T1', { waitsFor: ['C1'] }), ticket('T2')], forYou: [{ id: 'C1', text: 'Create the courier API key.' }] }

  publish(p, TO)

  expect(github().repos['acme/app']!.issues).toHaveLength(2)
  expect(github().repos['acme/app']!.issues[0]!.body).toContain('Waits for you: Create the courier API key.')
  expect(chores()).toEqual([expect.objectContaining({ id: 'g1:C1', feature: 'Gift wrapping', done: false, blocks: [{ repo: 'app', number: 1 }] })])
  expect(choreBlocking('app', 1)?.text).toBe('Create the courier API key.')
  expect(choreBlocking('app', 2)).toBeUndefined()

  expect(setChore('g1:C1', true)).toBeUndefined()
  expect(choreBlocking('app', 1)).toBeUndefined()
})

test('publishing again after a failure creates nothing twice', () => {
  const p: Proposal = { tickets: [ticket('T1'), ticket('T2', { repo: 'gone' })], forYou: [] }

  const first = publish(p, { ...TO, repos: { ...TO.repos, gone: { github: 'acme/gone-missing' } } })
  expect(first.error).toBeUndefined()
  // T1 has its number now. Publishing the same proposal again leaves it alone.
  const again = publish(p, { ...TO, repos: { ...TO.repos, gone: { github: 'acme/gone-missing' } } })
  expect(again.issues.map((i) => i.number)).toEqual([1, 1])
  expect(github().repos['acme/app']!.issues).toHaveLength(1)
})

test('a proposal that could not work is refused in words, before anything is published', () => {
  expect(problemsWith({ tickets: [ticket('T1', { repo: 'nowhere' })], forYou: [] }, ['app'])[0]).toContain('nowhere')
  expect(problemsWith({ tickets: [ticket('T1', { blockedBy: ['T2'] }), ticket('T2', { blockedBy: ['T1'] })], forYou: [] }, ['app'])[0]).toContain('circle')
  expect(problemsWith({ tickets: [ticket('T1', { waitsFor: ['C9'] })], forYou: [] }, ['app'])[0]).toContain('For you')
  expect(problemsWith({ tickets: [ticket('T1', { body: '' })], forYou: [] }, ['app'])[0]).toContain('no description')
  expect(problemsWith({ tickets: [ticket('T1'), ticket('T2', { blockedBy: ['T1'] })], forYou: [] }, ['app'])).toEqual([])
})

test('a repo named as GitHub or its folder names it is read as the board\'s own name for it', () => {
  const repos = {
    'wms-app': { github: 'acme/wms_app', path: '/code/fe/wms_app' },
    zenith: { github: 'acme/wms_app_zenith', path: '/code/fe/wms_app_zenith' },
    docking: { github: 'acme/cross-dock', path: '/code/be/cross_docking' }
  }
  const named = (repo: string) => {
    const p: Proposal = { spec: { repo, title: 'Spec', body: 'All of it.' }, tickets: [ticket('T1', { repo })], forYou: [] }
    settleRepos(p, repos)
    expect(p.spec!.repo).toBe(p.tickets[0]!.repo)
    return p.tickets[0]!.repo
  }
  expect(named('wms-app')).toBe('wms-app')
  expect(named('wms_app')).toBe('wms-app')
  expect(named('acme/wms_app')).toBe('wms-app')
  expect(named('WMS_App')).toBe('wms-app')
  expect(named('wms_app_zenith')).toBe('zenith')
  expect(named('cross_docking')).toBe('docking')
  expect(named('cross-dock')).toBe('docking')
  // A name no repo answers to is left as written, so the person is told about it.
  expect(named('nowhere')).toBe('nowhere')
  // A name two repos answer to is not guessed.
  const twins = { one: { github: 'acme/shop', path: '/a/one' }, two: { github: 'other/shop', path: '/a/two' } }
  const p: Proposal = { tickets: [ticket('T1', { repo: 'shop' })], forYou: [] }
  settleRepos(p, twins)
  expect(p.tickets[0]!.repo).toBe('shop')
})

// ---------------------------------------------------------------------------
// Criticality, and the check at the end of a feature across projects
// ---------------------------------------------------------------------------

test('a ticket\'s criticality is written on it when published, and read back from its text', () => {
  const p: Proposal = { tickets: [ticket('T1', { criticality: 'critical', criticalityWhy: 'It changes the\n orders table.' }), ticket('T2')], forYou: [] }
  publish(p, TO)
  const [one, two] = github().repos['acme/app']!.issues
  expect(one!.body).toContain('Criticality: critical. It changes the orders table.')
  expect(criticalityOf(one!.body)).toBe('critical')
  expect(two!.body).not.toContain('Criticality')
  expect(criticalityOf(two!.body)).toBeUndefined()
  // Prose that only mentions the word is not a rating.
  expect(criticalityOf('This is critical to the launch.')).toBeUndefined()
})

test('a proposal keeps a rating only when it is one of the three', () => {
  const p = readProposal({ tickets: [{ id: 'T1', repo: 'app', title: 'A', body: 'b', criticality: 'careful', criticalityWhy: 'Others call it.', check: true }, { id: 'T2', repo: 'app', title: 'B', body: 'b', criticality: 'severe' }] })!
  expect(p.tickets[0]).toMatchObject({ criticality: 'careful', criticalityWhy: 'Others call it.', check: true })
  expect(p.tickets[1]!.criticality).toBeUndefined()
})

test('a feature sent from the Claude app needs a rating with a reason on every ticket', () => {
  const rated = { criticality: 'routine' as const, criticalityWhy: 'Wording only.' }
  expect(problemsFromApp({ tickets: [ticket('T1', rated)], forYou: [] })).toEqual([])
  expect(problemsFromApp({ tickets: [ticket('T1')], forYou: [] })[0]).toContain('has no criticality')
  expect(problemsFromApp({ tickets: [ticket('T1', { criticality: 'critical' })], forYou: [] })[0]).toContain('with no reason')
})

test('a feature across projects needs exactly one check ticket, blocked by all the others', () => {
  const rated = { criticality: 'careful' as const, criticalityWhy: 'A contract both sides use.' }
  const api = ticket('T1', { repo: 'api', ...rated })
  const app = ticket('T2', { repo: 'app', blockedBy: ['T1'], ...rated })
  expect(problemsFromApp({ tickets: [api, app], forYou: [] })[0]).toContain('needs exactly one check ticket')
  expect(problemsFromApp({ tickets: [api, app, ticket('T3', { check: true, blockedBy: ['T2'], ...rated })], forYou: [] })[0]).toContain('must be blocked by every other ticket')
  expect(problemsFromApp({ tickets: [api, app, ticket('T3', { check: true, blockedBy: ['T1', 'T2'], ...rated })], forYou: [] })).toEqual([])
  // Two tickets in one project need none.
  expect(problemsFromApp({ tickets: [ticket('T1', rated), ticket('T2', rated)], forYou: [] })).toEqual([])
})

test('a repo that lacks the ready label is given it before its first ticket, so the publish does not stop partway', () => {
  writeFileSync(file, JSON.stringify({ login: 'me', repos: { 'acme/app': { issues: [], pulls: [], labels: ['bug'] }, 'acme/api': { issues: [], pulls: [] } }, writes: [] }))
  useGitHub(fakeGitHub(file))

  const done = publish({ tickets: [ticket('T1', { priority: true }), ticket('T2', { repo: 'api' })], forYou: [] }, TO)

  expect(done.error).toBeUndefined()
  expect(done.issues).toHaveLength(2)
  expect(github().repos['acme/app']!.labels).toEqual(['bug', 'ready-for-agent', 'priority'])
  const writes = github().writes
  expect(writes.indexOf('label acme/app: ready-for-agent')).toBeLessThan(writes.findIndex((w) => w.startsWith('create acme/app#')))
  // A repo that has its labels is asked for nothing.
  expect(writes.some((w) => w.startsWith('label acme/api'))).toBe(false)
})

// ---- Things to look at before Publish. They never stop it. ----

const GOOD = 'Add the option.\n\n## Acceptance criteria\n\n- [ ] The basket shows a gift wrap row\n- [ ] The total includes the charge'
const calm = { redBase: () => undefined }
const rated = (id: string, body: string, more: Partial<Proposal['tickets'][number]> = {}) => ticket(id, { body, criticality: 'routine', criticalityWhy: 'A contained change.', ...more })

test('a proposal whose tickets can be checked and are rated has nothing to look at', () => {
  expect(cautionsFor({ tickets: [rated('T1', GOOD)], forYou: [] }, calm)).toEqual([])
})

test('a ticket with no acceptance criteria is pointed out', () => {
  expect(cautionsFor({ tickets: [rated('T1', 'Build it.')], forYou: [] }, calm)).toEqual(['"Ticket T1" has no acceptance criteria. Nobody can say when it is done, and its pull request will be a draft.'])
})

test('a criterion that only asks for the repo\'s own checks to pass is pointed out', () => {
  expect(cautionsFor({ tickets: [rated('T1', GOOD + '\n- [ ] `npm run lint` and `npm test` pass')], forYou: [] }, calm)).toEqual(['"Ticket T1" asks for `npm run lint`, `npm test` to pass. The runner checks that itself on every ticket: take it out of the criteria.'])
})

test('a criterion nobody on the team can check is pointed out', () => {
  const out = cautionsFor({ tickets: [rated('T1', GOOD + '\n- [ ] Works on a physical handheld scanner\n- [ ] Verified on staging')], forYou: [] }, calm)
  expect(out).toEqual([
    '"Ticket T1" has a criterion nobody on the team can check ("Works on a physical handheld scanner"). Move it to For you.',
    '"Ticket T1" has a criterion nobody on the team can check ("Verified on staging"). Move it to For you.'
  ])
})

test('a repo whose base branch is already red is pointed out once', () => {
  const out = cautionsFor({ tickets: [rated('T1', GOOD), rated('T2', GOOD)], forYou: [] }, { redBase: (repo) => (repo === 'app' ? '`npm test` fails on develop before any ticket touches it.' : undefined) })
  expect(out).toEqual(['app: `npm test` fails on develop before any ticket touches it. The pull requests will say so and will not be blamed for it.'])
})

test('a ticket with no rating, and a feature across projects with no check ticket, are pointed out', () => {
  const out = cautionsFor({ tickets: [ticket('T1', { body: GOOD }), rated('T2', GOOD, { repo: 'api' })], forYou: [] }, calm)
  expect(out).toEqual(['"Ticket T1" has no criticality, so the manager cannot tell how much care it needs.', 'This feature has tickets in 2 projects and no check ticket that tries the whole flow across them.'])
})
