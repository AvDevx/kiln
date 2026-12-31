// Why a ticket waits for the person: what kind of stop it is, who stopped it, the reason in a sentence and the one
// thing to do next. Worked out from the ticket's events as the log has them, so a ticket from before this rule was
// written gets a reason too. Nothing here calls Claude or GitHub.

import type { FactoryEvent } from './state.ts'
import { conflictsIn } from './points.ts'

/**
 * work: the team could not make it pass. unchecked: nothing failed, part could not be run. environment: the sandbox
 * or the backend lacked something. decision: only the person can say which way it goes. kiln: the factory itself
 * failed, not the team. limit: a usage or request limit. design, report, review: the ordinary things that are the
 * person's to do.
 */
export type StopKind = 'work' | 'unchecked' | 'environment' | 'decision' | 'kiln' | 'limit' | 'design' | 'report' | 'review'
export type NextDo = 'send-back' | 'decide' | 'check' | 'fix-environment' | 'try-again' | 'approve' | 'read' | 'review' | 'wait'

export interface Stop {
  kind: StopKind
  /** Who stopped it: a role, "Runner" or "Manager". */
  by: string
  stage?: string
  round?: number
  /** One sentence, no markdown, at most 240 characters. */
  reason: string
  /** The full text behind the reason, when there is more. */
  detail?: string
  next: { do: NextDo; text: string }
  /** The log of the stage that stopped it, when known. */
  log?: string
  since: string
  /** How many times in a row this ticket has stopped for this same reason. 1 the first time. */
  times: number
}

const NEXT: Record<NextDo, string> = {
  'send-back': 'Send it back to the team with what to change, or finish it yourself on the pull request.',
  decide: 'Decide which stands, change the ticket to say so, then send it back.',
  check: 'Check by hand what the report lists, then close the ticket.',
  'fix-environment': 'Give the team what it lacked, then start it again.',
  'try-again': 'Start it again.',
  approve: 'Approve the design or ask for changes.',
  read: 'Read the report, then close the ticket.',
  review: 'Review the pull request and merge it.',
  wait: 'Nothing failed in the work. Start it again once the limit has lifted.'
}

/** Records that say something happened without changing where the ticket stands. */
const NOTES = new Set(['quiet', 'stuck', 'fallback', 'action', 'skipped', 'used', 'health', 'feature-review'])
/** Records a ticket comes to rest on. */
const ENDS = new Set(['pr', 'handback', 'failed', 'design', 'report', 'assigned'])

/** Stops that say nothing about the team's work. */
const OURS = new Set<StopKind>(['kiln', 'limit', 'environment'])

