// A whole factory in a throwaway folder, for one test: a Kiln home with its
// own config and state, a git repository with a bare one as its origin, a
// stand-in GitHub and scripted agents. Nothing here reaches the real Kiln
// folder, a real repo, GitHub or Claude.

import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { FactoryConfig } from '../../config.ts'
import type { FactoryEvent } from '../../state.ts'
import type { AgentLog, AgentScript, Step } from '../fake-agents.ts'
import type { FakeGitHubState, FakeIssue } from '../fake-github.ts'

const ENTRY = fileURLToPath(new URL('./run-with-stand-ins.ts', import.meta.url))

/** The name the test repo goes by in Kiln, on the stand-in GitHub, and its base branch. */
export const REPO_KEY = 'demo'
export const REPO = 'acme/demo'
export const BASE = 'main'
export const ME = 'me'

/** The shipped flow's stages, with a team small enough that one ticket is worked at a time. */
export const CONFIG: FactoryConfig = {
  pack: 'mattpocock',
  model: 'sonnet',
  labels: { ready: 'ready-for-agent', handBack: 'ready-for-human', priority: 'priority' },
  team: { developers: 1, sendBacks: 2, ticketsPerRun: 3 },
  flow: [
    { id: 'design', kind: 'note', role: 'Architect', prompt: 'design.md', station: 'Architecture', about: '', empty: '', desk: 1, optional: true, prSections: { note: 'Architecture note' } },
    { id: 'ui', kind: 'note', role: 'UI designer', prompt: 'ui-design.md', station: 'UI design', about: '', empty: '', desk: 1, optional: true, prSections: { note: 'UI design' } },
    { id: 'build', kind: 'build', role: 'Developer', prompt: 'implement.md', station: 'Building', about: '', empty: '', prSections: { summary: 'Summary' } },
    { id: 'review', kind: 'gate', role: 'Reviewer', prompt: 'review.md', station: 'Code review', about: '', empty: '', desk: 1, prSections: { findings: 'Review' } },
    { id: 'test', kind: 'gate', role: 'Tester', prompt: 'test.md', station: 'Testing', about: '', empty: '', desk: 1, optional: true, prSections: { findings: 'Evidence' } }
  ]
}

/** A script in which every agent does its job and every gate passes. */
export const everyonePasses = (): Record<string, Step> => ({
  design: { note: 'Build it behind the existing seam.' },
  ui: { note: 'One button, labelled Save.' },
  build: { commit: true, summary: 'Built it test-first.' },
  review: { verdict: 'pass', findings: 'Reads well.' },
  test: { verdict: 'pass', findings: 'Every criterion held.' }
})

/** A ticket ready for the team: open, labelled ready and assigned to the person running Kiln. */
export const readyTicket = (number: number, more: Partial<FakeIssue> = {}): FakeIssue => ({
  number,
  title: `Ticket ${number}`,
  body: `Do thing ${number}.`,
  state: 'open',
  labels: [CONFIG.labels.ready],
  assignees: [ME],
  comments: [],
  ...more
})

export interface RunResult {
  /** The runner's exit code. */
  code: number | null
  /** Everything the runner printed. */
  output: string
}

export interface Factory {
  /** The checkout the runner works on. */
  repoPath: string
  /** The folder that holds everything, and the environment the runner is started with. For starting other programs beside it. */
  dir: string
  env: Record<string, string | undefined>
  /** Start the runner with these arguments and wait for it to end. */
  run(args?: string[], more?: Record<string, string>): RunResult
  /** The stand-in GitHub as it is now. */
  github(): FakeGitHubState
  /** The test repo on the stand-in GitHub. */
  repo(): FakeGitHubState['repos'][string]
  /** The events the factory has recorded, oldest first. */
  events(): FactoryEvent[]
  /** The steps kept for one stage of one ticket, oldest first. */
  steps(issue: number, stage: string, round?: number): { ts: string; tool: string; text: string }[]
  /** What the runner asked of the agents. */
  agents(): AgentLog
  /** The branches on the repo's origin. */
  pushedBranches(): string[]
  /** Delete the folder. */
  cleanup(): void
}

