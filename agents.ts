// Every way the runner reaches a real Claude, in one place.
//
// The runner and the manager start agents through the `agents` object exported
// here. The real implementation below starts a Sandcastle sandbox for a team
// member, and the `claude` command line tool for the manager's short
// questions. A test can put a stand-in in its place with `useAgents`.
//
// Not through here: the tracker updater (tracker.ts) and the grilling and
// onboarding sessions, which the runner does not start for a ticket.

import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import { createSandbox, createWorktree, type CreateSandboxOptions, type SandboxRunOptions } from '@ai-hero/sandcastle'

/** What one agent session left behind. */
export interface AgentRun {
  /** Everything the agent printed. The runner reads the output tags from it. */
  stdout: string
  /** The commits the agent made on the branch. */
  commits: { sha: string }[]
  /** The session's log on this machine, when one was kept. */
  logFilePath?: string
  /** Claude's id for the session, to carry on from it later. */
  sessionId?: string
}

/** A working copy of a repo on a branch of its own, where agents run one after another. */
export interface AgentSandbox {
  /** The working copy on this machine. */
  worktreePath: string
  /** Run one agent session. Rejects when the session cannot be run. */
  run(options: SandboxRunOptions): Promise<AgentRun>
  /** Take the sandbox down. The branch and its commits stay. */
  close(): Promise<unknown>
}

export interface Agents {
  /** One short question to Claude, with no tools. Undefined when Claude cannot be reached or says no. */
  ask(prompt: string): Promise<string | undefined>
  /**
   * One long question to Claude, with no tools, on the model the team works with: for reading a whole feature at
   * once. Undefined when Claude cannot be reached. Its usage comes back with the answer and is not told to `onAsked`.
   */
  study(prompt: string, model: string): Promise<{ text: string; usage?: { in: number; out: number; cacheRead: number; cacheWrite: number } } | undefined>
  /**
   * Start a sandbox on a branch, creating the branch and its working copy. Rejects.
   * With `keep`, closing the sandbox leaves the working copy on disk, and a later sandbox on the same branch uses it
   * as it was left, packages and all.
   */
  createSandbox(options: CreateSandboxOptions, keep?: boolean): Promise<AgentSandbox>
}

// ---------------------------------------------------------------------------
// The real ones: Sandcastle, and the claude command line tool with your own login.
// ---------------------------------------------------------------------------

let asked: (usage: { in: number; out: number; cacheRead: number; cacheWrite: number }) => void = () => {}
/** Be told what each short question to Claude used. */
export function onAsked(tell: typeof asked): void {
  asked = tell
}
/** Tell whoever listens what a question used. The stand-in calls this too. */
export const tellAsked = (usage: Parameters<typeof asked>[0]) => asked(usage)

/** The answer out of the claude command's JSON result, with its usage passed on. Output that is not that JSON is the answer as it stands. */
export function answerOf(out: string): string {
  try {
    const r = JSON.parse(out) as { result?: unknown; usage?: Record<string, number> }
    if (typeof r.result !== 'string') return out
    if (r.usage) asked({ in: r.usage.input_tokens ?? 0, out: r.usage.output_tokens ?? 0, cacheRead: r.usage.cache_read_input_tokens ?? 0, cacheWrite: r.usage.cache_creation_input_tokens ?? 0 })
    return r.result
  } catch {
    return out
  }
}

const real: Agents = {
  ask(prompt) {
    return new Promise((resolve) => {
      // Run from an empty folder with no tools allowed: the manager only reads
      // the text it is given.
      const child = spawn('claude', ['-p', prompt, '--model', 'sonnet', '--allowedTools', '', '--output-format', 'json'], { cwd: tmpdir(), stdio: ['ignore', 'pipe', 'ignore'] })
      let out = ''
      child.stdout.on('data', (d) => (out += String(d)))
      const timer = setTimeout(() => child.kill(), 120_000)
      child.on('error', () => {
        clearTimeout(timer)
        resolve(undefined)
      })
      child.on('exit', (code) => {
        clearTimeout(timer)
        resolve(code === 0 ? answerOf(out) : undefined)
      })
    })
  },
  study(prompt, model) {
    return new Promise((resolve) => {
      // The prompt can be far longer than a command line allows, so it goes in on standard input.
      const child = spawn('claude', ['-p', '--model', model, '--allowedTools', '', '--output-format', 'json'], { cwd: tmpdir(), stdio: ['pipe', 'pipe', 'ignore'] })
      let out = ''
      child.stdout.on('data', (d) => (out += String(d)))
      const timer = setTimeout(() => child.kill(), 15 * 60_000)
      child.on('error', () => {
        clearTimeout(timer)
        resolve(undefined)
      })
      child.on('exit', (code) => {
        clearTimeout(timer)
        if (code !== 0) return resolve(undefined)
        try {
          const r = JSON.parse(out) as { result?: unknown; usage?: Record<string, number> }
          resolve(typeof r.result === 'string' ? { text: r.result, ...(r.usage ? { usage: { in: r.usage.input_tokens ?? 0, out: r.usage.output_tokens ?? 0, cacheRead: r.usage.cache_read_input_tokens ?? 0, cacheWrite: r.usage.cache_creation_input_tokens ?? 0 } } : {}) } : { text: out })
        } catch {
          resolve({ text: out })
        }
      })
      child.stdin.on('error', () => {})
      child.stdin.end(prompt)
    })
  },
  async createSandbox(options, keep = false) {
    // A working copy made on its own outlives the sandbox that used it. Tried on a real repo: it is reused as left.
    const sandbox = keep
      ? await (await createWorktree({ branchStrategy: { type: 'branch', branch: options.branch, ...(options.baseBranch ? { baseBranch: options.baseBranch } : {}) }, ...(options.cwd ? { cwd: options.cwd } : {}), ...(options.copyToWorktree ? { copyToWorktree: options.copyToWorktree } : {}), ...(options.timeouts ? { timeouts: options.timeouts } : {}) })).createSandbox({ sandbox: options.sandbox, ...(options.hooks ? { hooks: options.hooks } : {}), ...(options.timeouts ? { timeouts: options.timeouts } : {}) })
      : await createSandbox(options)
    return {
      worktreePath: sandbox.worktreePath,
      async run(run) {
        const result = await sandbox.run(run)
        return { stdout: result.stdout, commits: result.commits, logFilePath: result.logFilePath, sessionId: result.iterations.at(-1)?.sessionId }
      },
      close: () => sandbox.close()
    }
  }
}

/** The agents in use. Read it where it is called, never keep a copy: it can be swapped. */
export let agents: Agents = real

/** Put other agents in place of the real ones, for a test. */
export function useAgents(impl: Agents): void {
  agents = impl
}
