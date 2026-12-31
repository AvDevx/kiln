// Everything that waits for the person, in one list: grouped by what they have to do, the oldest first, each with
// why it waits and the one thing to press. Worked out from what the board already knows. Nothing is cut: a list
// that hides its tail is how things wait for days unseen.

// Only the shape is taken from health.ts. This rule reads no file, so it must not load the module that finds Kiln's home.
import type { Health } from './health.ts'
import type { Stop, StopKind } from './stop.ts'

export type Group = 'decide' | 'approve' | 'answer' | 'check' | 'fix' | 'review' | 'read'

/** The groups in the order they are shown: what holds the team up first, what can wait last. */
export const GROUP_TITLES: Record<Group, string> = {
  decide: 'Decide',
  approve: 'Approve',
  answer: 'Answer',
  check: 'Check by hand',
  fix: 'Fix',
  review: 'Review and merge',
  read: 'Read'
}

export interface InboxItem {
  id: string
  group: Group
  title: string
  why: string
  /** Since when it has waited. Empty when nothing says. */
  since: string
  href: string
  /** The words on its one button. */
  action: string
  repo?: string
  issue?: number
  /** For a pull request to review: its place in the order to merge them, 1 first. */
  order?: number
  /** How many times in a row the ticket has stopped for this reason, when more than once. */
  times?: number
}

export interface InboxInput {
  tickets: { repo: string; github: string; number: number; title: string; stage: string; stop?: Stop; pr?: { number: number; url: string }; waits?: string[]; stuck?: boolean; since?: string }[]
  grills: { id: string; title: string; state: 'questions' | 'asks' | 'proposal' | 'publish-failed' | 'failed'; since: string; error?: string }[]
  /** Feature designs that are drawn and wait for an answer. */
  designs: { id: string; title: string; since: string; screens: number[] }[]
  /** Reviews of a whole feature that found something, each on the ticket its first finding is about. */
  reviews: { id: string; title: string; at: string; findings: number; repo: string; issue: number }[]
  chores: { id: string; feature: string; text: string; at: string; blocks: { repo: string; number: number }[] }[]
  held: { id: string; says: string; at: string }[]
  health: Health[]
  /** Why nothing new may start: today's limit, or Claude's own. */
  hold?: string
  /** What the manager left with the person, by "repo#issue". */
  needs: Record<string, string>
}

const GROUP_OF: Record<StopKind, Group> = { decision: 'decide', work: 'decide', design: 'approve', unchecked: 'check', environment: 'fix', kiln: 'fix', limit: 'fix', report: 'read', review: 'review' }
const ACTION: Record<Group, string> = { decide: 'Open', approve: 'See the design', answer: 'Answer', check: 'Open', fix: 'Open', review: 'Open', read: 'Read the report' }
const page = (repo: string, number: number) => `#ticket/${encodeURIComponent(repo)}/${number}`
const plural = (n: number, one: string, many: string) => (n === 1 ? one : many)

