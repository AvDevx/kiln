// The proof a pull request carries: a result for every acceptance criterion, the checks as the runner ran them,
// and what a person should look at first. Nothing here calls Claude or GitHub: it is worked out from the ticket,
// from what the gates wrote, and from the commits.

export type Result = 'met' | 'not met' | 'not checked'

export interface Criterion {
  text: string
  /** Left out when no gate gave one. */
  result?: Result
  /** How it was checked: the test, the command or the picture. For "not checked", why not. */
  how?: string
  /** Whose word it is. */
  by?: string
  /** What it asks for already fails on the base branch, before this change: it does not count against the ticket. */
  base?: true
}

export interface CheckRun {
  command: string
  ok: boolean
  /** The end of what it printed, when it failed. */
  tail?: string
  /** It fails on the base branch too, before this change. */
  base?: boolean
}

export interface Changed {
  file: string
  added: number
  removed: number
}

export interface Proof {
  criteria: Criterion[]
  /** The repo's checks as the runner ran them after the last commit, with no agent. Left out: it has none set up. */
  checks?: CheckRun[]
  changed: Changed[]
  /** Files changed outside the area the ticket named. Left out: the ticket named no file or folder. */
  outside?: string[]
  /** The part the reviewer would look at hardest, in the reviewer's words. */
  riskiest?: string
  /** What stops the pull request from being opened as ready. Empty: the proof is complete. */
  missing: string[]
}

/** The acceptance criteria a ticket lists: its checklist items, from under an "Acceptance" heading when it has one. */
export function criteriaOf(body: string): string[] {
  const items = (text: string) => [...text.matchAll(/^\s*[-*] \[[ xX]\] +(.+?)\s*$/gm)].map((m) => m[1]!)
  const under = /^#{1,6} .*acceptance.*$([\s\S]*?)(?=^#{1,6} |(?![\s\S]))/im.exec(body)?.[1]
  const found = under ? items(under) : []
  return found.length ? found : items(body)
}

/** The numbered list a gate is given, so its results can be matched back by number. */
export const numbered = (criteria: string[]) => criteria.map((c, i) => `${i + 1}. ${c}`).join('\n')

const RESULTS: [RegExp, Result][] = [
  [/^(not[ -]met|failed|fails|missing|partial)/i, 'not met'],
  [/^(not[ -]checked|not[ -]verifiable|unchecked|could not)/i, 'not checked'],
  [/^(met|verified|pass(ed|es)?)\b/i, 'met']
]

/**
 * Read a gate's results: one line per criterion, "number | result | how". A line that names no criterion of the
 * ticket, or no result, is left out: the criterion then has no result, and the proof says so.
 */
