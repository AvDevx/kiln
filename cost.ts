// What the factory uses: tokens first, with an estimate at list price beside them. The estimate is not a bill: on a
// subscription nothing here is charged per token, and nothing reports what is left of the plan's allowance.
// Everything is worked out from the event log. Nothing here calls Claude.

import type { FactoryEvent } from './state.ts'

export interface Usage {
  in: number
  out: number
  cacheRead: number
  cacheWrite: number
}

export const NONE: Usage = { in: 0, out: 0, cacheRead: 0, cacheWrite: 0 }
export const add = (a: Usage, b: Usage | undefined): Usage => (b ? { in: a.in + b.in, out: a.out + b.out, cacheRead: a.cacheRead + b.cacheRead, cacheWrite: a.cacheWrite + b.cacheWrite } : a)
/** Every token that went in or came out, of all four kinds. */
export const tokensOf = (u: Usage) => u.in + u.out + u.cacheRead + u.cacheWrite

/**
 * List prices in dollars per million tokens, by model family, as published in November 2026. A cache write is
 * priced at 1.25 times input. Prices change: this table is why the figure is called an estimate.
 */
const PRICES: [RegExp, { in: number; out: number; cacheRead: number }][] = [
  [/haiku/i, { in: 0.1, out: 0.5, cacheRead: 0.01 }],
  [/sonnet/i, { in: 2, out: 10, cacheRead: 0.1 }],
  [/opus/i, { in: 4, out: 20, cacheRead: 0.2 }],
  [/fable|mythos/i, { in: 8, out: 40, cacheRead: 0.2 }]
]
// The prices above are as of November 2026.

/** The estimate at list price, in dollars. A model nobody has a price for is priced as Sonnet. */
export function estimate(u: Usage, model = 'sonnet'): number {
  const p = (PRICES.find(([re]) => re.test(model)) ?? PRICES[1]!)[1]
  return (u.in * p.in + u.out * p.out + u.cacheRead * p.cacheRead + u.cacheWrite * p.in * 1.25) / 1_000_000
}

/** One line of the figures: what was used, the estimate, and how many sessions it was. */
export interface Line {
  usage: Usage
  tokens: number
  dollars: number
  sessions: number
}
const blank = (): Line => ({ usage: NONE, tokens: 0, dollars: 0, sessions: 0 })
const plus = (line: Line, e: FactoryEvent, model: string): Line => {
  const usage = add(line.usage, e.usage)
  return { usage, tokens: tokensOf(usage), dollars: line.dollars + estimate(e.usage!, e.model ?? model), sessions: line.sessions + 1 }
}

/** Whose usage an event is: the team building a ticket, or one of the overheads kept on their own lines. */
export type Who = 'team' | 'manager' | 'prepare' | 'chat' | 'design'
export function whoOf(e: FactoryEvent): Who | undefined {
  if (!e.usage) return undefined
  if (e.kind === 'staged') return 'team'
  if (e.kind === 'used') return (['manager', 'prepare', 'chat', 'design'] as const).find((w) => w === e.what) ?? 'chat'
  return undefined
}

