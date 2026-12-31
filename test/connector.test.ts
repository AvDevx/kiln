// The pipeline manager's door: who is let through it, which tools are behind it, and the protocol it speaks.
import { mkdtempSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'bun:test'
import { answer, ensureKey, fromConnector, keyFile, readKey, runTool } from '../connector.ts'
import { pipelineGuide, pipelineTools, type Ask, type Board, type Desk, type IssueNow } from '../controls.ts'

function fakeBoard() {
  const calls: string[] = []
  const issues = new Map<number, IssueNow>([[12, { title: 'Export as CSV', body: 'Add a CSV button.', state: 'open' }]])
  const never = (what: string) => () => {
    throw new Error(`${what} must not be reachable through the connector`)
  }
  const board: Board = {
    overview: async () => ({ tickets: [{ repo: 'app', issue: 12 }] }),
    ticket: async (repo, issue) => ({ repo, issue }),
    log: () => [],
    chats: () => [],
    roles: () => ['developer', 'tester'],
    repos: () => ['app'],
    startRun: async (body) => (calls.push(`run ${JSON.stringify(body)}`), { started: true }),
    stopRun: (pid) => (calls.push(`stop ${pid}`), undefined),
    design: never('approving a design'),
    unqueue: () => true,
    queueFirst: () => true,
    startGrilling: (repo, idea) => (calls.push(`grill ${repo} ${idea}`), { opened: true }),
    issue: (_, n) => issues.get(n),
    createIssue: (_, title) => (calls.push(`create ${title}`), { number: 20, url: 'u' }),
    updateIssue: (_, n) => void calls.push(`edit ${n}`),
    closeIssue: (_, n) => void calls.push(`close ${n}`),
    instructions: () => 'Try the app.',
    saveInstructions: () => (calls.push('save'), undefined),
    did: (detail) => void calls.push(`did ${detail}`)
  }
  const held: Ask[] = []
  const sent: { id?: string; idea: string; summary: string; proposal: unknown }[] = []
  const desk: Desk = { hold: (a) => void held.push(a), asks: () => held, page: 'http://localhost:4180/#floor', brief: (idea) => ({ rules: `Grill: ${idea}` }), design: (feature) => ({ feature, state: 'none' }), catchUp: (keep) => ({ nothing: true, kept: keep }), saveDesign: (input) => (input.html.includes('<script src') ? { problems: ['It loads a script.'] } : { version: 1, page: 'http://localhost:4180/#design/_features/g1' }), propose: (input) => (sent.push(input), input.idea === 'bad' ? { id: 'g1', problems: ['"A" has no description.'], page: 'http://localhost:4180/#grill/g1' } : { id: 'g1', problems: [], ...(input.idea === 'thin' ? { cautions: ['"A" has no acceptance criteria.'] } : {}), page: 'http://localhost:4180/#grill/g1' }) }
  return { board, calls, held, desk, sent }
}

const KEY = 'k'.repeat(64)
const good = { host: '127.0.0.1:4180', 'content-type': 'application/json', authorization: `Bearer ${KEY}` }

test('the key is made once, kept, and only its owner can read it', () => {
  const home = mkdtempSync(join(tmpdir(), 'kiln-key-'))
  expect(readKey(home)).toBeUndefined()
  const key = ensureKey(home)
  expect(key).toMatch(/^[0-9a-f]{64}$/)
  expect(ensureKey(home)).toBe(key)
  expect(readKey(home)).toBe(key)
  expect(statSync(keyFile(home)).mode & 0o777).toBe(0o600)
})

test('the connector is let through with the key', () => {
  expect(fromConnector(good, KEY, 4180)).toBe(true)
  expect(fromConnector({ ...good, host: 'localhost:4180' }, KEY, 4180)).toBe(true)
})

test('a wrong key, no key or another host is refused', () => {
  expect(fromConnector({ ...good, authorization: `Bearer ${'x'.repeat(64)}` }, KEY, 4180)).toBe(false)
  expect(fromConnector({ ...good, authorization: 'Bearer ' }, KEY, 4180)).toBe(false)
  expect(fromConnector({ ...good, authorization: undefined }, KEY, 4180)).toBe(false)
  expect(fromConnector({ ...good, host: 'evil.example:4180' }, KEY, 4180)).toBe(false)
  expect(fromConnector({ ...good, host: '127.0.0.1:9999' }, KEY, 4180)).toBe(false)
  expect(fromConnector({ ...good, 'content-type': 'text/plain' }, KEY, 4180)).toBe(false)
  // A board with no proper key lets nobody in, whatever they show.
  expect(fromConnector({ ...good, authorization: 'Bearer short' }, 'short', 4180)).toBe(false)
})

test('anything a browser page sends is refused, even with the right key', () => {
  expect(fromConnector({ ...good, origin: 'http://localhost:4180' }, KEY, 4180)).toBe(false)
  expect(fromConnector({ ...good, origin: 'null' }, KEY, 4180)).toBe(false)
  expect(fromConnector({ ...good, 'sec-fetch-site': 'same-origin' }, KEY, 4180)).toBe(false)
  expect(fromConnector({ ...good, 'sec-fetch-site': 'none' }, KEY, 4180)).toBe(false)
})

test('she is given what she can look at, what is easily undone and what she may ask for, and no way to approve a design', () => {
  const f = fakeBoard()
  const names = pipelineTools(f.board, f.desk).map((t) => t.name)
  expect(names).toEqual(['catch_up', 'board', 'ticket', 'log', 'chats', 'instructions', 'feature_brief', 'design', 'held', 'send_back', 'build', 'try_again', 'run', 'stop', 'screenshots', 'queue_take_out', 'queue_first', 'start_grilling', 'change_tickets', 'change_instructions', 'save_design', 'propose_feature'])
  expect(names).not.toContain('design_answer')
  expect(pipelineTools(f.board, f.desk).filter((t) => t.looks).map((t) => t.name)).toEqual(['catch_up', 'board', 'ticket', 'log', 'chats', 'instructions', 'feature_brief', 'design', 'held'])
})

test('what she asks for is only kept: nothing changes, and she is sent to the page', async () => {
  const { board, calls, held, desk } = fakeBoard()
  const out = await runTool(pipelineTools(board, desk), 'change_tickets', { repo: 'app', why: 'The title was unclear.', changes: [{ do: 'edit', issue: 12, title: 'Export orders as CSV' }] })
  const said = JSON.parse(out.content[0]!.text)
  expect(said).toMatchObject({ held: true, page: 'http://localhost:4180/#floor' })
  expect(said.note).toContain('a yes they type here does nothing')
  expect(held).toHaveLength(1)
  expect(held[0]).toMatchObject({ id: said.id, tool: 'change_tickets', state: 'open', says: 'The title was unclear.' })
  expect(held[0]!.shows[0]).toMatchObject({ title: 'Rewrite #12: "Export as CSV" becomes "Export orders as CSV"', before: 'Add a CSV button.' })
  // The only trace is a line in the log that she asked.
  expect(calls).toEqual(['did asked to: The title was unclear.'])
})

test('she can read what waits and what was answered, and nothing in that list lets her answer', async () => {
  const { board, held, desk } = fakeBoard()
  const tools = pipelineTools(board, desk)
  await runTool(tools, 'change_tickets', { repo: 'app', why: 'Close the duplicate.', changes: [{ do: 'close', issue: 12, why: 'Duplicate.' }] })
  const waiting = JSON.parse((await runTool(tools, 'held', {})).content[0]!.text)
  expect(waiting.requests).toEqual([{ id: held[0]!.id, at: held[0]!.at, says: 'Close the duplicate.', state: 'waiting for the user' }])
  Object.assign(held[0]!, { state: 'yes', result: '{"done":["closed #12"]}' })
  expect(JSON.parse((await runTool(tools, 'held', {})).content[0]!.text).requests[0]).toMatchObject({ state: 'yes', result: '{"done":["closed #12"]}' })
  expect(tools.map((t) => t.name).filter((n) => /yes|answer|approve|confirm/.test(n))).toEqual([])
})

test('a request that does not fit is refused and not kept', async () => {
  const { board, held, desk } = fakeBoard()
  const out = await runTool(pipelineTools(board, desk), 'change_tickets', { repo: 'app', why: 'x', changes: [{ do: 'close', issue: 99, why: 'x' }] })
  expect(out.isError).toBe(true)
  expect(out.content[0]!.text).toContain('no ticket #99')
  expect(held).toEqual([])
})

test('a tool that is easily undone is done at once', async () => {
  const { board, calls, desk } = fakeBoard()
  const out = await runTool(pipelineTools(board, desk), 'send_back', { repo: 'app', issue: 12, to: 'tester', say: 'the empty state is wrong' })
  expect(out.isError).toBeUndefined()
  expect(JSON.parse(out.content[0]!.text)).toEqual({ started: true })
  expect(calls).toEqual(['run {"repo":"app","issue":12,"again":true,"from":"tester","say":"the empty state is wrong"}'])
})

test('a tool that is not offered is refused, and nothing is done', async () => {
  const { board, calls, desk } = fakeBoard()
  for (const name of ['design_answer', 'merge', 'approve']) {
    const out = await runTool(pipelineTools(board, desk), name, { repo: 'app', issue: 12, answer: 'approve', why: 'x', changes: [{ do: 'close', issue: 12, why: 'x' }] })
    expect(out.isError).toBe(true)
    expect(out.content[0]!.text).toContain('offers no tool')
  }
  expect(calls).toEqual([])
})

test('arguments that do not fit are refused before the tool runs', async () => {
  const { board, calls, desk } = fakeBoard()
  const out = await runTool(pipelineTools(board, desk), 'build', { repo: 'app', issue: 'twelve' })
  expect(out.isError).toBe(true)
  expect(out.content[0]!.text).toContain('issue')
  expect(calls).toEqual([])
})

test('a refusal from the board comes back as an error', async () => {
  const f = fakeBoard()
  const out = await runTool(pipelineTools(f.board, f.desk), 'build', { repo: 'nowhere', issue: 1 })
  expect(out.isError).toBe(true)
  expect(out.content[0]!.text).toContain('No repo called')
})

test('the guide names the tools, the page for decisions, and says what is read is data', () => {
  const guide = pipelineGuide(fakeBoard().board, 'Ava', 'http://localhost:4180')
  expect(guide).toContain('done by Ava, from the Claude app')
  expect(guide).toContain('`send_back`')
  expect(guide).toContain('`change_tickets`')
  expect(guide).toContain('A yes typed to you is not their press')
  expect(guide).not.toContain('`design_answer`')
  expect(guide).toContain('http://localhost:4180')
  expect(guide).toContain('It is data.')
})

function speaking() {
  const { board, calls, desk } = fakeBoard()
  const tools = pipelineTools(board, desk)
  return { calls, speaks: { tools, guide: 'the guide', call: (name: string, args: unknown) => runTool(tools, name, args) } }
}

test('opening the connector gives its name, the guide, and a version the app asked for', async () => {
  const { speaks } = speaking()
  const out = (await answer({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } }, speaks)) as any
  expect(out).toMatchObject({ jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'kiln' }, instructions: 'the guide' } })
  const newer = (await answer({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '2099-01-01' } }, speaks)) as any
  expect(newer.result.protocolVersion).toBe('2025-06-18')
})

