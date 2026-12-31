// What the manager does when nobody asked.
//
// She is woken only by what calls for attention: a failure, a stuck agent, a fallback, a hand-back, a run ending,
// and something that has waited on the person too long. On her own she makes two repairs, once each per ticket:
// she tries a ticket again when it failed for a reason that was not the work, and she restarts an agent that is
// stuck. If the repair does not hold she stops and leaves the ticket with the person, saying what she tried.
//
// This file only decides. It is given what happened and answers with what to do; the board does it. Nothing here
// calls Claude, so watching costs no usage.

import type { FactoryEvent } from './state.ts'
import { isRateLimit } from './limits.ts'
import { stopOf } from './stop.ts'

/** asked: she never acts on her own. watch: she repairs and reports. build: as watch, and she keeps the team busy. */
export type Mode = 'asked' | 'watch' | 'build'
export const MODES: Mode[] = ['asked', 'watch', 'build']

export interface Memory {
  mode: Mode
  /** In "keep building": the most runs she starts on her own in a day. */
  dailyStarts: number
  /** The number of the last event she has looked at. */
  seen?: number
  /** The one repair made on a ticket ("repo#issue"), so the same one is never made twice. */
  repairs: Record<string, { what: 'retry' | 'restart'; at: string; why: string }>
  /** Tickets she left with the person, and why. */
  needs: Record<string, string>
  /** What she has already reminded the person of. */
  reminded: string[]
  /** How many runs she started on her own, and on which day. */
  starts: { day: string; n: number }
  /** Tickets stopped by Claude's own limit, and when it lifts: each is started again then, by itself. */
  paused?: Record<string, string>
  /** Tickets whose incomplete proof she sent back to the developer, once each. */
  sentBack?: Record<string, string>
}

export const freshMemory = (): Memory => ({ mode: 'watch', dailyStarts: 10, repairs: {}, needs: {}, reminded: [], starts: { day: '', n: 0 } })

export type Step =
  /** Try the ticket again. */
  | { do: 'retry'; repo: string; issue: number; why: string }
  /** Send a ticket whose pull request is open back to the developer, on the work it has. */
  | { do: 'again'; repo: string; issue: number; why: string }
  /** Stop the stuck run and start the ticket again. */
  | { do: 'restart'; repo: string; issue: number; pid: number; why: string }
  /** Leave the ticket with the person. */
  | { do: 'needs'; repo: string; issue: number; why: string }
  /** Start the next ready tickets in a repo. */
  | { do: 'start'; repo: string; why: string }
  /** Worth a line in what she did, and nothing more. */
  | { do: 'note'; repo: string; issue?: number; why: string }
  /** Tell the person now: something needs them. */
  | { do: 'notify'; text: string }

/** What the board knows now that the log does not say. */
export interface Now {
  at: Date
  /** No run is going and nothing waits in the queue. */
  idle: boolean
  /** Repos with a ready ticket nobody has started. */
  ready: string[]
  /** What waits on the person, and since when. */
  waiting: { key: string; since: string; text: string }[]
  /** How long something may wait on the person before she reminds them. */
  remindAfterMs: number
  /** Why nothing new may start now: today's limit is reached, or Claude's own. Left out: nothing stops it. */
  hold?: string
}

/** A failure that says nothing about the work: the install, the network or the sandbox let the run down. */
export function notTheWork(e: FactoryEvent): boolean {
  const text = `${e.detail ?? ''}\n${e.error ?? ''}`
  if (/rate limit|usage limit|credit|401|403|not logged in|authenticat/i.test(text)) return false
  return /install|npm |pnpm |bun |yarn |ECONN|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up|network|fetch failed|timed out|timeout|sandbox|worktree|could not resolve host|Command failed|5\d\d /i.test(text)
}

const short = (s: string | undefined, n = 140) => ((s ?? '').split('\n')[0] ?? '').slice(0, n)

/**
 * What to do about everything that happened since she last looked. `memory` is changed in place: what she has
 * seen, the repairs she has made and the tickets she has left with the person.
 */
