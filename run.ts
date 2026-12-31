// The factory runner.
//
//   bun run kiln <repo> [--dry-run] [--max <n>] [--issue <number>] [--retry]
//   bun run kiln <repo> --sync
//   bun run kiln <repo> --check-sandbox
//
// For the chosen repo it finds open issues labelled ready-for-agent that are
// assigned to you and unblocked, and puts a team on each, two tickets at a
// time, each on its own branch inside a macOS sandbox:
//   - the manager decides whether the ticket needs the architect, UI designer and tester;
//   - the architect and the UI designer each write a note (no code);
//   - a developer builds it test-first and commits;
//   - the reviewer checks the code against the ticket and the standards;
//   - the tester verifies each acceptance criterion independently.
// A "changes" verdict from the reviewer or tester sends the ticket back to
// the developer, at most twice. The runner itself (outside the sandbox, with
// your own gh login) then pushes the branch and opens a pull request. It
// never merges.

import { execFileSync, spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { areaOf, changedFrom, checkCommands, settleChecks, criteriaOf, criteriaTable, lookFirst, mergeResults, missingFrom, numbered, outsideArea, resultsFrom, type CheckRun, type Criterion, type Proof } from './proof.ts'
import { dailyStop, pausedUntil, planLimit, ticketStop } from './cost.ts'
import { plainStep, plainStepsIn } from './steps.ts'
import { readHealth, saveHealth } from './health.ts'
import { stopOf, worthAnotherTry } from './stop.ts'
import { namedBase } from './base.ts'
import { DESIGN_MAX, designHold, featureDesignFor, takeVersion, versionsIn } from './studio.ts'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { claudeCode } from '@ai-hero/sandcastle'
import { seatbelt } from '@ai-hero/sandcastle/sandboxes/seatbelt'
import { allRepos, repos, trackerOn, config, MANAGER_TITLE, flow, flowProblems, HANDBACK_LABEL, HERE, MODEL, pack, packDir, promptPath, READY_LABEL, PRIORITY_LABEL, repoOrFail, type RepoConfig, type Stage } from './config.ts'
import { KILN_HOME } from './home.ts'
import { assignTicket, Desk, heedCritical, planTicket, type TicketPlan } from './manager.ts'
import { createHash } from 'node:crypto'
import { agents, onAsked } from './agents.ts'
import { cardOf, updateTracker, type TrackerGoal } from './tracker.ts'
import { beginRun, designReview, readEvents, readSteps, record, recordStep, saidEnough, saveDesignReview, saySoFar, type FactoryEvent } from './state.ts'
import { borrow, ensureUp, gatewayUp, holdAddress, liveFor, liveLogin, liveNote, restoreAll } from './live.ts'
import { github as gh, type ApiIssue, type MergedPr } from './github.ts'
import { choreBlocking, criticalityOf } from './proposal.ts'
import { featureNote, featureOf, featureReviewOf, gather, isWhole, markOf, readReview, reviewPrompt, saveFeatureReviewOf, type Whole } from './whole.ts'
import { conflictText, leftOpen, notYetSettled, numberedPoints, openIn, pointsFrom, raisedFrom, pointsTable, pointsToCheck, withAnswers, withChecks, type PointResult, type Raised } from './points.ts'

const AGENT_KEYS = ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY']

/** How many tickets are worked on at once: one per developer. */
const PARALLEL = config.team.developers
const MAX_SEND_BACKS = config.team.sendBacks
const LIMITS = config.limits ?? {}
/** A ticket that passed its limit: it stops where it is and goes to the person. Not a failure of the work. */
class OverLimit extends Error {}
/** Whose question to Claude is being asked: the manager's on a ticket being built, or one prepared ahead of a click. */
let askingAs: 'manager' | 'prepare' = 'manager'
onAsked((usage) => record({ repo: args.repoKey ?? Object.keys(repos)[0] ?? '', kind: 'used', what: askingAs, by: 'manager', usage, model: 'sonnet' }))

// ---------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------

interface Args {
  repoKey: string
  dryRun: boolean
  checkSandbox: boolean
  retry: boolean
  sync: boolean
  max: number
  issue?: number
  /** With --issue: send a ticket the team handed back to the team again, on the work it already has. */
  again: boolean
  /** Every repo, over and over, with a second try for what was handed back, until nothing is left to do. */
  everything: boolean
  /** With --issue: change nothing, run the ticket's work in a browser and save screenshots of it. */
  show: boolean
  /** With --again: the stage the ticket goes back to. The build stage is the default; a gate skips the developer the first time round. */
  from?: string
  maxGiven: boolean
}

function parseArgs(argv: string[]): Args {
  const args: Args = { repoKey: '', dryRun: false, checkSandbox: false, retry: false, sync: false, again: false, everything: false, show: false, maxGiven: false, max: config.team.ticketsPerRun }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!
    if (a === '--dry-run') args.dryRun = true
    else if (a === '--retry') args.retry = true
    else if (a === '--sync') args.sync = true
    else if (a === '--again') args.again = true
    else if (a === '--show') args.show = true
    else if (a === '--everything') args.everything = true
    else if (a === '--check-sandbox') args.checkSandbox = true
    else if (a === '--max') {
      args.max = positiveInt(argv[++i], '--max')
      args.maxGiven = true
    }
    else if (a === '--issue') args.issue = positiveInt(argv[++i], '--issue')
    else if (a === '--from') args.from = argv[++i]
    else if (a.startsWith('-')) fail(`Unknown option ${a}`)
    else if (!args.repoKey) args.repoKey = a
    else fail(`Unexpected argument ${a}`)
  }
  // No repo named means every repo, one after another. Two things only make sense for one repo.
  if (!args.repoKey && (args.checkSandbox || args.issue !== undefined)) {
    fail(`Name the repo for ${args.checkSandbox ? '--check-sandbox' : '--issue'}.\nUsage: bun run kiln [<repo>] [--dry-run] [--max <n>] [--retry] [--sync]\n       bun run kiln <repo> --issue <number>\n       bun run kiln <repo> --check-sandbox\nRepos: ${Object.keys(allRepos).join(', ')}`)
  }
  if (args.everything && (args.repoKey || args.issue !== undefined || args.dryRun)) fail('--everything runs every repo for real: give it no repo, no --issue and no --dry-run.')
  if (args.again && args.issue === undefined) fail('--again needs --issue <number>: the ticket to send back to the team.')
  const backTo = flow.slice(flow.findIndex((s) => s.kind === 'build'))
  if (args.from !== undefined && (!args.again || !backTo.some((s) => s.id === args.from))) fail(`--from goes with --again and names the stage the ticket goes back to: ${backTo.map((s) => s.id).join(', ')}.`)
  return args
}

function positiveInt(value: string | undefined, flag: string): number {
  const n = Number(value)
  if (!Number.isInteger(n) || n < 1) fail(`${flag} needs a whole number of 1 or more`)
  return n
}

function fail(message: string): never {
  console.error(message)
  process.exit(1)
}

// ---------------------------------------------------------------------------
// Shell helpers. These run on the host, as you, never inside the sandbox.
// ---------------------------------------------------------------------------

function sh(cmd: string, args: string[], cwd?: string): string {
  return execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 32 * 1024 * 1024 }).trim()
}

function tryRun(cmd: string, args: string[], cwd?: string): string | undefined {
  try {
    return sh(cmd, args, cwd)
  } catch {
    return undefined
  }
}

// ---------------------------------------------------------------------------
// Credentials for the agent. Only the Claude login goes into the sandbox;
// GitHub access stays outside it.
// ---------------------------------------------------------------------------

function loadAgentEnv(): Record<string, string> {
  const file = join(KILN_HOME, '.env')
  const env: Record<string, string> = {}
  if (existsSync(file)) {
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line)
      if (!match) continue
      const key = match[1]!
      const value = match[2]!.replace(/^(['"])(.*)\1$/, '$2')
      if (AGENT_KEYS.includes(key) && value) env[key] = value
    }
  }
  return env
}

// ---------------------------------------------------------------------------
// Picking tickets
// ---------------------------------------------------------------------------

interface Issue {
  number: number
  title: string
  body: string
  url: string
  /** Tracker card this ticket belongs to, if its body names one. */
  card?: string
  /** Labelled to go first. */
  priority?: boolean
}

interface Skipped {
  number: number
  title: string
  reason: string
}

const branchFor = (issue: number) => `agent/issue-${issue}`

const worktreeFor = (repo: RepoConfig, branch: string) => join(repo.path, '.sandcastle', 'worktrees', branch.replaceAll('/', '-'))

// A ticket keeps its working copy, with the packages installed in it, until it is merged or closed. A note beside
// it says what was installed, and whether the last thing done there ended properly ("resting"): a prepared ticket
// and one whose design waits for an answer rest, a run that was stopped does not.
interface Kept {
  install: string
  at: string
  resting: boolean
}
const keptFile = (repo: RepoConfig, branch: string) => join(repo.path, '.sandcastle', 'kept', `${branch.replaceAll('/', '-')}.json`)
function kept(repo: RepoConfig, branch: string): Kept | undefined {
  try {
    return existsSync(worktreeFor(repo, branch)) ? (JSON.parse(readFileSync(keptFile(repo, branch), 'utf8')) as Kept) : undefined
  } catch {
    return undefined
  }
}
function keep(repo: RepoConfig, branch: string, note: Kept): void {
  mkdirSync(dirname(keptFile(repo, branch)), { recursive: true })
  writeFileSync(keptFile(repo, branch), JSON.stringify(note))
}
/** Mark whether the work in a kept working copy ended properly. Nothing to mark when none is kept. */
function rest(repo: RepoConfig, branch: string, resting: boolean): void {
  const note = kept(repo, branch)
  if (note) keep(repo, branch, { ...note, resting })
}

// A ticket whose work passed and was pushed, but whose pull request GitHub did not open, keeps here everything
// the pull request needs. The next run for that ticket opens it from this, and builds nothing again.
interface Unshipped {
  base: string
  /** The commit the team passed. The note is good only while the branch, here and on GitHub, is still at it. */
  sha: string
  title: string
  body: string
  /** Why it is not ready to merge, when it is not. It is then opened as a draft and handed to a person. */
  unresolved?: string
  teamLine: string
  sendBacks: number
  at: string
}
const unshippedFile = (repoKey: string, issue: number) => join(KILN_HOME, 'state', 'unshipped', repoKey, `${issue}.json`)
/** What is waiting to be opened as a pull request for this ticket, if the branch is still as the team left it. */
function unshipped(repoKey: string, repo: RepoConfig, issue: number): Unshipped | undefined {
  let note: Unshipped
  try {
    note = JSON.parse(readFileSync(unshippedFile(repoKey, issue), 'utf8')) as Unshipped
  } catch {
    return undefined
  }
  const branch = branchFor(issue)
  const here = tryRun('git', ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], repo.path)
  const there = tryRun('git', ['ls-remote', '--exit-code', '--heads', 'origin', branch], repo.path)?.split(/\s/)[0]
  return here === note.sha && there === note.sha ? note : undefined
}

/** Open the pull request for work the team has passed, and tell the ticket and the tracker. The note is kept until it is open. */
function ship(repoKey: string, repo: RepoConfig, issue: Issue, note: Unshipped): string {
  const branch = branchFor(issue.number)
  mkdirSync(dirname(unshippedFile(repoKey, issue.number)), { recursive: true })
  writeFileSync(unshippedFile(repoKey, issue.number), JSON.stringify(note))
  const bodyFile = join(tmpdir(), `kiln-pr-${process.pid}-${issue.number}.md`)
  writeFileSync(bodyFile, note.body)
  // An earlier try may have opened it and failed just after: never open a second one.
  const url = gh.openPullRequests(repo.github, branch)[0]?.url ?? gh.createPullRequest(repo.github, { base: note.base, head: branch, title: note.title, bodyFile, draft: Boolean(note.unresolved) })
  record({ repo: repoKey, kind: 'pr', issue: issue.number, role: 'Manager', detail: url })
  rmSync(unshippedFile(repoKey, issue.number), { force: true })
  rmSync(bodyFile, { force: true })
  if (note.unresolved) {
    gh.swapLabel(repo.github, issue.number, READY_LABEL, HANDBACK_LABEL)
    track(issue.card, 'comment', [`The Kiln team opened a pull request for GitHub ticket #${issue.number} "${issue.title}" that is NOT ready to merge: ${url}`, note.unresolved.split('\n')[0]!, `The ticket was moved to ${HANDBACK_LABEL} and needs a person.`])
    return `${url} (not ready: needs a person)`
  }
  track(issue.card, 'comment', [`Pull request opened for GitHub ticket #${issue.number} "${issue.title}": ${url}`, `Team: ${note.teamLine}. Sent back ${note.sendBacks} time(s).`, 'It was built and checked by agents and has not been checked by a person.', `It is waiting for a person to review and merge it into ${repo.baseBranch}.`])
  return url
}

/** The manager's plan for a ticket, made ahead of the click. Good only while the ticket reads the same. */
const planFile = (repoKey: string, issue: number) => join(KILN_HOME, 'state', 'plans', repoKey, `${issue}.json`)
const ticketMark = (title: string, body: string) => createHash('sha1').update(`${title}\n${body}`).digest('hex')
const askForPlan = (repoKey: string, repo: RepoConfig, issue: Issue, parentSpec: string) =>
  planTicket(issue.title, issue.body, parentSpec, flow.filter((s) => s.optional), flow.filter((s) => !s.optional).map((s) => s.role.toLowerCase()), Boolean(repo.browser) && liveFor(repoKey) && Boolean(liveLogin()))
function plannedAhead(repoKey: string, issue: Issue): TicketPlan | undefined {
  try {
    const saved = JSON.parse(readFileSync(planFile(repoKey, issue.number), 'utf8')) as { mark: string; plan: TicketPlan }
    return saved.mark === ticketMark(issue.title, issue.body) ? saved.plan : undefined
  } catch {
    return undefined
  }
}

/**
 * Get the next ready tickets set up before anyone clicks: a workspace with the packages installed, and the manager's
 * plan. As many as one run builds. A ticket already prepared is left alone.
 */
async function prepareAhead(repoKey: string, repo: RepoConfig, me: string): Promise<void> {
  for (const issue of findWork(repo, me, undefined, false).ready.slice(0, config.team.ticketsPerRun)) {
    const branch = branchFor(issue.number)
    const on = ahead.get(issue.number)
    const setup = repo.browser ? [repo.install, BROWSER_INSTALL].filter(Boolean).join(' && ') : repo.install
    if (kept(repo, branch)?.install !== setup) {
      // Only a ticket nobody has started: a branch that is there already belongs to a run.
      if (tryRun('git', ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], repo.path) !== undefined) continue
      console.log(`  preparing #${issue.number} ${issue.title}: the workspace`)
      const sandbox = await openSandbox(repo, branch, setup, on?.stackOn ? `origin/${on.stackOn.branch}` : `origin/${baseOf(repo, issue.body)}`, true)
      await sandbox.close()
      rest(repo, branch, true)
    }
    if (!plannedAhead(repoKey, issue)) {
      console.log(`  preparing #${issue.number} ${issue.title}: the manager's plan`)
      askingAs = 'prepare'
      const plan = await askForPlan(repoKey, repo, issue, ticketContext(repo, issue).parentSpec)
      // A plan she could not be reached for is not kept: she is asked again when the ticket is built.
      if (!plan.unreached) {
        mkdirSync(dirname(planFile(repoKey, issue.number)), { recursive: true })
        writeFileSync(planFile(repoKey, issue.number), JSON.stringify({ mark: ticketMark(issue.title, issue.body), plan }))
      }
    }
  }
}

