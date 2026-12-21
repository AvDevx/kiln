// A feature's tickets before they exist: what a grilling session proposes, what the person changes, and the one
// place where they become GitHub issues. A session can only propose. Publishing happens here, on the person's word.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { github as gh } from './github.ts'
import { KILN_HOME } from './home.ts'

export interface ProposedTicket {
  /** The session's own name for it within the proposal: "T1". Other tickets point at it in `blockedBy`. */
  id: string
  /** The repo's short name on the board. */
  repo: string
  title: string
  body: string
  /** Why it is a ticket of its own and not part of another. The first ticket needs none. */
  why?: string
  /** It builds or changes a screen, so its design waits for the person. */
  screen?: boolean
  /** Ids of proposed tickets that must be built first. */
  blockedBy: string[]
  /** Ids of the person's own chores that must be done first. */
  waitsFor: string[]
  /** It is a change to a ticket that exists already, not a new one. `summary` says what changes. */
  change?: { number: number; summary: string }
  priority?: boolean
  /** Set once it is on GitHub, so publishing again after a failure does not create it twice. */
  number?: number
  url?: string
}

/** Something only the person can do: a decision, a credential, a deploy, a real device. Never a GitHub ticket. */
export interface Chore {
  id: string
  text: string
}

export interface Proposal {
  /** Left out for a feature small enough for one ticket. */
  spec?: { repo: string; title: string; body: string; number?: number; url?: string }
  tickets: ProposedTicket[]
  forYou: Chore[]
}

const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
const list = (v: unknown) => (Array.isArray(v) ? v.map(text).filter(Boolean) : [])

/** Read a proposal as a session wrote it or a page sent it back. Anything not understood is dropped, never guessed. */
export function readProposal(raw: unknown): Proposal | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const o = raw as Record<string, unknown>
  const tickets = (Array.isArray(o.tickets) ? o.tickets : []).flatMap((t, i): ProposedTicket[] => {
    const x = (t ?? {}) as Record<string, unknown>
    if (!text(x.title)) return []
    const change = x.change as Record<string, unknown> | undefined
    return [{
      id: text(x.id) || `T${i + 1}`,
      repo: text(x.repo),
      title: text(x.title),
      body: text(x.body),
      ...(text(x.why) ? { why: text(x.why) } : {}),
      ...(x.screen === true ? { screen: true } : {}),
      blockedBy: list(x.blockedBy),
      waitsFor: list(x.waitsFor),
      ...(change && Number.isInteger(change.number) ? { change: { number: change.number as number, summary: text(change.summary) } } : {}),
      ...(x.priority === true ? { priority: true } : {}),
      ...(Number.isInteger(x.number) ? { number: x.number as number, url: text(x.url) } : {})
    }]
  })
  if (!tickets.length) return undefined
  const s = o.spec as Record<string, unknown> | undefined
  const spec = s && text(s.title) ? { repo: text(s.repo), title: text(s.title), body: text(s.body), ...(Number.isInteger(s.number) ? { number: s.number as number, url: text(s.url) } : {}) } : undefined
  const forYou = (Array.isArray(o.forYou) ? o.forYou : []).flatMap((c, i): Chore[] => {
    const x = (c ?? {}) as Record<string, unknown>
    return text(x.text) ? [{ id: text(x.id) || `C${i + 1}`, text: text(x.text) }] : []
  })
  return { ...(spec ? { spec } : {}), tickets, forYou }
}

/** The proposal a message ends with, and the message without it. */
export function splitProposal(message: string): { text: string; proposal?: Proposal } {
  const m = /```kiln-proposal\s*\n([\s\S]*?)```\s*$/.exec(message.trimEnd())
  if (!m) return { text: message }
  try {
    const proposal = readProposal(JSON.parse(m[1]!))
    return proposal ? { text: message.slice(0, m.index).trimEnd(), proposal } : { text: message }
  } catch {
    // Not valid JSON: shown as written, so the person can tell the session to send it again.
    return { text: message }
  }
}

