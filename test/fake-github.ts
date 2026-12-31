// A stand-in GitHub for the tests: issues, labels, comments and pull requests
// kept in one JSON file. It is read when the stand-in is made and written
// back after every change, so a test can set it up before a run and read it
// after, even when the runner ends with process.exit.
//
// Only what the tests use behaves like GitHub. Everything else throws.

import { readFileSync, writeFileSync } from 'node:fs'
import type { ApiIssue, GitHub } from '../github.ts'

export interface FakeIssue {
  number: number
  title: string
  body: string
  state: 'open' | 'closed'
  labels: string[]
  assignees: string[]
  comments: { author: string; body: string }[]
  /** Numbers of the issues in the same repo that block this one. */
  blockedBy?: number[]
  /** The spec it was put under, as "owner/name#number". */
  parent?: string
}

export interface FakePull {
  number: number
  url: string
  title: string
  body: string
  head: string
  base: string
  draft: boolean
  state: 'open' | 'merged' | 'closed'
  mergedAt?: string
  /** What people wrote on it: `at` is the file and line of a comment on a line of code. */
  comments?: { author: string; body: string; at?: string }[]
  /** The changes it holds, as a diff. */
  diff?: string
}

export interface FakeGitHubState {
  /** Who is signed in. */
  login: string
  /** By GitHub name, "owner/name". */
  /** `labels`: the labels the repo has. Left out: it has the ones Kiln uses. */
  repos: Record<string, { issues: FakeIssue[]; pulls: FakePull[]; labels?: string[] }>
  /** Every change that was asked for, in order, in a few words. */
  writes: string[]
  /** How many more times opening a pull request is refused for the request limit. */
  refusePullRequests?: number
}

const missing = (name: string) => (): never => {
  throw new Error(`github.${name} is not implemented in the stand-in GitHub (test/fake-github.ts)`)
}