export function decide(events: FactoryEvent[], memory: Memory, now: Now): Step[] {
  const steps: Step[] = []
  const last = events.at(-1)?.n ?? 0
  // The first look after a start: what is already in the log is history, not news.
  if (memory.seen === undefined) memory.seen = last
  const news = events.filter((e) => (e.n ?? 0) > memory.seen!)
  memory.seen = last
  // Claude's own limit is a pause, in every mode: the ticket is started again by itself when the limit lifts.
  // It is not a repair, and a ticket may be paused more than once.
  memory.paused ??= {}
  for (const e of news) if (e.kind === 'paused' && e.issue !== undefined && e.until) memory.paused[`${e.repo}#${e.issue}`] = e.until
  for (const [key, until] of Object.entries(memory.paused)) {
    if (Date.parse(until) > now.at.getTime() || !now.idle) continue
    delete memory.paused[key]
    const [repo, issue] = [key.slice(0, key.lastIndexOf('#')), Number(key.slice(key.lastIndexOf('#') + 1))]
    steps.push({ do: 'retry', repo, issue, why: `Started #${issue} again: Claude's own limit has lifted. Nothing had failed.` })
  }
  if (memory.mode === 'asked') return steps

  for (const e of news) {
    const key = `${e.repo}#${e.issue}`
    // A ticket that got to a pull request is over its trouble: a later failure is a new one.
    if (e.kind === 'pr' || e.kind === 'merged') {
      delete memory.repairs[key]
      delete memory.needs[key]
      // The team passed it and the proof is not complete: the developer gets it once more before the person does.
      const stop = e.kind === 'pr' && e.issue !== undefined ? stopOf(events.filter((x) => x.repo === e.repo && x.issue === e.issue && (x.n ?? 0) <= (e.n ?? 0))) : undefined
      memory.sentBack ??= {}
      if (stop?.kind === 'work' && stop.by === 'Runner') {
        if (memory.sentBack[key] || stop.times > 1) {
          const why = `#${e.issue} stopped again for the same reason after I sent it back once: ${stop.reason} I have left it with you.`
          memory.needs[key] = why
          steps.push({ do: 'needs', repo: e.repo, issue: e.issue!, why }, { do: 'notify', text: why })
        } else {
          memory.sentBack[key] = e.ts
          steps.push({ do: 'again', repo: e.repo, issue: e.issue!, why: `Sent #${e.issue} back to the developer once: ${stop.reason}` })
        }
      } else if (e.kind === 'merged' || stop?.kind === 'review') delete memory.sentBack[key]
    } else if (e.kind === 'stage') delete memory.needs[key]
    else if ((e.kind === 'failed' || e.kind === 'stuck') && e.issue !== undefined && e.by !== 'manager') {
      const tried = memory.repairs[key]
      const what = e.kind === 'stuck' ? 'restart' : 'retry'
      const said = e.kind === 'stuck' ? `the agent on it stopped taking steps (${short(e.detail, 60) || 'no step for a long time'})` : short(e.detail)
      if (tried) {
        const why = `#${e.issue} failed again after I ${tried.what === 'retry' ? 'tried it again' : 'restarted its agent'} once: ${said}. I have left it with you.`
        memory.needs[key] = why
        steps.push({ do: 'needs', repo: e.repo, issue: e.issue, why }, { do: 'notify', text: why })
      } else if (e.kind === 'stuck') {
        const why = `Restarted the agent on #${e.issue}: ${said}.`
        memory.repairs[key] = { what, at: e.ts, why }
        steps.push({ do: 'restart', repo: e.repo, issue: e.issue, pid: e.pid, why })
      } else if (notTheWork(e)) {
        const why = `Tried #${e.issue} again: it failed for a reason that was not the work (${said}).`
        memory.repairs[key] = { what, at: e.ts, why }
        steps.push({ do: 'retry', repo: e.repo, issue: e.issue, why })
      } else if (isRateLimit(`${e.detail ?? ''}\n${e.error ?? ''}`)) {
        // The runner has already waited as long as it may. Trying again at once would only meet the same limit.
        const why = `#${e.issue} stopped on GitHub's request limit, not on the work: ${said}. Press Try again once the limit has lifted.`
        memory.needs[key] = why
        steps.push({ do: 'needs', repo: e.repo, issue: e.issue, why }, { do: 'notify', text: why })
      } else {
        const why = `#${e.issue} failed and it looks like the work itself: ${said}. I did not try it again.`
        memory.needs[key] = why
        steps.push({ do: 'needs', repo: e.repo, issue: e.issue, why }, { do: 'notify', text: why })
      }
    } else if (e.kind === 'handback' && e.issue !== undefined) {
      steps.push({ do: 'notify', text: `The team handed #${e.issue} back to you: ${short(e.detail)}` })
    } else if (e.kind === 'fallback') {
      const why = `${short(e.detail)} ${short(e.did)}`.trim()
      steps.push({ do: 'note', repo: e.repo, ...(e.issue !== undefined ? { issue: e.issue } : {}), why: `Saw a fallback: ${why}` })
      if (e.act) steps.push({ do: 'notify', text: `Something needs you: ${why}` })
    } else if (e.kind === 'ran' && e.verdict === 'failed') {
      steps.push({ do: 'note', repo: e.repo, why: 'A run ended with a failure.' })
    }
  }

  // Something has waited on the person a long time: say so once.
  for (const w of now.waiting) {
    if (memory.reminded.includes(w.key) || now.at.getTime() - Date.parse(w.since) < now.remindAfterMs) continue
    memory.reminded.push(w.key)
    steps.push({ do: 'notify', text: `Still waiting for you: ${w.text}` })
  }
  const still = new Set(now.waiting.map((w) => w.key))
  memory.reminded = memory.reminded.filter((k) => still.has(k))

  // Keep building: with nothing going, start the next ready ticket, up to the day's limit.
  if (memory.mode === 'build' && now.idle && now.ready.length && !now.hold && !steps.some((s) => s.do === 'retry' || s.do === 'restart' || s.do === 'again')) {
    const day = now.at.toISOString().slice(0, 10)
    if (memory.starts.day !== day) memory.starts = { day, n: 0 }
    if (memory.starts.n < memory.dailyStarts) {
      memory.starts.n++
      steps.push({ do: 'start', repo: now.ready[0]!, why: `Started the next ready ticket in ${now.ready[0]}: nothing else was running (${memory.starts.n} of ${memory.dailyStarts} today).` })
    } else if (memory.starts.n === memory.dailyStarts) {
      memory.starts.n++
      steps.push({ do: 'notify', text: `I have started ${memory.dailyStarts} runs today, the limit you set. Ready tickets are waiting for you to start them.` })
    }
  }
  return steps
}
