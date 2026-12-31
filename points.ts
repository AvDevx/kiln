// What a person sends back to the team, point by point, and what came of each one.
//
// A ticket that goes back to the team carries the person's own words, what the first try left open, and every
// comment written on its pull request. Each is a point with a number. The developer answers every point, the
// reviewer checks every answer, and a point that contradicts the ticket is built neither way: it stops the
// ticket for the person, with both sides quoted. Nothing here calls Claude or GitHub.

export interface Point {
  /** Counted from 1, in the order the team is given them. */
  n: number
  /** Who raised it: "You", "Left open by the first try", or the login of whoever commented. */
  from: string
  text: string
  /** For a comment on a line of code: the file and line. */
  at?: string
}

export type Answer = 'done' | 'disagreed' | 'conflict'
export type Check = 'confirmed' | 'not done' | 'conflict'

export interface PointResult extends Point {
  /** The developer's word. Left out: the developer gave none. */
  answer?: Answer
  /** What the developer did, why they disagree, or what in the ticket it contradicts. */
  say?: string
  /** The reviewer's word on the developer's answer. Left out: nobody checked it. */
  check?: Check
  checkSay?: string
}

export interface Raised {
  /** The person's own words when they sent it back. */
  said?: string
  /** What the first try left open, from its pull request. */
  open?: string
  comments: { author: string; body: string; at?: string }[]
}

/** The points of a send-back, numbered. Comments with nothing in them are left out. */
export function pointsFrom(raised: Raised): Point[] {
  const all: Omit<Point, 'n'>[] = [
    ...(raised.said?.trim() ? [{ from: 'You', text: raised.said.trim() }] : []),
    ...(raised.open?.trim() ? [{ from: 'Left open by the first try', text: raised.open.trim() }] : []),
    ...raised.comments.filter((c) => c.body.trim()).map((c) => ({ from: c.author, text: c.body.trim(), ...(c.at ? { at: c.at } : {}) }))
  ]
  return all.map((p, i) => ({ n: i + 1, ...p }))
}

/** What the first try left open, from the text of its pull request. */
export const leftOpen = (prBody: string) => /## (?:Unresolved|For you to check)\n([\s\S]*?)(?=\n## |$)/.exec(prBody)?.[1]?.trim()

/** What was written on a pull request, one entry each: its comments, its reviews, and the comments left on lines of code. */
export function raisedFrom(pr: { comments: { author: { login: string }; body: string }[]; reviews?: { author: { login: string }; body: string }[] }, lines: { author: string; body: string; path?: string; line?: number }[]): Raised['comments'] {
  return [
    ...[...pr.comments, ...(pr.reviews ?? [])].map((c) => ({ author: c.author.login, body: c.body })),
    ...lines.map((c) => ({ author: c.author, body: c.body, ...(c.path ? { at: `${c.path}${c.line ? `:${c.line}` : ''}` } : {}) }))
  ].filter((c) => c.body.trim())
}

/**
 * The comments still to deal with: one the team answered on an earlier try, and the reviewer confirmed, is not sent
 * again. A point in conflict, or one nobody confirmed, comes back every time until it is settled.
 */
export function notYetSettled(comments: Raised['comments'], earlier: PointResult[] | undefined): Raised['comments'] {
  const settled = (earlier ?? []).filter((p) => (p.answer === 'done' || p.answer === 'disagreed') && p.check === 'confirmed')
  return comments.filter((c) => !settled.some((p) => p.from === c.author && p.text === c.body.trim()))
}

const quoted = (text: string) => `> ${text.replace(/\n/g, '\n> ')}`

/** The points as the team reads them. */
export function numberedPoints(points: Point[]): string {
  if (!points.length) return 'None. Nothing was sent back with this ticket.'
  return points.map((p) => `**Point ${p.n}**, from ${p.from}${p.at ? `, on ${p.at}` : ''}:\n\n${quoted(p.text)}`).join('\n\n')
}

const ANSWERS: [RegExp, Answer][] = [
  [/^(conflict|contradict)/i, 'conflict'],
  [/^(disagree|declined|not done|rejected)/i, 'disagreed'],
  [/^(done|fixed|addressed|already)/i, 'done']
]
const CHECKS: [RegExp, Check][] = [
  [/^(conflict|contradict)/i, 'conflict'],
  [/^(not[ -]done|missing|partial|wrong|unconfirmed)/i, 'not done'],
  [/^(confirmed|done|agreed|fair)/i, 'confirmed']
]