/** Clear the workspace of every ticket that is merged or closed: it is kept only while the ticket is open. */
function clearKept(repo: RepoConfig): void {
  const dir = join(repo.path, '.sandcastle', 'worktrees')
  for (const name of existsSync(dir) ? readdirSync(dir) : []) {
    const number = /^agent-issue-(\d+)$/.exec(name)?.[1]
    if (!number || gh.issueState(repo.github, number) === 'open') continue
    console.log(`  clearing the workspace kept for #${number}, which is no longer open`)
    tryRun('git', ['worktree', 'remove', '--force', join(dir, name)], repo.path)
    rmSync(keptFile(repo, branchFor(Number(number))), { force: true })
  }
  tryRun('git', ['worktree', 'prune'], repo.path)
}

/**
 * A branch left by a run that was stopped before the agent committed anything:
 * it exists only locally and has no commits beyond the base branch.
 */
function isLeftover(repo: RepoConfig, branch: string, from = `origin/${repo.baseBranch}`): boolean {
  if (tryRun('git', ['ls-remote', '--exit-code', '--heads', 'origin', branch], repo.path) !== undefined) return false
  return tryRun('git', ['rev-list', '--count', `${from}..refs/heads/${branch}`], repo.path) === '0'
}

// ---------------------------------------------------------------------------
// Blockers. A ticket does not wait for its blocker to be merged, only to be
// built: once the team has passed it and opened its pull request, the next
// ticket starts from that work. Merging stays the person's job, in their time.
// ---------------------------------------------------------------------------

interface Ahead {
  /** In this repo: the branch this ticket starts from, and the pull request it stacks on. */
  stackOn?: { branch: string; pr: string; issue: number }
  /** Built but unmerged work this ticket relies on, in this repo or another: what the agents are told. */
  notes: string[]
  /** Unmerged work in other repos here that it relies on: what a live backend has to be running. */
  relies?: { key: string; issue: number; branch: string }[]
}

/** Tickets whose branch holds commits an earlier run left and never got to a pull request: the run carries on from them. */
const resumes = new Set<number>()

/** What each picked ticket is built on top of, by issue number. */
const ahead = new Map<number, Ahead>()

/** The open pull request the team passed for a ticket, if there is one. A draft is one the team could not finish. */
function builtPr(github: string, issue: number): string | undefined {
  const found = gh.openPullRequests(github, branchFor(issue))
  return found.find((pr) => !pr.isDraft)?.url
}

