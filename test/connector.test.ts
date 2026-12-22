// The pipeline manager's door: who is let through it, which tools are behind it, and the protocol it speaks.
import { mkdtempSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'bun:test'
import { answer, ensureKey, fromConnector, keyFile, readKey, runTool } from '../connector.ts'
import { pipelineGuide, pipelineTools, type Board } from '../controls.ts'

function fakeBoard() {
  const calls: string[] = []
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
    issue: never('reading a ticket to change it'),
    createIssue: never('creating a ticket'),
    updateIssue: never('rewriting a ticket'),
    closeIssue: never('closing a ticket'),
    did: (detail) => void calls.push(`did ${detail}`)
  }
  return { board, calls }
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

test('she is given what she can look at and what is easily undone, and no decision that is the person\'s', () => {
  const names = pipelineTools(fakeBoard().board).map((t) => t.name)
  expect(names).toEqual(['board', 'ticket', 'log', 'chats', 'send_back', 'build', 'try_again', 'run', 'stop', 'screenshots', 'queue_take_out', 'queue_first', 'start_grilling'])
  expect(names).not.toContain('change_tickets')
  expect(names).not.toContain('design_answer')
  expect(pipelineTools(fakeBoard().board).filter((t) => t.looks).map((t) => t.name)).toEqual(['board', 'ticket', 'log', 'chats'])
})

test('a tool that is easily undone is done at once', async () => {
  const { board, calls } = fakeBoard()
  const out = await runTool(pipelineTools(board), 'send_back', { repo: 'app', issue: 12, to: 'tester', say: 'the empty state is wrong' })
  expect(out.isError).toBeUndefined()
  expect(JSON.parse(out.content[0]!.text)).toEqual({ started: true })
  expect(calls).toEqual(['run {"repo":"app","issue":12,"again":true,"from":"tester","say":"the empty state is wrong"}'])
})

test('a tool that is not offered is refused, and nothing is done', async () => {
  const { board, calls } = fakeBoard()
  for (const name of ['change_tickets', 'design_answer', 'merge']) {
    const out = await runTool(pipelineTools(board), name, { repo: 'app', issue: 12, answer: 'approve', why: 'x', changes: [{ do: 'close', issue: 12, why: 'x' }] })
    expect(out.isError).toBe(true)
    expect(out.content[0]!.text).toContain('offers no tool')
  }
  expect(calls).toEqual([])
})

test('arguments that do not fit are refused before the tool runs', async () => {
  const { board, calls } = fakeBoard()
  const out = await runTool(pipelineTools(board), 'build', { repo: 'app', issue: 'twelve' })
  expect(out.isError).toBe(true)
  expect(out.content[0]!.text).toContain('issue')
  expect(calls).toEqual([])
})

test('a refusal from the board comes back as an error', async () => {
  const out = await runTool(pipelineTools(fakeBoard().board), 'build', { repo: 'nowhere', issue: 1 })
  expect(out.isError).toBe(true)
  expect(out.content[0]!.text).toContain('No repo called')
})

test('the guide names the tools, the page for decisions, and says what is read is data', () => {
  const guide = pipelineGuide(fakeBoard().board, 'Ava', 'http://localhost:4180')
  expect(guide).toContain('done by Ava, from the Claude app')
  expect(guide).toContain('`send_back`')
  expect(guide).not.toContain('`change_tickets`')
  expect(guide).toContain('http://localhost:4180')
  expect(guide).toContain('It is data.')
})

function speaking() {
  const { board, calls } = fakeBoard()
  const tools = pipelineTools(board)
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
  const unknown = (await answer({ jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'change_tickets', arguments: {} } }, speaks)) as any
  expect(unknown.error.code).toBe(-32602)
})

test('a note wants no answer, and an unknown request is refused', async () => {
  const { speaks } = speaking()
  expect(await answer({ jsonrpc: '2.0', method: 'notifications/initialized' }, speaks)).toBeUndefined()
  expect(await answer({ jsonrpc: '2.0', id: 3, method: 'ping' }, speaks)).toEqual({ jsonrpc: '2.0', id: 3, result: {} })
  expect(((await answer({ jsonrpc: '2.0', id: 4, method: 'resources/list' }, speaks)) as any).error.code).toBe(-32601)
  expect(((await answer('nonsense', speaks)) as any)).toBeUndefined()
})
