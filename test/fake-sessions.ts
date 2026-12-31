// Stand-in conversations with Claude: each message is answered from a script, a few words at a time, and every
// session that was opened is kept so a test can see how many there were and what each was told.

import type { OpenSession, SentImage, SessionOptions, Sessions } from '../sessions.ts'

export interface FakeSession {
  options: SessionOptions
  /** Every message it was sent, in order. */
  heard: string[]
  /** The pictures that came with each message, in the same order. */
  seen: SentImage[][]
  interrupted: number
  closed: boolean
  /** Let the turn in progress end. Until then the answer has been written but the turn is still going. */
  finish(): void
}

/** `answer` gives the reply to a message. With `hold`, a turn waits for `finish()` before it ends. */
export function fakeSessions(answer: (text: string, n: number) => string, hold = false): Sessions & { opened: FakeSession[] } {
  const opened: FakeSession[] = []
  return {
    opened,
    open(options) {
      let release: (() => void) | undefined
      const me: FakeSession = { options, heard: [], seen: [], interrupted: 0, closed: false, finish: () => release?.() }
      opened.push(me)
      const session: OpenSession = {
        async send(text, hear, images) {
          me.heard.push(text)
          me.seen.push(images ?? [])
          hear({ type: 'session', id: options.resume ?? `session-${opened.length}` })
          const reply = answer(text, me.heard.length)
          for (const word of reply.split(/(?<= )/)) hear({ type: 'words', text: word })
          if (hold) await new Promise<void>((r) => (release = r))
          hear({ type: 'said', text: reply })
          return {}
        },
        async interrupt() {
          me.interrupted++
          release?.()
        },
        close() {
          me.closed = true
          release?.()
        },
        get closed() {
          return me.closed
        }
      }
      return session
    }
  }
}