/** Why a ticket must still wait on its blockers, or what it can be built on top of. */
function blockers(repo: RepoConfig, issue: ApiIssue, body: string, depth = 0): { reason: string } | Ahead {
  const open = new Map<string, { github: string; number: number }>()
  if ((issue.issue_dependencies_summary?.blocked_by ?? 0) > 0) {
    const listed = gh.blockedBy(repo.github, issue.number)
    if (!listed) return { reason: 'blocked by an open issue' }
    for (const b of listed) {
      const github = b.repository_url?.split('/repos/')[1] ?? repo.github
      if (b.state === 'open') open.set(`${github}#${b.number}`, { github, number: b.number })
    }
  }
  // The written form, used where GitHub issue dependencies are not available and for tickets in other repos: "Blocked by: owner/name#12, #7".
  const line = /^\s*Blocked by:\s*(.+)$/im.exec(body)
  for (const m of line?.[1]?.matchAll(/([\w.-]+\/[\w.-]+)?#(\d+)/g) ?? []) {
    const github = m[1] ?? repo.github
    const key = `${github}#${m[2]}`
    if (open.has(key)) continue
    if (gh.issueState(github, m[2]!) === 'open') open.set(key, { github, number: Number(m[2]) })
  }

  const out: Ahead = { notes: [] }
  const here: { branch: string; pr: string; issue: number }[] = []
  for (const [key, b] of open) {
    // Merged but its issue not closed yet: the work is on the base branch already, so nothing to wait for or build on.
    if (gh.hasPullRequest(b.github, branchFor(b.number), 'merged') ?? false) continue
    const pr = builtPr(b.github, b.number)
    if (!pr) return { reason: `blocked by ${b.github === repo.github ? `#${b.number}` : key}, which is not built yet` }
    if (b.github === repo.github) {
      here.push({ branch: branchFor(b.number), pr, issue: b.number })
      // Work this ticket is stacked on may itself rely on unmerged work in another repo: the backend has to run that too.
      const under = depth < 4 ? gh.issueOrNull(b.github, b.number) : null
      const deeper = under ? blockers(repo, under, under.body ?? '', depth + 1) : undefined
      if (deeper && !('reason' in deeper)) for (const r of deeper.relies ?? []) if (!(out.relies ??= []).some((x) => x.key === r.key && x.issue === r.issue)) out.relies.push(r)
    }
    else {
      const theirs = Object.entries(repos).find(([, other]) => other.github === b.github)?.[0]
      if (theirs) (out.relies ??= []).push({ key: theirs, issue: b.number, branch: branchFor(b.number) })
    }
    if (b.github !== repo.github) out.notes.push(`This ticket relies on ${key}, which is built but not merged: ${pr}. Build against the contract this ticket quotes, and stub its calls in the tests you write. Do not expect that service to be running, unless this stage's browser note says a live backend is.`)
  }
  if (here.length) {
    for (const h of here) tryRun('git', ['fetch', '--quiet', 'origin', h.branch], repo.path)
    // Several unmerged blockers in this repo are fine when they sit on top of each other: start from the top one.
    const top = here.find((h) => here.every((o) => tryRun('git', ['merge-base', '--is-ancestor', `origin/${o.branch}`, `origin/${h.branch}`], repo.path) !== undefined))
    if (!top) return { reason: `waits on ${here.map((h) => `#${h.issue}`).join(' and ')}: both are built but neither contains the other, so merge one of their pull requests first` }
    out.stackOn = top
    out.notes.push(`This branch starts from the unmerged work of #${top.issue} (${top.pr}), not from the base branch. That work is already here: build on it, do not redo or change it.`)
  }
  return out
}

function discardLeftover(repo: RepoConfig, branch: string): void {
  rmSync(keptFile(repo, branch), { force: true })
  tryRun('git', ['worktree', 'remove', '--force', worktreeFor(repo, branch)], repo.path)
  tryRun('git', ['worktree', 'prune'], repo.path)
  sh('git', ['branch', '-D', branch], repo.path)
}

function findWork(repo: RepoConfig, me: string, only: number | undefined, retry: boolean): { ready: Issue[]; skipped: Skipped[] } {
  const issues = gh.openIssuesLabelled(repo.github, READY_LABEL).filter((i) => !i.pull_request)

  // Oldest first, except that a ticket labelled as priority goes to the front of the queue.
  const first = (i: ApiIssue) => (i.labels ?? []).some((l) => l.name === PRIORITY_LABEL)
  issues.sort((a, b) => Number(first(b)) - Number(first(a)))

  const ready: Issue[] = []
  const skipped: Skipped[] = []
  for (const i of issues) {
    if (only !== undefined && i.number !== only) continue
    const body = i.body ?? ''
    const reason = skipReason(repo, me, i, body, retry)
    if (reason) {
      ahead.delete(i.number)
      skipped.push({ number: i.number, title: i.title, reason })
    } else ready.push({ number: i.number, title: i.title, body, url: i.html_url, card: cardOf(body), priority: first(i) })
  }
  return { ready, skipped }
}

/**
 * Every ticket belongs to a team member unless the manager finds it truly needs the person. Tickets that were
 * labelled for a person when they were cut (not ones the team tried and handed back) are put to the manager once:
 * those the team can do go into the queue, the rest stay with the person and say why.
 */
/**
 * Do something slow with a record of when it began and when it ended, so the board can name it while it lasts.
 * With an issue it is that ticket's wait; without, the run's own. A dry run records nothing.
 */
async function slow<T>(repo: string, what: string, detail: string, issue: number | undefined, work: () => T | Promise<T>): Promise<T> {
  if (args.dryRun || args.sync) return work()
  const about = issue === undefined ? {} : { issue }
  const started = Date.now()
  record({ repo, kind: 'wait', what, detail, by: 'runner', ...about })
  try {
    return await work()
  } finally {
    record({ repo, kind: 'waited', what, ms: Date.now() - started, by: 'runner', ...about })
  }
}

/** The tokens a session used, from the last line Claude prints. Undefined when the line is not that. */
function usageOf(line: string): FactoryEvent['usage'] {
  if (!line.includes('"type":"result"')) return undefined
  try {
    const u = (JSON.parse(line) as { usage?: Record<string, number> }).usage
    return u ? { in: u.input_tokens ?? 0, out: u.output_tokens ?? 0, cacheRead: u.cache_read_input_tokens ?? 0, cacheWrite: u.cache_creation_input_tokens ?? 0 } : undefined
  } catch {
    return undefined
  }
}

async function assignWork(repoKey: string, repo: RepoConfig, me: string, dryRun: boolean): Promise<void> {
  const issues = gh.openIssuesAssigned(repo.github, HANDBACK_LABEL, me).filter((i) => !i.pull_request)
  if (issues.length === 0) return
  const events = readEvents().filter((e) => e.repo === repoKey)
  const browser = Boolean(repo.browser)
  const live = liveFor(repoKey) && Boolean(liveLogin())
  const roles = flow.map((s) => `${s.role.toLowerCase()}${s.kind === 'note' ? ' (writes a note for the others, no code)' : s.kind === 'build' ? ' (writes the code)' : ' (checks the work and passes it or sends it back)'}`)
  const can = [
    'Read and change the code of this one repository, on any of its branches, and run its checks and tests.',
    'Open one pull request with the work and a written report of what was done and checked.',
    browser ? `Start the app and use it in a real browser, at wide and narrow sizes, and keep pictures of what was on screen.${live ? ' The app runs against a real backend with real demo data, signed in.' : ' The backend is stubbed: no real server or data.'}` : 'This repository has no browser set up, so nobody on the team can look at a screen.',
    'Not possible for the team: editing other pull requests or tickets, merging, deploying, changing another repository, using accounts or secrets, handling a physical device.'
  ]
  for (const i of issues) {
    const mine = events.filter((e) => e.issue === i.number)
    // The team has been here before: this one came back to the person for a reason, and Try again is how it returns.
    if (mine.some((e) => e.kind === 'handback' || e.kind === 'pr' || e.kind === 'design' || e.kind === 'report')) continue
    const decided = mine.findLast((e) => e.kind === 'assigned')
    if (decided && (!i.updated_at || decided.ts >= i.updated_at)) continue
    if (gh.hasKilnComment(repo.github, i.number)) continue
    if (gh.hasPullRequest(repo.github, branchFor(i.number), 'open') ?? true) continue
    if ((i.sub_issues_summary?.total ?? 0) > 0) continue
    const answer = await assignTicket(i.title, i.body ?? '', roles, can)
    console.log(`  manager: #${i.number} ${i.title} -> ${answer.team ? 'the team' : 'stays with you'}. ${answer.why}`)
    if (dryRun) continue
    if (answer.unreached) record({ repo: repoKey, kind: 'fallback', issue: i.number, by: 'runner', detail: 'The manager could not be reached to decide who does this ticket.', did: 'The ticket was left with you.', act: false })
    if (answer.team) gh.swapLabel(repo.github, i.number, HANDBACK_LABEL, READY_LABEL)
    // Recorded after the label change, so the change itself does not make the ticket look edited since.
    record({ repo: repoKey, kind: 'assigned', issue: i.number, role: 'Manager', verdict: answer.team ? 'team' : 'person', detail: answer.why })
  }
}

/** Base branches named by tickets that have been fetched in this run. */
const fetchedBases = new Set<string>()

/** The branch a ticket is built on and its pull request goes to: the one the ticket names, else the repo's base branch. */
function baseOf(repo: RepoConfig, body: string): string {
  const named = namedBase(body)
  if (!named || named === repo.baseBranch) return repo.baseBranch
  const key = `${repo.path} ${named}`
  if (!fetchedBases.has(key) && tryRun('git', ['fetch', '--quiet', 'origin', named], repo.path) !== undefined) fetchedBases.add(key)
  return named
}

function skipReason(repo: RepoConfig, me: string, issue: ApiIssue, body: string, retry: boolean): string | undefined {
  // A ticket can name the branch it is built on. A branch that is not on GitHub cannot be built on.
  const named = namedBase(body)
  if (named && named !== repo.baseBranch && tryRun('git', ['ls-remote', '--exit-code', '--heads', 'origin', named], repo.path) === undefined) return `it names the base branch ${named}, which is not on GitHub`
  // The factory only builds tickets assigned to the person running it.
  const assignees = (issue.assignees ?? []).map((a) => a.login)
  if (!assignees.includes(me)) return assignees.length ? `assigned to ${assignees.join(', ')}, not to you` : `not assigned to you (${me})`
  // A drawn design is yours to approve before anything is built from it.
  const key = Object.keys(repos).find((k) => repos[k]!.github === repo.github)
  if (key && designReview(key, issue.number)?.state === 'waiting') return 'its design is waiting for you to approve it on the board'
  // A ticket that builds a screen of a feature waits for the feature's one design.
  const hold = key ? designHold(key, issue.number) : undefined
  if (hold) return hold
  // Something only you can do comes first: the ticket said so when it was cut.
  const chore = key ? choreBlocking(key, issue.number) : undefined
  if (chore) return `waits for you: ${chore.text}`
  // A spec is built through its tickets, never as one piece of work.
  const tickets = issue.sub_issues_summary?.total ?? 0
  if (tickets > 0) return `a spec with ${tickets} ticket${tickets === 1 ? '' : 's'} under it; the team builds the tickets, not the spec`
  const waits = blockers(repo, issue, body)
  if ('reason' in waits) return waits.reason
  if (waits.notes.length) ahead.set(issue.number, waits)
  const from = waits.stackOn ? `origin/${waits.stackOn.branch}` : undefined

  const branch = branchFor(issue.number)
  if (tryRun('git', ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], repo.path) !== undefined) {
    // Passed and pushed, and only the pull request is missing: the run opens it.
    if (key && unshipped(key, repo, issue.number)) return undefined
    if (!isLeftover(repo, branch, from)) {
      // Work with a pull request is waiting for a person. Work with none was left by a run that died partway: carry on from it.
      const open = gh.hasPullRequest(repo.github, branch, 'open')
      const merged = gh.hasPullRequest(repo.github, branch, 'merged')
      if (open !== false || merged !== false) return `local branch ${branch} already exists and has work on it`
      resumes.add(issue.number)
      return undefined
    }
    // Prepared ahead, or waiting on a design answer: the empty branch is there on purpose.
    if (kept(repo, branch)?.resting) return undefined
    if (!retry) return `a stopped run left an empty branch ${branch}; add --retry to discard it and start again`
    return undefined
  }
  if (tryRun('git', ['ls-remote', '--exit-code', '--heads', 'origin', branch], repo.path) !== undefined) {
    return `branch ${branch} already exists on GitHub`
  }
  return undefined
}

function ticketContext(repo: RepoConfig, issue: Issue): { parentSpec: string; comments: string } {
  // A ticket whose spec lives in another repo names it on a line of its own: "Spec: owner/name#12".
  const far = /^\s*Spec:\s*([\w.-]+\/[\w.-]+)#(\d+)\s*$/im.exec(issue.body)
  const parent = gh.parentText(repo.github, issue.number) || (far ? gh.issueText(far[1]!, far[2]!) : undefined)
  const comments = gh.commentsText(repo.github, issue.number)
  return {
    parentSpec: parent || '(This ticket has no parent spec issue.)',
    comments: comments || '(No comments.)'
  }
}

// ---------------------------------------------------------------------------
// Tracker updates, when one is connected. Started in the background so they never hold up a build;
// the runner waits for them all before it exits.
// ---------------------------------------------------------------------------

const trackerUpdates: Promise<void>[] = []

function track(card: string | undefined, goal: TrackerGoal, facts: string[]): void {
  // The tracker is optional: with none connected, cards are simply not updated.
  if (!card || !trackerOn()) return
  trackerUpdates.push(updateTracker(card, goal, facts.map((f) => `- ${f}`).join('\n')).then((line) => {
    console.log(`  ${line}`)
    // A card that could not be updated never stops a build, and is never passed over in silence either.
    if (/ not updated/.test(line) && !args.dryRun) record({ repo: args.repoKey, kind: 'fallback', by: 'runner', card, detail: line, did: 'The work went on. The card was left as it was.', act: false })
  }))
}

// ---------------------------------------------------------------------------
// Catching up on what happened since the last run: pull requests you merged.
// GitHub only closes an issue automatically on a merge into the default
// branch, so the runner closes tickets merged into the base branch itself.
// ---------------------------------------------------------------------------

/** How far back a merge nobody recorded is still worth telling the tracker about. */
const MERGE_NEWS_DAYS = 14

function syncMerged(repoKey: string, repo: RepoConfig, dryRun: boolean): void {
  const prs: MergedPr[] = gh.mergedPullRequests(repo.github)
  const recorded = new Set(readEvents().filter((e) => e.repo === repoKey && e.kind === 'merged').map((e) => e.issue))
  const closedCards = new Map<string, string[]>()
  const closedNow = new Set<number>()
  const note = (card: string | undefined, fact: string) => card && closedCards.set(card, [...(closedCards.get(card) ?? []), fact])
  for (const pr of prs) {
    const match = /^agent\/issue-(\d+)$/.exec(pr.headRefName)
    if (!match) continue
    const number = Number(match[1])
    const issue = gh.issueOrNull(repo.github, number)
    if (!issue) continue
    // Merged means merged into the branch the ticket was built on: the repo's base branch, or the one the ticket names.
    // A pull request stacked on another ticket's branch is not there yet.
    const into = namedBase(issue.body ?? '') ?? repo.baseBranch
    if (pr.baseRefName !== into) continue
    if (issue.state !== 'open') {
      // GitHub closes a ticket itself when the base branch is the repository's default one. Nothing is left
      // to close, but the tracker has not heard of the merge: tell it, once.
      if (recorded.has(number) || Date.now() - Date.parse(pr.mergedAt) > MERGE_NEWS_DAYS * 86_400_000) continue
      console.log(`  ${dryRun ? 'would note' : 'noting'} #${number} ${issue.title} (merged in ${pr.url}, already closed)`)
      if (dryRun) continue
      record({ repo: repoKey, kind: 'merged', issue: number, detail: pr.url })
      note(cardOf(issue.body), `Ticket #${number} "${issue.title}" was merged into ${into}: ${pr.url}`)
      continue
    }
    console.log(`  ${dryRun ? 'would close' : 'closing'} #${number} ${issue.title} (merged in ${pr.url})`)
    if (dryRun) continue
    gh.closeIssue(repo.github, number, `Merged into \`${into}\` in ${pr.url}. Closed by the Kiln runner.`)
    record({ repo: repoKey, kind: 'merged', issue: number, detail: pr.url })
    closedNow.add(number)
    note(cardOf(issue.body), `Ticket #${number} "${issue.title}" was merged into ${into}: ${pr.url}`)
  }

  // Listed directly, not searched: GitHub's search lags behind a close by
  // minutes. Even this list can lag, so tickets closed above are left out.
  const open = gh.openIssues(repo.github).filter((i) => !i.pull_request && !closedNow.has(i.number))

  // A spec is finished when every one of its tickets is closed.
  for (const spec of open) {
    if ((spec.sub_issues_summary?.total ?? 0) === 0) continue
    const tickets = gh.subIssues(repo.github, spec.number) ?? [{ state: 'open', number: 0 }]
    if (!tickets.every((t) => t.state === 'closed' || closedNow.has(t.number))) continue
    console.log(`  ${dryRun ? 'would close' : 'closing'} spec #${spec.number} ${spec.title} (every ticket is closed)`)
    if (dryRun) continue
    gh.closeIssue(repo.github, spec.number, 'Every ticket of this spec is closed. Closed by the Kiln runner.')
    closedNow.add(spec.number)
    note(cardOf(spec.body), `Spec #${spec.number} "${spec.title}" is complete: every one of its tickets is closed.`)
  }
  for (const [card, facts] of closedCards) {
    const stillOpen = open.filter((i) => !closedNow.has(i.number) && cardOf(i.body) === card).map((i) => `#${i.number} ${i.title}`)
    // A feature can have tickets in several repos. The card is finished only when none of them has one open.
    for (const [key, other] of Object.entries(repos)) {
      if (key === repoKey) continue
      const theirs = gh.openIssuesOrNone(other.github)
      stillOpen.push(...theirs.filter((i) => !i.pull_request && cardOf(i.body) === card).map((i) => `${other.github}#${i.number} ${i.title}`))
    }
    if (stillOpen.length === 0) {
      track(card, 'in-review', [...facts, 'Every GitHub ticket for this card is now merged and closed.', 'A person merged each pull request after reviewing it.'])
    } else {
      track(card, 'part-merged', [...facts, `Still open for this card: ${stillOpen.join('; ')}`])
    }
  }
}

// ---------------------------------------------------------------------------
// Working one ticket
// ---------------------------------------------------------------------------

/** What the install prints is kept in the working copy while it runs, so the board can show it as it goes. Never committed. */
const INSTALL_FILES = ['.kiln-install.log', '.kiln-install.code']
/** Where the runner's own run of the checks writes what they printed. Never committed. */
const CHECKS_LOG = '.kiln-checks.log'
/** Run the install so that its output is also written to a file, and it still fails when the install fails. */
const showing = (install: string) => (install.trim() ? `{ { ${install} ; } ; echo $? > ${INSTALL_FILES[1]} ; } 2>&1 | tee ${INSTALL_FILES[0]} ; [ "$(cat ${INSTALL_FILES[1]})" = 0 ]` : install)

function ensureIgnored(repo: RepoConfig): void {
  // Sandcastle keeps its logs and working copies in <repo>/.sandcastle/.
  // Ignore it locally so the repo's git status stays clean.
  const exclude = sh('git', ['rev-parse', '--git-path', 'info/exclude'], repo.path)
  const file = exclude.startsWith('/') ? exclude : join(repo.path, exclude)
  const current = existsSync(file) ? readFileSync(file, 'utf8') : ''
  // Also what the repo's install writes into the working copy and must not be committed.
  const missing = ['.sandcastle/', ...INSTALL_FILES, CHECKS_LOG, ...(repo.exclude ?? [])].filter((entry) => !current.split('\n').some((l) => l.trim().replace(/\/$/, '') === entry.replace(/\/$/, '')))
  if (missing.length) {
    mkdirSync(dirname(file), { recursive: true })
    appendFileSync(file, `${current.endsWith('\n') || current === '' ? '' : '\n'}${missing.join('\n')}\n`)
  }
}

/** Where Playwright keeps its browsers, shared by every sandbox and kept between runs. */
const BROWSERS = join(KILN_HOME, 'state', 'browsers')
/** Kiln's own Playwright, for a repo that has none: an agent can drive a browser by hand without adding a dependency. */
const PLAYWRIGHT = join(KILN_HOME, 'state', 'playwright')
/** A folder agents may write to outside the repo: the sandbox lets them write nowhere else. */
const SCRATCH = join(KILN_HOME, 'state', 'scratch')
/** Screenshots of a ticket's work, by repo and ticket: what the board shows on its card. */
const SHOTS = join(KILN_HOME, 'state', 'shots')
/** Where the UI designer's mock-ups go, per ticket: the mock-up page, a picture of each frame, and an index the board reads. */
const DESIGNS = join(KILN_HOME, 'state', 'designs')
const browserEnv = (repo: RepoConfig): Record<string, string> =>
  repo.browser ? { PLAYWRIGHT_BROWSERS_PATH: BROWSERS, KILN_SCRATCH: SCRATCH, NODE_PATH: join(PLAYWRIGHT, 'node_modules'), KILN_PLAYWRIGHT: join(PLAYWRIGHT, 'node_modules', '.bin', 'playwright') } : {}

let playwrightReady = false
/** Install Kiln's Playwright and its browser once, outside any sandbox. A failure is not fatal: agents say what was missing. */
function ensurePlaywright(): void {
  if (playwrightReady) return
  playwrightReady = true
  const bin = join(PLAYWRIGHT, 'node_modules', '.bin', 'playwright')
  if (!existsSync(bin)) {
    mkdirSync(PLAYWRIGHT, { recursive: true })
    if (!existsSync(join(PLAYWRIGHT, 'package.json'))) writeFileSync(join(PLAYWRIGHT, 'package.json'), '{ "private": true }\n')
    console.log('Installing a browser driver for the agents (once)...')
    const done = spawnSync('npm', ['install', '--no-audit', '--no-fund', '--prefix', PLAYWRIGHT, 'playwright'], { encoding: 'utf8', timeout: 600_000 })
    if (done.status !== 0) return console.log(`  it could not be installed: ${(done.stderr ?? '').trim().split('\n').at(-1) ?? done.error?.message}`)
  }
  const got = spawnSync(bin, ['install', 'chromium', '--only-shell'], { encoding: 'utf8', timeout: 900_000, env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: BROWSERS } })
  if (got.status !== 0) console.log(`  its browser could not be downloaded: ${(got.stderr ?? '').trim().split('\n').at(-1) ?? got.error?.message}`)
}
/**
 * Keep the clickable design the designer wrote, as one more version beside the earlier ones. The page is an
 * agent's writing: it is only ever copied here and served by the board behind a lock, never opened by the runner.
 */
function keepDesign(dir: string, checked: boolean, stdout: string, about: { from: string; live: boolean; by: string }): boolean | 'too big' {
  if (!existsSync(dir)) return false
  const page = join(dir, 'design.html')
  const big = existsSync(page) && statSync(page).size > DESIGN_MAX
  // The next number after the versions already kept: the person may have made some with the designer since.
  const kept = takeVersion(dir, checked, { ...about, note: between(stdout, 'note') ?? '' }) !== undefined
  const file = join(dir, 'index.json')
  const versions = versionsIn(dir)
  // A redraw that wrote no new page still lists the versions it started from.
  if (versions.length && existsSync(file)) writeFileSync(file, JSON.stringify({ ...(JSON.parse(readFileSync(file, 'utf8')) as object), design: { versions, checked } }, null, 2))
  return big ? 'too big' : kept
}

/** List the pictures an agent saved, with its captions, for the board to show. Returns how many there are. */
function saveShots(dir: string, stdout: string, about: { from: string; live: boolean; by: string }, evenIfNone: boolean, tag = 'shots'): number {
  // Only pictures that exist are listed, in name order, each with the caption its taker gave.
  const captions = new Map((between(stdout, tag) ?? '').split('\n').map((l) => l.split('|')).filter((p) => p.length >= 2).map((p) => [p[0]!.trim(), p.slice(1).join('|').trim()] as const))
  const shots = existsSync(dir) ? readdirSync(dir).filter((f) => /^[\w.-]+\.png$/.test(f)).sort().map((file) => ({ file, caption: captions.get(file) ?? '' })) : []
  if (shots.length || evenIfNone) writeFileSync(join(dir, 'index.json'), JSON.stringify({ at: new Date().toISOString(), ...about, note: between(stdout, 'note') ?? '', shots }, null, 2))
  else rmSync(dir, { recursive: true, force: true })
  return shots.length
}
/** After the install: fetch the browser the repo's Playwright version wants, if the repo has Playwright. */
const BROWSER_INSTALL = '{ [ ! -x node_modules/.bin/playwright ] || node_modules/.bin/playwright install chromium --only-shell; }'

function browserNote(repo: RepoConfig): string {
  if (!repo.browser) return 'No browser is available in this sandbox. Do not try to launch one; test through the code.'
  const file = promptPath('browser.md')
  return existsSync(file) ? readFileSync(file, 'utf8').trim() : 'A headless browser is available through Playwright (Chromium). Never sign in or reach a real backend: stub every server call.'
}

async function openSandbox(repo: RepoConfig, branch: string, install: string, baseRef = `origin/${repo.baseBranch}`, keeping = false, only?: string) {
  // A working copy kept from before has its packages already: nothing is copied or installed again.
  // With `only`, the working copy is used as it stands and that one command is run in it: nothing is installed.
  const ready = Boolean(only) || (keeping && kept(repo, branch)?.install === install)
  if (repo.browser) mkdirSync(BROWSERS, { recursive: true })
  if (repo.browser) mkdirSync(SCRATCH, { recursive: true })
  // Node looks upward for a package.json; one here stops it at a folder the sandbox lets it read.
  if (repo.browser && !existsSync(join(SCRATCH, 'package.json'))) writeFileSync(join(SCRATCH, 'package.json'), '{ "private": true }\n')
  if (repo.browser) mkdirSync(SHOTS, { recursive: true })
  // Every repo's designer has somewhere to write the clickable design; only pictures need a browser.
  mkdirSync(DESIGNS, { recursive: true })
  if (repo.browser) ensurePlaywright()
  for (const m of repo.mounts ?? []) if (m.write) mkdirSync(m.path, { recursive: true })
  const setup = repo.browser ? `export PLAYWRIGHT_BROWSERS_PATH='${BROWSERS}'; ${showing(install)}` : showing(install)
  const sandbox = await agents.createSandbox({
    cwd: repo.path,
    branch,
    baseBranch: baseRef,
    sandbox: seatbelt({
      mounts: [
        ...repo.readOnlyFromCheckout.map((p) => ({ hostPath: join(repo.path, p), sandboxPath: join(repo.path, p), readonly: true })),
        ...(repo.browser ? [{ hostPath: BROWSERS, sandboxPath: BROWSERS }, { hostPath: SCRATCH, sandboxPath: SCRATCH }, { hostPath: SHOTS, sandboxPath: SHOTS }] : []),
        { hostPath: DESIGNS, sandboxPath: DESIGNS },
        ...(repo.browser && existsSync(PLAYWRIGHT) ? [{ hostPath: PLAYWRIGHT, sandboxPath: PLAYWRIGHT, readonly: true }] : []),
        ...(repo.mounts ?? []).filter((m) => existsSync(m.path)).map((m) => ({ hostPath: m.path, sandboxPath: m.path, readonly: !m.write }))
      ],
      ...(repo.env ? { env: repo.env } : {}),
      // Chromium cannot start under the sandbox without these two.
      ...(repo.browser ? { machServices: { register: ['org.chromium.*'], lookup: ['org.chromium.Chromium.MachPortRendezvousServer.*'] } } : {})
    }),
    copyToWorktree: ready ? [] : [...repo.copyToWorktree],
    timeouts: { copyToWorktreeMs: 300_000 },
    ...(only ? { hooks: { sandbox: { onSandboxReady: [{ command: only, timeoutMs: 900_000 }] } } } : ready ? {} : { hooks: { sandbox: { onSandboxReady: [{ command: setup, timeoutMs: 900_000 }] } } })
  }, keeping)
  if (keeping && !only) keep(repo, branch, { install, at: new Date().toISOString(), resting: false })
  return sandbox
}

/**
 * The repo's checks, run by the runner itself on the ticket's working copy after the last commit: no agent is
 * asked, so "the checks pass" does not rest on an agent's word. They run inside the sandbox, because the code they
 * run was written by an agent. Undefined when the repo has no checks set up.
 */
async function runChecks(repo: RepoConfig, branch: string, baseRef: string, commands: string[] = repo.checks): Promise<CheckRun[] | undefined> {
  if (!commands.length) return undefined
  const script = commands.map((c, i) => `echo "KILN-STEP ${i} BEGIN"; ( ${c} ); echo "KILN-STEP ${i} EXIT $?"`).join('; ')
  let log = ''
  try {
    const sandbox = await openSandbox(repo, branch, '', baseRef, true, `( ${script} ) > ${CHECKS_LOG} 2>&1; true`)
    try {
      log = readFileSync(join(sandbox.worktreePath, CHECKS_LOG), 'utf8')
      rmSync(join(sandbox.worktreePath, CHECKS_LOG), { force: true })
    } finally {
      await sandbox.close()
    }
  } catch (e) {
    return commands.map((command) => ({ command, ok: false, tail: `The runner could not run it: ${e instanceof Error ? e.message : String(e)}`.slice(0, 2000) }))
  }
  return readRuns(commands, log)
}

/** Each command's result, from what a KILN-STEP script printed. */
function readRuns(commands: string[], log: string): CheckRun[] {
  return commands.map((command, i) => {
    const ok = new RegExp(`KILN-STEP ${i} EXIT 0\\b`).test(log)
    const body = log.split(`KILN-STEP ${i} BEGIN\n`)[1]?.split(`KILN-STEP ${i} EXIT `)[0] ?? ''
    return { command, ok, ...(ok ? {} : { tail: body.trim().split('\n').slice(-25).join('\n') || 'It never ran.' }) }
  })
}

/** One look at a base branch at a time: two tickets ending together share the throwaway working copy. */
const baseDesk = new Desk(1)

/**
 * Whether commands that failed on a ticket's branch fail on the branch it was cut from too, before the ticket's
 * change. Run in a throwaway working copy of the base, with the repo's install, and kept per commit of the repo's
 * base branch, so each command is run there once however many tickets ask. A command that could not be run on the
 * base is left out: it then counts against the ticket, as before.
 */
function baseRuns(repoKey: string, repo: RepoConfig, baseRef: string, commands: string[]): Promise<Map<string, boolean>> {
  return baseDesk.use(async () => {
    const sha = tryRun('git', ['rev-parse', '--verify', '--quiet', baseRef], repo.path) ?? ''
    // Only the repo's own base branch is the repo's health. A ticket stacked on another ticket is compared and not kept.
    const repoBase = baseRef === `origin/${repo.baseBranch}`
    const health = repoBase ? readHealth(repoKey) : undefined
    const known = health && sha && health.sha === sha ? health.ran : []
    const need = commands.filter((c) => !known.some((k) => k.command === c))
    let ran: CheckRun[] = []
    if (need.length) {
      const branch = 'kiln/base-check'
      const logName = '.kiln-base-check.log'
      const setup = repo.browser ? [repo.install, BROWSER_INSTALL].filter(Boolean).join(' && ') : repo.install
      const script = need.map((c, i) => `echo "KILN-STEP ${i} BEGIN"; ( ${c} ); echo "KILN-STEP ${i} EXIT $?"`).join('; ')
      const tidy = () => {
        tryRun('git', ['worktree', 'remove', '--force', worktreeFor(repo, branch)], repo.path)
        tryRun('git', ['branch', '-D', branch], repo.path)
      }
      tidy()
      try {
        const sandbox = await openSandbox(repo, branch, // An install that fails on the base says nothing about the base: no command is run, so none is called red.
          `${setup ? `( ${setup} ) > /dev/null 2>&1 && ` : ''}( ${script} ) > ${logName} 2>&1; true`, baseRef)
        try {
          ran = readRuns(need, readFileSync(join(sandbox.worktreePath, logName), 'utf8'))
        } finally {
          await sandbox.close().catch(() => {})
        }
      } catch {
        ran = []
      } finally {
        tidy()
      }
      if (repoBase && sha && ran.length) {
        saveHealth({ repo: repoKey, base: repo.baseBranch, sha, at: new Date().toISOString(), ran: [...known, ...ran.map(({ command, ok, tail }) => ({ command, ok, ...(tail ? { tail } : {}) }))] })
        const red = ran.filter((r) => !r.ok)
        if (red.length) record({ repo: repoKey, kind: 'health', by: 'runner', detail: `${repo.baseBranch} is red before any ticket touches it: ${red.map((r) => `\`${r.command}\``).join(', ')} fail${red.length === 1 ? 's' : ''}.` })
      }
    }
    return new Map([...known, ...ran].map((r) => [r.command, r.ok]))
  })
}

// Starts the sandbox on a throwaway branch and runs the repo's install and
// check commands inside it, with no agent. Use it when adding a repo: if the
// checks fail here on untouched code, an agent could never make them pass.
interface StepResult {
  /** 'install', 'check' or 'claude'. */
  kind: string
  command: string
  ok: boolean
  /** The end of what it printed, when it failed. */
  tail?: string
}

/** Run install, each check and the claude command inside a sandbox on the base branch, one by one, so a failure names its step. */
async function checkSandbox(repo: RepoConfig): Promise<StepResult[]> {
  const branch = 'agent/sandbox-check'
  const logName = '.kiln-sandbox-check.log'
  const worktree = worktreeFor(repo, branch)
  const steps = [
    ...(repo.install ? [{ kind: 'install', command: repo.install }] : []),
    ...(repo.browser ? [{ kind: 'install', command: BROWSER_INSTALL }] : []),
    ...repo.checks.map((command) => ({ kind: 'check', command })),
    { kind: 'claude', command: 'command -v claude' }
  ]
  // Every step runs even when an earlier one fails, except that nothing can pass after a failed install.
  const script = steps.map((s, i) => `echo "KILN-STEP ${i} BEGIN"; ( ${s.command} ); echo "KILN-STEP ${i} EXIT $?"`).join('; ')
  const results: StepResult[] = []
  try {
    const sandbox = await openSandbox(repo, branch, `( ${script} ) > ${logName} 2>&1; true`)
    const log = readFileSync(join(sandbox.worktreePath, logName), 'utf8')
    steps.forEach((s, i) => {
      const body = log.split(`KILN-STEP ${i} BEGIN\n`)[1]?.split(`KILN-STEP ${i} EXIT `)[0] ?? ''
      const code = new RegExp(`KILN-STEP ${i} EXIT (\\d+)`).exec(log)?.[1]
      const ok = code === '0'
      results.push({ ...s, ok, ...(ok ? {} : { tail: body.trim().split('\n').slice(-25).join('\n') || 'It never ran.' }) })
    })
    await sandbox.close()
  } finally {
    tryRun('git', ['worktree', 'remove', '--force', worktree], repo.path)
    tryRun('git', ['branch', '-D', branch], repo.path)
  }
  return results
}

/** The reason inside a long note, short enough for a card: the sentence that gives the verdict, else how it opens. */
function inShort(note: string): string {
  const flat = note.replace(/^#+ .*$/gm, '').replace(/[*_`]/g, '').replace(/\s+/g, ' ').trim()
  const said = /[^.]*\bverdict is\b[^.]*\./i.exec(flat)?.[0]?.trim() ?? flat
  return said.length > 300 ? `${said.slice(0, 297)}...` : said
}

function between(text: string, tag: string): string | undefined {
  const all = [...text.matchAll(new RegExp(`<${tag}>\\s*([\\s\\S]*?)\\s*</${tag}>`, 'g'))]
  return all.at(-1)?.[1]?.trim() || undefined
}

function handBack(repo: RepoConfig, issue: Issue, why: string, logFile?: string): void {
  const body = [`The Kiln runner picked this ticket up and stopped without opening a pull request.`, '', why, '', logFile ? `Run log on the machine that ran it: \`${logFile}\`` : '', '', `Moved from \`${READY_LABEL}\` to \`${HANDBACK_LABEL}\`.`].join('\n')
  gh.comment(repo.github, issue.number, body)
  gh.swapLabel(repo.github, issue.number, READY_LABEL, HANDBACK_LABEL)
}

// A stage with a desk takes that many tickets at once; the others queue.
// `git` keeps two sandboxes from being created in the same repository at the
// same moment.
const desks = new Map(flow.filter((s) => s.desk).map((s) => [s.id, new Desk(s.desk!)]))
const gitDesk = new Desk(1)
/** Past this many steps in a round, a role sent work back starts a new session and reads the notes. */
const FRESH_AFTER_STEPS = config.team.freshAfterSteps ?? 150
/** Which tickets are at each desk now, to say who a waiting ticket waits for. */
const atDesk = new Map<string, Set<number>>()
// Backends switched for agents are put back if the run is stopped.
const giveBack = restoreAll
let saidNoLogin = false
let startedNeeds = false
process.on('exit', giveBack)
for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.on(signal, () => {
    // Said in the run's output, so a run that ends early shows it was stopped and how: the board's Stop sends SIGINT.
    console.log(`Stopped from outside (${signal}) at ${new Date().toLocaleTimeString()}.`)
    giveBack()
    process.exit(130)
  })
const BUILD_AT = flow.findIndex((s) => s.kind === 'build')

type Verdict = 'pass' | 'changes' | 'unchecked' | 'none'

function verdictOf(stdout: string): Verdict {
  const v = between(stdout, 'verdict')?.toLowerCase()
  return v === 'pass' || v === 'changes' || v === 'unchecked' ? v : 'none'
}

const quote = (text: string) => `> ${text.replace(/\n/g, '\n> ')}`

/** A ticket the team handed back, going round again: its draft pull request and what was left open. */
interface Again {
  pr: { number: number; url: string; body: string; comments: string }
  /** Every comment and review written on the pull request, one by one. */
  raised: Raised['comments']
}

async function workTicket(repoKey: string, repo: RepoConfig, issue: Issue, agentEnv: Record<string, string>, worker: number, again?: Again): Promise<string> {
  const toOpen = again ? undefined : unshipped(repoKey, repo, issue.number)
  if (toOpen) {
    console.log(`  [#${issue.number}] the team passed this on an earlier run and GitHub did not open its pull request: opening it now, building nothing again`)
    record({ repo: repoKey, kind: 'shipping', issue: issue.number, role: 'Manager' })
    return ship(repoKey, repo, issue, toOpen)
  }
  const branch = branchFor(issue.number)
  /** An earlier run left commits here and no pull request: nothing is discarded, and the team finishes it. */
  const resumed = !again && resumes.has(issue.number)
  const on = ahead.get(issue.number)
  const baseRef = on?.stackOn ? `origin/${on.stackOn.branch}` : `origin/${baseOf(repo, issue.body)}`
  const logBase = join(repo.path, '.sandcastle', 'logs', branch.replaceAll('/', '-'))
  const say = (message: string) => console.log(`  [#${issue.number}] ${message}`)
  const { parentSpec, comments } = ticketContext(repo, issue)
  /** What the ticket asks for, item by item: each gets a result on the pull request. */
  const criteria = criteriaOf(issue.body ?? '')
  const marked = new Map<string, { role: string; results: Map<number, Criterion> }>()
  let riskiest: string | undefined
  const baseArgs = {
    ISSUE_NUMBER: String(issue.number),
    ISSUE_TITLE: issue.title,
    ISSUE_BODY: (issue.body || '(The ticket has no description.)') + (on ? `\n\n## Note from the factory\n\n${on.notes.join('\n\n')}` : ''),
    PARENT_SPEC: parentSpec,
    ISSUE_COMMENTS: comments,
    CHECK_COMMANDS: repo.checks.map((c) => `- \`${c}\``).join('\n'),
    CRITERIA: criteria.length ? numbered(criteria) : '(The ticket lists no acceptance criteria as a checklist. Leave the block empty.)',
    CHECK_COMMANDS_INLINE: repo.checks.map((c) => `\`${c}\``).join(', '),
    BROWSER: browserNote(repo),
    BASE_REF: baseRef,
    DESIGN_CHANGES: 'None. This is your first drawing of this ticket.'
  }
  // A person's answer on a design drawn in an earlier run: redraw it, or build from it.
  const review = again ? undefined : designReview(repoKey, issue.number)
  // The one design of this ticket's feature, once a person has answered it: approved, it is what gets built;
  // skipped, nothing is drawn. Either way the designer does not draw this ticket on its own.
  const feature = featureDesignFor(repoKey, issue.number)
  const builtTo = feature?.review.state === 'approved' && feature.versions.length ? feature : undefined
  const designer = flow.slice(0, flow.findIndex((s) => s.kind === 'build')).find((s) => readFileSync(promptPath(s.prompt), 'utf8').includes('KILN_DESIGN_OUT'))

  // The workspace is set up while the manager plans: neither waits for the other.
  const setup = repo.browser ? [repo.install, BROWSER_INSTALL].filter(Boolean).join(' && ') : repo.install
  const opening = slow(repoKey, 'sandbox', `Setting up the workspace${setup ? `: ${setup}` : ''}`, issue.number, () => gitDesk.use(async () => {
    if (!again && !resumed && !kept(repo, branch)?.resting && tryRun('git', ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], repo.path) !== undefined) {
      say('discarding the empty branch left by a stopped run')
      discardLeftover(repo, branch)
    }
    if (kept(repo, branch)?.install === setup) say('using the workspace kept for this ticket: nothing to install')
    return openSandbox(repo, branch, setup, baseRef, true)
  }))
  // If the plan fails first, this is not left as an unheard failure.
  opening.catch(() => {})

  // The manager decides which optional stages this ticket needs.
  const optional = flow.filter((s) => s.optional)
  // A plan made ahead of the click is used as it is, so long as the ticket still reads the same.
  const early = plannedAhead(repoKey, issue)
  if (early) say('using the plan the manager made ahead')
  askingAs = 'manager'
  const judged = early ?? (await slow(repoKey, 'planning', 'The manager is deciding who works on this ticket.', issue.number, () => askForPlan(repoKey, repo, issue, parentSpec)))
  // A ticket rated critical keeps the roles marked for critical work, whatever was judged.
  const plan = heedCritical(judged, criticalityOf(issue.body ?? '') === 'critical', optional)
  if (plan.unreached) record({ repo: repoKey, kind: 'fallback', issue: issue.number, by: 'runner', detail: 'The manager could not be reached to plan this ticket.', did: 'The whole team was put on the ticket.', act: false })
  // Once a design is drawn the designer stays on the ticket, whatever the manager would plan today.
  // So does a stage the ticket was sent back to by name.
  // A ticket that only asks for a check: nobody plans or writes code first. It goes straight to the roles that try
  // the app, and the developer and the other gates work only if the check finds something to fix.
  const checkOnly = !again && !review && plan.check === true
  const afterBuild = flow.slice(BUILD_AT + 1)
  const triers = afterBuild.filter((g) => readFileSync(promptPath(g.prompt), 'utf8').includes('{{BROWSER}}'))
  const checkers = checkOnly ? (triers.length ? triers : afterBuild.slice(-1)) : []
  const used = (s: Stage) => checkOnly ? s.kind === 'build' || checkers.includes(s) || (s.kind === 'gate' && !s.optional) : (review && s === designer) || (Boolean(again) && s.id === args.from) || !s.optional || plan.use[s.id] !== false
  /** What the person in charge said when the ticket was sent back, in their words or the manager's. */
  const said = again ? process.env.KILN_SAY?.trim() : undefined
  const backTo = again && args.from ? flow.find((s) => s.id === args.from) : undefined
  const teamLine = checkOnly ? `a check with no code expected: ${checkers.map((c) => c.role.toLowerCase()).join(' and ')} assigned, the others only if it finds something to fix` : optional.map((s) => `${s.role.toLowerCase()} ${used(s) ? 'assigned' : 'skipped'}`).join(', ') || 'whole team assigned'
  const before = again ? leftOpen(again.pr.body) : undefined
  const by = process.env.KILN_STARTED_BY
  const answered = review?.state === 'approved' && review.by === 'runner' ? 'The design was built without waiting for you: the ticket is rated routine.' : review?.state === 'approved' ? `You approved the design${review.changes ? ` and said: ${inShort(review.changes)}` : ''}. The team builds from it.` : review?.state === 'changes' ? `You asked the designer to change the design: ${inShort(review.changes ?? '')}` : undefined
  /** Everything that was sent back, point by point, with what came of each. */
  let points: PointResult[] = again ? pointsFrom({ said, open: before, comments: notYetSettled(again.raised, readEvents().findLast((e) => e.repo === repoKey && e.issue === issue.number && e.kind === 'points')?.points) }) : []
  /** Which try of this ticket this run is. */
  const tryN = 1 + readEvents().filter((e) => e.repo === repoKey && e.issue === issue.number && e.kind === 'planned').length
  const why = answered ?? (resumed ? 'Carried on from an earlier run that stopped partway.' : undefined) ?? (again ? `${backTo ? `Sent back to the ${backTo.role.toLowerCase()}` : tryN > 2 ? `Try ${tryN}` : 'Second try'}${by ? `, started by ${by}` : ''}.${said ? ` Told: ${inShort(said)}` : ''} The first try was handed to you with this open: ${before ? inShort(before) : 'see the pull request.'}` : undefined)
  record({ repo: repoKey, kind: 'planned', issue: issue.number, role: 'Manager', detail: `${teamLine}. ${plan.why}`, why, try: tryN })
  say(`manager: ${teamLine}. ${plan.why}`)
  track(issue.card, 'in-progress', [`The Kiln team started on GitHub ticket #${issue.number} "${issue.title}": ${issue.url}`, `${MANAGER_TITLE}'s plan: ${teamLine}. ${plan.why}`])

  // What the rest of this ticket's feature asks for and has built, for the role that holds this ticket against it.
  const readsFeature = flow.slice(BUILD_AT + 1).some((g) => used(g) && readFileSync(promptPath(g.prompt), 'utf8').includes('{{FEATURE}}'))
  let whole: Whole | undefined
  try {
    const feature = readsFeature ? featureOf(repoKey, issue.number) : undefined
    if (feature && feature.tickets.length > 1) whole = gather(feature)
  } catch (error) {
    record({ repo: repoKey, kind: 'fallback', issue: issue.number, by: 'runner', detail: `The rest of this ticket's feature could not be read: ${inShort(error instanceof Error ? error.message : String(error))}`, did: 'The reviewer works from this ticket alone.', act: false })
  }
  const FEATURE = featureNote(whole, { repo: repoKey, number: issue.number })

  const sandbox = await opening

  /** Each role's last session on this ticket, to carry on from when work is sent back. */
  const sessions = new Map<string, string>()
  /** Pull request sections by heading, filled from each stage's output tags. */
  const sections = new Map<string, string>()
  // Going again, a stage that does not work this time keeps what it wrote in the pull request the first time.
  for (const heading of again ? flow.flatMap((s) => Object.values(s.prSections ?? {})) : []) {
    const safe = heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const kept = new RegExp(`<details><summary>${safe}</summary>\\s*([\\s\\S]*?)\\s*</details>`).exec(again!.pr.body)?.[1] ?? new RegExp(`^## ${safe}\\n+([\\s\\S]*?)(?=\\n## |\\n<details>|(?![\\s\\S]))`, 'm').exec(again!.pr.body)?.[1]
    if (kept?.trim()) sections.set(heading, kept.trim())
  }
  /** What the team had of the live backend, for the pull request. */
  let liveLine = ''
  const runStage = (s: Stage, round: number, extra: Record<string, string>) => {
    // Past the limit for one ticket, no new session starts on it.
    const over = ticketStop(readEvents(), repoKey, issue.number, LIMITS, MODEL)
    if (over) throw new OverLimit(over)
    // The live backend is for any stage that runs the work, and only with a sign-in to use. A repo with a browser
    // sees it on screen; one without calls its own service, which Kiln runs from this ticket's commits.
    const wanted = liveFor(repoKey) && Boolean(repo.browser || repo.service) && existsSync(promptPath(repo.browser ? 'browser-live.md' : 'backend-live.md')) && readFileSync(promptPath(s.prompt), 'utf8').includes('{{BROWSER}}')
    const login = wanted ? liveLogin() : undefined
    if (wanted && !login && !saidNoLogin) {
      saidNoLogin = true
      say("no sign-in is saved for the local backend (the board's Settings page), so agents use stubbed replies")
    }
    const template = promptPath(repo.browser ? 'browser-live.md' : 'backend-live.md')
    const live = async () => {
      if (!login || !existsSync(template)) return work()
      // The first agent to need the backend has Kiln start whatever part of it is down.
      const first = !startedNeeds
      startedNeeds = true
      for (const line of await ensureUp()) if (first) say(`local backend: ${line}`)
      if (!(await gatewayUp())) {
        liveLine = 'The local backend was not running, so the team used stubbed replies.'
        say('the local backend is not answering; using stubbed replies')
        return work()
      }
      // A backend repo's own service runs this ticket's work once there are commits to run.
      const ownWork = Boolean(repo.service) && !repo.browser && Number(tryRun('git', ['rev-list', '--count', `origin/${baseOf(repo, issue.body)}..${branch}`], repo.path) ?? 0) > 0
      const lent = await slow(repoKey, 'backend', 'Waiting for a turn on the local backend.', issue.number, () => borrow([
        ...(on?.relies ?? []).map((r) => ({ key: r.key, repo: repos[r.key]!, issue: r.issue, branch: r.branch })),
        ...(ownWork ? [{ key: repoKey, repo, issue: issue.number, branch, local: true }] : [])
      ]))
      for (const line of lent.lines) say(`live backend: ${line}`)
      liveLine = ['The team had the local backend, which uses shared data, not a private copy.', ...lent.lines].join(' ')
      const freeAddress = repo.liveUrl ? await slow(repoKey, 'backend', `Waiting for the address ${repo.liveUrl}, which one app at a time can use.`, issue.number, () => holdAddress(repo.liveUrl!)) : () => {}
      try {
        return await work({ BROWSER: liveNote(readFileSync(template, 'utf8'), lent.lines, repo.liveUrl) }, login)
      } finally {
        freeAddress()
        lent.release()
      }
    }
    const work = async (over: Record<string, string> = {}, more: Record<string, string> = {}) => {
      const role = s.kind === 'build' ? `${s.role} ${worker}` : s.role
      const name = `${s.id}-${issue.number}${round > 1 ? `-r${round}` : ''}`
      record({ repo: repoKey, kind: 'stage', stage: s.id, issue: issue.number, role, round, log: `${logBase}-${name}.log` })
      say(`${role}${round > 1 ? ` (round ${round})` : ''} started`)
      // Pass only the values this prompt asks for.
      const text = readFileSync(promptPath(s.prompt), 'utf8')
      const promptArgs = Object.fromEntries(Object.entries({ ...baseArgs, ...extra, ...over }).filter(([key]) => text.includes(`{{${key}}}`)))
      const started = Date.now()
      // A stage that is asked for pictures of what it saw gets a folder for them; the board shows them on the card.
      const shotsDir = repo.browser && text.includes('KILN_SHOTS') ? join(SHOTS, repoKey, String(issue.number)) : undefined
      if (shotsDir) {
        rmSync(shotsDir, { recursive: true, force: true })
        mkdirSync(shotsDir, { recursive: true })
      }
      // The stage that draws the design gets an empty folder to draw into. Later stages get the same folder to read,
      // once there is a design in it.
      // Every repo gets a design folder: the clickable design needs no browser to make, only to photograph.
      const designDir: string | undefined = builtTo?.dir ?? join(DESIGNS, repoKey, String(issue.number))
      const draws = !builtTo && Boolean(designDir) && text.includes('KILN_DESIGN_OUT')
      // A redraw starts from the drawing a person saw, so that one is kept for the designer to change.
      if (draws && review?.state !== 'changes') rmSync(designDir!, { recursive: true, force: true })
      if (draws) mkdirSync(designDir!, { recursive: true })
      const designEnv: Record<string, string> = draws ? { KILN_DESIGN_OUT: designDir!, ...(repo.browser ? { KILN_DESIGN_BROWSER: '1' } : {}) } : designDir && text.includes('KILN_DESIGN') && existsSync(join(designDir, 'index.json')) ? { KILN_DESIGN: designDir } : {}
      let usage: FactoryEvent['usage']
      let said = ''
      let saidAt = 0
      /** Tool calls read from the raw output and not yet matched to their step. */
      const told: { tool: string; text: string }[] = []
      // Each tool call is kept as a step, so the board can show what the agent is doing while it does it.
      const heard = (ev: { type: string; name?: string; formattedArgs?: string; line?: string; message?: string }) => {
        try {
          if (ev.type === 'toolCall') {
            // The raw line of a tool call is heard just before the call itself, and carries the agent's own words for it.
            const tool = ev.name ?? 'Tool'
            const at = told.findIndex((t) => t.tool === tool)
            const plain = at >= 0 ? told.splice(at, 1)[0]!.text : plainStep(tool, undefined, ev.formattedArgs ?? '')
            recordStep(repoKey, issue.number, s.id, round, tool, plain, `${tool} ${ev.formattedArgs ?? ''}`)
          } else if (ev.type === 'raw') {
            usage = usageOf(ev.line ?? '') ?? usage
            told.push(...plainStepsIn(ev.line ?? ''))
            if (told.length > 40) told.splice(0, told.length - 40)
          }
          else if (ev.type === 'text' && ev.message) {
            // What the agent writes is shown while it works, a few times a second at most, and not kept.
            said = `${said}${said ? '\n\n' : ''}${ev.message}`.slice(-8000)
            if (Date.now() - saidAt > 300) {
              saidAt = Date.now()
              saySoFar(repoKey, issue.number, said)
            }
          }
        } catch {
          // Keeping steps must never stop the work.
        }
      }
      // Sent work back, a team member carries on in the session they had, so they remember what they did and why.
      // A session that has grown long starts afresh from the notes instead.
      const had = round > 1 ? sessions.get(s.id) : undefined
      const long = had ? readSteps(repoKey, issue.number, s.id, round - 1).length > FRESH_AFTER_STEPS : false
      const session = (resumeSession?: string) => sandbox.run({ name, logging: { type: 'file', path: `${logBase}-${name}.log`, onAgentStreamEvent: heard }, agent: claudeCode(MODEL, { env: { ...agentEnv, ...browserEnv(repo), ...(shotsDir ? { KILN_SHOTS: shotsDir } : {}), ...designEnv, ...more } }), promptFile: promptPath(s.prompt), promptArgs, maxIterations: 1, ...(resumeSession ? { resumeSession } : {}) })
      const result = await (had && !long
        ? session(had).catch((error: unknown) => {
            record({ repo: repoKey, kind: 'fallback', issue: issue.number, by: 'runner', detail: `The ${role.toLowerCase()}'s earlier session could not be carried on: ${inShort(error instanceof Error ? error.message : String(error))}`, did: 'They started afresh from the notes.', act: false })
            return session()
          })
        : session()
      ).finally(() => saidEnough(repoKey, issue.number))
      if (had && !long) say(`${role} carried on from their last session`)
      if (result.sessionId) sessions.set(s.id, result.sessionId)
      if (draws) {
        // A folder with a clickable design in it is kept even when no picture was taken.
        const pictures = saveShots(designDir!, result.stdout, { from: branch, live: false, by: role }, readdirSync(designDir!).some((f) => /^(design|v\d+)\.html$/.test(f)), 'frames')
        const clickable = keepDesign(designDir!, Boolean(repo.browser), result.stdout, { from: branch, live: false, by: role })
        if (clickable === 'too big') record({ repo: repoKey, kind: 'fallback', issue: issue.number, by: 'runner', detail: 'The clickable design was larger than 8 MB.', did: 'It was left out. The pictures and the note are kept.', act: false })
        if (pictures || clickable === true) say(`${role} drew the design`)
      }
      // What the dashboard needs to show how the stage went.
      const outcome = s.kind === 'gate' ? verdictOf(result.stdout) : between(result.stdout, 'blocked') ? 'blocked' : 'done'
      const context = /Context window:\s*(\S+)/.exec(existsSync(result.logFilePath ?? '') ? readFileSync(result.logFilePath!, 'utf8').slice(-2000) : '')?.[1]
      record({ repo: repoKey, kind: 'staged', stage: s.id, issue: issue.number, role, round, ms: Date.now() - started, verdict: outcome, context, commits: result.commits.length, ...(usage ? { usage } : {}), by: 'agent', why: outcome === 'changes' ? inShort(between(result.stdout, 'findings') ?? '') || undefined : undefined, ...(s.kind === 'gate' && between(result.stdout, 'findings') ? { detail: between(result.stdout, 'findings') } : {}) })
      if (shotsDir && saveShots(shotsDir, result.stdout, { from: branch, live: Object.keys(more).length > 0, by: role }, false)) say(`${role} saved screenshots of what it saw`)
      for (const [tag, heading] of Object.entries(s.prSections ?? {})) {
        const value = between(result.stdout, tag)
        if (value) sections.set(heading, value)
      }
      return result
    }
    const desk = desks.get(s.id)
    if (!desk) return live()
    const held = atDesk.get(s.id) ?? atDesk.set(s.id, new Set()).get(s.id)!
    return desk.use(
      async () => {
        held.add(issue.number)
        try {
          return await live()
        } finally {
          held.delete(issue.number)
        }
      },
      () => {
        const started = Date.now()
        record({ repo: repoKey, kind: 'wait', what: 'desk', issue: issue.number, by: 'runner', detail: `Waiting for the ${s.role.toLowerCase()}, who is on ${[...held].map((n) => `#${n}`).join(' and ') || 'another ticket'}.` })
        return () => record({ repo: repoKey, kind: 'waited', what: 'desk', issue: issue.number, by: 'runner', ms: Date.now() - started })
      }
    )
  }
  const giveUp = (reason: string, log?: string) => {
    handBack(repo, issue, reason, log)
    record({ repo: repoKey, kind: 'handback', issue: issue.number, role: 'Manager', detail: reason })
    track(issue.card, 'comment', [`The Kiln team could not finish GitHub ticket #${issue.number} "${issue.title}": ${issue.url}`, `Reason: ${reason}`, `The ticket was moved to ${HANDBACK_LABEL} and needs a person.`])
    return 'handed back to a person'
  }

  const build = flow[BUILD_AT]!
  const builder = `${build.role} ${worker}`
  let unresolved: string | undefined
  const sendBacks: string[] = []
  const flags: string[] = []
  /** What a gate could not check and found nothing wrong with: the work goes on, and a person checks these. */
  const unchecked = new Map<string, string>()
  /** Set when the ticket stops here for a person to approve its design. */
  let waiting = false
  /** Whether the designer worked in this run: a drawing left by an older run is not one to approve. */
  let drew = false
  /** Set when a check-only ticket was checked and nobody had to change any code. */
  let clean = false

  try {
    // Notes written before any code: design, and anything else the flow puts there.
    const notes: string[] = []
    /** The same notes by stage, kept with a design that waits for approval. */
    let kept = review?.notes ?? []
    const noteOf = (n: { stage: string; text: string }) => `### From the ${(flow.find((f) => f.id === n.stage)?.role ?? n.stage).toLowerCase()}\n\n${n.text}`
    // A design a person has answered: the notes before it were written then, and are not written again.
    if (review?.state === 'approved') notes.push(...kept.map(noteOf), ...(review.changes ? [`### From the person who approved the design\n\n${review.changes}`] : []))
    if (review?.state === 'changes') {
      kept = kept.filter((n) => n.stage !== designer?.id)
      notes.push(...kept.map(noteOf))
    }
    if (builtTo) notes.push(`### From the UI designer, for the whole feature\n\nOne design covers every screen of this feature, and a person approved version ${builtTo.review.version ?? builtTo.versions.at(-1)} of it. Build the part this ticket names, and leave the rest to its own tickets.\n\n${builtTo.review.notes.join('\n\n').slice(-12_000)}`)
    // On a second try the notes were written the first time; they are in the pull request.
    if (again) notes.push(`### From the first try\n\nThis ticket was worked before and handed to a person. Its pull request, with the earlier notes and results:\n\n${again.pr.body.slice(0, 14_000)}`)
    for (const s of again || review?.state === 'approved' ? [] : flow.slice(0, BUILD_AT)) {
      if (!used(s)) continue
      if (s === designer && feature) continue
      // On a redraw only the designer works.
      if (review?.state === 'changes' && s !== designer) continue
      if (s === designer) drew = true
      const redraw: Record<string, string> = review?.state === 'changes' ? { DESIGN_CHANGES: [`A person looked at your drawing and asked for this:\n\n${quote(review.changes ?? '')}`, `Your earlier note:\n\n${review.notes.find((n) => n.stage === s.id)?.text ?? '(None was kept.)'}`, 'Your earlier `mockup.html` and its pictures are still in the folder. Change that drawing; do not start again. Take every picture again, and delete the picture of any frame you remove. Write your whole note again, not only what changed.'].join('\n\n') } : {}
      // A later note-writer reads the notes before it, so the UI design fits the architecture.
      const r = await runStage(s, review?.round ? review.round + 1 : 1, { NOTES: notes.join('\n\n') || 'None. Nobody worked on this ticket before you. Work from the ticket.', ...redraw })
      const blocked = between(r.stdout, 'blocked')
      if (blocked) return giveUp(`The ${s.role.toLowerCase()} could not go on:\n\n${quote(blocked)}`, r.logFilePath)
      const note = between(r.stdout, 'note')
      if (note) notes.push(`### From the ${s.role.toLowerCase()}\n\n${note}`)
      if (note) kept = [...kept, { stage: s.id, text: note }]
    }
    if (review?.state === 'changes' && !existsSync(join(DESIGNS, repoKey, String(issue.number), 'index.json'))) return giveUp('You asked for changes to the design, and the UI designer handed back no drawing. Its log says why.')
    // A design was drawn and nobody has approved it: stop here. Nothing is built until a person answers on the board.
    if (drew && designer && existsSync(join(DESIGNS, repoKey, String(issue.number), 'index.json'))) {
      const round = (review?.round ?? 0) + 1
      // Where the person chose it: a ticket rated routine is built to its design at once. They can still look at it.
      // A design the person asked to be redrawn always goes back to them.
      if (config.policy?.designApproval === 'careful' && round === 1 && criticalityOf(issue.body ?? '') === 'routine') {
        saveDesignReview(repoKey, issue.number, { state: 'approved', by: 'runner', at: new Date().toISOString(), round, notes: kept })
        record({ repo: repoKey, kind: 'design', issue: issue.number, role: designer.role, round, by: 'runner', detail: 'Drawn. Built without waiting for you: the ticket is rated routine.' })
        say('manager: the design is drawn; the ticket is rated routine, so it is built without waiting')
      } else {
      saveDesignReview(repoKey, issue.number, { state: 'waiting', at: new Date().toISOString(), round, notes: kept })
      record({ repo: repoKey, kind: 'design', issue: issue.number, role: designer.role, round, detail: round > 1 ? 'Redrawn with the changes you asked for. It waits for you to approve it.' : 'Drawn. It waits for you to approve it before anything is built.' })
      say('manager: the design is drawn; waiting for a person to approve it on the board')
      waiting = true
      return 'design drawn: waiting for you to approve it on the board'
      }
    }
    const NOTES = notes.join('\n\n') || 'None. Nobody worked on this ticket before you. Work from the ticket.'

    const gates = flow.slice(BUILD_AT + 1).filter(used)
    let feedback = again
      ? [
          'A person sent this ticket back to the team for another try. The work from the first try is committed on this branch: keep it and finish it.',
          `Everything that was sent back is below, as numbered points: ${said ? 'the words of the person in charge, which come first, ' : ''}what the first try left open, and each comment written on the pull request since. Answer every point in your \`<points>\` block.`,
          numberedPoints(points),
          'What you may run may have changed since the first try: read the section on running the app. Anything the first try could not see for itself, see now if you can.'
        ].join('\n\n')
      : resumed
        ? 'An earlier run on this ticket stopped partway, before it got to a pull request. Its commits are on this branch: read them, keep what is right, and finish the ticket. Do not start again from nothing.'
        : 'None. This is the first pass.'
    // A second try may only need to check what is there, so no new commit is not a failure.
    let commits = again ? 1 : 0
    if (resumed) {
      commits = Number(tryRun('git', ['rev-list', '--count', `${baseRef}..refs/heads/${branch}`], repo.path) ?? 0)
      record({ repo: repoKey, kind: 'resumed', issue: issue.number, by: 'runner', detail: `Carried on from ${commits} commit${commits === 1 ? '' : 's'} an earlier run left on ${branch}.` })
      say(`carrying on from ${commits} commit${commits === 1 ? '' : 's'} an earlier run left`)
    }
    // Sent back to a gate by name: the first time round the developer does not work, and the gates before it are passed over.
    const startAt = backTo ? gates.findIndex((g) => g.id === backTo.id) : -1
    const gateNotes = said ? `${NOTES}\n\n### From the person in charge, sending this ticket back\n\n${said}` : NOTES
    rounds: for (let round = 1; round <= MAX_SEND_BACKS + 1; round++) {
      const straight = round === 1 && (startAt >= 0 || checkOnly)
      let DEV_SUMMARY = checkOnly
        ? `Nobody wrote code for this ticket. The manager gave it to you as a check: the ticket lists what to try, and the work to try is already on this branch, so expect an empty diff. Go through every item the ticket lists, say for each one whether it held, and give \`changes\` only for something that is wrong and that a developer can fix on this branch.`
        : `The ${build.role.toLowerCase()} did not work on it this time: the ticket was sent straight back to you. The work is the diff as it stands.`
      if (!straight) {
        const dev = await runStage(build, round, { NOTES, FEEDBACK: feedback })
        const blocked = between(dev.stdout, 'blocked')
        commits += dev.commits.length
        if (blocked) return giveUp(`The ${build.role.toLowerCase()} reported:\n\n${quote(blocked)}`, dev.logFilePath)
        if (commits === 0) return giveUp(`The ${build.role.toLowerCase()} made no commits and gave no reason.`, dev.logFilePath)
        DEV_SUMMARY = between(dev.stdout, 'summary') ?? `The ${build.role.toLowerCase()} left no summary. Read the diff.`
        points = withAnswers(points, between(dev.stdout, 'points'))
      }

      for (const gate of straight ? (checkOnly ? checkers : gates.slice(startAt)) : gates) {
        let r = await runStage(gate, round, { NOTES: gateNotes, DEV_SUMMARY, POINTS: pointsToCheck(points), FEATURE })
        // A gate that said nothing the runner can read is asked once more before its silence lets the work through.
        if (verdictOf(r.stdout) === 'none') {
          say(`the ${gate.role.toLowerCase()} gave no verdict; asking once more`)
          r = await runStage(gate, round, { NOTES: `${gateNotes}\n\n### From the runner\n\nYour last answer on this ticket gave no verdict the runner could read. Give your verdict, your findings and your results now, in the tags your instructions name.`, DEV_SUMMARY, POINTS: pointsToCheck(points), FEATURE })
        }
        points = withChecks(points, between(r.stdout, 'points'))
        const verdict = verdictOf(r.stdout)
        const findings = between(r.stdout, 'findings') ?? `_The ${gate.role.toLowerCase()} left no note._`
        // Each gate's word on each criterion, as of its latest round.
        marked.set(gate.id, { role: gate.role, results: resultsFrom(between(r.stdout, 'criteria'), criteria, gate.role) })
        riskiest = between(r.stdout, 'riskiest')?.trim() || riskiest
        if (verdict === 'none') flags.push(`The ${gate.role.toLowerCase()} gave no clear verdict; the manager let the work through. Read the "${gate.station}" notes with care.`)
        // Nothing failed, the gate just could not run part of it. The developer has nothing to fix, so sending it
        // back would only spend the send-backs: let it through and put the list in front of a person.
        if (verdict === 'unchecked') unchecked.set(gate.role, findings)
        else unchecked.delete(gate.role)
        if (verdict !== 'changes') continue
        if (round > MAX_SEND_BACKS) {
          unresolved = `The ${gate.role.toLowerCase()} still wants changes after ${MAX_SEND_BACKS} send-backs:\n\n${findings}`
          break rounds
        }
        sendBacks.push(`Round ${round}: the ${gate.role.toLowerCase()} sent it back: ${(findings.replace(/[#*_>`]/g, '').split('\n').map((l) => l.trim()).find((l) => l.length > 12) ?? 'see its findings').slice(0, 220)}`)
        say(`manager: the ${gate.role.toLowerCase()} asked for changes, sending back to ${builder} (${round} of ${MAX_SEND_BACKS})`)
        feedback = `From the ${gate.role.toLowerCase()}:\n\n${findings}`
        continue rounds
      }
      break
    }
    clean = checkOnly && commits === 0
  } finally {
    await sandbox.close()
    // A design that waits for your answer keeps its workspace, so the redraw or the build starts without installing.
    if (waiting) rest(repo, branch, true)
    // A check that changed nothing leaves an empty branch: clear it, and the next run starts the ticket clean.
    if (clean) try { discardLeftover(repo, branch) } catch { /* already gone */ }
  }

  // Checked, and nothing had to change: there is no code to put in a pull request, so the result is a written report.
  if (clean) {
    const found = checkers.flatMap((g) => Object.values(g.prSections ?? {}).flatMap((heading) => (sections.get(heading) ? [sections.get(heading)!, ''] : []))).join('\n').trim()
    // Sure only when every checker said pass in so many words and every criterion the ticket lists came back met.
    const results = mergeResults(criteria, [...marked.values()].map((m) => m.results))
    const open = results.filter((c) => c.result !== 'met')
    const sure = !unchecked.size && !flags.length && !open.length
    const report = [unchecked.size ? 'Nothing failed, but part of this could not be checked. The report says which part.' : flags.length ? `Nothing was sent back, but the check is not certain: ${flags.join(' ')}` : open.length ? `Nothing failed, but ${open.length} of the ${results.length} things the ticket lists ${open.length === 1 ? 'has' : 'have'} no result of "met": ${open.map((c) => c.text).join('; ')}.` : 'Everything the ticket lists was checked and nothing had to change.', '', found || `The ${checkers[0]!.role.toLowerCase()} left no report. Its log on the machine that ran it says what it did.`].join('\n')
    // Everything held and nothing was left unchecked: there is nothing for a person to decide, so the ticket is closed.
    const closes = sure && config.policy?.closeCleanReports !== false
    const body = ['The Kiln team checked this ticket. No code was changed, so there is no pull request.', '', `**${MANAGER_TITLE}:** ${teamLine}. ${plan.why}`, '', report, '', closes ? 'Everything held, so the runner closed this ticket. Reopen it if you disagree. Checked unattended by agents, not by a person.' : `Moved from \`${READY_LABEL}\` to \`${HANDBACK_LABEL}\`: read the report, then close the ticket. Checked unattended by agents, not by a person.`].join('\n')
    gh.comment(repo.github, issue.number, body)
    record({ repo: repoKey, kind: 'report', issue: issue.number, role: checkers[0]!.role, verdict: sure ? 'pass' : 'unchecked', detail: report })
    if (closes) {
      // Without the ready label a ticket the person reopens stays theirs: the check does not start again by itself.
      try { gh.dropLabel(repo.github, issue.number, READY_LABEL) } catch { /* the label was not there */ }
      gh.closeIssue(repo.github, issue.number, 'Checked: everything held. Closed by the Kiln runner.')
      record({ repo: repoKey, kind: 'closed', issue: issue.number, by: 'runner', detail: 'Checked: everything held. Closed by the runner.' })
    } else gh.swapLabel(repo.github, issue.number, READY_LABEL, HANDBACK_LABEL)
    track(issue.card, 'comment', [`The Kiln team checked GitHub ticket #${issue.number} "${issue.title}": ${issue.url}`, unchecked.size ? 'Nothing failed, but part of it could not be checked.' : 'Everything it lists held. No code was changed.', 'The report is a comment on the ticket. It was checked by agents and not by a person.'])
    say(closes ? 'manager: checked, everything held; the ticket is closed' : 'manager: checked, nothing to change; the report is on the ticket')
    return closes ? 'checked: everything held, ticket closed' : 'checked: report written, no code changed'
  }

  // The proof: the checks as the runner runs them now, a result for each criterion, and what changed.
  const base = on?.stackOn ? `origin/${on.stackOn.branch}` : `origin/${baseOf(repo, issue.body)}`
  // The repo's checks, and any check command a criterion asks to pass: the runner's own run of it is the result.
  const commands = [...new Set([...repo.checks, ...criteria.flatMap(checkCommands)])]
  let checks = commands.length ? await slow(repoKey, 'checks', 'The runner is running the checks itself, after the last commit.', issue.number, () => runChecks(repo, branch, base, commands)) : undefined
  // What failed is run on the base too: a check that was red before this change is the repo's, not the ticket's.
  const failed = (checks ?? []).filter((c) => !c.ok).map((c) => c.command)
  if (failed.length) {
    const there = await slow(repoKey, 'checks', 'Running what failed on the base branch too, to see whether it was failing before this change.', issue.number, () => baseRuns(repoKey, repo, base, failed))
    checks = checks!.map((c) => (!c.ok && there.get(c.command) === false ? { ...c, base: true } : c))
  }
  const changed = changedFrom(tryRun('git', ['diff', '--numstat', `${base}...${branch}`], repo.path) ?? '')
  const evidence = { criteria: settleChecks(mergeResults(criteria, [...marked.values()].map((m) => m.results)), checks ?? []), ...(checks ? { checks } : {}), changed, ...(outsideArea(changed.map((c) => c.file), areaOf(issue.body ?? '')) ? { outside: outsideArea(changed.map((c) => c.file), areaOf(issue.body ?? ''))! } : {}), ...(riskiest ? { riskiest } : {}) }
  const proof: Proof = { ...evidence, missing: missingFrom(evidence) }
  record({ repo: repoKey, kind: 'proof', issue: issue.number, by: 'runner', proof, detail: proof.missing.length ? `The proof is not complete: ${proof.missing.join('. ')}.` : 'The proof is complete.' })
  // No proof, no ready pull request: the same kind of rule as the gates.
  if (proof.missing.length && !unresolved) unresolved = `The team passed this ticket, but the proof is not complete, so it is a draft:\n\n${proof.missing.map((m) => `- ${m}`).join('\n')}`

  // A point that contradicts the ticket was built neither way: only a person can say which stands.
  const conflict = conflictText(points)
  if (conflict) unresolved = unresolved ? `${conflict}\n\n${unresolved}` : conflict
  const unsettled = openIn(points)
  if (unsettled.length) flags.push(`${unsettled.length === 1 ? 'Point' : 'Points'} ${unsettled.map((p) => p.n).join(', ')} of what was sent back ${unsettled.length === 1 ? 'has' : 'have'} no answer the reviewer confirmed. See "What was sent back".`)
  if (points.length) record({ repo: repoKey, kind: 'points', issue: issue.number, by: 'runner', points, detail: conflict ? conflict.split('\n')[0]! : `${points.length} point${points.length === 1 ? ' was' : 's were'} sent back: ${points.filter((p) => p.answer === 'done').length} done, ${points.filter((p) => p.answer === 'disagreed').length} disagreed with, ${points.filter((p) => !p.answer).length} with no answer.` })

  record({ repo: repoKey, kind: 'shipping', issue: issue.number, role: 'Manager' })
  say(conflict ? 'manager: a point that was sent back contradicts the ticket, leaving it for a person' : unresolved ? 'manager: out of send-backs, opening a draft pull request for a person' : 'manager: passed, opening the pull request')

  // Push with git hooks off. The hooks live in the repo, so an agent could
  // have edited them, and they would run its code on this machine outside the
  // sandbox. The checks already ran inside the sandbox, and CI runs them again.
  sh('git', ['-c', 'core.hooksPath=/dev/null', 'push', '--set-upstream', 'origin', `refs/heads/${branch}:refs/heads/${branch}`], repo.path)

  // Sections in the order the flow gives them, with early notes folded away at the end.
  const section = (st: Stage): string[] =>
    Object.values(st.prSections ?? {}).flatMap((heading) => {
      const text = sections.get(heading) ?? (used(st) ? undefined : `The manager did not assign the ${st.role.toLowerCase()} to this ticket.`)
      if (!text) return []
      return st.kind === 'note' ? [`<details><summary>${heading}</summary>`, '', text, '', '</details>', ''] : [`## ${heading}`, '', text, '']
    })
  const body = [
    unresolved ? `> **Not ready to merge.** ${unresolved.split('\n')[0]} The details are under "Unresolved" below.\n` : '',
    ...lookFirst(proof, { unchecked: [...unchecked.keys()].map((role) => `part of what the ${role.toLowerCase()} was to run: see "For you to check"`), boardLink: `http://127.0.0.1:${process.env.KILN_BOARD_PORT ?? 4180}/#ticket/${encodeURIComponent(repoKey)}/${issue.number}` }),
    ...criteriaTable(proof),
    ...pointsTable(points),
    ...section(build),
    ...(unresolved ? ['## Unresolved', '', unresolved, ''] : []),
    ...(unchecked.size ? ['## For you to check', '', 'Nothing failed, but the team could not run these. Check them before you merge.', '', ...[...unchecked].flatMap(([role, note]) => [`### From the ${role.toLowerCase()}`, '', note, '']), ''] : []),
    ...flow.slice(BUILD_AT + 1).flatMap(section),
    '## How the team handled it',
    '',
    `- **${MANAGER_TITLE}:** ${teamLine}. ${plan.why}`,
    `- **Built by:** ${builder}`,
    ...(sendBacks.length ? sendBacks.map((s) => `- **Sent back:** ${s}`) : ['- **Sent back:** never']),
    ...(again ? ['- **Second try:** a person sent this ticket back to the team after it was handed over.'] : []),
    ...flags.map((f) => `- **Note:** ${f}`),
    ...(unchecked.size ? [`- **Not checked:** the ${[...unchecked.keys()].join(' and ').toLowerCase()} could not run part of this. See "For you to check".`] : []),
    `- **Method:** ${pack.title}`,
    '',
    ...flow.slice(0, BUILD_AT).filter(used).flatMap(section),
    `Closes #${issue.number}`,
    '',
    ...(on?.stackOn ? [`**Stacked on ${on.stackOn.pr}.** This pull request is based on that one's branch, so it shows only its own changes. Merge that one first; GitHub then points this one at \`${baseOf(repo, issue.body)}\`.`, ''] : []),
    ...(on?.notes.filter((n) => n.startsWith('This ticket relies on')).map((n) => `**Relies on unmerged work in another repo.** ${n.split('. Build against')[0]}. Built against the agreed contract.`) ?? []),
    ...(on?.notes.some((n) => n.startsWith('This ticket relies on')) ? [''] : []),
    ...(liveLine ? [`**Live backend.** ${liveLine}`, ''] : []),
    'Built unattended by the Kiln team (agents). It has not been checked by a person.',
    '',
    '🤖 Generated with [Claude Code](https://claude.com/claude-code)'
  ].join('\n')
  const bodyFile = join(tmpdir(), `kiln-pr-${process.pid}-${issue.number}.md`)
  writeFileSync(bodyFile, body)
  if (again) {
    // The pull request is already there: bring it up to date, and take it out of draft if the team now passes it.
    const pr = String(again.pr.number)
    gh.editPullRequestBody(repo.github, pr, bodyFile)
    record({ repo: repoKey, kind: 'pr', issue: issue.number, role: 'Manager', detail: again.pr.url })
    if (unresolved) {
      // A pull request that was ready and now is not goes back to the person's side of the board.
      try { gh.swapLabel(repo.github, issue.number, READY_LABEL, HANDBACK_LABEL) } catch { /* the label was not there to move */ }
      track(issue.card, 'comment', [`The Kiln team tried GitHub ticket #${issue.number} "${issue.title}" again and it is still NOT ready to merge: ${again.pr.url}`, unresolved.split('\n')[0]!])
      return `${again.pr.url} (second try: still needs a person)`
    }
    gh.markReady(repo.github, pr)
    gh.swapLabel(repo.github, issue.number, HANDBACK_LABEL, READY_LABEL)
    track(issue.card, 'comment', [`The Kiln team tried GitHub ticket #${issue.number} "${issue.title}" again and passed it: ${again.pr.url}`, 'It was built and checked by agents and has not been checked by a person.'])
    return `${again.pr.url} (second try: passed)`
  }
  return ship(repoKey, repo, issue, {
    base: on?.stackOn?.branch ?? baseOf(repo, issue.body),
    sha: sh('git', ['rev-parse', '--verify', `refs/heads/${branch}`], repo.path),
    title: issue.title,
    body,
    ...(unresolved ? { unresolved } : {}),
    teamLine,
    sendBacks: sendBacks.length,
    at: new Date().toISOString()
  })
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

const args = parseArgs(process.argv.slice(2))
if (!args.repoKey) {
  // Every repo in turn, each in its own run. A ticket waiting on one in another repo is skipped until that one is merged,
  // so a feature spread over several repos builds in the order its blockers set, over as many runs as that takes.
  const keys = Object.keys(repos)
  if (keys.length === 0) fail('No repos yet. Add one on the board\'s Repos page.')
  // A repo with a priority ticket ready goes before the others.
  const urgent = (key: string) => gh.hasOpenIssueLabelled(repos[key]!.github, [READY_LABEL, PRIORITY_LABEL])
  const front = new Set(keys.filter(urgent))
  keys.sort((a, b) => Number(front.has(b)) - Number(front.has(a)))
  let worst = 0
  const child = (key: string, more: string[]) => {
    const done = spawnSync(process.execPath, [...process.execArgv, process.argv[1]!, key, ...more], { cwd: HERE, stdio: 'inherit', env: args.everything ? { ...process.env, KILN_STARTED_BY: 'Run everything' } : process.env })
    worst = Math.max(worst, done.status ?? 1)
    console.log('')
  }
  if (!args.everything) {
    for (const key of keys) child(key, process.argv.slice(2))
    process.exit(worst)
  }

  // Everything: pass after pass over the repos until one finds nothing to do. A ticket built in one repo frees a
  // ticket in another on the next pass, and a ticket the team handed back gets one more try.
  const me = gh.login()
  const flags = ['--max', String(args.maxGiven ? args.max : 50), ...(args.retry ? ['--retry'] : [])]
  const triedAgain = new Set<string>()
  for (const line of liveLogin() ? await ensureUp() : []) console.log(`local backend: ${line}`)
  const backendUp = await gatewayUp()
  for (let pass = 1; pass <= 12; pass++) {
    console.log(`Everything, pass ${pass}`)
    let did = false
    for (const key of keys) {
      const r = repos[key]!
      tryRun('git', ['fetch', '--quiet', 'origin', r.baseBranch], r.path)
      // Second tries first: what they finish frees the tickets waiting behind them.
      const back = gh.openIssuesAssigned(r.github, HANDBACK_LABEL, me)
      for (const i of back.filter((x) => !x.pull_request)) {
        const id = `${key}#${i.number}`
        if (triedAgain.has(id)) continue
        triedAgain.add(id)
        if (!(gh.hasPullRequest(r.github, branchFor(i.number), 'open') ?? false)) continue
        // The same thing stopped it twice, or it waits on a decision: another round as it is would end the same way.
        const stop = stopOf(readEvents().filter((e) => e.repo === key && e.issue === i.number))
        if (!worthAnotherTry(stop)) {
          console.log(`  ${key} #${i.number}: no further try, because ${stop!.kind === 'decision' ? 'it waits on a decision that is yours' : `it has stopped ${stop!.times} times for the same reason`}: ${stop!.reason}`)
          continue
        }
        // With a local backend set up but not answering, a second try would stop where the first did.
        if (r.browser && liveFor(key) && liveLogin() && !backendUp) {
          console.log(`  ${key} #${i.number}: no second try, because the local backend is not answering`)
          continue
        }
        did = true
        child(key, ['--issue', String(i.number), '--again'])
      }
      await assignWork(key, r, me, false)
      if (findWork(r, me, undefined, args.retry).ready.length > 0) {
        did = true
        child(key, flags)
      }
    }
    if (!did) {
      console.log('Everything: nothing left that the team can do. What remains is waiting for you.')
      break
    }
  }
  process.exit(worst)
}
const repo = repoOrFail(args.repoKey)
const broken = flowProblems(flow, packDir)
if (broken.length) fail(`The flow in kiln.config.json has problems:\n${broken.map((b) => `  - ${b}`).join('\n')}`)
if (!existsSync(join(repo.path, '.git'))) fail(`${repo.path} is not a git checkout`)

console.log(`Kiln: ${args.repoKey} (${repo.github}), base ${repo.baseBranch}, label ${READY_LABEL}, assigned to you`)
sh('git', ['fetch', '--quiet', 'origin', repo.baseBranch], repo.path)

if (args.checkSandbox) {
  ensureIgnored(repo)
  console.log('Running install and checks inside the sandbox, with no agent ...')
  const results = await checkSandbox(repo)
  for (const r of results) {
    console.log(`  ${r.ok ? 'ok    ' : 'FAILED'} ${r.kind === 'claude' ? 'the claude command' : `${r.kind}: ${r.command}`}`)
    if (r.tail) console.log(r.tail.replace(/^/gm, '           '))
  }
  // One line a program can read: the board uses it when it sets a repo up.
  console.log(`KILN-SANDBOX-RESULT ${JSON.stringify(results)}`)
  const ok = results.length > 0 && results.every((r) => r.ok)
  console.log(ok ? 'Sandbox check passed: install, checks and the claude command all work inside it, on the base branch.' : 'Sandbox check FAILED. A check that fails here fails before any agent has changed a line: fix it on the base branch, or take it off the repo\'s checks.')
  process.exit(ok ? 0 : 1)
}

// Taking pictures is a job of its own: it changes nothing, so it does not catch up on merges or touch the tracker.
if (args.show) {
  if (!args.issue) fail('--show needs --issue <number>.')
  await showTicket(args.issue)
  process.exit(0)
}

const me = gh.login()
// A run that only catches up on merges is started by the board on its own, often: it leaves no record of itself.
if (!args.dryRun && !args.sync) {
  beginRun()
  record({ repo: args.repoKey, kind: 'run', by: process.env.KILN_STARTED_BY ? 'person' : 'runner', detail: args.issue ? `Ticket #${args.issue}${args.again ? ', again' : ''}` : `Up to ${args.max} ready ticket${args.max === 1 ? '' : 's'}` })
  // Whatever way the run ends, the log says that it did.
  process.on('exit', (code) => record({ repo: args.repoKey, kind: 'ran', by: 'runner', verdict: code === 0 ? 'ok' : code === 130 ? 'stopped' : 'failed' }))
}
// Started from the board, a run does no housekeeping: the board has it done in the background when it sees the
// change on GitHub, so the ticket you clicked never waits for it.
const tidied = process.env.KILN_TIDY === 'done' && !args.sync
if (!tidied) await slow(args.repoKey, 'merges', 'Catching up on pull requests merged since the last run.', undefined, () => syncMerged(args.repoKey, repo, args.dryRun))
if (args.sync) {
  // The other half of the housekeeping: the manager decides who does the tickets labelled for a person.
  await assignWork(args.repoKey, repo, me, false)
  clearKept(repo)
  await prepareAhead(args.repoKey, repo, me)
  await Promise.all(trackerUpdates)
  process.exit(0)
}

// ---------------------------------------------------------------------------
// Showing a ticket: no building, no pull request. One agent runs the app as the
// ticket's branch built it and saves screenshots for the board to show.
// ---------------------------------------------------------------------------

async function showTicket(number: number): Promise<void> {
  if (!repo.browser) fail(`${args.repoKey} is not set up with a browser, so there is no screen to show.`)
  const template = promptPath('show.md')
  if (!existsSync(template)) fail('This pack has no prompts/show.md, so it cannot take screenshots.')
  const i = gh.issue(repo.github, number)
  const branch = branchFor(number)
  const merged = gh.hasPullRequest(repo.github, branch, 'merged') ?? false
  // Merged work is on the base branch. Unmerged work is on the ticket's branch as it was pushed.
  if (!merged && tryRun('git', ['fetch', '--quiet', 'origin', branch], repo.path) === undefined) fail(`#${number} has not been built yet: there is no ${branch} on GitHub.`)
  const from = merged ? `origin/${repo.baseBranch}` : `origin/${branch}`
  const waits = i.state === 'open' ? blockers(repo, i, i.body ?? '') : { notes: [] }
  const relies = 'reason' in waits ? [] : (waits.relies ?? [])
  const issue: Issue = { number, title: i.title, body: i.body ?? '', url: i.html_url }
  const say = (message: string) => console.log(`  [#${number}] ${message}`)
  const dir = join(SHOTS, args.repoKey, String(number))
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })

  ensureIgnored(repo)
  const scratch = `kiln/show-${number}`
  const tidy = () => {
    // An app the photographer started and did not stop runs from this throwaway copy: nothing else does.
    tryRun('pkill', ['-f', worktreeFor(repo, scratch)])
    tryRun('git', ['worktree', 'remove', '--force', worktreeFor(repo, scratch)], repo.path)
    tryRun('git', ['branch', '-D', scratch], repo.path)
  }
  tidy()
  say(`showing ${from}`)
  const sandbox = await openSandbox(repo, scratch, [repo.install, BROWSER_INSTALL].filter(Boolean).join(' && '), from)
  let release = () => {}
  let browser = browserNote(repo)
  let live = false
  let env: Record<string, string> = {}
  try {
    const login = liveFor(args.repoKey) ? liveLogin() : undefined
    if (login && existsSync(promptPath('browser-live.md'))) {
      for (const line of await ensureUp()) say(`local backend: ${line}`)
      if (await gatewayUp()) {
        const lent = await borrow(relies.map((r) => ({ key: r.key, repo: repos[r.key]!, issue: r.issue, branch: r.branch })))
        for (const line of lent.lines) say(`live backend: ${line}`)
        const free = repo.liveUrl ? await holdAddress(repo.liveUrl) : () => {}
        release = () => (free(), lent.release())
        browser = liveNote(readFileSync(promptPath('browser-live.md'), 'utf8'), lent.lines, repo.liveUrl)
        env = login
        live = true
      } else say('the local backend is not answering; the pictures will use stubbed replies')
    } else say('no local backend or no saved sign-in; the pictures will use stubbed replies')
    const text = readFileSync(template, 'utf8')
    const all = { ISSUE_NUMBER: String(number), ISSUE_TITLE: i.title, ISSUE_BODY: i.body || '(The ticket has no description.)', PARENT_SPEC: ticketContext(repo, issue).parentSpec, BROWSER: browser, BASE_REF: merged ? `${from}~1` : `origin/${repo.baseBranch}` }
    say('Photographer started')
    const result = await sandbox.run({ name: `show-${number}`, agent: claudeCode(MODEL, { env: { ...loadAgentEnv(), ...browserEnv(repo), KILN_SHOTS: dir, ...env } }), promptFile: template, promptArgs: Object.fromEntries(Object.entries(all).filter(([key]) => text.includes(`{{${key}}}`))), maxIterations: 1 })
    const count = saveShots(dir, result.stdout, { from, live, by: 'Photographer' }, true)
    say(count ? `${count} screenshot(s) saved: ${dir}` : 'no screenshots could be taken; the note on the card says why')
  } finally {
    release()
    await sandbox.close().catch(() => {})
    tidy()
  }
}

/**
 * Once every ticket of a feature that builds has a pull request, read them all together against the spec. What is
 * found is kept for the person and put on the board. Nothing is sent back to the team from here.
 */
async function reviewFeature(repoKey: string, number: number): Promise<void> {
  const feature = featureOf(repoKey, number)
  if (!feature || feature.tickets.filter((t) => !t.check).length < 2) return
  const whole = gather(feature)
  if (!isWhole(whole) || featureReviewOf(feature.id)?.mark === markOf(whole)) return
  console.log(`  [#${number}] every ticket of "${feature.title}" that builds has a pull request: reviewing the feature as a whole`)
  const gate = flow[BUILD_AT + 1]
  const started = Date.now()
  const answer = await slow(repoKey, 'feature', `The ${(gate?.role ?? 'reviewer').toLowerCase()} is reading every pull request of "${inShort(feature.title)}" together.`, number, () => agents.study(reviewPrompt(whole), MODEL))
  const review = readReview(answer?.text, whole, new Date().toISOString())
  saveFeatureReviewOf(review)
  if (answer?.usage) record({ repo: repoKey, kind: 'staged', stage: gate?.id ?? 'review', role: gate?.role ?? 'Reviewer', ms: Date.now() - started, verdict: review.verdict === 'gaps' ? 'changes' : review.verdict === 'whole' ? 'pass' : 'none', usage: answer.usage, model: MODEL, by: 'agent', detail: `Review of the whole feature "${feature.title}".` })
  record({ repo: repoKey, kind: 'feature-review', issue: number, card: feature.id, role: gate?.role ?? 'Reviewer', by: 'agent', verdict: review.verdict, detail: review.verdict === 'gaps' ? `The review of the whole feature "${feature.title}" found ${review.findings.length} thing${review.findings.length === 1 ? '' : 's'} for you to read: ${review.findings.map((f) => f.title).join('; ')}.` : review.verdict === 'whole' ? `The review of the whole feature "${feature.title}" found nothing: the parts add up.` : `The feature "${feature.title}" could not be reviewed as a whole. ${inShort(review.summary)}` })
  console.log(`  [#${number}] feature review: ${review.verdict === 'gaps' ? `${review.findings.length} finding${review.findings.length === 1 ? '' : 's'}, kept for you on the board` : review.verdict === 'whole' ? 'nothing found' : 'could not be read'}`)
}

/** A handed-back ticket to send round again: it must be yours, open, and have its pull request and branch. */
function findAgain(number: number): { issue: Issue; again: Again } {
  const i = gh.issue(repo.github, number)
  if (i.state !== 'open') fail(`#${number} is closed.`)
  if (!(i.assignees ?? []).some((a) => a.login === me)) fail(`#${number} is not assigned to you (${me}).`)
  const branch = branchFor(number)
  const prs = gh.discussedPullRequests(repo.github, branch)
  if (!prs[0]) fail(`#${number} has no open pull request from ${branch}, so there is no earlier try to go on from. Build it with --issue ${number} alone.`)
  const waits = blockers(repo, i, i.body ?? '')
  if ('reason' in waits) fail(`#${number} cannot go again yet: ${waits.reason}`)
  if (waits.notes.length) ahead.set(number, waits)
  // Work from what is on GitHub, unless this machine has commits that were never pushed.
  sh('git', ['fetch', '--quiet', 'origin', branch], repo.path)
  const local = tryRun('git', ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], repo.path)
  if (args.dryRun) {
    // Look, but leave the local branch where it is.
  } else if (local === undefined || tryRun('git', ['merge-base', '--is-ancestor', branch, `origin/${branch}`], repo.path) !== undefined) tryRun('git', ['branch', '--force', branch, `origin/${branch}`], repo.path)
  const body = i.body ?? ''
  return {
    issue: { number, title: i.title, body, url: i.html_url, card: cardOf(body), priority: false },
    again: {
      pr: { number: prs[0].number, url: prs[0].url, body: prs[0].body, comments: [...prs[0].comments, ...(prs[0].reviews ?? []).filter((r) => r.body.trim())].map((c) => `${c.author.login}: ${c.body}`).join('\n\n') },
      raised: raisedFrom(prs[0], gh.lineComments(repo.github, prs[0].number))
    }
  }
}
const second = args.again ? findAgain(args.issue!) : undefined
// The manager goes through the tickets labelled for a person first: what the team can do joins the queue.
if (!second && args.issue === undefined && !tidied) await slow(args.repoKey, 'handbacks', 'The manager is deciding who does the tickets labelled for a person.', undefined, () => assignWork(args.repoKey, repo, me, args.dryRun))
const { ready, skipped } = second ? { ready: [second.issue], skipped: [] } : await slow(args.repoKey, 'finding', 'Finding the tickets that are ready.', undefined, () => findWork(repo, me, args.issue, args.retry))
for (const s of skipped) console.log(`  skip #${s.number} ${s.title} (${s.reason})`)
// Why a ticket was left is kept, once per reason: the same answer on every run would only fill the log.
if (!args.dryRun && skipped.length) {
  const before = new Map(readEvents().filter((e) => e.repo === args.repoKey && e.kind === 'skipped').map((e) => [e.issue, e.detail]))
  for (const s of skipped) if (before.get(s.number) !== s.reason) record({ repo: args.repoKey, kind: 'skipped', issue: s.number, by: 'runner', detail: s.reason })
}
const batch = ready.slice(0, args.max)
if (second) console.log(`  again #${second.issue.number} ${second.issue.title} -> ${branchFor(second.issue.number)}, on the work it already has (${second.again.pr.url})`)
for (const i of second ? [] : batch) console.log(`  pick ${i.priority ? 'FIRST ' : ''}#${i.number} ${i.title} -> ${branchFor(i.number)}${ahead.get(i.number)?.stackOn ? `, on top of #${ahead.get(i.number)!.stackOn!.issue}'s unmerged work` : ahead.has(i.number) ? ', against unmerged work in another repo' : ''}`)
if (ready.length > batch.length) console.log(`  ${ready.length - batch.length} more ready issue(s) left for the next run (--max ${args.max})`)
if (batch.length === 0) console.log('  Nothing to pick up.')

if (args.dryRun) {
  console.log('Dry run: no agent started, nothing changed.')
  process.exit(0)
}
if (batch.length === 0) {
  await Promise.all(trackerUpdates)
  process.exit(0)
}

const agentEnv = loadAgentEnv()
if (Object.keys(agentEnv).length === 0) {
  fail(`No Claude login found. Copy .env.example to .env in ${KILN_HOME} and fill in one of: ${AGENT_KEYS.join(', ')}`)
}
ensureIgnored(repo)

console.log(`\nMethod: ${pack.title}. Flow: ${flow.map((s) => s.station + (s.optional ? '?' : '')).join(' -> ')} (? = the manager may skip it).`)
console.log(`Up to ${PARALLEL} tickets at once, at most ${MAX_SEND_BACKS} send-backs each.`)
console.log('Agents take several minutes each and print little here. Leave it running.')
console.log(`Watch on the board (bun run board), or: tail -f ${join(repo.path, '.sandcastle', 'logs')}/*.log\n`)

let failures = 0
const queue = [...batch]
const taken = new Set<number>()
let active = 0
/** Set when a ticket finishes: one waiting on it may now be ready, so look again. */
let finished = false
function take(): Issue | undefined {
  // A ticket built in this run unblocks the next one in its chain, so the run carries on down the chain up to its limit.
  if (queue.length === 0 && finished && !second && args.issue === undefined && taken.size < args.max) {
    finished = false
    const more = findWork(repo, me, undefined, args.retry).ready.filter((i) => !taken.has(i.number)).slice(0, args.max - taken.size)
    for (const i of more) console.log(`  pick #${i.number} ${i.title} -> ${branchFor(i.number)}, now that what it waited on is built`)
    queue.push(...more)
  }
  const issue = queue.shift()
  if (issue) taken.add(issue.number)
  return issue
}
async function developer(worker: number): Promise<void> {
  for (;;) {
    // The plan's own limit, or today's: nothing new starts. Work in hand has finished its stage by now.
    const held = pausedUntil(readEvents()) ? `Claude's own limit was reached. The factory starts again by itself at ${new Date(pausedUntil(readEvents())!).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.` : dailyStop(readEvents(), LIMITS, MODEL)
    if (held && queue.length) {
      for (const i of queue.splice(0)) {
        console.log(`  leave #${i.number}: ${held}`)
        record({ repo: args.repoKey, kind: 'skipped', issue: i.number, by: 'runner', detail: held })
      }
    }
    const issue = held ? undefined : take()
    if (!issue) {
      // Nothing now, but a ticket still being built may free another.
      if (active === 0) return
      await new Promise((resolve) => setTimeout(resolve, 5000))
      continue
    }
    active++
    console.log(`  [#${issue.number}] ${issue.title} -> ${flow[BUILD_AT]!.role} ${worker}`)
    try {
      const result = await workTicket(args.repoKey, repo, issue, agentEnv, worker, second?.again)
      console.log(`  [#${issue.number}] result: ${result}`)
      // The work may have completed its feature. A review that fails never fails the ticket.
      if (/^https?:/.test(result)) await reviewFeature(args.repoKey, issue.number).catch((error: unknown) => record({ repo: args.repoKey, kind: 'fallback', issue: issue.number, by: 'runner', detail: `The feature could not be reviewed as a whole: ${inShort(error instanceof Error ? error.message : String(error))}`, did: 'Each pull request still has its own review.', act: false }))
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const limit = planLimit(`${message}\n${error instanceof Error ? (error.stack ?? '') : ''}`)
      if (error instanceof OverLimit) {
        // Over the limit for one ticket: it goes to the person with what it used and where it stopped.
        handBack(repo, issue, message)
        record({ repo: args.repoKey, kind: 'handback', issue: issue.number, role: 'Manager', by: 'runner', detail: message })
        console.log(`  [#${issue.number}] stopped: ${message}`)
        continue
      }
      if (limit) {
        // The plan's own limit is a pause, not a failure: the ticket keeps its work and its send-backs.
        const when = new Date(limit.until).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
        record({ repo: args.repoKey, kind: 'paused', issue: issue.number, by: 'runner', until: limit.until, detail: `Claude's own limit was reached. ${limit.guessed ? `It gave no time, so the factory tries again at ${when}` : `It lifts at ${when}, and the factory starts again by itself then`}. Nothing failed.`, error: message.slice(0, 2000) })
        console.log(`  [#${issue.number}] paused until ${when}: Claude's own limit was reached`)
        continue
      }
      failures++
      record({ repo: args.repoKey, kind: 'failed', issue: issue.number, by: 'runner', detail: message, act: true, ...(error instanceof Error && error.stack ? { error: error.stack } : {}) })
      console.error(`  [#${issue.number}] failed: ${message}`)
      console.error(`  [#${issue.number}] The branch ${branchFor(issue.number)} may exist locally; inspect it, then delete it to let the factory retry.`)
    } finally {
      active--
      finished = true
    }
  }
}
await Promise.all(Array.from({ length: Math.min(PARALLEL, args.max) }, (_, i) => developer(i + 1)))
await Promise.all(trackerUpdates)
process.exit(failures > 0 ? 1 : 0)
