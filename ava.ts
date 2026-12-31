// The connector the Claude app starts to reach the board: the pipeline manager's side of the door.
//
//   bun ava.ts            started by the Claude app, never by hand. Set up with: bun run setup --fix
//
// It speaks the connector protocol on standard input and output, one JSON message a line, and passes each tool
// call to the board with the key from state/connector.key. It holds no state and can do nothing itself: when the
// board is stopped, every tool says so and how to start it.

import { createInterface } from 'node:readline'
import { config, flow, HERE, repos } from './config.ts'
import { answer, readKey, type ToolResult } from './connector.ts'
import { pipelineGuide, pipelineTools, type Board } from './controls.ts'
import { KILN_HOME } from './home.ts'

const PORT = Number(process.env.KILN_BOARD_PORT ?? 4180)
const page = `http://localhost:${PORT}/#floor`

// Only the names are needed here, to describe the tools. Running one is the board's job.
const names = { roles: () => flow.map((f) => f.role.toLowerCase()), repos: () => Object.keys(repos) } as Board
const tools = pipelineTools(names, { hold() {}, asks: () => [], page, brief: () => ({}), design: () => ({}), catchUp: () => ({}), saveDesign: () => ({ error: 'The board is not running.' }), propose: () => ({ error: 'The board is not running.' }) })
const guide = pipelineGuide(names, config.names?.pipeline?.[0] ?? 'the pipeline manager', page)

const stopped = (why: string): ToolResult => ({ content: [{ type: 'text', text: JSON.stringify({ error: `${why} Nothing was done. Tell the user to start the board (in a terminal: cd ${HERE} && bun run board), then try again.` }) }], isError: true })

async function call(name: string, args: unknown): Promise<ToolResult> {
  const key = readKey(KILN_HOME)
  if (!key) return stopped('The board has not been started on this machine yet, so there is no key for it.')
  let res: Response
  // A connection is not kept between calls: the board closes an idle one after a few seconds, and a call sent down
  // one it had just closed failed as if the board were stopped.
  try {
    res = await fetch(`http://127.0.0.1:${PORT}/api/connector`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${key}`, connection: 'close' }, body: JSON.stringify({ tool: name, args }), signal: AbortSignal.timeout(180_000) })
  } catch {
    return stopped(`The Kiln board is not running on port ${PORT}.`)
  }
  const out = (await res.json().catch(() => undefined)) as (ToolResult & { error?: string }) | undefined
  if (res.ok && out?.content) return out
  return { content: [{ type: 'text', text: JSON.stringify({ error: out?.error ?? `The board answered ${res.status}.` }) }], isError: true }
}

for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue
  let message: unknown
  try {
    message = JSON.parse(line)
  } catch {
    process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'That line is not JSON.' } })}\n`)
    continue
  }
  // Not waited for: a slow tool must not hold up the messages behind it.
  void answer(message, { tools, guide, call }).then((out) => out && process.stdout.write(`${JSON.stringify(out)}\n`))
}