export function resultsFrom(text: string | undefined, criteria: string[], by: string): Map<number, Criterion> {
  const out = new Map<number, Criterion>()
  for (const line of (text ?? '').split('\n')) {
    const m = /^\s*(?:[-*] )?#?(\d+)[.)]?\s*\|\s*([^|]+?)\s*(?:\|\s*(.*?))?\s*$/.exec(line)
    const n = m ? Number(m[1]) - 1 : -1
    const result = m && RESULTS.find(([re]) => re.test(m[2]!.replace(/[*_`]/g, '').trim()))?.[1]
    if (!m || !criteria[n] || !result) continue
    out.set(n, { text: criteria[n]!, result, ...(m[3] ? { how: m[3] } : {}), by })
  }
  return out
}

/** One result per criterion from several gates' words: a failure from anyone stands, then the later gate's word. */
export function mergeResults(criteria: string[], gates: Map<number, Criterion>[]): Criterion[] {
  return criteria.map((text, i) => {
    const said = gates.flatMap((g) => (g.get(i) ? [g.get(i)!] : []))
    return said.find((s) => s.result === 'not met') ?? said.at(-1) ?? { text }
  })
}

/** The files and folders a ticket names, as written between backticks. */
export function areaOf(body: string): string[] {
  const named = [...body.matchAll(/`([^`\s]+)`/g)].map((m) => m[1]!.replace(/^\.\//, '').replace(/[:#]\d+.*$/, ''))
  return [...new Set(named.filter((p) => /^[\w@.-]+(\/[\w@.[\]-]+)+\/?$/.test(p) || /^[\w@.-]+\/$/.test(p) || /^[\w@-][\w@.-]*\.[a-z]{1,5}$/.test(p)))]
}

/**
 * The changed files outside the area the ticket named. A file is inside when the ticket names it, names a folder
 * above it, or names a file in the same folder; a test is inside wherever it sits. Undefined when the ticket names
 * nothing, since there is then no area to be outside of.
 */
export function outsideArea(changed: string[], area: string[]): string[] | undefined {
  if (!area.length) return undefined
  const folders = area.map((p) => (/\.[a-z0-9]{1,5}$/i.test(p) ? p.split('/').slice(0, -1).join('/') : p.replace(/\/$/, '')))
  const inside = (file: string) => area.includes(file) || folders.some((f) => f === '' ? !file.includes('/') : file === f || file.startsWith(`${f}/`)) || /(^|\/)(tests?|__tests__|spec)\/|\.(test|spec)\.[a-z]+$/i.test(file)
  return changed.filter((f) => !inside(f))
}

/** Read `git diff --numstat`. */
export function changedFrom(numstat: string): Changed[] {
  return numstat.split('\n').flatMap((line) => {
    const m = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(line)
    return m ? [{ file: m[3]!, added: Number(m[1]) || 0, removed: Number(m[2]) || 0 }] : []
  })
}

const RUNNERS = /^(npm|pnpm|yarn|bun|bunx|npx|go|cargo|uv|pytest|make|tsc|eslint|jest|vitest)\b/

/**
 * The commands a criterion asks to pass, when it is about the repo's own checks: "`npm run lint` and `npm test`
 * pass". Empty for any other criterion. A command with anything a shell would act on is never taken from a ticket.
 */
export function checkCommands(criterion: string): string[] {
  if (!/\b(pass(es)?|succeeds?|clean|green)\b/i.test(criterion)) return []
  return [...criterion.matchAll(/`([^`]+)`/g)].map((m) => m[1]!.trim()).filter((c) => RUNNERS.test(c) && /^[\w@./:=, -]+$/.test(c))
}

/** Whether a criterion asks for nothing but its commands: no words are left once the commands and the words around them are taken out. */
function onlyCommands(criterion: string): boolean {
  const rest = criterion.replace(/`[^`]*`/g, ' ').replace(/\b(and|or|both|all|the|a|commands?|checks?|run|runs|running|is|are|still|must|should|with|without|no|errors?|failures?|warnings?|pass(es)?|succeeds?|clean|green|exits?|zero|0)\b/gi, ' ')
  return !/[a-z]/i.test(rest)
}

/**
 * Give each criterion that only asks for check commands the runner's own result, since the runner ran them. Met when
 * every command passed. Not counted when each one that failed also fails on the base. Not met otherwise. A criterion
 * that names no command, or one whose commands were not all run, keeps the word of the gates.
 */
export function settleChecks(criteria: Criterion[], runs: CheckRun[]): Criterion[] {
  return criteria.map((c) => {
    const commands = checkCommands(c.text)
    const ran = commands.map((command) => runs.find((r) => r.command === command))
    if (!commands.length || ran.some((r) => !r) || !onlyCommands(c.text)) return c
    const failed = (ran as CheckRun[]).filter((r) => !r.ok)
    const list = (rs: { command: string }[]) => rs.map((r) => `\`${r.command}\``).join(', ')
    if (!failed.length) return { text: c.text, result: 'met', how: `The runner ran ${list(ran as CheckRun[])} itself after the last commit.`, by: 'Runner' }
    if (failed.every((r) => r.base)) return { text: c.text, result: 'not checked', base: true, how: `${list(failed)} already fail${failed.length === 1 ? 's' : ''} on the base branch, before this change. The runner cannot tell whether this change adds to it.`, by: 'Runner' }
    return { text: c.text, result: 'not met', how: `${list(failed.filter((r) => !r.base))} failed when the runner ran ${failed.length === 1 ? 'it' : 'them'} after the last commit, and pass${failed.filter((r) => !r.base).length === 1 ? 'es' : ''} on the base branch.`, by: 'Runner' }
  })
}

/** What stops a pull request from being opened as ready. The rule the runner keeps, like the gates. */
export function missingFrom(p: Omit<Proof, 'missing'>): string[] {
  const missing: string[] = []
  const none = p.criteria.filter((c) => !c.result)
  const failed = p.criteria.filter((c) => c.result === 'not met')
  if (none.length) missing.push(`No result for ${none.length} of the ticket's ${p.criteria.length} acceptance criteria: ${none.map((c) => `"${short(c.text)}"`).join('; ')}`)
  if (failed.length) missing.push(`Not met: ${failed.map((c) => `"${short(c.text)}"`).join('; ')}`)
  for (const c of p.checks ?? []) if (!c.ok && !c.base) missing.push(`The check \`${c.command}\` failed when the runner ran it after the last commit`)
  return missing
}

const short = (text: string, most = 90) => (text.length > most ? `${text.slice(0, most - 1).trimEnd()}…` : text)
const cell = (text: string) => text.replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ')

/** The top of the pull request: where a person's review time should go. */
export function lookFirst(p: Proof, more: { unchecked: string[]; boardLink?: string }): string[] {
  const added = p.changed.reduce((n, c) => n + c.added, 0)
  const removed = p.changed.reduce((n, c) => n + c.removed, 0)
  const biggest = [...p.changed].sort((a, b) => b.added + b.removed - (a.added + a.removed)).slice(0, 5)
  const notChecked = [...p.criteria.filter((c) => c.result === 'not checked').map((c) => `"${short(c.text)}"${c.how ? ` (${c.how})` : ''}`), ...more.unchecked]
  return [
    '## Look at this first',
    '',
    `- **What changed:** ${p.changed.length} file${p.changed.length === 1 ? '' : 's'}, ${added} line${added === 1 ? '' : 's'} added and ${removed} removed. Most of it: ${biggest.map((c) => `\`${c.file}\``).join(', ') || 'nothing'}.`,
    `- **Checks:** ${!p.checks ? 'this repo has no checks set up, so none were run.' : `${p.checks.map((c) => `\`${c.command}\` ${c.ok ? 'passed' : c.base ? 'failed, as it does on the base' : '**failed**'}`).join(', ')}. The runner ran them itself after the last commit, with no agent.`}`,
    ...((p.checks ?? []).some((c) => c.base) ? [`- **Already failing on the base:** ${(p.checks ?? []).filter((c) => c.base).map((c) => `\`${c.command}\``).join(', ')}. Not counted against this ticket. The runner cannot tell whether this change adds to it: read the tester's note.`] : []),
    `- **Not checked:** ${notChecked.length ? notChecked.join('; ') : p.criteria.length ? 'nothing: every criterion has a result.' : 'the ticket lists no acceptance criteria as a checklist, so none could be marked.'}`,
    `- **Riskiest part:** ${p.riskiest ? cell(p.riskiest) : 'the reviewer named none.'}`,
    `- **Outside the ticket's area:** ${p.outside === undefined ? 'the ticket names no file or folder, so this could not be worked out.' : p.outside.length ? p.outside.map((f) => `\`${f}\``).join(', ') : 'nothing. Every changed file is one the ticket names, beside one, or a test.'}`,
    ...(more.boardLink ? [`- **Every step the team took:** ${more.boardLink} (opens on the machine that ran it only)`] : []),
    ''
  ]
}

/** Each acceptance criterion with its result and how it was checked. */
export function criteriaTable(p: Proof): string[] {
  if (!p.criteria.length) return []
  const mark = (c: Criterion) => (c.result === 'met' ? '✅ Met' : c.result === 'not met' ? '❌ Not met' : c.base ? '⚠️ Already failing on the base' : c.result === 'not checked' ? '⚠️ Not checked' : '❔ No result')
  return [
    '## Acceptance criteria',
    '',
    '| | Criterion | Result | How it was checked |',
    '|---|---|---|---|',
    ...p.criteria.map((c, i) => `| ${i + 1} | ${cell(c.text)} | ${mark(c)} | ${cell(c.how ?? (c.result ? '' : 'Nobody on the team gave a result for this one.'))}${c.by ? ` _(${c.by.toLowerCase()})_` : ''} |`),
    '',
    ...(p.checks ?? []).filter((c) => !c.ok && !c.base && c.tail).flatMap((c) => [`<details><summary>What <code>${c.command}</code> printed when it failed</summary>`, '', '```', c.tail!.slice(-3000), '```', '', '</details>', ''])
  ]
}
