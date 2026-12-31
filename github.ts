// Everything Kiln asks of GitHub, in one place.
//
// The runner, the board, the setup check and repo onboarding all reach GitHub
// through the `github` object exported here, and nothing else in Kiln starts
// the `gh` command line tool. The real implementation below runs `gh` with
// your own login. A test can put a stand-in in its place with `useGitHub`.
//
// The runner works one step at a time, so what it uses answers at once. The
// board and onboarding must not stop to wait, so what they use returns a promise.
// Each operation says what it does when GitHub cannot be reached or says no:
// it either throws or answers with the stated fallback.
//
// A request limit is not a refusal. When GitHub says "too many requests", every operation here waits and asks
// again, for as long as `setGitHubPatience` allows, before it throws or falls back. See `limits.ts`.

import { execFile, execFileSync } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { about, changes, isRateLimit, waitFor, type Allowance } from './limits.ts'

/** An issue as GitHub's REST API gives it. */
export interface ApiIssue {
  number: number
  title: string
  body: string | null
  state: string
  html_url: string
  updated_at?: string
  pull_request?: unknown
  assignees?: { login: string }[]
  labels?: { name: string }[]
  issue_dependencies_summary?: { blocked_by?: number }
  sub_issues_summary?: { total?: number }
}

export interface MergedPr {
  number: number
  url: string
  headRefName: string
  /** The branch it was merged into. */
  baseRefName: string
  mergedAt: string
}

/** An open pull request with what was said on it. */
export interface DiscussedPr {
  number: number
  url: string
  body: string
  comments: { author: { login: string }; body: string }[]
  reviews: { author: { login: string }; body: string }[]
}

/** An issue as the board's snapshot gives it. */
export interface GqlIssue {
  number: number
  title: string
  state: 'OPEN' | 'CLOSED'
  url: string
  createdAt: string
  updatedAt: string
  closedAt: string | null
  body: string
  labels: { nodes: { name: string }[] }
  assignees: { nodes: { login: string }[] }
  parent: { number: number; title: string; url: string; body: string; repository: { nameWithOwner: string } } | null
  subIssues: { totalCount: number }
  blockedBy?: { nodes: { number: number; state: string; repository: { nameWithOwner: string } }[] }
}

/** A pull request as the board's snapshot gives it. */
export interface GqlPr {
  number: number
  state: 'OPEN' | 'CLOSED' | 'MERGED'
  url: string
  headRefName: string
  createdAt: string
  mergedAt: string | null
  baseRefName: string
  isDraft?: boolean
  commits: { nodes: { commit: { statusCheckRollup: { state: string } | null } }[] }
}

/** `repo` is always the GitHub name, "owner/name". An issue number may come as text when it was read out of a ticket's body. */
export interface GitHub {
  // --- For the runner and the setup check: each answers at once. ---

  /** The login of the person running Kiln. Throws. */
  login(): string
  /** The same, or undefined when nobody is signed in. */
  loginOrUndefined(): string | undefined

  /** One issue. Throws. */
  issue(repo: string, number: number): ApiIssue
  /** One issue, or null when it cannot be read. */
  issueOrNull(repo: string, number: number): ApiIssue | null
  /** "open" or "closed", or undefined when it cannot be read. */
  issueState(repo: string, number: number | string): string | undefined
  /** An issue as text for an agent to read: number, title and body. Undefined when it cannot be read. */
  issueText(repo: string, number: number | string): string | undefined
  /** The same text for the issue's parent. Undefined when it has none or it cannot be read. */
  parentText(repo: string, number: number): string | undefined
  /** Every comment on an issue as "login: body" lines. Undefined when they cannot be read. */
  commentsText(repo: string, number: number): string | undefined
  /** True when a comment on the issue was written by Kiln, and also when the comments cannot be read. */
  hasKilnComment(repo: string, number: number): boolean
  /** The issues blocking this one, or null when they cannot be read. */
  blockedBy(repo: string, number: number): { number: number; state: string; repository_url?: string }[] | null
  /** Every issue under this one, or undefined when they cannot be read. */
  subIssues(repo: string, number: number): { number: number; state: string }[] | undefined