function lines<T>(text: string | undefined, words: [RegExp, T][], most: number): Map<number, { word: T; say?: string }> {
  const out = new Map<number, { word: T; say?: string }>()
  for (const line of (text ?? '').split('\n')) {
    const m = /^\s*(?:[-*] )?#?(\d+)[.)]?\s*\|\s*([^|]+?)\s*(?:\|\s*(.*?))?\s*$/.exec(line)
    const word = m && words.find(([re]) => re.test(m[2]!.replace(/[*_`]/g, '').trim()))?.[1]
    if (!m || !word || Number(m[1]) < 1 || Number(m[1]) > most) continue
    out.set(Number(m[1]), { word, ...(m[3] ? { say: m[3] } : {}) })
  }
  return out
}

/** Lay the developer's `<points>` block over the results so far. A later answer replaces an earlier one. */
export function withAnswers(results: PointResult[], block: string | undefined): PointResult[] {
  const said = lines(block, ANSWERS, results.length)
  return results.map((r) => {
    const a = said.get(r.n)
    if (!a) return r
    // A new answer has not been checked yet.
    const { check: _check, checkSay: _checkSay, ...rest } = r
    return { ...rest, answer: a.word, ...(a.say ? { say: a.say } : {}) }
  })
}

/** Lay the reviewer's `<points>` block over the results. */
export function withChecks(results: PointResult[], block: string | undefined): PointResult[] {
  const said = lines(block, CHECKS, results.length)
  return results.map((r) => {
    const c = said.get(r.n)
    return c ? { ...r, check: c.word, ...(c.say ? { checkSay: c.say } : {}) } : r
  })
}

/** The points and the developer's answers, for the reviewer to check. */
export function pointsToCheck(results: PointResult[]): string {
  if (!results.length) return 'None. This ticket was not sent back by a person, so there is nothing to check here. Leave the block empty.'
  return results.map((r) => `**Point ${r.n}**, from ${r.from}${r.at ? `, on ${r.at}` : ''}:\n\n${quoted(r.text)}\n\nThe developer's answer: ${r.answer ? `\`${r.answer}\`${r.say ? `. ${r.say}` : ''}` : 'none given.'}`).join('\n\n')
}

/** Points that contradict the ticket, by the developer's word or the reviewer's. */
export const conflictsIn = (results: PointResult[]) => results.filter((r) => r.answer === 'conflict' || r.check === 'conflict')

/** Points nobody can call settled: no answer, or an answer the reviewer did not find in the work. */
export const openIn = (results: PointResult[]) => results.filter((r) => r.answer !== 'conflict' && r.check !== 'conflict' && (!r.answer || r.check === 'not done'))

const short = (text: string, most: number) => {
  const one = text.replace(/\s+/g, ' ').trim()
  return one.length > most ? `${one.slice(0, most - 1)}…` : one
}
const cell = (text: string) => text.replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim()

const OUTCOME: Record<Answer, string> = { done: 'Done', disagreed: 'Disagreed', conflict: '**Contradicts the ticket**' }
const CHECKED: Record<Check, string> = { confirmed: 'Confirmed', 'not done': '**Not found in the work**', conflict: '**Contradicts the ticket**' }

/** What stops the ticket for a person, in words: each conflict with both sides. Undefined when there is none. */
export function conflictText(results: PointResult[]): string | undefined {
  const found = conflictsIn(results)
  if (!found.length) return undefined
  return [
    `${found.length === 1 ? 'A point that was sent back contradicts' : `${found.length} points that were sent back contradict`} the ticket. Nothing was built for ${found.length === 1 ? 'it' : 'them'}, either way. Decide which stands: change the ticket, or withdraw the point, then send the ticket back.`,
    '',
    ...found.flatMap((r) => [`- **Point ${r.n}, from ${r.from}:** "${short(r.text, 400)}"`, `  **Against the ticket:** ${(r.answer === 'conflict' ? r.say : r.checkSay) ?? r.say ?? r.checkSay ?? 'The team did not say where.'}`])
  ].join('\n')
}

/** The table a pull request carries: one row for each point, with what came of it. */
export function pointsTable(results: PointResult[]): string[] {
  if (!results.length) return []
  return [
    '## What was sent back',
    '',
    '| # | From | Point | What the developer did | Checked by the reviewer |',
    '|---|---|---|---|---|',
    ...results.map((r) => `| ${r.n} | ${cell(r.from)} | ${cell(short(r.text, 240))} | ${r.answer ? `${OUTCOME[r.answer]}${r.say ? `: ${cell(short(r.say, 300))}` : ''}` : '**No answer**'} | ${r.check ? `${CHECKED[r.check]}${r.checkSay ? `: ${cell(short(r.checkSay, 300))}` : ''}` : 'Not checked'} |`),
    ''
  ]
}