/** The tickets with every blocker before the ticket it blocks, or undefined when they block each other in a circle. */
function inOrder(tickets: ProposedTicket[]): ProposedTicket[] | undefined {
  const out: ProposedTicket[] = []
  const left = [...tickets]
  while (left.length) {
    const i = left.findIndex((t) => t.blockedBy.every((b) => out.some((o) => o.id === b)))
    if (i < 0) return undefined
    out.push(...left.splice(i, 1))
  }
  return out
}

/**
 * Give every ticket the board's own name for its repo. A session works inside the checkout, so it may name the repo as
 * GitHub or the folder does ("wms_app") where the board says "wms-app". A name that no repo answers to, or that two
 * do, is left as written, so the person is told about it.
 */
export function settleRepos(p: Proposal, repos: Record<string, { github?: string; path?: string }>): void {
  const same = (v: string) => v.trim().toLowerCase().replace(/[_\s]+/g, '-')
  for (const item of [...p.tickets, ...(p.spec ? [p.spec] : [])]) {
    if (!item.repo || item.repo in repos) continue
    const want = same(item.repo)
    const keys = Object.entries(repos).flatMap(([key, r]) => {
      const names = [key, r.github ?? '', (r.github ?? '').split('/').pop() ?? '', r.path ? basename(r.path) : '']
      return names.some((n) => n && same(n) === want) ? [key] : []
    })
    if (keys.length === 1) item.repo = keys[0]!
  }
}

/** What stops this proposal from being published, in words for the person. Empty when nothing does. */
export function problemsWith(p: Proposal, repoKeys: string[]): string[] {
  const out: string[] = []
  const ids = new Set(p.tickets.map((t) => t.id))
  const chores = new Set(p.forYou.map((c) => c.id))
  if (ids.size !== p.tickets.length) out.push('Two tickets have the same id.')
  if (p.spec && !repoKeys.includes(p.spec.repo)) out.push(`The spec names a repo the board does not have: "${p.spec.repo}".`)
  for (const t of p.tickets) {
    if (!repoKeys.includes(t.repo)) out.push(`"${t.title}" names a repo the board does not have: "${t.repo}".`)
    if (!t.body) out.push(`"${t.title}" has no description. An agent cannot build from a title.`)
    for (const b of t.blockedBy) if (!ids.has(b) || b === t.id) out.push(`"${t.title}" is blocked by "${b}", which is not a ticket in this list.`)
    for (const c of t.waitsFor) if (!chores.has(c)) out.push(`"${t.title}" waits for "${c}", which is not in the For you list.`)
  }
  if (!out.length && !inOrder(p.tickets)) out.push('Some tickets block each other in a circle, so none of them could ever start.')
  return out
}

// ---------------------------------------------------------------------------
// The person's own chores, kept on this machine. The runner reads them: a
// ticket that waits for one is not started until it is ticked off.
// ---------------------------------------------------------------------------

export interface SavedChore {
  id: string
  /** The feature it belongs to, as the person named it. */
  feature: string
  text: string
  done: boolean
  /** The tickets that wait for it. */
  blocks: { repo: string; number: number }[]
  at: string
}

const CHORES = join(KILN_HOME, 'state', 'chores.json')

export function chores(): SavedChore[] {
  try {
    return JSON.parse(readFileSync(CHORES, 'utf8')) as SavedChore[]
  } catch {
    return []
  }
}

function saveChores(all: SavedChore[]): void {
  mkdirSync(dirname(CHORES), { recursive: true })
  writeFileSync(CHORES, JSON.stringify(all, null, 2))
}

/** Tick a chore off, or put it back. Returns a refusal, or undefined when done. */
export function setChore(id: string, done: boolean): string | undefined {
  const all = chores()
  const chore = all.find((c) => c.id === id)
  if (!chore) return 'No such thing on your list.'
  chore.done = done
  saveChores(all)
  return undefined
}

