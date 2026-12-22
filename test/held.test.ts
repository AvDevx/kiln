// What the pipeline manager asked for, kept for the person's press: nothing happens until then, and only once.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, expect, test } from 'bun:test'

process.env.KILN_HOME = mkdtempSync(join(tmpdir(), 'kiln-held-'))
const { answerHeld, heldAll, heldOpen, hold } = await import('../held.ts')
const { pipelineTools } = await import('../controls.ts')
const { runTool } = await import('../connector.ts')
import type { Board, IssueNow } from '../controls.ts'

function fakeBoard() {
  const issues = new Map<number, IssueNow>([[12, { title: 'Export as CSV', body: 'Add a CSV button.', state: 'open' }]])
  const calls: string[] = []
  const board = {
    roles: () => ['tester'],
    repos: () => ['app'],
    issue: (_: string, n: number) => issues.get(n),
    updateIssue: (_: string, n: number, title: string, body: string) => (issues.set(n, { title, body, state: 'open' }), void calls.push(`edit ${n}`)),
    closeIssue: (_: string, n: number) => {
      if (n === 13) throw new Error('GitHub said no.')
      calls.push(`close ${n}`)
    },
    did: (detail: string) => void calls.push(`did ${detail}`)
  } as unknown as Board
  return { board, calls, issues }
}
const desk = { hold, asks: heldAll, page: 'http://localhost:4180/#floor' }
const ask = async (board: Board, changes: object[]) => JSON.parse((await runTool(pipelineTools(board, desk), 'change_tickets', { repo: 'app', why: 'A tidy-up.', changes })).content[0]!.text).id as string

beforeEach(async () => {
  for (const a of heldOpen()) await answerHeld(fakeBoard().board, a.id, false)
})

test('a request waits, changing nothing, until the person presses yes; then it is done once', async () => {
  const { board, calls, issues } = fakeBoard()
  const id = await ask(board, [{ do: 'edit', issue: 12, title: 'Export orders as CSV' }])
  expect(heldOpen().map((a) => a.id)).toEqual([id])
  expect(issues.get(12)!.title).toBe('Export as CSV')

  const out = await answerHeld(board, id, true)
  expect(out).toMatchObject({ id, state: 'yes' })
  expect(issues.get(12)!.title).toBe('Export orders as CSV')
  expect(heldOpen()).toEqual([])
  expect(heldAll().find((a) => a.id === id)).toMatchObject({ state: 'yes', result: '{"done":["rewrote #12"]}' })

  // A second press does nothing.
  expect(await answerHeld(board, id, true)).toBe('That was already answered.')
  expect(calls.filter((c) => c.startsWith('edit'))).toEqual(['edit 12'])
})

test('no leaves everything as it was, and she can read that it was no', async () => {
  const { board, calls } = fakeBoard()
  const id = await ask(board, [{ do: 'close', issue: 12, why: 'Duplicate.' }])
  expect(await answerHeld(board, id, false)).toMatchObject({ state: 'no' })
  expect(calls.filter((c) => c.startsWith('close'))).toEqual([])
  const seen = JSON.parse((await runTool(pipelineTools(board, desk), 'held', {})).content[0]!.text)
  expect(seen.requests.find((r: { id: string }) => r.id === id)).toMatchObject({ state: 'no', says: 'A tidy-up.' })
})

test('a yes that could not be carried out is kept as failed, with the reason', async () => {
  const { board, issues } = fakeBoard()
  issues.set(13, { title: 'Another', body: '', state: 'open' })
  const id = await ask(board, [{ do: 'close', issue: 13, why: 'Duplicate.' }])
  const out = await answerHeld(board, id, true)
  expect(out).toMatchObject({ state: 'failed' })
  expect((out as { result: string }).result).toContain('GitHub said no.')
})

test('a request that is not there cannot be answered', async () => {
  expect(await answerHeld(fakeBoard().board, 'nope', true)).toBe('No such request.')
})