export function inboxOf(input: InboxInput): InboxItem[] {
  const items: InboxItem[] = []
  const done = (stage: string) => stage === 'merged' || stage === 'closed'

  for (const t of input.tickets) {
    const base = { title: `#${t.number} ${t.title}`, href: page(t.repo, t.number), repo: t.repo, issue: t.number }
    if (t.stuck) items.push({ ...base, id: `stuck:${t.repo}#${t.number}`, group: 'fix', why: 'The agent on it has taken no step for a long time.', since: t.since ?? '', action: 'Restart the agent' })
    else if (t.stage === 'stopped') items.push({ ...base, id: `ticket:${t.repo}#${t.number}`, group: 'fix', why: t.stop?.reason ?? 'The run on it ended before the ticket was finished.', since: t.stop?.since ?? t.since ?? '', action: 'Start it again' })
    else if (t.stage === 'needs-you') {
      // A stop that only knows a pull request was opened does not say why the ticket was handed back: do not call it passed.
      const stop = t.stop?.kind === 'review' ? undefined : t.stop
      const group = stop ? GROUP_OF[stop.kind] : 'decide'
      items.push({ ...base, id: `ticket:${t.repo}#${t.number}`, group, why: stop?.reason ?? 'The team handed this to you and the log does not say why. Its pull request or its ticket on GitHub does.', since: stop?.since ?? t.since ?? '', action: ACTION[group], ...(stop && stop.times > 1 ? { times: stop.times } : {}) })
    }
  }

  // Pull requests, in the order to merge them: one that other open work is built on goes before that work.
  const open = input.tickets.filter((t) => t.stage === 'pr-open' && t.pr)
  const key = (t: InboxInput['tickets'][number]) => `${t.github}#${t.number}`
  const behind = (t: InboxInput['tickets'][number]) => input.tickets.filter((o) => !done(o.stage) && o.waits?.includes(key(t))).length
  const under = (t: InboxInput['tickets'][number]) => open.find((o) => t.waits?.includes(key(o)))
  const ordered = [...open].sort((a, b) => behind(b) - behind(a) || Number(Boolean(under(a))) - Number(Boolean(under(b))) || (a.since ?? '').localeCompare(b.since ?? '') || a.pr!.number - b.pr!.number)
  ordered.forEach((t, i) => {
    const n = behind(t)
    const on = under(t)
    items.push({ id: `pr:${t.repo}#${t.number}`, group: 'review', title: `#${t.number} ${t.title}`, why: n ? `${n} other ticket${plural(n, ' is', 's are')} built on it, so it goes first.` : on ? `Built on #${on.number}: merge that one first.` : 'The team passed it. No person has checked it yet.', since: t.since ?? '', href: page(t.repo, t.number), action: `Open PR #${t.pr!.number}`, repo: t.repo, issue: t.number, order: i + 1 })
  })

  for (const g of input.grills) {
    if (g.state === 'publish-failed') items.push({ id: `grill:${g.id}`, group: 'fix', title: g.title, why: `Publishing stopped partway: ${g.error ?? 'GitHub did not take every ticket.'} What was made is kept. Publish again to finish.`, since: g.since, href: `#grill/${g.id}`, action: 'Publish again' })
    else if (g.state === 'asks') items.push({ id: `grill:${g.id}`, group: 'answer', title: g.title, why: 'It is your move: the session wrote to you and waits for your answer.', since: g.since, href: `#grill/${g.id}`, action: 'Answer' })
    else if (g.state === 'failed') items.push({ id: `grill:${g.id}`, group: 'fix', title: g.title, why: g.error ?? 'Its last turn stopped.', since: g.since, href: `#grill/${g.id}`, action: 'Open' })
    else items.push({ id: `grill:${g.id}`, group: 'answer', title: g.title, why: g.state === 'proposal' ? 'Its tickets are proposed. Nothing is on GitHub until you publish.' : 'It has questions for you. The feature cannot be written up until you answer.', since: g.since, href: `#grill/${g.id}`, action: g.state === 'proposal' ? 'Look them over' : 'Answer' })
  }
  for (const h of input.held) items.push({ id: `held:${h.id}`, group: 'approve', title: h.says, why: 'The pipeline manager asked for this. Nothing has changed, and nothing will until you say yes.', since: h.at, href: '#floor', action: 'Yes or no' })
  for (const d of input.designs) items.push({ id: `design:${d.id}`, group: 'approve', title: `The design for ${d.title}`, why: d.screens.length ? `${d.screens.map((n) => `#${n}`).join(', ')} wait${plural(d.screens.length, 's', '')} for it.` : 'It is drawn and waits for your answer.', since: d.since, href: `#design/_features/${d.id}`, action: 'See the design' })
  for (const r of input.reviews) items.push({ id: `review:${r.id}`, group: 'decide', title: `The review of "${r.title}"`, why: `Every pull request of the feature was read together and ${r.findings} thing${plural(r.findings, ' was', 's were')} found. Read ${plural(r.findings, 'it', 'them')} and send back what should change.`, since: r.at, href: page(r.repo, r.issue), action: 'Read the findings' })
  for (const c of input.chores) items.push({ id: `chore:${c.id}`, group: 'check', title: c.text, why: `Only you can do this, for "${c.feature}".${c.blocks.length ? ` ${c.blocks.map((b) => `#${b.number}`).join(', ')} wait${plural(c.blocks.length, 's', '')} for it.` : ''}`, since: c.at, href: '#floor', action: 'I have done it' })
  if (input.hold) items.push({ id: 'hold', group: 'fix', title: 'Nothing new is starting', why: input.hold, since: '0', href: '#settings', action: 'Change the limit' })
  for (const h of input.health) {
    const red = h.ran.filter((r) => !r.ok).map((r) => r.command)
    if (red.length) items.push({ id: `health:${h.repo}`, group: 'fix', title: `${h.base} is red in ${h.repo}`, why: `${red.map((c) => `\`${c}\``).join(', ')} fail${plural(red.length, 's', '')} before any ticket touches it. Tickets are not blamed for it, and nobody is fixing it.`, since: h.at, href: '#repos', action: 'Open the repo' })
  }
  // What the manager left with the person and no ticket above already says.
  for (const [where, why] of Object.entries(input.needs)) {
    const at = where.lastIndexOf('#')
    const [repo, issue] = [where.slice(0, at), Number(where.slice(at + 1))]
    if (items.some((i) => i.repo === repo && i.issue === issue)) continue
    items.push({ id: `needs:${where}`, group: 'decide', title: `#${issue}`, why, since: '', href: page(repo, issue), action: 'Open', repo, issue })
  }

  const groups = Object.keys(GROUP_TITLES) as Group[]
  // Oldest first inside a group; what has no time goes last. Pull requests keep their merge order.
  const when = (i: InboxItem) => i.since || '9'
  return items
    .map((item, at) => ({ item, at }))
    .sort((a, b) => groups.indexOf(a.item.group) - groups.indexOf(b.item.group) || (a.item.order ?? 0) - (b.item.order ?? 0) || when(a.item).localeCompare(when(b.item)) || a.at - b.at)
    .map((x) => x.item)
}