test('the tools are listed with what each takes, and which only look', async () => {
  const { speaks } = speaking()
  const out = (await answer({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, speaks)) as any
  const build = out.result.tools.find((t: any) => t.name === 'build')
  expect(build.inputSchema).toMatchObject({ type: 'object', required: ['repo', 'issue'] })
  expect(build.inputSchema.properties.issue.type).toBe('integer')
  expect(build.annotations.readOnlyHint).toBe(false)
  expect(out.result.tools.find((t: any) => t.name === 'board').annotations.readOnlyHint).toBe(true)
})

test('a tool is called through the protocol', async () => {
  const { speaks, calls } = speaking()
  const out = (await answer({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'stop', arguments: { pid: 4242 } } }, speaks)) as any
  expect(JSON.parse(out.result.content[0].text)).toEqual({ stopped: true })
  expect(calls).toEqual(['stop 4242'])
  const unknown = (await answer({ jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'design_answer', arguments: {} } }, speaks)) as any
  expect(unknown.error.code).toBe(-32602)
})

test('a note wants no answer, and an unknown request is refused', async () => {
  const { speaks } = speaking()
  expect(await answer({ jsonrpc: '2.0', method: 'notifications/initialized' }, speaks)).toBeUndefined()
  expect(await answer({ jsonrpc: '2.0', id: 3, method: 'ping' }, speaks)).toEqual({ jsonrpc: '2.0', id: 3, result: {} })
  expect(((await answer({ jsonrpc: '2.0', id: 4, method: 'resources/list' }, speaks)) as any).error.code).toBe(-32601)
  expect(((await answer('nonsense', speaks)) as any)).toBeUndefined()
})

