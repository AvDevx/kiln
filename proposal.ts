// A feature's tickets before they exist: what a grilling session proposes, what the person changes, and the one
// place where they become GitHub issues. A session can only propose. Publishing happens here, on the person's word.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { github as gh } from './github.ts'
import { KILN_HOME } from './home.ts'
import { checkCommands, criteriaOf } from './proof.ts'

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
  /** How much is at stake if it is built wrong, and why in a line. Written on the ticket; critical is read by the runner. */
  criticality?: Criticality
  criticalityWhy?: string
  /** It builds nothing: it tries the whole feature once the other tickets are in. */
  check?: boolean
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

/** routine: wording, a contained change. careful: behaviour others rely on. critical: a contract between services, data, sign-in or money, or something a revert does not undo. */
export type Criticality = 'routine' | 'careful' | 'critical'
export const CRITICALITIES: Criticality[] = ['routine', 'careful', 'critical']

/** The line the board writes on a ticket and the runner reads back. */
export const criticalityLine = (level: Criticality, why?: string) => `Criticality: ${level}${why ? `. ${why.replace(/\s+/g, ' ').trim()}` : ''}`
/** What a ticket's text says of its criticality, if it says anything. */
export function criticalityOf(body: string): Criticality | undefined {
  const said = /^Criticality:\s*(routine|careful|critical)\b/im.exec(body)?.[1]?.toLowerCase()
  return said as Criticality | undefined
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
      ...(CRITICALITIES.includes(x.criticality as Criticality) ? { criticality: x.criticality as Criticality } : {}),
      ...(text(x.criticalityWhy) ? { criticalityWhy: text(x.criticalityWhy).slice(0, 300) } : {}),
      ...(x.check === true ? { check: true } : {}),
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

/**
 * What more is asked of a proposal the pipeline manager sends from the Claude app. She has grilled the feature with
 * everything in view, so every ticket says how much is at stake, and a feature across projects is tried as a whole.
 */
export function problemsFromApp(p: Proposal): string[] {
  const out: string[] = []
  for (const t of p.tickets) {
    if (!t.criticality) out.push(`"${t.title}" has no criticality. Say routine, careful or critical, and why in a line.`)
    else if (!t.criticalityWhy) out.push(`"${t.title}" is rated ${t.criticality} with no reason. Say why in a line.`)
  }
  const building = p.tickets.filter((t) => !t.check)
  const checks = p.tickets.filter((t) => t.check)
  if (new Set(building.map((t) => t.repo)).size > 1) {
    if (checks.length !== 1) out.push(`This feature has tickets in ${new Set(building.map((t) => t.repo)).size} projects, so it needs exactly one check ticket ("check": true) that tries the whole flow across them. It has ${checks.length}.`)
    else if (building.some((t) => !checks[0]!.blockedBy.includes(t.id))) out.push(`The check ticket "${checks[0]!.title}" must be blocked by every other ticket, so it runs once they are all in.`)
  }
  return out
}

/**
 * Things the person should look at before they press Publish. They never stop it: a proposal with a caution can
 * still be published as it is.
 */
export function cautionsFor(p: Proposal, facts: { redBase: (repo: string) => string | undefined }): string[] {
  const out: string[] = []
  for (const t of p.tickets) {
    const criteria = /^#{1,6} .*acceptance/im.test(t.body) ? criteriaOf(t.body) : []
    if (!criteria.length) out.push(`"${t.title}" has no acceptance criteria. Nobody can say when it is done, and its pull request will be a draft.`)
    for (const c of criteria) {
      const commands = checkCommands(c)
      if (commands.length) out.push(`"${t.title}" asks for ${commands.map((x) => `\`${x}\``).join(', ')} to pass. The runner checks that itself on every ticket: take it out of the criteria.`)
      else if (/\b(staging|production|physical|handheld|real device|deploy(ed|ment)?)\b/i.test(c)) out.push(`"${t.title}" has a criterion nobody on the team can check ("${c}"). Move it to For you.`)
    }
    if (!t.criticality) out.push(`"${t.title}" has no criticality, so the manager cannot tell how much care it needs.`)
  }
  const building = p.tickets.filter((t) => !t.check)
  const projects = new Set(building.map((t) => t.repo)).size
  if (projects > 1 && !p.tickets.some((t) => t.check)) out.push(`This feature has tickets in ${projects} projects and no check ticket that tries the whole flow across them.`)
  for (const repo of new Set(p.tickets.map((t) => t.repo))) {
    const red = repo ? facts.redBase(repo) : undefined
    if (red) out.push(`${repo}: ${red} The pull requests will say so and will not be blamed for it.`)
  }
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
  // A repo that lacks a label Kiln puts on a ticket is given it first: GitHub refuses the ticket otherwise, and the
  // publish would stop partway. A label that cannot be read or made is noted, and the ticket is tried all the same.
  const labelled = new Set<string>()
  const ensureLabels = (repo: string, labels: string[]) => {
    const missing = labels.filter((l) => !labelled.has(`${repo} ${l}`))
    if (!missing.length) return
    const have = gh.labels(repo)
    for (const l of missing) {
      labelled.add(`${repo} ${l}`)
      // One empty name means the labels could not be read.
      if (have.includes(l) || (have.length === 1 && have[0] === '')) continue
      if (!gh.createLabel(repo, l)) out.notes.push(`${repo} has no "${l}" label and it could not be made. Create it on GitHub, then publish again.`)
    }
  }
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
        ...waits.map((w) => `Waits for you: ${w}`),
        ...(t.criticality ? [criticalityLine(t.criticality, t.criticalityWhy)] : [])
      ]
      if (t.number === undefined) {
        if (t.change) {
          gh.updateIssue(here, t.change.number, { title: t.title, body: withLines(t.body, lines) })
          Object.assign(t, { number: t.change.number, url: `https://github.com/${here}/issues/${t.change.number}` })
        } else {
          ensureLabels(here, [to.readyLabel, ...(t.priority ? [to.priorityLabel] : [])])
          Object.assign(t, gh.createIssue(here, { title: t.title, body: withLines(t.body, lines), labels: [to.readyLabel, ...(t.priority ? [to.priorityLabel] : [])], assignee: to.me }))
        }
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
/**
 * The rules every grilling follows, wherever it happens: on the board's page and in the Claude app. One text, so
 * the two can never disagree.
 */
export const GRILL_RULES = `

## The rules of a grilling

These hold wherever a feature is grilled. Where a skill or an earlier instruction says otherwise, these win.

- **Verdict first.** Before any design question, say what you found, with the files and issues that convinced you: what of this already exists, built or half built; each repository that must change and what changes there; and what collides with it, in open issues, open pull requests and work already in flight. Ask the user to confirm or correct it. If the idea is already built, or blocked, say so plainly: that is a good outcome.
- **Four questions a round, at most.** Ask the ones the rest depend on first, each with your recommended answer. Ask the others in the next round. A small, clear change may need one short round.
- **Rate every ticket.** "criticality" is routine (wording, a constant, a contained change that a revert undoes), careful (behaviour that a user or another part of the system relies on) or critical (a contract between services, stored data or its shape, sign-in or permissions, money, or anything a revert does not undo). "criticalityWhy" says why in one line. Rate honestly: most tickets are routine or careful.
- **The repo's own checks are never a criterion.** Do not write "lint passes", "the tests pass" or a check command as an acceptance criterion. The runner runs the repo's checks itself on every ticket and compares them with the base branch.
- **A criterion must be one the team can check.** The tester has the code, its tests and, where the repo is set up for it, the app in a browser. What needs a real device, staging, a deploy or real customer data cannot be checked by anyone on the team: it goes in the user's own list ("forYou"), in a sentence that says exactly what to do, and not in a ticket's criteria.
- **One check ticket, only across projects.** The tester tries each ticket in the app, so what must be checked goes in the acceptance criteria of the ticket that builds it, and there is no ticket only to check. The one exception: when the tickets that build are in more than one repository, end the list with exactly one check ticket ("check": true), in the home repository, blocked by every other ticket. Its body lists what to try across the projects, step by step, and what each step must show.
- **Say it before you send it.** With the proposal, tell the user how many tickets there are, across how many projects, and for each one its project, what it covers, why it is needed and its criticality.
`

export const PROPOSING = `

You cannot create GitHub issues, and you must not try: no \`gh issue create\`, no API call, no other route. You propose tickets, the user changes the list on the page if they wish, and the board publishes it when they press Publish. This replaces any instruction, in a skill or elsewhere, to publish a spec or tickets yourself or to ask the user to approve a breakdown in words: the proposal on the page is how they approve it.

To propose, end your message with exactly one fenced block tagged kiln-proposal that holds one JSON object, and stop. Nothing may come after the block, and a message has either a kiln-questions block or a kiln-proposal block, never both.

{"spec": {"repo": "<repo's short name>", "title": "...", "body": "the whole spec, in markdown"}, "tickets": [{"id": "T1", "repo": "<repo's short name>", "title": "...", "body": "the whole ticket, in markdown: the problem, what to build, where, acceptance criteria that can be checked, what is out of scope", "why": "why this is a ticket of its own", "screen": true, "blockedBy": ["T1"], "waitsFor": ["C1"], "change": {"number": 12, "summary": "what changes in that ticket"}, "priority": false, "criticality": "routine", "criticalityWhy": "why, in a line", "check": false}], "forYou": [{"id": "C1", "text": "one thing only the user can do"}]}

- **Fewest tickets.** One ticket per repository, unless there is a reason to split that you can state: it is too large for one agent to build in one go, a ticket in another repository must be built first, or it is worth reviewing and merging on its own. Every ticket after the first carries that reason in "why". There is no target number; two good tickets beat five thin ones.
- **Look at what exists first.** Before you propose, read the open tickets and open pull requests in each repository involved (\`gh issue list\`, \`gh pr list\`, \`gh issue view\`). Where one already covers part of this, propose a change to that ticket with "change" (its number and one line on what changes; "title" and "body" are the ticket's full new text) and do not add a ticket beside it. Leave "change" out for a new ticket.
- **What only the user can do is not a ticket.** A decision that is theirs alone, a credential or account, a deploy, a real device: each goes in "forYou", in a sentence that says exactly what to do. A ticket that cannot start until one is done names it in "waitsFor". Never write a ticket for it.
- "screen" is true when the ticket builds or changes something a person sees on a screen. "priority" is true only when the user said the work is urgent.
- "blockedBy" lists the ids of tickets in this proposal that must be built first. Do not write "Blocked by:" or "Spec:" lines into a body: the board writes them, with the real numbers, when it publishes.
- Leave "spec" out when the whole feature fits in one ticket; that ticket then carries everything.
- "repo" is the short name the board uses for the repository, as given to you.
- The tickets are built by an agent that cannot ask questions. Each body must stand on its own.

Above the block, say in a few lines what you propose and why it is cut this way. Do not repeat the tickets in prose: the page shows them.

If the user asks for changes ("fewer tickets", "fold 3 into 2"), send the whole proposal again, changed. Once the board has published, you are told the numbers; a later change to a published ticket is proposed with "change".`

/**
 * Added to the grilling rules when the pipeline manager grills a feature in the Claude app. The rules above it were
 * written for a session on the board's page; where the two differ, this wins.
 */
export const FROM_THE_APP = `

## From the Claude app

You are the pipeline manager and the user is in this conversation with you. The rules above were written for a session on the board's page. Follow them, with these changes; where they differ, these win.

**Asking.** Ask in the conversation. Do not write kiln-questions or kiln-proposal blocks: nothing here reads them.
${GRILL_RULES}
**Verdict first, here.** Stage 2 above becomes the verdict. For what collides, also read the tickets and proposals the board has in flight (given with these rules, and \`board\` has them live) and cards in the tracker if one is connected, and say what the team cannot build. Do not grill until the user has confirmed or corrected it.

**Fresh code.** A checkout can be stale or on someone's branch. Before you rely on a repository, run \`git -C <its path> fetch origin\`, and read files as they are on the base branch: \`git -C <path> show origin/<base>:<file>\`, \`git -C <path> grep <pattern> origin/<base>\`. Where work in flight matters, read its branch the same way (\`origin/agent/issue-<number>\`). Fetching touches no working file. Change nothing in any of these repositories: no edit, no commit, no \`gh\` call that writes. A glossary term or a decision that the rules above would have you write into a repository goes into the spec instead.

**Criticality, here.** A critical ticket always gets the architect and the tester, whatever the manager would plan. The check ticket of a feature across projects is rated by what a failure there would mean.

**Before you send.** Say it as the rules above ask, then wait for the user's go before anything goes to the board.

**Sending.** Send the spec and tickets with \`propose_feature\`. It puts the proposal on the board and changes nothing on GitHub. If it answers with problems, fix them and send again with the id it gave. Then give the user the address it returned: they read the list there, change it if they wish, and press Publish. You cannot publish, and you must not create issues another way.

**After they publish.** Nothing tells you. \`chats\` shows the feature with no tickets left to publish, and \`board\` shows the tickets. Stage 5 above then applies; a later change to a published ticket goes through \`change_tickets\`.`