const MOST = 240
/** Text with its markdown taken out, on one line. */
function plain(text: string, most = MOST): string {
  const flat = text.replace(/^\s*#+ .*$/gm, '').replace(/^\s*>\s?/gm, '').replace(/[*_`]/g, '').replace(/\s+/g, ' ').trim()
  return flat.length > most ? `${flat.slice(0, most - 1).trimEnd()}…` : flat
}

/** The first sentence of a text, without markdown, short enough for a card. */
export function oneSentence(text: string, most = MOST): string {
  const flat = plain(text, 100_000)
  const first = flat.split(/(?<=[.!?])\s+(?=[A-Z"'(])/)[0] ?? ''
  return first.length > most ? `${first.slice(0, most - 1).trimEnd()}…` : first
}

/** What kind of failure a run's error is: a limit, the factory's own doing, the environment, or the work. */
export function failureKind(text: string): StopKind {
  if (/rate limit|usage limit|secondary rate|limit (was )?reached/i.test(text)) return 'limit'
  if (/\bgh (pr|issue|api|label)\b|GraphQL|could not add label|label .* not found/i.test(text)) return 'kiln'
  if (/install|npm |pnpm |bun |yarn |go build|go mod|ECONN|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up|network|fetch failed|timed out|timeout|sandbox|worktree|could not resolve host|Command failed/i.test(text)) return 'environment'
  return 'work'
}

const DECISION = /conflict|contradict|has to decide|must decide|which (one )?stands|needs a decision/i
const ENVIRONMENT = /\bdocker\b|\bmongod?\b|\bredis\b|database|backend|gateway|sandbox|not available|no browser|cannot run|cannot reach|could not reach|not running|no network/i

const named = (role: string) => role.charAt(0).toUpperCase() + role.slice(1).toLowerCase()

/** The stop a ticket came to at `end`, from the events of that try. */
function stopAt(events: FactoryEvent[], end: number): Omit<Stop, 'times'> {
  const e = events[end]!
  const start = Math.max(0, events.slice(0, end + 1).findLastIndex((x) => x.kind === 'planned'))
  const tried = events.slice(start, end + 1)
  const stageOf = (role: string) => tried.findLast((x) => x.kind === 'stage' && (x.role ?? '').toLowerCase().startsWith(role.toLowerCase()))
  const where = (role: string) => {
    const s = stageOf(role)
    return { ...(s?.stage ? { stage: s.stage } : {}), ...(s?.round ? { round: s.round } : {}), ...(s?.log ? { log: s.log } : {}) }
  }
  const make = (kind: StopKind, by: string, reason: string, next: NextDo, detail?: string): Omit<Stop, 'times'> => ({ kind, by, reason, next: { do: next, text: NEXT[next] }, since: e.ts, ...(detail && plain(detail, 100_000) !== reason ? { detail } : {}) })

  if (e.kind === 'design') return make('design', e.role ?? 'UI designer', 'The design is drawn, and nothing is built until you answer.', 'approve')
  if (e.kind === 'report') return e.verdict === 'unchecked' ? make('unchecked', e.role ?? 'Tester', 'Nothing failed, but part of this could not be checked.', 'check', e.detail) : make('report', e.role ?? 'Tester', 'The team checked this and changed no code.', 'read', e.detail)
  if (e.kind === 'assigned') return make('decision', 'Manager', oneSentence(e.detail ?? 'The manager left this with you.'), 'decide', e.detail)

  if (e.kind === 'failed') {
    const text = `${e.detail ?? ''}\n${e.error ?? ''}`
    const kind = failureKind(text)
    // A command that failed prints its own error last: that is the reason, not the command line.
    const lines = (e.detail ?? '').split('\n').map((l) => l.trim()).filter(Boolean)
    const said = /^Command failed/.test(lines[0] ?? '') && lines.length > 1 ? lines.at(-1)! : (e.detail ?? '')
    return make(kind, 'Runner', plain(said) || 'The run failed and left no reason.', kind === 'limit' ? 'wait' : kind === 'work' ? 'send-back' : 'try-again', e.error)
  }

  if (e.kind === 'handback') {
    const detail = e.detail ?? ''
    const role = /^The ([\w ]+?) (?:reported|could not go on|made no commits|handed back)/i.exec(detail)?.[1]
    const by = role ? named(role) : e.by === 'runner' ? 'Runner' : 'Manager'
    const said = role ? detail.split('\n').slice(1).join('\n').trim() || detail : detail
    const reason = oneSentence(said) || 'The team handed this back and left no reason.'
    const kind: StopKind = /limit/i.test(detail) && /\$|dollar|estimate/i.test(detail) ? 'limit' : DECISION.test(detail) ? 'decision' : ENVIRONMENT.test(detail) ? 'environment' : 'work'
    return { ...make(kind, by, reason, kind === 'limit' ? 'wait' : kind === 'decision' ? 'decide' : kind === 'environment' ? 'fix-environment' : 'send-back', detail), ...(role ? where(role) : {}) }
  }

  // A pull request: what the try left open says whether it is one to review or one the team could not finish.
  const conflicts = conflictsIn(tried.findLast((x) => x.kind === 'points')?.points ?? [])
  if (conflicts.length) {
    const c = conflicts[0]!
    return make('decision', 'Reviewer', plain(`A point you sent back contradicts the ticket: ${(c.answer === 'conflict' ? c.say : c.checkSay) ?? c.say ?? c.checkSay ?? c.text}`), 'decide')
  }
  const gate = tried.findLast((x) => x.kind === 'staged')
  if (gate?.verdict === 'changes') {
    const by = (gate.role ?? 'A gate').replace(/ \d+$/, '')
    return { ...make('work', by, oneSentence(gate.why ?? gate.detail ?? '') || `The ${by.toLowerCase()} still wants changes.`, 'send-back', gate.detail), ...where(by) }
  }
  const missing = tried.findLast((x) => x.kind === 'proof')?.proof?.missing ?? []
  if (missing.length) return make('work', 'Runner', plain(`The proof is not complete: ${missing[0]}`), 'send-back', missing.join('\n'))
  return make('review', 'Manager', 'The team passed this and opened its pull request.', 'review')
}

/** Why a ticket waits for the person. `events` are one ticket's, oldest first. Undefined while it is being worked, waits on the factory, or is done. */
export function stopOf(events: FactoryEvent[]): Stop | undefined {
  const all = events.filter((e) => !NOTES.has(e.kind))
  const last = all.length - 1
  const e = all[last]
  if (!e || !ENDS.has(e.kind) || (e.kind === 'assigned' && e.verdict !== 'person')) return undefined
  const stop = stopAt(all, last)
  let times = 1
  for (let i = last - 1; i >= 0; i--) {
    if (!ENDS.has(all[i]!.kind)) continue
    const before = stopAt(all, i)
    // The factory's own failures between two tries are not the team stopping for another reason.
    if (OURS.has(before.kind) && !OURS.has(stop.kind)) continue
    if (before.kind !== stop.kind || before.reason !== stop.reason) break
    times++
  }
  return { ...stop, times }
}

/** What a card says under a stopped ticket: the reason, whether it has happened before, and what to do next. */
export function noteOf(stop: Stop): string {
  const again = stop.times > 1 ? ` It has stopped for this reason ${stop.times} times: sending it back as it is will not change that.` : ''
  return `${stop.reason}${/[.!?…"]$/.test(stop.reason) ? '' : '.'}${again} ${stop.next.text}`
}

/** One line for a reminder: the ticket, and why it waits. */
export const waitLine = (number: number, title: string, stop: Stop | undefined): string => (stop ? `#${number} "${title}": ${stop.reason}` : `#${number} "${title}" (needs you)`)

/** Whether sending a handed-back ticket round again, as it is, could change anything. */
export const worthAnotherTry = (stop: Stop | undefined): boolean => !stop || (stop.times < 2 && stop.kind !== 'decision')