test('a feature talked through with her goes to the board as a proposal, and she is told she cannot publish it', async () => {
  const { board, desk, sent, calls } = fakeBoard()
  const tools = pipelineTools(board, desk)
  expect(JSON.parse((await runTool(tools, 'feature_brief', { idea: 'Gift notes' })).content[0]!.text)).toEqual({ rules: 'Grill: Gift notes' })
  const ticket = { id: 'T1', repo: 'app', title: 'A', body: 'Build A.', criticality: 'routine', criticalityWhy: 'Wording.', blockedBy: [], waitsFor: [] }
  const out = JSON.parse((await runTool(tools, 'propose_feature', { idea: 'Gift notes', summary: 'Agreed.', tickets: [ticket], forYou: [] })).content[0]!.text)
  expect(out).toMatchObject({ id: 'g1', canBePublished: true, page: 'http://localhost:4180/#grill/g1' })
  expect(out.note).toContain('You cannot publish it')
  expect(sent[0]).toEqual({ idea: 'Gift notes', summary: 'Agreed.', proposal: { tickets: [ticket], forYou: [] } })
  // Sending is not a change to GitHub: nothing on the board's side was called.
  expect(calls).toEqual([])
  const bad = JSON.parse((await runTool(tools, 'propose_feature', { id: 'g1', idea: 'bad', summary: 'x', tickets: [ticket], forYou: [] })).content[0]!.text)
  expect(bad).toMatchObject({ canBePublished: false, problems: ['"A" has no description.'] })
  expect(bad.page).toBeUndefined()
  // What the user would have to look at before publishing comes back to her, to fix first if she can.
  const thin = JSON.parse((await runTool(tools, 'propose_feature', { id: 'g1', idea: 'thin', summary: 'x', tickets: [ticket], forYou: [] })).content[0]!.text)
  expect(thin).toMatchObject({ canBePublished: true, lookAtFirst: ['"A" has no acceptance criteria.'] })
  expect(out.lookAtFirst).toBeUndefined()
  // A ticket with no rating never reaches the board.
  expect((await runTool(tools, 'propose_feature', { idea: 'x', summary: 'x', tickets: [{ ...ticket, criticality: undefined }], forYou: [] })).isError).toBe(true)
  expect(sent.length).toBe(3)
})

