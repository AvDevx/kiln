// What the factory is doing right now, written as it happens.
// One JSON object per line in state/events.jsonl. The board reads it.

import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const FILE = join(dirname(fileURLToPath(import.meta.url)), 'state', 'events.jsonl')

export type EventKind =
  | 'grilling' // a grilling session is open for a card
  | 'grilled' // that session ended
  | 'planned' // the manager decided which roles the ticket needs; detail is why
  | 'stage' // a role started work on a ticket; `stage` says which flow stage
  | 'staged' // that role finished; ms, verdict and context say how it went
  | 'shipping' // pushing and opening the pull request
  | 'pr' // pull request opened; detail is its URL
  | 'assigned' // the manager decided who does a ticket that was labelled for a person; verdict is 'team' or 'person', detail is why
  | 'report' // a check-only ticket was checked and no code changed; detail is the written report
  | 'design' // the UI designer drew the ticket and it waits for a person to approve it
  | 'handback' // the team gave up; detail is the reason
  | 'merged' // the ticket's pull request was merged and the ticket closed
  | 'failed' // the run threw; detail is the error

export interface FactoryEvent {
  ts: string
  repo: string
  kind: EventKind
  /** Process that is doing the work. Dead pid = the work stopped. */
  pid: number
  issue?: number
  /** Card reference or idea text for a feature being grilled. */
  card?: string
  detail?: string
  log?: string
  /** The flow stage id, for 'stage' events. */
  stage?: string
  /** Who is doing it: Designer, Developer 1, Reviewer, Tester, Manager. */
  role?: string
  /** 1 for the first pass; higher after a send-back. */
  round?: number
  /** For 'staged': how long the stage took, in milliseconds. */
  ms?: number
  /** For 'staged' at a gate: pass, changes or none. At other stages: done or blocked. */
  verdict?: string
  /** For 'staged': how full the agent's session got, as the sandbox reports it (for example "40k"). */
  context?: string
  /** For 'staged': commits the stage made. */
  commits?: number
  /** In a few words, why this happened: why a gate sent the work back, or why a ticket is being worked a second time. */
  why?: string
}

export function record(event: Omit<FactoryEvent, 'ts' | 'pid'> & { pid?: number }): void {
  mkdirSync(dirname(FILE), { recursive: true })
  appendFileSync(FILE, JSON.stringify({ ts: new Date().toISOString(), pid: process.pid, ...event }) + '\n')
}

/**
 * A person's answer on the design of one ticket. Kept apart from the designs themselves, in a folder no sandbox
 * can write to, so an agent cannot approve its own drawing.
 */
export interface DesignReview {
  /** waiting: drawn, and nothing is built until a person answers. changes: the person wants it redrawn. approved: build it. */
  state: 'waiting' | 'changes' | 'approved'
  at: string
  /** How many times it has been drawn. */
  round: number
  /** What the person asked the designer to change, or said when approving. */
  changes?: string
  /** The notes written before any code, kept so the build goes on from them without the stages running again. */
  notes: { stage: string; text: string }[]
}
const REVIEWS = join(dirname(fileURLToPath(import.meta.url)), 'state', 'design-reviews')
const reviewFile = (repo: string, issue: number) => join(REVIEWS, repo, `${issue}.json`)

export function designReview(repo: string, issue: number): DesignReview | undefined {
  try {
    return JSON.parse(readFileSync(reviewFile(repo, issue), 'utf8')) as DesignReview
  } catch {
    return undefined
  }
}

export function saveDesignReview(repo: string, issue: number, review: DesignReview): void {
  mkdirSync(dirname(reviewFile(repo, issue)), { recursive: true })
  writeFileSync(reviewFile(repo, issue), JSON.stringify(review, null, 2))
}

export function readEvents(): FactoryEvent[] {
  if (!existsSync(FILE)) return []
  const events: FactoryEvent[] = []
  for (const line of readFileSync(FILE, 'utf8').split('\n')) {
    if (!line.trim()) continue
    try {
      events.push(JSON.parse(line) as FactoryEvent)
    } catch {
      // A half-written last line is skipped.
    }
  }
  return events
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