const dayOf = (ts: string) => {
  const d = new Date(ts)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export interface Figures {
  /** Today, on this machine's clock: the team's work, and each overhead on its own line. */
  today: Record<Who | 'all', Line>
  /** The last days with any usage, newest first. */
  days: { day: string; all: Line; team: Line; overhead: Line }[]
  /** By role, over everything in the log. */
  roles: { role: string; line: Line }[]
  /** What rounds after the first cost: the price of work being sent back. */
  sendBacks: Line
  /** Everything the team's first rounds cost, to set send-backs against. */
  firstRounds: Line
}

/** The figures the board shows, from the log. `model` is the one the team runs on, for events that name none. */
export function figures(events: FactoryEvent[], model: string, now = new Date()): Figures {
  const today = dayOf(now.toISOString())
  const out: Figures = { today: { all: blank(), team: blank(), manager: blank(), prepare: blank(), chat: blank(), design: blank() }, days: [], roles: [], sendBacks: blank(), firstRounds: blank() }
  const days = new Map<string, Figures['days'][number]>()
  const roles = new Map<string, Line>()
  for (const e of events) {
    const who = whoOf(e)
    if (!who) continue
    const day = dayOf(e.ts)
    const d = days.get(day) ?? { day, all: blank(), team: blank(), overhead: blank() }
    d.all = plus(d.all, e, model)
    if (who === 'team') d.team = plus(d.team, e, model)
    else d.overhead = plus(d.overhead, e, model)
    days.set(day, d)
    if (day === today) {
      out.today.all = plus(out.today.all, e, model)
      out.today[who] = plus(out.today[who], e, model)
    }
    const role = who === 'team' ? (e.role ?? e.stage ?? 'Team') : who === 'manager' ? 'Manager' : who === 'prepare' ? 'Prepared ahead' : who === 'design' ? 'Designer, in the studio' : 'Chats'
    roles.set(role, plus(roles.get(role) ?? blank(), e, model))
    if (who === 'team') {
      if ((e.round ?? 1) > 1) out.sendBacks = plus(out.sendBacks, e, model)
      else out.firstRounds = plus(out.firstRounds, e, model)
    }
  }
  out.days = [...days.values()].sort((a, b) => b.day.localeCompare(a.day)).slice(0, 14)
  out.roles = [...roles.entries()].map(([role, line]) => ({ role, line })).sort((a, b) => b.line.dollars - a.line.dollars)
  return out
}

/**
 * What each member of the team has used over everything in the log. A developer is found by role ("Developer 2"),
 * the other roles by their stage. The manager's line is her own questions and the work she prepared ahead; the
 * design studio and the chats on the board are lines of their own, for the board to give to whoever holds them.
 */
export function memberFigures(events: FactoryEvent[], model: string): { byRole: Map<string, Line>; byStage: Map<string, Line>; manager: Line; studio: Line; chats: Line } {
  const out = { byRole: new Map<string, Line>(), byStage: new Map<string, Line>(), manager: blank(), studio: blank(), chats: blank() }
  for (const e of events) {
    const who = whoOf(e)
    if (!who) continue
    if (who === 'team') {
      if (e.role) out.byRole.set(e.role, plus(out.byRole.get(e.role) ?? blank(), e, model))
      if (e.stage) out.byStage.set(e.stage, plus(out.byStage.get(e.stage) ?? blank(), e, model))
    } else if (who === 'design') out.studio = plus(out.studio, e, model)
    else if (who === 'chat') out.chats = plus(out.chats, e, model)
    else out.manager = plus(out.manager, e, model)
  }
  return out
}

/** What one ticket has used, in all: its stages, with each stage's line. */
export function ticketFigures(events: FactoryEvent[], repo: string, issue: number, model: string): { all: Line; stages: { stage: string; role: string; round: number; line: Line }[] } {
  let all = blank()
  const stages: { stage: string; role: string; round: number; line: Line }[] = []
  for (const e of events) {
    if (e.repo !== repo || e.issue !== issue || whoOf(e) !== 'team') continue
    all = plus(all, e, model)
    stages.push({ stage: e.stage ?? '', role: e.role ?? e.stage ?? '', round: e.round ?? 1, line: plus(blank(), e, model) })
  }
  return { all, stages }
}

export interface Limits {
  /** Dollars at list price a day, across everything. Nothing new starts past it. Left out or 0: no limit. */
  daily?: number
  /** Dollars at list price for one ticket. Past it the ticket stops and is handed to the person. */
  ticket?: number
}

const money = (n: number) => `$${n.toFixed(2)}`

/** Why nothing new may start today, if the daily limit is reached. */
export function dailyStop(events: FactoryEvent[], limits: Limits, model: string, now = new Date()): string | undefined {
  if (!limits.daily) return undefined
  const used = figures(events, model, now).today.all.dollars
  return used >= limits.daily ? `Today's limit is reached: about ${money(used)} used at list price, and the limit is ${money(limits.daily)}. Nothing new starts until tomorrow, or until you raise the limit in Settings.` : undefined
}

/** Why a ticket must stop, if it has passed the per-ticket limit. */
export function ticketStop(events: FactoryEvent[], repo: string, issue: number, limits: Limits, model: string): string | undefined {
  if (!limits.ticket) return undefined
  const t = ticketFigures(events, repo, issue, model)
  const last = t.stages.at(-1)
  return t.all.dollars >= limits.ticket ? `This ticket passed its limit: about ${money(t.all.dollars)} used at list price (${t.all.tokens.toLocaleString('en-US')} tokens) over ${t.all.sessions} session${t.all.sessions === 1 ? '' : 's'}, and the limit for one ticket is ${money(limits.ticket)}. It stopped after the ${(last?.role ?? 'last stage').toLowerCase()}${last && last.round > 1 ? `, round ${last.round}` : ''}.` : undefined
}

/**
 * Whether an error is the plan's own limit and not a failure of the work, and when it lifts. The time is read from
 * the error where it gives one; where it gives none, an hour from now, marked as a guess.
 */
export function planLimit(error: string, now = new Date()): { until: string; guessed: boolean } | undefined {
  if (!/usage limit|hit your limit|limit reached|rate_limit_error.*(5[- ]hour|weekly)|out of extra usage|resets_at/i.test(error)) return undefined
  const epoch = /(?:\||resets_at"?\s*[:=]\s*"?)(\d{10})(\d{3})?\b/.exec(error)
  if (epoch) return { until: new Date(Number(epoch[1]) * 1000).toISOString(), guessed: false }
  const iso = /resets?(?:_at| at)?"?\s*[:=]?\s*"?(\d{4}-\d{2}-\d{2}T[\d:.]+(?:Z|[+-]\d{2}:?\d{2}))/i.exec(error)
  if (iso && !Number.isNaN(Date.parse(iso[1]!))) return { until: new Date(iso[1]!).toISOString(), guessed: false }
  // "resets 3pm", "resets at 3:30 pm": the next time the clock here reads that.
  const clock = /resets?(?: at)?\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i.exec(error)
  if (clock) {
    const at = new Date(now)
    at.setHours((Number(clock[1]) % 12) + (clock[3]!.toLowerCase() === 'pm' ? 12 : 0), Number(clock[2] ?? 0), 0, 0)
    if (at.getTime() <= now.getTime()) at.setDate(at.getDate() + 1)
    return { until: at.toISOString(), guessed: false }
  }
  return { until: new Date(now.getTime() + 3_600_000).toISOString(), guessed: true }
}

/** The pause in force, if the plan's limit was hit and has not lifted. */
export function pausedUntil(events: FactoryEvent[], now = new Date()): string | undefined {
  const last = events.findLast((e) => e.kind === 'paused' && e.until)
  return last && Date.parse(last.until!) > now.getTime() ? last.until : undefined
}
