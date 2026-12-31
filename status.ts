// The one rule that says what a ticket is doing: a state and a reason, worked
// out from its events. The board shows nothing about a ticket's progress that
// does not come from here.

import type { FactoryEvent } from './state.ts'

export interface Status {
  state: 'working' | 'waiting' | 'stopped' | 'done'
  /** In plain words. Empty while an agent works: `role`, `stage` and `step` say it then. */
  reason: string
  /** Whose move it is while waiting or stopped. */
  for?: 'you' | 'factory'
  /** When it got into this state. */
  since: string
  role?: string
  stage?: string
  round?: number
  /** The agent's latest step, and when it took it. */
  step?: string
  stepAt?: string
  /** No step for a while. Still working. */
  quiet?: true
  /** No step for so long that it counts as stopped. */
  stuck?: true
}

/** What the rule needs to know beyond the events. */
export interface Facts {
  now: number
  alive(pid: number): boolean
  /** The latest step of the stage this event started. */
  lastStep(stage: FactoryEvent): { ts: string; text: string } | undefined
  quietMs: number
  stuckMs: number
}

/** Records that say something happened without changing what the ticket is doing. */
const NOTES = new Set(['quiet', 'stuck', 'fallback', 'action', 'skipped'])

const minutes = (ms: number) => `${Math.round(ms / 60_000)} minutes`

/** `events` are one ticket's, oldest first. */
export function statusOf(events: FactoryEvent[], facts: Facts): Status | undefined {
  const e = events.findLast((x) => !NOTES.has(x.kind))
  if (!e) return undefined
  const base = { since: e.ts, ...(e.role ? { role: e.role } : {}), ...(e.round ? { round: e.round } : {}) }
  const mine = (reason: string): Status => ({ state: 'waiting', for: 'you', reason, ...base })
  const gone = (s: Status): Status => (facts.alive(e.pid) ? s : { state: 'stopped', for: 'you', reason: 'The run ended before this ticket was finished.', since: s.since, ...(s.stage ? { stage: s.stage } : {}) })

  switch (e.kind) {
    case 'merged':
      return { state: 'done', reason: 'Merged', ...base }
    case 'closed':
      return { state: 'done', reason: 'Checked and closed', ...base }
    case 'pr':
      return mine('Pull request to review')
    case 'design':
      return mine('Design to approve')
    case 'report':
      return mine('Report to read')
    case 'assigned':
      return e.verdict === 'team' ? { state: 'waiting', for: 'factory', reason: 'Given to the team. It joins the next run.', ...base } : mine(e.detail ?? 'Left with you')
    case 'handback':
      return { state: 'stopped', for: 'you', reason: e.detail ?? 'The team handed this back.', ...base }
    case 'failed':
      return { state: 'stopped', for: 'you', reason: e.detail ?? 'The run failed.', ...base }
    case 'wait':
      return gone({ state: 'waiting', for: 'factory', reason: e.detail ?? 'Waiting', ...base })
    case 'waited':
    case 'planned':
    case 'staged':
      return gone({ state: 'waiting', for: 'factory', reason: e.kind === 'planned' ? 'Planned. Getting a workspace.' : e.kind === 'staged' ? 'Passing to the next role' : 'Starting', ...base })
    case 'shipping':
      return gone({ state: 'working', reason: 'Opening the pull request', ...base })
    case 'stage': {
      const step = facts.lastStep(e)
      const working: Status = { state: 'working', reason: '', ...base, ...(e.stage ? { stage: e.stage } : {}), ...(step ? { step: step.text, stepAt: step.ts } : {}) }
      if (!facts.alive(e.pid)) return gone(working)
      const silent = facts.now - Date.parse(step?.ts ?? e.ts)
      if (silent >= facts.stuckMs) return { ...working, state: 'stopped', for: 'you', stuck: true, reason: `No step for ${minutes(silent)}. The agent looks stuck.` }
      if (silent >= facts.quietMs) return { ...working, quiet: true, reason: `No step for ${minutes(silent)}. Stuck at ${minutes(facts.stuckMs)}.` }
      return working
    }
    default:
      return undefined
  }
}
