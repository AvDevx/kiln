// The door the pipeline manager uses: Claude in the app, reaching the board from outside it.
//
// The board takes an action only from its own page (designlock.ts). This is the one other door, and it is the
// opposite kind: it takes nothing a browser could send, and it asks for a key that is kept in a file on this
// machine. Behind it are only the tools the board chooses to offer; there is no tool for a decision that is the
// person's (a yes, an approval, publishing), so those stay presses on the page.
//
// Two halves. The board answers one question, "run this tool" (runTool). The words the Claude app speaks to a
// connector (the Model Context Protocol, as lines of JSON) are spoken by a small program beside it, ava.ts, which
// uses `answer` below. So the board being stopped never breaks the connector: it says the board is stopped.

import { randomBytes, timingSafeEqual } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { z } from 'zod'

/** What a tool gives back, as the protocol wants it. */
export interface ToolResult {
  content: { type: 'text'; text: string }[]
  isError?: boolean
}

/** One tool offered through the door. */
export interface ConnectorTool {
  name: string
  description: string
  input: z.ZodRawShape
  /** It only reads: nothing on the board changes. */
  looks: boolean
  run(args: any): Promise<ToolResult>
}

export const keyFile = (home: string) => join(home, 'state', 'connector.key')

/** The key, as it is on disk. Nothing when the board has never made one. */
export function readKey(home: string): string | undefined {
  try {
    return readFileSync(keyFile(home), 'utf8').trim() || undefined
  } catch {
    return undefined
  }
}

/** The key, made on first use. Only this user may read the file. */
export function ensureKey(home: string): string {
  const have = readKey(home)
  if (have && have.length >= 32) return have
  const file = keyFile(home)
  mkdirSync(dirname(file), { recursive: true })
  const key = randomBytes(32).toString('hex')
  writeFileSync(file, `${key}\n`, { mode: 0o600 })
  if (existsSync(file)) chmodSync(file, 0o600)
  return key
}

/**
 * Is this request from the connector, and not from a page? A browser always says where a request came from
 * (Origin, Sec-Fetch-Site) and a page cannot take those off, so a request that carries either is refused whatever
 * key it shows. That leaves programs on this machine, which must show the key.
 */
export function fromConnector(headers: Record<string, string | string[] | undefined>, key: string, port: number): boolean {
  if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(String(headers.host ?? ''))) return false
  if (headers.origin !== undefined || headers['sec-fetch-site'] !== undefined) return false
  if (!String(headers['content-type'] ?? '').startsWith('application/json')) return false
  const shown = Buffer.from(/^Bearer (\S+)$/.exec(String(headers.authorization ?? ''))?.[1] ?? '')
  const real = Buffer.from(key)
  return real.length >= 32 && shown.length === real.length && timingSafeEqual(shown, real)
}

const says = (out: object, isError = false): ToolResult => ({ content: [{ type: 'text', text: JSON.stringify(out) }], ...(isError ? { isError: true } : {}) })

/** Run one tool by name, on the board. A tool that is not offered is refused; so are arguments that do not fit. */
export async function runTool(tools: ConnectorTool[], name: string, args: unknown): Promise<ToolResult> {
  const tool = tools.find((t) => t.name === name)
  if (!tool) return says({ error: `The board offers no tool called "${name}". It offers: ${tools.map((t) => t.name).join(', ')}.` }, true)
  const fits = z.object(tool.input).safeParse(args ?? {})
  if (!fits.success) return says({ error: `That does not fit what "${name}" takes: ${fits.error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ')}` }, true)
  try {
    const out = await tool.run(fits.data)
    const refused = /^\{"error":/.test(out.content[0]?.text ?? '')
    return refused ? { ...out, isError: true } : out
  } catch (error) {
    return says({ error: error instanceof Error ? error.message : String(error) }, true)
  }
}

/** The protocol versions this speaks, newest first. */
const VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05']

export interface Speaks {
  tools: ConnectorTool[]
  /** Told to Claude when the connector is opened: how to use the tools, and the rules the board keeps. */
  guide: string
  /** Run a tool. The program beside the board sends this to the board; a test runs it directly. */
  call(name: string, args: unknown): Promise<ToolResult>
}

/**
 * Answer one message of the protocol. Nothing is returned for a message that wants no answer.
 * Only what a tool connector needs is spoken: opening, listing the tools, calling one.
 */
export async function answer(message: unknown, speaks: Speaks): Promise<object | undefined> {
  const m = (message && typeof message === 'object' ? message : {}) as { id?: unknown; method?: unknown; params?: Record<string, unknown> }
  const wantsAnswer = m.id !== undefined && m.id !== null
  const ok = (result: object) => (wantsAnswer ? { jsonrpc: '2.0', id: m.id, result } : undefined)
  const no = (code: number, text: string) => (wantsAnswer ? { jsonrpc: '2.0', id: m.id, error: { code, message: text } } : undefined)
  if (typeof m.method !== 'string') return no(-32600, 'Not a request.')
  switch (m.method) {
    case 'initialize': {
      const asked = String(m.params?.protocolVersion ?? '')
      return ok({ protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[0], capabilities: { tools: {} }, serverInfo: { name: 'kiln', title: 'Kiln board', version: '1' }, instructions: speaks.guide })
    }
    case 'ping':
      return ok({})
    case 'tools/list':
      return ok({
        tools: speaks.tools.map((t) => {
          const { $schema: _, ...inputSchema } = z.toJSONSchema(z.object(t.input)) as Record<string, unknown>
          return { name: t.name, description: t.description, inputSchema, annotations: { readOnlyHint: t.looks, openWorldHint: false } }
        })
      })
    case 'tools/call': {
      const name = String(m.params?.name ?? '')
      if (!speaks.tools.some((t) => t.name === name)) return no(-32602, `No tool called "${name}".`)
      return ok(await speaks.call(name, m.params?.arguments ?? {}))
    }
    default:
      return m.method.startsWith('notifications/') ? undefined : no(-32601, `This connector does not do "${m.method}".`)
  }
}