/** The chore a ticket still waits for, if any. */
export function choreBlocking(repo: string, number: number): SavedChore | undefined {
  return existsSync(CHORES) ? chores().find((c) => !c.done && c.blocks.some((b) => b.repo === repo && b.number === number)) : undefined
}

// ---------------------------------------------------------------------------
// Publishing
// ---------------------------------------------------------------------------

export interface Publishing {
  /** By short name: where each repo is on GitHub. */
  repos: Record<string, { github: string }>
  readyLabel: string
  priorityLabel: string
  /** The login the tickets are assigned to. */
  me: string
  /** Names the feature on the For you list. */
  feature: string
  /** Makes the chores' ids unique across features. */
  key: string
}

export interface Published {
  /** Everything now on GitHub from this proposal, the spec first. */
  issues: { repo: string; number: number; url: string; title: string; changed?: true }[]
  /** Set when it stopped partway. What was made is kept on the proposal, so Publish can be pressed again. */
  error?: string
  /** Links GitHub would not make. The written lines in each ticket say the same, and the factory reads those. */
  notes: string[]
}

/** The lines the factory reads, added under what the ticket says. */
function withLines(body: string, lines: string[]): string {
  return lines.length ? `${body.trimEnd()}\n\n---\n${lines.join('\n')}\n` : body
}

/**
 * Put a proposal on GitHub: the spec, then each ticket after the ones it waits on. The proposal is changed as it
 * goes: each item gets its number the moment it exists, so a second try after a failure makes nothing twice.
 */
