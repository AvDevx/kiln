// What the pipeline manager tells the person when they come back: what happened on the board since she last told
// them. Read from the log, so it is the same whoever asks and however long they were away.
//
// What waits for the person right now is not here: that is read from the board as it stands (board.ts), because a
// thing that waited yesterday and was answered since is no longer news.

import type { FactoryEvent } from './state.ts'

export interface Line {
  at: string
  repo?: string
  issue?: number
  text: string
}

export interface SinceThen {
  /** What the manager did that nobody asked for: repairs, starts, reminders, a call on a design. */
  managerDid: Line[]
  /** What the pipeline manager did herself, on a schedule or in an earlier conversation. */
  youDid: Line[]
  /** What came of the work: pull requests opened and merged, tickets handed back, runs that failed. */
  happened: Line[]
}

/** How far back a first look goes, when she has never told the person anything. */
export const FIRST_LOOK_MS = 24 * 3600_000
const MOST = 30

const OUTCOMES: Partial<Record<FactoryEvent['kind'], (e: FactoryEvent) => string>> = {
  pr: (e) => `A pull request was opened${e.detail ? `: ${e.detail}` : ''}`,
  merged: () => 'Its pull request was merged and the ticket closed',
  handback: (e) => `The team handed it back${e.detail ? `: ${e.detail}` : ''}`,
  failed: (e) => `A run failed${e.detail ? `: ${e.detail}` : ''}`,
  report: () => 'It was checked and a report written; no code changed',
  paused: () => "The plan's own limit was hit and the work paused",
  design: () => 'The UI designer drew it and it waits for approval',
  fallback: (e) => `${e.detail ?? 'Something failed'}${e.did ? ` ${e.did}` : ''}`
}

const short = (s: string) => (s.length > 300 ? `${s.slice(0, 297)}...` : s)
const line = (e: FactoryEvent, text: string): Line => ({ at: e.ts, ...(e.repo && e.repo !== '*' ? { repo: e.repo } : {}), ...(e.issue !== undefined ? { issue: e.issue } : {}), text: short(text) })

/** What the log holds after `since`, sorted into who did it. The newest are kept when there is too much. */
export function sinceThen(events: FactoryEvent[], since: string): SinceThen {
  const after = events.filter((e) => e.ts > since)
  return {
    managerDid: after.filter((e) => e.unasked).map((e) => line(e, e.detail ?? '')).slice(-MOST),
    youDid: after.filter((e) => e.kind === 'action' && e.by === 'pipeline').map((e) => line(e, e.detail ?? '')).slice(-MOST),
    happened: after.flatMap((e) => ((say) => (say && !e.unasked ? [line(e, say(e))] : []))(OUTCOMES[e.kind])).slice(-MOST)
  }
}