  /** Every open issue (pull requests included, as GitHub lists them). Throws. */
  openIssues(repo: string): ApiIssue[]
  /** The same, or none when they cannot be read. */
  openIssuesOrNone(repo: string): ApiIssue[]
  /** Every open issue with this label, oldest first. Throws. */
  openIssuesLabelled(repo: string, label: string): ApiIssue[]
  /** The first hundred open issues with this label that are assigned to this person, or none when they cannot be read. */
  openIssuesAssigned(repo: string, label: string, assignee: string): ApiIssue[]
  /** True when an open issue carries all of these labels. False when that cannot be read. */
  hasOpenIssueLabelled(repo: string, labels: string[]): boolean

  /** True when a pull request from this branch is in this state. Undefined when that cannot be read. */
  hasPullRequest(repo: string, branch: string, state: 'open' | 'merged'): boolean | undefined
  /** The open pull requests from this branch, or none when they cannot be read. */
  openPullRequests(repo: string, branch: string): { url: string; isDraft: boolean }[]
  /** The open pull requests from this branch with their text, comments and reviews. Throws. */
  discussedPullRequests(repo: string, branch: string): DiscussedPr[]
  /** What the open pull request from this branch changes, as a diff. Undefined when there is none or it cannot be read. */
  pullRequestDiff(repo: string, branch: string): string | undefined
  /** The comments left on lines of code in a pull request, or none when they cannot be read. */
  lineComments(repo: string, pr: number): { author: string; body: string; path?: string; line?: number }[]
  /** The last two hundred merged pull requests, each with the branch it went into. Throws. */
  mergedPullRequests(repo: string): MergedPr[]

  /** Take one label off an issue and put another on. Throws. */
  swapLabel(repo: string, number: number, remove: string, add: string): void
  dropLabel(repo: string, number: number, label: string): void
  /** Comment on an issue. Throws. */
  comment(repo: string, number: number, body: string): void
  /** Close an issue with a comment. Throws. */
  closeIssue(repo: string, number: number, comment: string): void
  /** Open a pull request whose text is in a file, and answer with its address. A draft is tried as a draft first and opened as an ordinary one where drafts are refused. Throws. */
  createPullRequest(repo: string, pr: { base: string; head: string; title: string; bodyFile: string; draft: boolean }): string
  /** Replace a pull request's text with what is in a file. Throws. */
  editPullRequestBody(repo: string, pr: string, bodyFile: string): void
  /** Take a pull request out of draft. Says nothing when that fails. */
  markReady(repo: string, pr: string): void

  /** The names of the repo's labels (the first two hundred). One empty name when they cannot be read. */
  labels(repo: string): string[]
  /** Create a label. False when GitHub refuses. */
  createLabel(repo: string, label: string): boolean
  /** Open an issue and answer with its number and address. Throws. */
  createIssue(repo: string, issue: { title: string; body: string; labels: string[]; assignee: string }): { number: number; url: string }
  /** Replace an issue's title and text. Throws. */
  updateIssue(repo: string, number: number, issue: { title: string; body: string }): void
  /** Put one issue under another as a sub-issue. False when GitHub refuses, as it can across repositories. */
  linkSubIssue(parentRepo: string, parent: number, repo: string, number: number): boolean
  /** Record that an issue is blocked by another. False when GitHub refuses. */
  addBlocker(repo: string, number: number, blockerRepo: string, blocker: number): boolean

  // --- For the board and onboarding: each returns a promise. ---

  /** The login of the person running Kiln. Rejects. */
  loginLater(): Promise<string>
  /** The last hundred issues and pull requests touched in a repo, as the board shows them. Rejects. */
  boardSnapshot(repo: string): Promise<{ issues: GqlIssue[]; prs: GqlPr[] }>
  /** The latest pull request from this branch, open or not, or null when there is none. Rejects. */
  pullRequestFrom(repo: string, branch: string): Promise<{ number: number; url: string; state: string; body: string } | null>
  /** The address of the open pull request from this branch. Undefined when it cannot be read. */
  openPullRequestUrl(repo: string, branch: string): Promise<string | undefined>
  /** Open a pull request and answer with its address. Undefined when GitHub refuses. */
  createPullRequestLater(repo: string, pr: { base: string; head: string; title: string; body: string }): Promise<string | undefined>
  /** The branch GitHub calls the repo's default. Undefined when it cannot be read. */
  defaultBranch(repo: string): Promise<string | undefined>
  /** As `labels`. */
  labelsLater(repo: string): Promise<string[]>
  /** As `createLabel`. */
  createLabelLater(repo: string, label: string): Promise<boolean>
}

