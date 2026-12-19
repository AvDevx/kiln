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

import { execFile, execFileSync } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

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
  /** The last two hundred merged pull requests, each with the branch it went into. Throws. */
  mergedPullRequests(repo: string): MergedPr[]

  /** Take one label off an issue and put another on. Throws. */
  swapLabel(repo: string, number: number, remove: string, add: string): void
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

/** For the runner: throws when gh fails. */
function sh(args: string[]): string {
  return execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 32 * 1024 * 1024 }).trim()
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

/** For the setup check: gives up after two minutes. */
function tryQuick(args: string[]): string | undefined {
  try {
    return execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000 }).trim()
  } catch {
    return undefined
  }
}

/** For the board: rejects when gh fails. */
async function ask(args: string[]): Promise<string> {
  const { stdout } = await run('gh', args, { maxBuffer: 32 * 1024 * 1024 })
  return stdout.trim()
}

/** For onboarding: gives up after two minutes. */
async function tryAsk(args: string[]): Promise<string | undefined> {
  try {
    return (await run('gh', args, { timeout: 120_000, maxBuffer: 16 * 1024 * 1024 })).stdout.trim()
  } catch {
    return undefined
  }
}

const ISSUE_TEXT = '"#\\(.number): \\(.title)\\n\\n\\(.body // "")"'
const LABEL_NAMES = (repo: string) => ['label', 'list', '--repo', repo, '--limit', '200', '--json', 'name', '--jq', '.[].name']
const PR_COUNT = (repo: string, branch: string, state: string) => ['pr', 'list', '--repo', repo, '--head', branch, '--state', state, '--json', 'number', '--jq', 'length']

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
    const count = tryRun(PR_COUNT(repo, branch, state))
    return count === undefined ? undefined : count !== '0'
  },
  openPullRequests: (repo, branch) => JSON.parse(tryRun(['pr', 'list', '--repo', repo, '--head', branch, '--state', 'open', '--json', 'url,isDraft']) ?? '[]') as { url: string; isDraft: boolean }[],
  discussedPullRequests: (repo, branch) => JSON.parse(sh(['pr', 'list', '--repo', repo, '--head', branch, '--state', 'open', '--json', 'number,url,body,comments,reviews'])) as DiscussedPr[],
  mergedPullRequests: (repo) => JSON.parse(sh(['pr', 'list', '--repo', repo, '--state', 'merged', '--limit', '200', '--json', 'number,url,headRefName,baseRefName,mergedAt'])) as MergedPr[],

  swapLabel(repo, number, remove, add) {
    sh(['issue', 'edit', String(number), '--repo', repo, '--remove-label', remove, '--add-label', add])
  },
  comment(repo, number, body) {
    sh(['issue', 'comment', String(number), '--repo', repo, '--body', body])
  },
  closeIssue(repo, number, comment) {
    sh(['issue', 'close', String(number), '--repo', repo, '--comment', comment])
  },
  createPullRequest(repo, pr) {
    const create = ['pr', 'create', '--repo', repo, '--base', pr.base, '--head', pr.head, '--title', pr.title, '--body-file', pr.bodyFile]
    // Draft pull requests are not available on every GitHub plan.
    return (pr.draft ? tryRun([...create, '--draft']) : undefined) ?? sh(create)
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
    const url = withBody(issue.body, (file) => sh(['issue', 'create', '--repo', repo, '--title', issue.title, '--body-file', file, '--assignee', issue.assignee, ...issue.labels.flatMap((l) => ['--label', l])]))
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
  pullRequestFrom: async (repo, branch) => (JSON.parse(await ask(['pr', 'list', '--repo', repo, '--head', branch, '--state', 'all', '--limit', '1', '--json', 'number,url,state,body'])) as ({ number: number; url: string; state: string; body: string } | null)[])[0] ?? null,
  openPullRequestUrl: (repo, branch) => tryAsk(['pr', 'list', '--repo', repo, '--head', branch, '--state', 'open', '--json', 'url', '--jq', '.[0].url']),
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