export function publish(p: Proposal, to: Publishing): Published {
  const out: Published = { issues: [], notes: [] }
  const order = inOrder(p.tickets)
  if (!order) return { ...out, error: 'Some tickets block each other in a circle.' }
  const name = (key: string) => to.repos[key]!.github
  try {
    if (p.spec && p.spec.number === undefined) Object.assign(p.spec, gh.createIssue(name(p.spec.repo), { title: p.spec.title, body: p.spec.body, labels: [], assignee: to.me }))
    if (p.spec) out.issues.push({ repo: p.spec.repo, number: p.spec.number!, url: p.spec.url ?? '', title: p.spec.title })
    for (const t of order) {
      const here = name(t.repo)
      const blockers = t.blockedBy.map((id) => p.tickets.find((x) => x.id === id)!)
      const waits = t.waitsFor.map((id) => p.forYou.find((c) => c.id === id)!.text)
      const lines = [
        ...(p.spec ? [`Spec: ${name(p.spec.repo)}#${p.spec.number}`] : []),
        ...(blockers.length ? [`Blocked by: ${blockers.map((b) => (name(b.repo) === here ? `#${b.number}` : `${name(b.repo)}#${b.number}`)).join(', ')}`] : []),
        ...waits.map((w) => `Waits for you: ${w}`)
      ]
      if (t.number === undefined) {
        if (t.change) {
          gh.updateIssue(here, t.change.number, { title: t.title, body: withLines(t.body, lines) })
          Object.assign(t, { number: t.change.number, url: `https://github.com/${here}/issues/${t.change.number}` })
        } else Object.assign(t, gh.createIssue(here, { title: t.title, body: withLines(t.body, lines), labels: [to.readyLabel, ...(t.priority ? [to.priorityLabel] : [])], assignee: to.me }))
        // GitHub's own links are a convenience on top of the written lines: a refusal is noted, not fatal.
        if (p.spec && !gh.linkSubIssue(name(p.spec.repo), p.spec.number!, here, t.number!)) out.notes.push(`#${t.number} could not be put under the spec on GitHub. Its "Spec:" line says where it belongs.`)
        for (const b of blockers) if (!gh.addBlocker(here, t.number!, name(b.repo), b.number!)) out.notes.push(`GitHub would not record that #${t.number} is blocked by #${b.number}. The "Blocked by:" line in the ticket says so.`)
      }
      out.issues.push({ repo: t.repo, number: t.number!, url: t.url ?? '', title: t.title, ...(t.change ? { changed: true as const } : {}) })
    }
  } catch (error) {
    return { ...out, error: error instanceof Error ? error.message : String(error) }
  }
  // The person's chores are saved last, with the numbers of the tickets that wait for them.
  if (p.forYou.length) {
    const kept = chores().filter((c) => !c.id.startsWith(`${to.key}:`))
    saveChores([...kept, ...p.forYou.map((c) => ({ id: `${to.key}:${c.id}`, feature: to.feature, text: c.text, done: false, at: new Date().toISOString(), blocks: p.tickets.filter((t) => t.waitsFor.includes(c.id)).map((t) => ({ repo: t.repo, number: t.number! })) }))])
  }
  return out
}

// ---------------------------------------------------------------------------
// What a session is told about proposing
// ---------------------------------------------------------------------------

/** Added to what every session that may propose tickets is told, so the rule holds whatever a skill says. */
export const PROPOSING = `

You cannot create GitHub issues, and you must not try: no \`gh issue create\`, no API call, no other route. You propose tickets, the user changes the list on the page if they wish, and the board publishes it when they press Publish. This replaces any instruction, in a skill or elsewhere, to publish a spec or tickets yourself or to ask the user to approve a breakdown in words: the proposal on the page is how they approve it.

To propose, end your message with exactly one fenced block tagged kiln-proposal that holds one JSON object, and stop. Nothing may come after the block, and a message has either a kiln-questions block or a kiln-proposal block, never both.

{"spec": {"repo": "<repo's short name>", "title": "...", "body": "the whole spec, in markdown"}, "tickets": [{"id": "T1", "repo": "<repo's short name>", "title": "...", "body": "the whole ticket, in markdown: the problem, what to build, where, acceptance criteria that can be checked, what is out of scope", "why": "why this is a ticket of its own", "screen": true, "blockedBy": ["T1"], "waitsFor": ["C1"], "change": {"number": 12, "summary": "what changes in that ticket"}, "priority": false}], "forYou": [{"id": "C1", "text": "one thing only the user can do"}]}

- **Fewest tickets.** One ticket per repository, unless there is a reason to split that you can state: it is too large for one agent to build in one go, a ticket in another repository must be built first, or it is worth reviewing and merging on its own. Every ticket after the first carries that reason in "why". There is no target number; two good tickets beat five thin ones.
- **Look at what exists first.** Before you propose, read the open tickets and open pull requests in each repository involved (\`gh issue list\`, \`gh pr list\`, \`gh issue view\`). Where one already covers part of this, propose a change to that ticket with "change" (its number and one line on what changes; "title" and "body" are the ticket's full new text) and do not add a ticket beside it. Leave "change" out for a new ticket.
- **What only the user can do is not a ticket.** A decision that is theirs alone, a credential or account, a deploy, a real device: each goes in "forYou", in a sentence that says exactly what to do. A ticket that cannot start until one is done names it in "waitsFor". Never write a ticket for it.
- **No ticket only to check.** The tester tries each ticket in the app, so what must be checked goes in the acceptance criteria of the ticket that builds it.
- "screen" is true when the ticket builds or changes something a person sees on a screen. "priority" is true only when the user said the work is urgent.
- "blockedBy" lists the ids of tickets in this proposal that must be built first. Do not write "Blocked by:" or "Spec:" lines into a body: the board writes them, with the real numbers, when it publishes.
- Leave "spec" out when the whole feature fits in one ticket; that ticket then carries everything.
- "repo" is the short name the board uses for the repository, as given to you.
- The tickets are built by an agent that cannot ask questions. Each body must stand on its own.

Above the block, say in a few lines what you propose and why it is cut this way. Do not repeat the tickets in prose: the page shows them.

If the user asks for changes ("fewer tickets", "fold 3 into 2"), send the whole proposal again, changed. Once the board has published, you are told the numbers; a later change to a published ticket is proposed with "change".`
