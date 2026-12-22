// The manager's tools and their levels: what she does at once, what waits for a yes, and what she cannot do at all.
import { expect, test } from 'bun:test'
import { carryOut, managerGuide, managerTools, type Ask, type Board, type IssueNow } from '../controls.ts'

function fakeBoard() {
  const issues = new Map<number, IssueNow>([
    [12, { title: 'Export as CSV', body: 'Add a CSV button.', state: 'open' }],
    [13, { title: 'Export as PDF', body: 'Add a PDF button.', state: 'open' }]
  ])
  const calls: string[] = []
  const prompts = new Map([['tester', 'Try the app. Be brief.\nEnd with <verdict>.']])
  const board: Board = {
    overview: async () => ({ tickets: [{ repo: 'app', issue: 12 }] }),
    ticket: async (repo, issue) => ({ repo, issue }),
    log: () => [],
    chats: () => [],
    roles: () => ['developer', 'tester'],
    repos: () => ['app'],
    startRun: async (body) => (calls.push(`run ${JSON.stringify(body)}`), { started: true }),
    stopRun: (pid) => (calls.push(`stop ${pid}`), undefined),
    design: (repo, issue, answer) => (calls.push(`design ${repo} ${issue} ${answer}`), { ok: true }),
    unqueue: () => true,
    queueFirst: () => true,
    startGrilling: (repo, idea) => (calls.push(`grill ${repo} ${idea}`), { opened: true }),
    issue: (_, n) => issues.get(n),
    createIssue: (_, title, body) => (issues.set(20, { title, body, state: 'open' }), calls.push(`create ${title}`), { number: 20, url: 'u' }),
    updateIssue: (_, n, title, body) => (issues.set(n, { title, body, state: 'open' }), void calls.push(`edit ${n}`)),
    closeIssue: (_, n) => (issues.get(n)!.state = 'closed', void calls.push(`close ${n}`)),
    instructions: (role) => prompts.get(role),
    saveInstructions: (role, text) => (text.includes('<verdict>') ? (prompts.set(role, text), void calls.push(`save ${role}`)) : 'Not saved. The prompt must still tell the tester to output <verdict>.'),
    did: (detail) => void calls.push(`did ${detail}`)
  }
  return { board, calls, issues, prompts }
}

function tools(board: Board, asked = true) {
  const held: Ask[] = []
  const list = managerTools(board, () => ({ asked, hold: (a) => void held.push(a) }))
  const call = async (name: string, args: object = {}) => JSON.parse((await list.find((t) => t.name === name)!.run(args)).content[0]!.text)
  return { call, held, names: list.map((t) => t.name) }
}

test('what is easily undone is done at once', async () => {
  const { board, calls } = fakeBoard()
  const out = await tools(board).call('send_back', { repo: 'app', issue: 12, to: 'tester', say: 'the empty state is wrong' })
  expect(out).toEqual({ started: true })
  expect(calls).toEqual(['run {"repo":"app","issue":12,"again":true,"from":"tester","say":"the empty state is wrong"}'])
})

test('a change to GitHub is held: nothing happens until the person says yes, and they are shown before and after', async () => {
  const { board, calls, issues } = fakeBoard()
  const { call, held } = tools(board)
  const out = await call('change_tickets', { repo: 'app', why: 'Two tickets for one export menu.', changes: [{ do: 'edit', issue: 12, title: 'Export menu', body: 'CSV and PDF in one menu.' }, { do: 'close', issue: 13, why: 'Folded into #12.' }] })

  expect(out.held).toBe(true)
  expect(calls).toEqual([])
  expect(issues.get(12)!.title).toBe('Export as CSV')
  expect(held[0]).toMatchObject({ state: 'open', says: 'Two tickets for one export menu.' })
  expect(held[0]!.shows).toEqual([
    { title: 'Rewrite #12: "Export as CSV" becomes "Export menu"', before: 'Add a CSV button.', after: 'CSV and PDF in one menu.' },
    { title: 'Close #13: Export as PDF', before: 'Add a PDF button.', after: 'Closed. Folded into #12.' }
  ])

  await carryOut(board, held[0]!)
  expect(held[0]!.state).toBe('yes')
  expect(issues.get(12)).toMatchObject({ title: 'Export menu', body: 'CSV and PDF in one menu.' })
  expect(issues.get(13)!.state).toBe('closed')
  // Each change is in the log under her name, and says the person agreed.
  expect(calls.filter((c) => c.startsWith('did'))).toEqual(['did rewrote ticket #12, with your yes', 'did closed ticket #13, with your yes: Folded into #12.'])
})

