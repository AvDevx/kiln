// A conversation with Claude that stays open between messages.
//
// The chats and the grilling used to start a new `claude` process for every message, which cost about five seconds
// before the first word. Here one session is opened per conversation and each message is a turn in it: the second
// message starts in under a second. What Claude writes arrives piece by piece, so the page can show it as it comes.
//
// The real implementation is Anthropic's Agent SDK, with your own login, as the `claude` command used. A test can
// put a stand-in in its place with `useSessions`.

import { createSdkMcpServer, query, tool, type Options, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import type { z } from 'zod'

/** A tool the board itself gives a session. It runs here, in the board, not in the session. */
export interface SessionTool {
  name: string
  description: string
  input: z.ZodRawShape
  run(args: any): Promise<{ content: { type: 'text'; text: string }[] }>
}

/** The name a session knows a board tool by. */
export const boardTool = (name: string) => `mcp__board__${name}`

export interface SessionOptions {
  /** Claude's own tools are cut down to these: no other is even offered to the session. Left out: all of them. */
  only?: string[]
  /** Tools the board gives this session, on top of Claude's own. Each is allowed without asking. */
  tools?: SessionTool[]
  /** The folder the session works in. */
  cwd: string
  /** Other folders it may read. */
  dirs: string[]
  /** The tools it may use without asking, as the `claude` command names them. */
  allowedTools: string[]
  /** Added to Claude's own instructions for the whole conversation. */
  instructions: string
  /** Set in the session's environment, on top of the board's own. */
  env?: Record<string, string>
  /** Claude's id for an earlier conversation, to carry on from it. */
  resume?: string
}

/** A picture sent with a message: what kind it is, and its bytes in base64. */
export interface SentImage {
  type: string
  data: string
}

/** What a turn says as it goes. */
export type Heard =
  | { type: 'session'; id: string }
  /** A few more words of what it is writing now. */
  | { type: 'words'; text: string }
  /** A piece of writing, complete: it replaces the words heard since the last one. */
  | { type: 'said'; text: string }
  | { type: 'tool'; name: string; input: Record<string, unknown> }
  /** What the turn used, as the session reported it when the turn ended. */
  | { type: 'used'; usage: { in: number; out: number; cacheRead: number; cacheWrite: number }; model?: string }

export interface OpenSession {
  /** Send one message and hear the answer as it comes. Resolves when the turn has ended, with what went wrong if anything did. */
  send(text: string, hear: (e: Heard) => void, images?: SentImage[]): Promise<{ error?: string }>
  /** Cut the turn in progress short. The session stays open. */
  interrupt(): Promise<void>
  /** End the session. It can be carried on later from its id. */
  close(): void
  /** True once the session has ended, by `close` or on its own. */
  readonly closed: boolean
}

export interface Sessions {
  open(options: SessionOptions): OpenSession
}

const real: Sessions = {
  open(options) {
    /** Messages waiting to be handed to Claude, and the one waiting for the next. */
    const outbox: { text: string; images?: SentImage[] }[] = []
    let wake: (() => void) | undefined
    let closed = false
    let turn: { hear: (e: Heard) => void; end: (r: { error?: string }) => void } | undefined
    let errors = ''
    let busy: Promise<unknown> = Promise.resolve()

    async function* messages(): AsyncGenerator<SDKUserMessage> {
      while (!closed) {
        const next = outbox.shift()
        if (next === undefined) {
          await new Promise<void>((r) => (wake = r))
          continue
        }
        // Pictures go first, as Claude reads them best, and the words after. A message of pictures alone has no words.
        const content = next.images?.length
          ? [...next.images.map((i) => ({ type: 'image', source: { type: 'base64', media_type: i.type, data: i.data } })), ...(next.text.trim() ? [{ type: 'text', text: next.text }] : [])]
          : next.text
        yield { type: 'user', message: { role: 'user', content }, parent_tool_use_id: null, session_id: '' } as SDKUserMessage
      }
    }
    const end = (r: { error?: string }) => {
      const t = turn
      turn = undefined
      t?.end(r)
    }

    const opts: Options = {
      cwd: options.cwd,
      additionalDirectories: options.dirs,
      allowedTools: [...options.allowedTools, ...(options.tools ?? []).map((t) => boardTool(t.name))],
      ...(options.tools?.length ? { mcpServers: { board: createSdkMcpServer({ name: 'board', version: '1.0.0', tools: options.tools.map((t) => tool(t.name, t.description, t.input, t.run)) }) } } : {}),
      permissionMode: 'acceptEdits',
      // A cut-down session also gets none of the person's connectors (mail, chat, a browser).
      ...(options.only ? { tools: options.only, strictMcpConfig: true } : {}),
      systemPrompt: { type: 'preset', preset: 'claude_code', append: options.instructions },
      includePartialMessages: true,
      ...(options.resume ? { resume: options.resume } : {}),
      ...(options.env ? { env: { ...(Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== undefined)) as Record<string, string>), ...options.env } } : {}),
      stderr: (d) => (errors = (errors + d).slice(-2000))
    }
    const q = query({ prompt: messages(), options: opts })
    void (async () => {
      try {
        for await (const m of q) {
          if (m.type === 'system' && m.subtype === 'init') turn?.hear({ type: 'session', id: m.session_id })
          // A helper's own messages are its business; only what the session itself says is passed on.
          else if (m.type === 'stream_event' && !m.parent_tool_use_id) {
            const e = m.event as { type: string; delta?: { type: string; text?: string } }
            if (e.type === 'content_block_delta' && e.delta?.type === 'text_delta' && e.delta.text) turn?.hear({ type: 'words', text: e.delta.text })
          } else if (m.type === 'assistant' && !m.parent_tool_use_id) {
            for (const part of m.message.content as { type: string; text?: string; name?: string; input?: Record<string, unknown> }[]) {
              if (part.type === 'text' && part.text?.trim()) turn?.hear({ type: 'said', text: part.text.trim() })
              else if (part.type === 'tool_use' && part.name) turn?.hear({ type: 'tool', name: part.name, input: part.input ?? {} })
            }
          } else if (m.type === 'result') {
            const u = (m as unknown as { usage?: Record<string, number | undefined> }).usage
            // The model that did most of the writing, where the session says which models ran.
            const model = Object.entries((m as unknown as { modelUsage?: Record<string, { outputTokens?: number }> }).modelUsage ?? {}).sort((a, b) => (b[1].outputTokens ?? 0) - (a[1].outputTokens ?? 0))[0]?.[0]
            if (u) turn?.hear({ type: 'used', usage: { in: u.input_tokens ?? 0, out: u.output_tokens ?? 0, cacheRead: u.cache_read_input_tokens ?? 0, cacheWrite: u.cache_creation_input_tokens ?? 0 }, ...(model ? { model } : {}) })
            end(m.is_error ? { error: ('result' in m && m.result) || 'The session ended with an error.' } : {})
          }
        }
        closed = true
        end({ error: errors.trim().split('\n').at(-1) || 'The session ended before it answered.' })
      } catch (error) {
        closed = true
        end({ error: error instanceof Error ? error.message : String(error) })
      }
    })()

    return {
      send(text, hear, images) {
        if (closed) return Promise.resolve({ error: 'The session has ended.' })
        // One turn at a time: a message sent while a stopped turn is still winding down waits for it to end.
        const next = busy.then(
          () =>
            new Promise<{ error?: string }>((resolve) => {
              if (closed) return resolve({ error: 'The session has ended.' })
              turn = { hear, end: resolve }
              outbox.push({ text, ...(images?.length ? { images } : {}) })
              wake?.()
            })
        )
        busy = next
        return next
      },
      async interrupt() {
        await q.interrupt().catch(() => {})
      },
      close() {
        if (closed) return
        closed = true
        wake?.()
        q.close()
        end({ error: 'The session was closed.' })
      },
      get closed() {
        return closed
      }
    }
  }
}

/** The sessions in use. Read it where it is called, never keep a copy: it can be swapped. */
export let sessions: Sessions = real

/** Put other sessions in place of the real ones, for a test. */
export function useSessions(impl: Sessions): void {
  sessions = impl
}
