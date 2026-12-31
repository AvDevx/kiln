// What the factory is doing right now, written as it happens.
// One JSON object per line in state/events.jsonl. The board reads it.

import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { KILN_HOME } from './home.ts'

const FILE = join(KILN_HOME, 'state', 'events.jsonl')

import type { Proof } from './proof.ts'
import type { PointResult } from './points.ts'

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
  | 'used' // usage outside a ticket's stages: what says whose (manager, prepare, chat, design)
  | 'paused' // the plan's own limit was hit; until is when it lifts. Not a failure, and not a send-back
  | 'feature-review' // every ticket of a feature that builds has a pull request, and they were read together; detail is what was found
  | 'points' // what came of each point a person sent back: the developer's answer and the reviewer's check
  | 'proof' // what the pull request's evidence came to: each criterion's result, the checks as the runner ran them
  | 'design' // the UI designer drew the ticket and it waits for a person to approve it
  | 'handback' // the team gave up; detail is the reason
  | 'merged' // the ticket's pull request was merged and the ticket closed
  | 'failed' // the run threw; detail is the error
  | 'run' // a run started; detail says what it was asked to do
  | 'ran' // that run ended; verdict is 'ok' or 'failed'
  | 'wait' // something slow began, or a ticket is held up; `what` names it and detail says it in words
  | 'waited' // that wait is over; ms is how long it took
  | 'quiet' // an agent has taken no step for a while; detail says for how long
  | 'stuck' // an agent has taken no step for so long that it counts as stopped
  | 'fallback' // something failed and the factory carried on another way; detail is what failed, did is what it did instead
  | 'action' // a person, the manager or the pipeline manager did something on the board; detail says what
  | 'skipped' // a run looked at a ticket and left it; detail is why
  | 'health' // a check fails on a repo's base branch, before any ticket's change; detail says which
  | 'closed' // the runner closed a ticket that needed nothing more: a check that found nothing
  | 'resumed' // a run carried on from the commits an earlier run left on the ticket's branch

export interface FactoryEvent {
  ts: string
  /** Its place in the log, counted from 1. Given when the log is read, not stored. */
  n?: number
  /** The run it came from. Every event a run records carries the same one. */
  run?: string
  /** Who caused it. Left out on older lines. */
  by?: 'runner' | 'agent' | 'manager' | 'pipeline' | 'person'
  /** For 'wait' and 'waited': merges, handbacks, finding, planning, sandbox, desk or backend. */
  what?: string
  /** For 'fallback': what the factory did instead. */
  did?: string
  /** For 'fallback' and 'failed': the person has to do something. */
  act?: boolean
  /** For 'failed' and 'fallback': the error in full. */
  error?: string
  /** For 'planned': which try of the ticket this is. 1 the first time. */
  try?: number
  /** For 'paused': when the plan's limit lifts. */
  until?: string
  /** For 'staged' and 'used': the model that ran, when it is known. */
  model?: string
  /** For 'proof': the evidence itself. */
  proof?: Proof
  /** For 'points': each point that was sent back and what came of it. */
  points?: PointResult[]
  /** For 'staged': the tokens the session used, as it reported them. */
  usage?: { in: number; out: number; cacheRead: number; cacheWrite: number }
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
  /** For 'action' by the manager: nobody asked her to. */
  unasked?: boolean
  /** For 'staged': how full the agent's session got, as the sandbox reports it (for example "40k"). */
  context?: string
  /** For 'staged': commits the stage made. */
  commits?: number
  /** In a few words, why this happened: why a gate sent the work back, or why a ticket is being worked a second time. */
  why?: string
}

let runId: string | undefined

/** Call once when a run starts: every event this process records from then on carries the run's id. */
export function beginRun(): string {
  runId = `${Date.now().toString(36)}-${process.pid}`
  return runId
}

export function record(event: Omit<FactoryEvent, 'ts' | 'pid' | 'n'> & { pid?: number }): void {
  mkdirSync(dirname(FILE), { recursive: true })
  appendFileSync(FILE, JSON.stringify({ ts: new Date().toISOString(), pid: process.pid, ...(runId ? { run: runId } : {}), ...event }) + '\n')
}

// ---------------------------------------------------------------------------
// Steps: each tool call an agent makes, kept per stage and apart from the main
// log, which would drown in them.
// ---------------------------------------------------------------------------

export interface StageStep {
  ts: string
  /** The tool, as the agent named it: Read, Edit, Bash. */
  tool: string
  /** What the agent is doing, in plain words. This is what the board shows. */
  text: string
  /** The tool call as the agent made it, kept for anyone who wants the detail. */
  raw?: string
}

const STEPS = join(KILN_HOME, 'state', 'steps')
const STEP_LENGTH = 300
const stepFile = (repo: string, issue: number, stage: string, round: number) => join(STEPS, repo, String(issue), `${stage}-r${round}.jsonl`)