export function makeFactory(setup: { issues: FakeIssue[]; stages?: AgentScript['stages']; manager?: string; checks?: string[]; limits?: { daily?: number; ticket?: number }; managerUsage?: AgentScript['managerUsage']; policy?: { closeCleanReports?: boolean; designApproval?: 'always' | 'careful' }; install?: string }): Factory {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kiln-test-')))
  const home = join(dir, 'home')
  const repoPath = join(dir, 'repo')
  const origin = join(dir, 'origin.git')
  const bin = join(dir, 'bin')
  const realCalls = join(dir, 'real-calls.log')
  const json = (file: string, value: unknown) => writeFileSync(file, JSON.stringify(value, null, 2))
  const read = <T>(file: string, otherwise: T): T => (existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as T) : otherwise)

  // Git with none of this machine's own settings: no signing, no hooks, a fixed author.
  const env: Record<string, string | undefined> = {
    ...process.env,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Kiln Test',
    GIT_AUTHOR_EMAIL: 'kiln-test@example.invalid',
    GIT_COMMITTER_NAME: 'Kiln Test',
    GIT_COMMITTER_EMAIL: 'kiln-test@example.invalid',
    // A real gh or claude started by mistake is caught by the guards below, which come first on the path.
    PATH: `${bin}${delimiter}${process.env.PATH ?? ''}`,
    KILN_HOME: home,
    KILN_TEST_DIR: dir,
    KILN_TEST_REAL_CALLS: realCalls,
    // The runner's own scratch files go with the rest when the folder is deleted.
    TMPDIR: join(dir, 'tmp'),
    KILN_SAY: undefined,
    KILN_STARTED_BY: undefined
  }
  const git = (args: string[], cwd: string) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

  // Kiln's home: the config, an agent credential that opens nothing, and no tracker.
  mkdirSync(home, { recursive: true })
  mkdirSync(join(dir, 'tmp'))
  json(join(home, 'kiln.config.json'), { ...CONFIG, ...(setup.limits ? { limits: setup.limits } : {}), ...(setup.policy ? { policy: setup.policy } : {}) })
  json(join(home, 'kiln.local.json'), { tracker: null, repos: { [REPO_KEY]: { github: REPO, path: repoPath, baseBranch: BASE, ...(setup.install ? { install: setup.install } : {}), ...(setup.checks ? { checks: setup.checks } : {}) } } })
  writeFileSync(join(home, '.env'), 'CLAUDE_CODE_OAUTH_TOKEN=not-a-real-token-for-tests\n')

  // The repo: one commit on the base branch, pushed to a bare repo that stands in for GitHub's copy.
  mkdirSync(repoPath, { recursive: true })
  git(['init', '--quiet', '--bare', '--initial-branch', BASE, origin], dir)
  git(['init', '--quiet', '--initial-branch', BASE], repoPath)
  writeFileSync(join(repoPath, 'README.md'), '# demo\n')
  git(['add', '-A'], repoPath)
  git(['commit', '--quiet', '-m', 'first commit'], repoPath)
  git(['remote', 'add', 'origin', origin], repoPath)
  git(['push', '--quiet', '--set-upstream', 'origin', BASE], repoPath)

  // Guards: stand-ins for the real command line tools that fail loudly and leave a trace.
  mkdirSync(bin, { recursive: true })
  for (const tool of ['gh', 'claude']) {
    writeFileSync(join(bin, tool), `#!/bin/sh\necho "${tool} $*" >> "$KILN_TEST_REAL_CALLS"\necho "TEST GUARD: the real ${tool} was started in a test: ${tool} $*" >&2\nexit 97\n`)
    chmodSync(join(bin, tool), 0o755)
  }

  json(join(dir, 'github.json'), { login: ME, repos: { [REPO]: { issues: setup.issues, pulls: [] } }, writes: [] } satisfies FakeGitHubState)
  json(join(dir, 'agents.json'), { manager: setup.manager, stages: setup.stages ?? {}, ...(setup.managerUsage ? { managerUsage: setup.managerUsage } : {}) } satisfies AgentScript)

  const github = () => read<FakeGitHubState>(join(dir, 'github.json'), { login: ME, repos: {}, writes: [] })
  return {
    repoPath,
    dir,
    env,
    run(args = [], more = {}) {
      const done = spawnSync(process.execPath, [ENTRY, REPO_KEY, ...args], { cwd: dir, env: { ...env, ...more }, encoding: 'utf8', timeout: 60_000 })
      const output = `${done.stdout ?? ''}${done.stderr ?? ''}`
      // Checked after every run, so a call site that slipped past the stand-ins fails the test that found it.
      if (existsSync(realCalls)) throw new Error(`The runner started a real command line tool:\n${readFileSync(realCalls, 'utf8')}\n${output}`)
      return { code: done.status, output }
    },
    github,
    repo: () => github().repos[REPO]!,
    events: () => (existsSync(join(home, 'state', 'events.jsonl')) ? readFileSync(join(home, 'state', 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as FactoryEvent) : []),
    steps: (issue, stage, round = 1) => {
      const file = join(home, 'state', 'steps', REPO_KEY, String(issue), `${stage}-r${round}.jsonl`)
      return existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { ts: string; tool: string; text: string }) : []
    },
    agents: () => read<AgentLog>(join(dir, 'agents-log.json'), { asked: 0, sandboxes: [], runs: [] }),
    pushedBranches: () => git(['for-each-ref', '--format=%(refname:short)', 'refs/heads'], origin).split('\n').filter(Boolean),
    cleanup: () => rmSync(dir, { recursive: true, force: true })
  }
}