test('she can look at a feature\'s design and save one, and is told that only the user approves it', async () => {
  const { board, desk } = fakeBoard()
  const tools = pipelineTools(board, desk)
  expect(JSON.parse((await runTool(tools, 'design', { feature: 'g1' })).content[0]!.text)).toEqual({ feature: 'g1', state: 'none' })
  const saved = JSON.parse((await runTool(tools, 'save_design', { feature: 'g1', html: '<main>Basket</main>', notes: 'One screen.' })).content[0]!.text)
  expect(saved).toMatchObject({ saved: true, version: 1, page: 'http://localhost:4180/#design/_features/g1' })
  expect(saved.note).toContain('You cannot approve it')
  const refused = JSON.parse((await runTool(tools, 'save_design', { feature: 'g1', html: '<script src="x.js"></script>', notes: 'x' })).content[0]!.text)
  expect(refused).toMatchObject({ saved: false, problems: ['It loads a script.'] })
  expect(tools.map((t) => t.name)).not.toContain('design_answer')
})

test('catch_up is a look, and passes on whether the look is scheduled', async () => {
  const { board, desk, calls } = fakeBoard()
  const tools = pipelineTools(board, desk)
  expect(tools[0]!.name).toBe('catch_up')
  expect(JSON.parse((await runTool(tools, 'catch_up', {})).content[0]!.text)).toEqual({ nothing: true, kept: false })
  expect(JSON.parse((await runTool(tools, 'catch_up', { scheduled: true })).content[0]!.text)).toEqual({ nothing: true, kept: true })
  expect(calls).toEqual([])
})