test('a change to a ticket that is not there is refused before the person is asked', async () => {
  const { board } = fakeBoard()
  const { call, held } = tools(board)
  expect((await call('change_tickets', { repo: 'app', why: 'x', changes: [{ do: 'close', issue: 99, why: 'x' }] })).error).toContain('no ticket #99')
  expect(held).toEqual([])
})

test('when nobody asked, she can look but not act, pass on an approval or ask for one', async () => {
  const { board, calls } = fakeBoard()
  const { call, held } = tools(board, false)
  expect(await call('board')).toEqual({ tickets: [{ repo: 'app', issue: 12 }] })
  for (const [name, args] of [['build', { repo: 'app', issue: 12 }], ['design_answer', { repo: 'app', issue: 12, answer: 'approve' }], ['change_tickets', { repo: 'app', why: 'x', changes: [{ do: 'close', issue: 12, why: 'x' }] }]] as const) expect((await call(name, args)).error).toContain('Refused')
  expect(calls).toEqual([])
  expect(held).toEqual([])
})

test('there is no tool to merge, delete work, change settings or reach credentials', () => {
  const { names } = tools(fakeBoard().board)
  expect(names.filter((n) => /merge|delete|discard|setting|limit|secret|token|credential|approve/.test(n))).toEqual([])
  expect(managerGuide(fakeBoard().board)).toContain('change_tickets')
})

test('a wrong repo or role is answered with the right names, and nothing starts', async () => {
  const { board, calls } = fakeBoard()
  const { call } = tools(board)
  expect((await call('build', { repo: 'nope', issue: 1 })).error).toContain('The repos are: app')
  expect((await call('send_back', { repo: 'app', issue: 12, to: 'boss', say: 'x' })).error).toContain('developer, tester')
  expect(calls).toEqual([])
})

test("a change to a team member's instructions is held, shown passage by passage, and made on yes", async () => {
  const { board, calls, prompts } = fakeBoard()
  const { call, held } = tools(board)
  expect(await call('instructions', { role: 'tester' })).toEqual({ role: 'tester', instructions: 'Try the app. Be brief.\nEnd with <verdict>.' })
  const out = await call('change_instructions', { role: 'tester', why: 'The tester should try the empty state too.', edits: [{ find: 'Be brief.', replace: 'Try the empty state. Be brief.' }] })
  expect(out.held).toBe(true)
  expect(prompts.get('tester')).toBe('Try the app. Be brief.\nEnd with <verdict>.')
  expect(held[0]!.shows).toEqual([{ title: "The tester's instructions", before: 'Be brief.', after: 'Try the empty state. Be brief.' }])

  await carryOut(board, held[0]!)
  expect(held[0]!.state).toBe('yes')
  expect(prompts.get('tester')).toBe('Try the app. Try the empty state. Be brief.\nEnd with <verdict>.')
  expect(calls).toEqual(['save tester', "did changed the tester's instructions, with your yes"])
})

test('a change that does not fit the instructions is refused before the person is asked', async () => {
  const { board } = fakeBoard()
  const { call, held } = tools(board)
  expect((await call('change_instructions', { role: 'tester', why: 'x', edits: [{ find: 'Not in there.', replace: 'y' }] })).error).toContain('nowhere')
  expect((await call('change_instructions', { role: 'nobody', why: 'x', edits: [{ find: 'a', replace: 'b' }] })).error).toContain('No role called')
  expect(held).toEqual([])
})

test('a change that would break what the runner reads is refused when it is carried out, and says why', async () => {
  const { board, prompts } = fakeBoard()
  const { call, held } = tools(board)
  await call('change_instructions', { role: 'tester', why: 'Shorter.', edits: [{ find: 'End with <verdict>.', replace: '' }] })
  await carryOut(board, held[0]!)
  expect(held[0]!.state).toBe('failed')
  expect(held[0]!.result).toContain('<verdict>')
  expect(prompts.get('tester')).toContain('<verdict>')
})

test('instructions that changed after the person was asked are not overwritten', async () => {
  const { board, prompts } = fakeBoard()
  const { call, held } = tools(board)
  await call('change_instructions', { role: 'tester', why: 'x', edits: [{ find: 'Be brief.', replace: 'Be thorough.' }] })
  prompts.set('tester', 'Rewritten by hand.\nEnd with <verdict>.')
  await carryOut(board, held[0]!)
  expect(held[0]!.state).toBe('failed')
  expect(prompts.get('tester')).toBe('Rewritten by hand.\nEnd with <verdict>.')
})