// ---------------------------------------------------------------------------
// The real one: the gh command line tool, with your own login.
// ---------------------------------------------------------------------------

const run = promisify(execFile)

// How long one operation may wait for a request limit to lift. The runner works alone and can wait out a whole
// hourly allowance. The board answers people and must not: it sets a short patience when it starts.
let patienceMs = 70 * 60_000
/** Set how long an operation may wait for GitHub's request limit to lift before it gives up. */
export function setGitHubPatience(ms: number): void {
  patienceMs = ms
}

// When a wait would outlast the patience, GitHub's own end of the limit is kept, and nothing is sent until then.
let limitedUntil = 0
let lastChange = 0

const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
const failureText = (error: unknown): string => {
  const e = error as { stderr?: unknown; message?: unknown }
  return `${String(e.stderr ?? '')}\n${String(e.message ?? '')}`
}
const ALLOWANCES = ['api', 'rate_limit', '--jq', '[.resources.core, .resources.graphql]']
const toAllowances = (raw: string): Allowance[] => JSON.parse(raw) as Allowance[]

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}
const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))

/** Throws while a limit that outlasts the patience is known to be in force, so nothing is sent for nothing. */
function refuseWhileLimited(): void {
  if (Date.now() < limitedUntil) throw new Error(`GitHub API rate limit: the allowance is used up until ${clock(limitedUntil)}. Nothing was sent.`)
}

/** The wait before the next try, or a thrown error when the patience does not stretch that far. */
function nextWait(args: string[], error: unknown, allowances: Allowance[] | undefined, attempt: number, waited: number): number {
  const { ms, known } = waitFor(allowances, attempt, Date.now())
  if (waited + ms > patienceMs) {
    if (known) limitedUntil = Date.now() + ms
    throw new Error(`GitHub API rate limit: ${waited ? `still in force after waiting ${about(waited)}` : 'in force'}${known ? `, until ${clock(Date.now() + ms)}` : ''}. Nothing was changed by this request; it can be tried again.\n${failureText(error).trim()}`)
  }
  console.error(`GitHub's request limit is in force. Waiting ${about(ms)} before asking again (gh ${args.slice(0, 2).join(' ')}).`)
  return ms
}

/** For the runner: throws when gh fails. A request limit is waited out first. */
function sh(args: string[]): string {
  for (let attempt = 0, waited = 0; ; attempt++) {
    refuseWhileLimited()
    if (changes(args)) {
      // GitHub asks for a second between requests that change something.
      const gap = lastChange + 1000 - Date.now()
      if (gap > 0) sleepSync(gap)
    }
    try {
      return execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 32 * 1024 * 1024 }).trim()
    } catch (error) {
      if (!isRateLimit(failureText(error))) throw error
      let allowances: Allowance[] | undefined
      try {
        allowances = toAllowances(execFileSync('gh', ALLOWANCES, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000 }))
      } catch {
        allowances = undefined
      }
      const ms = nextWait(args, error, allowances, attempt, waited)
      sleepSync(ms)
      waited += ms
    } finally {
      if (changes(args)) lastChange = Date.now()
    }
  }
}

/** Hand a long text to gh as a file, which is how it takes one safely, and remove the file afterwards. */
function withBody<T>(body: string, use: (file: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'kiln-body-'))
  const file = join(dir, 'body.md')
  writeFileSync(file, body)
  try {
    return use(file)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function tryRun(args: string[]): string | undefined {
  try {
    return sh(args)
  } catch {
    return undefined
  }
}

/** For the setup check: gives up after two minutes, and does not wait for a request limit. */
function tryQuick(args: string[]): string | undefined {
  try {
    return execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000 }).trim()
  } catch {
    return undefined
  }
}