let secrets: string[] | undefined
/** Every value in .env, longest first. Short values are left out: masking "1" would wreck every line. */
function knownSecrets(): string[] {
  if (secrets) return secrets
  const file = join(KILN_HOME, '.env')
  const found = new Set<string>()
  for (const line of existsSync(file) ? readFileSync(file, 'utf8').split('\n') : []) {
    const value = /^\s*[A-Za-z0-9_]+\s*=\s*(.*?)\s*$/.exec(line)?.[1]?.replace(/^(['"])(.*)\1$/, '$2')
    if (value && value.length >= 6) found.add(value)
  }
  secrets = [...found].sort((a, b) => b.length - a.length)
  return secrets
}

/** Text that is safe to keep: nothing from .env in it, and no longer than a line or two. */
export function masked(text: string): string {
  let out = text
  for (const secret of knownSecrets()) out = out.split(secret).join('[hidden]')
  out = out.replace(/\s+/g, ' ').trim()
  return out.length > STEP_LENGTH ? `${out.slice(0, STEP_LENGTH)}…` : out
}

export function recordStep(repo: string, issue: number, stage: string, round: number, tool: string, text: string, raw?: string): void {
  const file = stepFile(repo, issue, stage, round)
  mkdirSync(dirname(file), { recursive: true })
  const step: StageStep = { ts: new Date().toISOString(), tool, text: masked(text), ...(raw ? { raw: masked(raw) } : {}) }
  appendFileSync(file, JSON.stringify(step) + '\n')
}

export function readSteps(repo: string, issue: number, stage: string, round: number): StageStep[] {
  const file = stepFile(repo, issue, stage, round)
  if (!existsSync(file)) return []
  return readFileSync(file, 'utf8').split('\n').flatMap((line) => {
    try {
      return line.trim() ? [JSON.parse(line) as StageStep] : []
    } catch {
      return []
    }
  })
}

/** The latest step of a stage, without reading a long list: only the end of the file is read. */
export function lastStep(repo: string, issue: number, stage: string, round: number): StageStep | undefined {
  const file = stepFile(repo, issue, stage, round)
  if (!existsSync(file)) return undefined
  const text = readFileSync(file, 'utf8')
  const line = text.trimEnd().split('\n').at(-1)
  try {
    return line ? (JSON.parse(line) as StageStep) : undefined
  } catch {
    return undefined
  }
}

// What an agent is writing right now. Shown while it works and never kept: the file goes when the stage ends.
const SAYING = join(KILN_HOME, 'state', 'saying')
const sayingFile = (repo: string, issue: number) => join(SAYING, repo, `${issue}.txt`)
const SAYING_LENGTH = 4000

export function saySoFar(repo: string, issue: number, text: string): void {
  const file = sayingFile(repo, issue)
  mkdirSync(dirname(file), { recursive: true })
  let out = text.slice(-SAYING_LENGTH)
  for (const secret of knownSecrets()) out = out.split(secret).join('[hidden]')
  writeFileSync(file, out)
}

export function saidEnough(repo: string, issue: number): void {
  rmSync(sayingFile(repo, issue), { force: true })
}

export function saying(repo: string, issue: number): string | undefined {
  try {
    return readFileSync(sayingFile(repo, issue), 'utf8')
  } catch {
    return undefined
  }
}

/**
 * Delete the step lists of tickets that were merged more than `days` ago. The main log is kept for good; steps are
 * only for looking back at recent work. Returns how many tickets' lists went.
 */
export function clearOldSteps(days: number): number {
  const cutoff = new Date(Date.now() - days * 86_400_000).toISOString()
  const merged = new Map<string, string>()
  for (const e of readEvents()) if (e.kind === 'merged' && e.issue !== undefined) merged.set(`${e.repo}/${e.issue}`, e.ts)
  let gone = 0
  for (const repo of existsSync(STEPS) ? readdirSync(STEPS) : []) {
    let issues: string[] = []
    try {
      issues = readdirSync(join(STEPS, repo))
    } catch {
      continue
    }
    for (const issue of issues) {
      const at = merged.get(`${repo}/${issue}`)
      if (!at || at > cutoff) continue
      rmSync(join(STEPS, repo, issue), { recursive: true, force: true })
      gone++
    }
  }
  return gone
}

/** Where the main log and the step lists are kept, for whoever watches them change. */
export const STATE_FILES = { events: FILE, steps: STEPS }

/** How big the main log is now. It only grows, so a change in size means new events. */
export function eventsSize(): number {
  try {
    return statSync(FILE).size
  } catch {
    return 0
  }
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
  /** 'runner' when nobody approved it: the person chose to let routine tickets be built without waiting. */
  by?: 'runner'
  /** The notes written before any code, kept so the build goes on from them without the stages running again. */
  notes: { stage: string; text: string }[]
}
const REVIEWS = join(KILN_HOME, 'state', 'design-reviews')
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
      events.push({ ...(JSON.parse(line) as FactoryEvent), n: events.length + 1 })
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