export function fakeGitHub(file: string): GitHub {
  const state = JSON.parse(readFileSync(file, 'utf8')) as FakeGitHubState
  /** Note a change and write everything back. */
  const changed = (what: string) => {
    state.writes.push(what)
    writeFileSync(file, JSON.stringify(state, null, 2))
  }

  /** Another process may have written since this one read: the board publishes while a run is going. */
  const fresh = () => void Object.assign(state, JSON.parse(readFileSync(file, 'utf8')) as FakeGitHubState)
  const repoOf = (repo: string) => state.repos[repo]
  const find = (repo: string, number: number | string) => repoOf(repo)?.issues.find((i) => i.number === Number(number))
  /** As GitHub does for a write to something that is not there. */
  const must = (repo: string, number: number): FakeIssue => {
    const issue = find(repo, number)
    if (!issue) throw new Error(`The stand-in GitHub has no issue ${repo}#${number}`)
    return issue
  }
  const openBlockers = (repo: string, i: FakeIssue) => (i.blockedBy ?? []).filter((n) => find(repo, n)?.state === 'open')
  const api = (repo: string, i: FakeIssue): ApiIssue => ({
    number: i.number,
    title: i.title,
    body: i.body,
    state: i.state,
    html_url: `https://github.test/${repo}/issues/${i.number}`,
    assignees: i.assignees.map((login) => ({ login })),
    labels: i.labels.map((name) => ({ name })),
    issue_dependencies_summary: { blocked_by: openBlockers(repo, i).length },
    sub_issues_summary: { total: (repoOf(repo)?.issues ?? []).filter((x) => x.parent === `${repo}#${i.number}`).length }
  })
  const open = (repo: string) => (repoOf(repo)?.issues ?? []).filter((i) => i.state === 'open')
  const text = (i: FakeIssue | undefined) => (i ? `#${i.number}: ${i.title}\n\n${i.body}` : undefined)
  const pullsFrom = (repo: string, branch: string, state: FakePull['state']) => (repoOf(repo)?.pulls ?? []).filter((p) => p.head === branch && p.state === state)

  return {
    login: () => state.login,
    loginOrUndefined: () => state.login,

    issue: (repo, number) => api(repo, must(repo, number)),
    issueOrNull(repo, number) {
      const issue = find(repo, number)
      return issue ? api(repo, issue) : null
    },
    issueState: (repo, number) => find(repo, number)?.state,
    issueText: (repo, number) => text(find(repo, number)),
    parentText: (repo, number) => text((repoOf(repo)?.issues ?? []).find((x) => find(repo, number)?.parent === `${repo}#${x.number}`)),
    commentsText: (repo, number) => find(repo, number)?.comments.map((c) => `${c.author}: ${c.body}\n`).join('\n'),
    hasKilnComment: (repo, number) => find(repo, number)?.comments.some((c) => c.body.startsWith('The Kiln ')) ?? true,
    blockedBy(repo, number) {
      const issue = find(repo, number)
      return issue ? (issue.blockedBy ?? []).flatMap((n) => find(repo, n) ?? []).map((b) => ({ number: b.number, state: b.state })) : null
    },
    // Nor any tickets under it.
    subIssues: (repo, number) => (repoOf(repo)?.issues ?? []).filter((x) => x.parent === `${repo}#${number}`).map((x) => ({ number: x.number, state: x.state })),

    openIssues: (repo) => open(repo).map((i) => api(repo, i)),
    openIssuesOrNone: (repo) => open(repo).map((i) => api(repo, i)),
    openIssuesLabelled: (repo, label) => open(repo).filter((i) => i.labels.includes(label)).sort((a, b) => a.number - b.number).map((i) => api(repo, i)),
    openIssuesAssigned: (repo, label, assignee) => open(repo).filter((i) => i.labels.includes(label) && i.assignees.includes(assignee)).map((i) => api(repo, i)),
    hasOpenIssueLabelled: (repo, labels) => open(repo).some((i) => labels.every((l) => i.labels.includes(l))),

    hasPullRequest: (repo, branch, wanted) => pullsFrom(repo, branch, wanted).length > 0,
    openPullRequests: (repo, branch) => pullsFrom(repo, branch, 'open').map((p) => ({ url: p.url, isDraft: p.draft })),
    discussedPullRequests: (repo, branch) => pullsFrom(repo, branch, 'open').map((p) => ({ number: p.number, url: p.url, body: p.body, comments: (p.comments ?? []).filter((c) => !c.at).map((c) => ({ author: { login: c.author }, body: c.body })), reviews: [] })),
    pullRequestDiff: (repo, branch) => pullsFrom(repo, branch, 'open')[0]?.diff,
    lineComments: (repo, pr) => ((repoOf(repo)?.pulls ?? []).find((p) => p.number === pr)?.comments ?? []).filter((c) => c.at).map((c) => ({ author: c.author, body: c.body, path: c.at!.split(':')[0], ...(c.at!.includes(':') ? { line: Number(c.at!.split(':')[1]) } : {}) })),
    mergedPullRequests: (repo) => (repoOf(repo)?.pulls ?? []).filter((p) => p.state === 'merged').map((p) => ({ number: p.number, url: p.url, headRefName: p.head, baseRefName: p.base, mergedAt: p.mergedAt ?? new Date().toISOString() })),

    createIssue(repo, issue) {
      fresh()
      const at = (state.repos[repo] ??= { issues: [], pulls: [] })
      const number = Math.max(0, ...at.issues.map((i) => i.number), ...at.pulls.map((p) => p.number)) + 1
      // As GitHub does: an issue cannot carry a label the repo does not have.
      const lacks = issue.labels.find((l) => at.labels && !at.labels.includes(l))
      if (lacks) throw new Error(`could not add label: '${lacks}' not found`)
      at.issues.push({ number, title: issue.title, body: issue.body, state: 'open', labels: [...issue.labels], assignees: [issue.assignee], comments: [] })
      changed(`create ${repo}#${number}: ${issue.title}`)
      return { number, url: `https://github.test/${repo}/issues/${number}` }
    },
    updateIssue(repo, number, issue) {
      fresh()
      Object.assign(must(repo, number), { title: issue.title, body: issue.body })
      changed(`edit ${repo}#${number}`)
    },
    linkSubIssue(parentRepo, parent, repo, number) {
      // As on GitHub, a sub-issue has to be in its parent's repository.
      if (parentRepo !== repo) return false
      fresh()
      must(repo, number).parent = `${parentRepo}#${parent}`
      changed(`${repo}#${number} under ${parentRepo}#${parent}`)
      return true
    },
    addBlocker(repo, number, blockerRepo, blocker) {
      if (blockerRepo !== repo) return false
      fresh()
      const issue = must(repo, number)
      issue.blockedBy = [...(issue.blockedBy ?? []), blocker]
      changed(`${repo}#${number} blocked by #${blocker}`)
      return true
    },
    swapLabel(repo, number, remove, add) {
      const issue = must(repo, number)
      issue.labels = [...issue.labels.filter((l) => l !== remove && l !== add), add]
      changed(`label ${repo}#${number}: ${remove} -> ${add}`)
    },
    dropLabel(repo, number, label) {
      const issue = must(repo, number)
      issue.labels = issue.labels.filter((l) => l !== label)
      changed(`label ${repo}#${number}: ${label} removed`)
    },
    comment(repo, number, body) {
      must(repo, number).comments.push({ author: state.login, body })
      changed(`comment on ${repo}#${number}`)
    },
    closeIssue(repo, number, comment) {
      const issue = must(repo, number)
      issue.comments.push({ author: state.login, body: comment })
      issue.state = 'closed'
      changed(`close ${repo}#${number}`)
    },
    createPullRequest(repo, pr) {
      const all = repoOf(repo)
      if (!all) throw new Error(`The stand-in GitHub has no repo ${repo}`)
      if (state.refusePullRequests) {
        state.refusePullRequests--
        changed(`refused a pull request for ${pr.head}: the request limit`)
        throw new Error('Command failed: gh pr create\nGraphQL: API rate limit already exceeded for user ID 1.')
      }
      if (pullsFrom(repo, pr.head, 'open').length) throw new Error(`a pull request for branch "${pr.head}" into branch "${pr.base}" already exists`)
      // Issues and pull requests share one run of numbers, as on GitHub.
      const number = Math.max(0, ...all.issues.map((i) => i.number), ...all.pulls.map((p) => p.number)) + 1
      const url = `https://github.test/${repo}/pull/${number}`
      all.pulls.push({ number, url, title: pr.title, body: readFileSync(pr.bodyFile, 'utf8'), head: pr.head, base: pr.base, draft: pr.draft, state: 'open' })
      changed(`${pr.draft ? 'draft ' : ''}pull request ${repo}#${number}: ${pr.head} -> ${pr.base}`)
      return url
    },
    editPullRequestBody(repo, pr, bodyFile) {
      const pull = (repoOf(repo)?.pulls ?? []).find((p) => p.number === Number(pr))
      if (!pull) throw new Error(`The stand-in GitHub has no pull request ${repo}#${pr}`)
      pull.body = readFileSync(bodyFile, 'utf8')
      changed(`edit pull request ${repo}#${pr}`)
    },
    markReady(repo, pr) {
      const pull = (repoOf(repo)?.pulls ?? []).find((p) => p.number === Number(pr))
      if (!pull) return
      pull.draft = false
      changed(`pull request ${repo}#${pr} is ready`)
    },

    // A repo set up for Kiln has its labels unless a test says which ones it has.
    labels: (repo) => (fresh(), repoOf(repo)?.labels ?? ['ready-for-agent', 'ready-for-human', 'priority']),
    createLabel(repo, label) {
      fresh()
      const at = (state.repos[repo] ??= { issues: [], pulls: [] })
      at.labels = [...(at.labels ?? []), label]
      changed(`label ${repo}: ${label}`)
      return true
    },

    loginLater: async () => state.login,
    // The board runs beside the runner, as a program of its own: it reads the file each time, to see what the runner wrote.
    async boardSnapshot(repo) {
      const now = (JSON.parse(readFileSync(file, 'utf8')) as FakeGitHubState).repos[repo] ?? { issues: [], pulls: [] }
      const at = '2026-01-01T00:00:00.000Z'
      const parentOf = (i: FakeIssue) => {
        const up = now.issues.find((x) => i.parent === `${repo}#${x.number}`)
        return up ? { number: up.number, title: up.title, url: `https://github.test/${repo}/issues/${up.number}`, body: up.body, repository: { nameWithOwner: repo } } : null
      }
      return {
        issues: now.issues.map((i) => ({
          number: i.number, title: i.title, state: i.state === 'open' ? ('OPEN' as const) : ('CLOSED' as const), url: `https://github.test/${repo}/issues/${i.number}`, createdAt: at, updatedAt: at, closedAt: i.state === 'open' ? null : at, body: i.body,
          labels: { nodes: i.labels.map((name) => ({ name })) }, assignees: { nodes: i.assignees.map((login) => ({ login })) }, parent: parentOf(i), subIssues: { totalCount: now.issues.filter((x) => x.parent === `${repo}#${i.number}`).length },
          blockedBy: { nodes: (i.blockedBy ?? []).map((n) => ({ number: n, state: now.issues.find((x) => x.number === n)?.state === 'open' ? 'OPEN' : 'CLOSED', repository: { nameWithOwner: repo } })) }
        })),
        prs: [...now.pulls].reverse().map((p) => ({ number: p.number, state: p.state === 'open' ? ('OPEN' as const) : p.state === 'merged' ? ('MERGED' as const) : ('CLOSED' as const), url: p.url, headRefName: p.head, createdAt: at, mergedAt: p.mergedAt ?? null, baseRefName: p.base, isDraft: p.draft, commits: { nodes: [] } }))
      }
    },
    pullRequestFrom: missing('pullRequestFrom'),
    openPullRequestUrl: missing('openPullRequestUrl'),
    createPullRequestLater: missing('createPullRequestLater'),
    defaultBranch: missing('defaultBranch'),
    labelsLater: missing('labelsLater'),
    createLabelLater: missing('createLabelLater')
  }
}