/** For the board: rejects when gh fails. A request limit is waited out first, without stopping the board. */
async function ask(args: string[], timeout?: number): Promise<string> {
  for (let attempt = 0, waited = 0; ; attempt++) {
    refuseWhileLimited()
    if (changes(args)) {
      const gap = lastChange + 1000 - Date.now()
      lastChange = Math.max(lastChange + 1000, Date.now())
      if (gap > 0) await sleep(gap)
    }
    try {
      return (await run('gh', args, { maxBuffer: 32 * 1024 * 1024, ...(timeout ? { timeout } : {}) })).stdout.trim()
    } catch (error) {
      if (!isRateLimit(failureText(error))) throw error
      const allowances = await run('gh', ALLOWANCES, { timeout: 30_000 }).then((r) => toAllowances(r.stdout), () => undefined)
      const ms = nextWait(args, error, allowances, attempt, waited)
      await sleep(ms)
      waited += ms
    }
  }
}

/** For onboarding: each try gives up after two minutes. */
async function tryAsk(args: string[]): Promise<string | undefined> {
  try {
    return await ask(args, 120_000)
  } catch {
    return undefined
  }
}

const ISSUE_TEXT = '"#\\(.number): \\(.title)\\n\\n\\(.body // "")"'
const LABEL_NAMES = (repo: string) => ['label', 'list', '--repo', repo, '--limit', '200', '--json', 'name', '--jq', '.[].name']
// Pull requests from a branch are read through GitHub's REST interface. `gh pr list` and `gh pr create` use the
// GraphQL one, whose hourly allowance the board's snapshots already draw on.
/** `state` is GitHub's own: open, closed (merged ones included) or all. Newest first. */
const PULLS_FROM = (repo: string, branch: string, state: 'open' | 'closed' | 'all', perPage: number) => `repos/${repo}/pulls?head=${repo.split('/')[0]}:${encodeURIComponent(branch)}&state=${state}&per_page=${perPage}`

const BOARD_QUERY = `query($o:String!,$n:String!){repository(owner:$o,name:$n){
  issues(first:100,orderBy:{field:UPDATED_AT,direction:DESC}){nodes{
    number title state url createdAt updatedAt closedAt body
    labels(first:20){nodes{name}} assignees(first:5){nodes{login}}
    parent{number title url body repository{nameWithOwner}} subIssues(first:1){totalCount}
    blockedBy(first:10){nodes{number state repository{nameWithOwner}}}
  }}
  pullRequests(first:100,orderBy:{field:UPDATED_AT,direction:DESC}){nodes{
    number state url headRefName baseRefName createdAt mergedAt isDraft commits(last:1){nodes{commit{statusCheckRollup{state}}}}
  }}
}}`

const ghCli: GitHub = {
  login: () => sh(['api', 'user', '--jq', '.login']),
  loginOrUndefined: () => tryQuick(['api', 'user', '--jq', '.login']),

  issue: (repo, number) => JSON.parse(sh(['api', `repos/${repo}/issues/${number}`])) as ApiIssue,
  issueOrNull: (repo, number) => JSON.parse(tryRun(['api', `repos/${repo}/issues/${number}`]) ?? 'null') as ApiIssue | null,
  issueState: (repo, number) => tryRun(['api', `repos/${repo}/issues/${number}`, '--jq', '.state']),
  issueText: (repo, number) => tryRun(['api', `repos/${repo}/issues/${number}`, '--jq', ISSUE_TEXT]),
  parentText: (repo, number) => tryRun(['api', `repos/${repo}/issues/${number}/parent`, '--jq', ISSUE_TEXT]),
  commentsText: (repo, number) => tryRun(['api', `repos/${repo}/issues/${number}/comments`, '--jq', '.[] | "\\(.user.login): \\(.body)\\n"']),
  hasKilnComment: (repo, number) => tryRun(['api', `repos/${repo}/issues/${number}/comments`, '--jq', '[.[].body | select(startswith("The Kiln "))] | length']) !== '0',
  blockedBy: (repo, number) => JSON.parse(tryRun(['api', `repos/${repo}/issues/${number}/dependencies/blocked_by`]) ?? 'null') as { number: number; state: string; repository_url?: string }[] | null,
  subIssues(repo, number) {
    const raw = tryRun(['api', '--paginate', '--slurp', `repos/${repo}/issues/${number}/sub_issues?per_page=100`])
    return raw === undefined ? undefined : (JSON.parse(raw) as { number: number; state: string }[][]).flat()
  },

  openIssues: (repo) => (JSON.parse(sh(['api', '--paginate', '--slurp', `repos/${repo}/issues?state=open&per_page=100`])) as ApiIssue[][]).flat(),
  openIssuesOrNone: (repo) => (JSON.parse(tryRun(['api', '--paginate', '--slurp', `repos/${repo}/issues?state=open&per_page=100`]) ?? '[]') as ApiIssue[][]).flat(),
  openIssuesLabelled: (repo, label) => (JSON.parse(sh(['api', '--paginate', '--slurp', `repos/${repo}/issues?state=open&labels=${label}&sort=created&direction=asc&per_page=100`])) as ApiIssue[][]).flat(),
  openIssuesAssigned: (repo, label, assignee) => JSON.parse(tryRun(['api', `repos/${repo}/issues?state=open&labels=${label}&assignee=${assignee}&per_page=100`]) ?? '[]') as ApiIssue[],
  hasOpenIssueLabelled: (repo, labels) => (tryRun(['api', `repos/${repo}/issues?state=open&labels=${labels.join(',')}&per_page=1`, '--jq', 'length']) ?? '0') !== '0',

  hasPullRequest(repo, branch, state) {
    const count = state === 'open' ? tryRun(['api', PULLS_FROM(repo, branch, 'open', 1), '--jq', 'length']) : tryRun(['api', PULLS_FROM(repo, branch, 'closed', 100), '--jq', '[.[] | select(.merged_at)] | length'])
    return count === undefined ? undefined : count !== '0'
  },
  openPullRequests: (repo, branch) => JSON.parse(tryRun(['api', PULLS_FROM(repo, branch, 'open', 100), '--jq', '[.[] | {url: .html_url, isDraft: .draft}]']) ?? '[]') as { url: string; isDraft: boolean }[],
  discussedPullRequests: (repo, branch) => JSON.parse(sh(['pr', 'list', '--repo', repo, '--head', branch, '--state', 'open', '--json', 'number,url,body,comments,reviews'])) as DiscussedPr[],
  pullRequestDiff: (repo, branch) => tryRun(['pr', 'diff', branch, '--repo', repo]),
  lineComments: (repo, pr) => JSON.parse(tryRun(['api', `repos/${repo}/pulls/${pr}/comments?per_page=100`, '--jq', '[.[] | {author: .user.login, body: .body, path: .path, line: (.line // .original_line)}]']) ?? '[]') as { author: string; body: string; path?: string; line?: number }[],
  mergedPullRequests: (repo) => JSON.parse(sh(['pr', 'list', '--repo', repo, '--state', 'merged', '--limit', '200', '--json', 'number,url,headRefName,baseRefName,mergedAt'])) as MergedPr[],

  swapLabel(repo, number, remove, add) {
    sh(['issue', 'edit', String(number), '--repo', repo, '--remove-label', remove, '--add-label', add])
  },
  dropLabel(repo, number, label) {
    sh(['issue', 'edit', String(number), '--repo', repo, '--remove-label', label])
  },
  comment(repo, number, body) {
    sh(['issue', 'comment', String(number), '--repo', repo, '--body', body])
  },
  closeIssue(repo, number, comment) {
    sh(['issue', 'close', String(number), '--repo', repo, '--comment', comment])
  },
  createPullRequest(repo, pr) {
    const rest = ['api', '-X', 'POST', `repos/${repo}/pulls`, '-f', `title=${pr.title}`, '-f', `head=${pr.head}`, '-f', `base=${pr.base}`, '-F', `body=@${pr.bodyFile}`, '--jq', '.html_url']
    const create = ['pr', 'create', '--repo', repo, '--base', pr.base, '--head', pr.head, '--title', pr.title, '--body-file', pr.bodyFile]
    // Draft pull requests are not available on every GitHub plan. And if the REST interface refuses for a reason
    // of its own, `gh pr create` is still tried, as before.
    return (pr.draft ? tryRun([...rest, '-F', 'draft=true']) : undefined) || tryRun(rest) || sh(create)
  },
  editPullRequestBody(repo, pr, bodyFile) {
    sh(['pr', 'edit', pr, '--repo', repo, '--body-file', bodyFile])
  },
  markReady(repo, pr) {
    tryRun(['pr', 'ready', pr, '--repo', repo])
  },

  labels: (repo) => (tryQuick(LABEL_NAMES(repo)) ?? '').split('\n'),
  createLabel: (repo, label) => tryQuick(['label', 'create', label, '--repo', repo]) !== undefined,
  createIssue(repo, issue) {
    const url = withBody(issue.body, (file) => {
      const rest = ['api', '-X', 'POST', `repos/${repo}/issues`, '-f', `title=${issue.title}`, '-F', `body=@${file}`, '-f', `assignees[]=${issue.assignee}`, ...issue.labels.flatMap((l) => ['-f', `labels[]=${l}`]), '--jq', '.html_url']
      // If the REST interface refuses for a reason of its own, `gh issue create` is still tried, as before.
      return tryRun(rest) || sh(['issue', 'create', '--repo', repo, '--title', issue.title, '--body-file', file, '--assignee', issue.assignee, ...issue.labels.flatMap((l) => ['--label', l])])
    })
      .split('\n').findLast((line) => /\/issues\/\d+/.test(line)) ?? ''
    const number = Number(/\/issues\/(\d+)/.exec(url)?.[1])
    if (!number) throw new Error(`GitHub created an issue in ${repo} but did not say which: ${url}`)
    return { number, url: url.trim() }
  },
  updateIssue(repo, number, issue) {
    withBody(issue.body, (file) => sh(['issue', 'edit', String(number), '--repo', repo, '--title', issue.title, '--body-file', file]))
  },
  linkSubIssue(parentRepo, parent, repo, number) {
    // GitHub links by an issue's own id, not its number.
    const id = tryRun(['api', `repos/${repo}/issues/${number}`, '--jq', '.id'])
    return Boolean(id) && tryRun(['api', '-X', 'POST', `repos/${parentRepo}/issues/${parent}/sub_issues`, '-F', `sub_issue_id=${id}`]) !== undefined
  },
  addBlocker(repo, number, blockerRepo, blocker) {
    const id = tryRun(['api', `repos/${blockerRepo}/issues/${blocker}`, '--jq', '.id'])
    return Boolean(id) && tryRun(['api', '-X', 'POST', `repos/${repo}/issues/${number}/dependencies/blocked_by`, '-F', `issue_id=${id}`]) !== undefined
  },

  loginLater: () => ask(['api', 'user', '--jq', '.login']),
  async boardSnapshot(repo) {
    const [owner, name] = repo.split('/') as [string, string]
    const call = (query: string) => ask(['api', 'graphql', '-f', `query=${query}`, '-f', `o=${owner}`, '-f', `n=${name}`])
    let raw: string
    try {
      raw = await call(BOARD_QUERY)
    } catch {
      // Issue dependencies are not on every GitHub plan; ask again without them.
      raw = await call(BOARD_QUERY.replace(/blockedBy\(first:10\)\{nodes\{[^}]*\{[^}]*\}\}\}/, ''))
    }
    const data = (JSON.parse(raw) as { data: { repository: { issues: { nodes: GqlIssue[] }; pullRequests: { nodes: GqlPr[] } } } }).data.repository
    return { issues: data.issues.nodes, prs: data.pullRequests.nodes }
  },
  pullRequestFrom: async (repo, branch) =>
    (JSON.parse(await ask(['api', PULLS_FROM(repo, branch, 'all', 1), '--jq', '[.[] | {number, url: .html_url, state: (if .merged_at then "MERGED" else (.state | ascii_upcase) end), body: (.body // "")}]'])) as { number: number; url: string; state: string; body: string }[])[0] ?? null,
  openPullRequestUrl: async (repo, branch) => (await tryAsk(['api', PULLS_FROM(repo, branch, 'open', 1), '--jq', '.[0].html_url // empty'])) || undefined,
  createPullRequestLater: (repo, pr) => tryAsk(['pr', 'create', '--repo', repo, '--base', pr.base, '--head', pr.head, '--title', pr.title, '--body', pr.body]),
  defaultBranch: (repo) => tryAsk(['repo', 'view', repo, '--json', 'defaultBranchRef', '--jq', '.defaultBranchRef.name']),
  labelsLater: async (repo) => ((await tryAsk(LABEL_NAMES(repo))) ?? '').split('\n'),
  createLabelLater: async (repo, label) => (await tryAsk(['label', 'create', label, '--repo', repo])) !== undefined
}

/** The GitHub in use. Read it where it is called, never keep a copy: it can be swapped. */
export let github: GitHub = ghCli

/** Put another GitHub in place of the real one, for a test. */
export function useGitHub(impl: GitHub): void {
  github = impl
}
