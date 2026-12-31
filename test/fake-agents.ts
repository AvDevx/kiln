// Stand-in agents for the tests: no Claude and no sandbox. A script, read from
// a JSON file, says what each stage's agent does when the runner starts it.
// What the runner asked for is written to a second JSON file after every call.

import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tellAsked, type Agents } from '../agents.ts'

/** What a scripted agent does in one session. Each text is printed in the output tag the role prompts ask for. */
export interface Step {
  /** A handoff note, as the architect and the UI designer write. */
  note?: string
  /** Make one commit on the ticket's branch. */
  commit?: boolean
  /** The developer's summary. */
  summary?: string
  /** A gate's verdict. */
  verdict?: 'pass' | 'changes' | 'unchecked'
  findings?: string
  /** A gate's result for each acceptance criterion, a line each: "1 | met | how". */
  criteria?: string
  /** The reviewer's riskiest part. */
  riskiest?: string
  /** What came of each point a person sent back, a line each: "1 | done | how". */
  points?: string
  /** Say it cannot go on, and why. */
  blocked?: string
  /** Tool calls the agent makes before it answers, as the runner hears of them while it works. */
  steps?: string[]
  /** Milliseconds to take over each step, for watching a run on the board. Left out: no time at all. */
  pace?: number
  /** The session itself fails: the run rejects with this message. */
  fail?: string
  /** What the session reports it used, as the real one does when it ends. */
  usage?: { in: number; out: number; cacheRead?: number; cacheWrite?: number }
  /** The designer writes this clickable page into the folder it was given. */
  design?: string
}

export interface AgentScript {
  /** What each question to the manager reports it used. */
  managerUsage?: { in: number; out: number; cacheRead: number; cacheWrite: number }
  /** The manager's answer to every question, as it would print it. Left out: it asks for the whole team. */
  manager?: string
  /** The answer to the review of a whole feature, as it would print it. Left out: it finds nothing. */
  featureReview?: string
  /** By stage id. A list is one step per time the stage runs; the last one is repeated. */
  stages: Record<string, Step | Step[]>
}

export interface AgentLog {
  /** How many questions the manager was asked. */
  asked: number
  /** Every sandbox that was started. */
  /** `installed`: the repo's packages were installed for it. `reused`: it took over a working copy kept from before. */
  sandboxes: { branch: string; baseBranch?: string; installed: boolean; reused: boolean }[]
  /** Every agent session that was run, in order. */
  /** How many times the runner ran the repo's checks itself, with no agent. */
  checked?: number
  /** `design`: the design folder the session was given to read. `featureNote`: it was told of its feature's approved design. */
  /** `given`: the feedback, the sent-back points and the note on the wider feature the session was handed, when it was. */
  runs: { name: string; stage: string; branch: string; resumed?: string; design?: string; featureNote?: boolean; given?: Record<string, string> }[]
  /** The prompt of each review of a whole feature. */
  studied?: string[]
}

const tag = (name: string, value: string | undefined) => (value === undefined ? [] : [`<${name}>\n${value}\n</${name}>`])

export function fakeAgents(scriptFile: string, logFile: string): Agents {
  const script = JSON.parse(readFileSync(scriptFile, 'utf8')) as AgentScript
  // A run that follows an earlier one in the same test adds to its log.
  const log: AgentLog = existsSync(logFile) ? (JSON.parse(readFileSync(logFile, 'utf8')) as AgentLog) : { asked: 0, sandboxes: [], runs: [] }
  const save = () => writeFileSync(logFile, JSON.stringify(log, null, 2))
  /** How many times each stage has run in this process, to pick its next step. */
  const times = new Map<string, number>()

  return {
    async ask() {
      log.asked++
      save()
      if (script.managerUsage) tellAsked(script.managerUsage)
      return script.manager ?? '{"check": false, "why": "The scripted manager put the whole team on it."}'
    },

    async study(prompt) {
      log.studied = [...(log.studied ?? []), prompt]
      save()
      return { text: script.featureReview ?? '{"verdict": "whole", "summary": "The parts add up.", "findings": []}', usage: { in: 10, out: 5, cacheRead: 0, cacheWrite: 0 } }
    },

    async createSandbox(options, keep = false) {
      const cwd = options.cwd ?? process.cwd()
      const { branch } = options
      const git = (args: string[], at = cwd) => execFileSync('git', args, { cwd: at, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
      // Where Sandcastle puts a branch's working copy, which the runner counts on.
      const worktreePath = join(cwd, '.sandcastle', 'worktrees', branch.replaceAll('/', '-'))
      let exists = true
      try {
        git(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`])
      } catch {
        exists = false
      }
      // As Sandcastle does: a working copy left on disk for the branch is used as it was left.
      const reused = existsSync(worktreePath)
      if (!reused) git(exists ? ['worktree', 'add', '--quiet', worktreePath, branch] : ['worktree', 'add', '--quiet', '-b', branch, worktreePath, options.baseBranch ?? 'HEAD'])
      // The runner's own run of the checks is a plain command in the working copy, with no agent: run it for real.
      const hook = options.hooks?.sandbox?.onSandboxReady?.[0]?.command ?? ''
      if (hook.includes('KILN-STEP')) {
        execFileSync('sh', ['-c', hook], { cwd: worktreePath, stdio: 'ignore' })
        log.checked = (log.checked ?? 0) + 1
        save()
        return { worktreePath, async run() { throw new Error('No agent runs in the sandbox that runs the checks.') }, async close() {} }
      }
      log.sandboxes.push({ branch, baseBranch: options.baseBranch, installed: Boolean(options.hooks?.sandbox?.onSandboxReady?.length), reused })
      save()

      return {
        worktreePath,
        async run(run) {
          const name = run.name ?? ''
          // The runner names a session after its stage: "review-12-r2".
          const stage = name.split('-')[0]!
          const env = (run.agent as { env?: Record<string, string> } | undefined)?.env
          const handed = ((run as { promptArgs?: Record<string, string> }).promptArgs ?? {}) as Record<string, string>
          const given = Object.fromEntries(['FEEDBACK', 'POINTS', 'FEATURE'].filter((k) => handed[k] !== undefined).map((k) => [k, handed[k]!]))
          log.runs.push({ name, stage, branch, ...(Object.keys(given).length ? { given } : {}), ...(run.resumeSession ? { resumed: run.resumeSession } : {}), ...(env?.KILN_DESIGN ? { design: env.KILN_DESIGN } : {}), ...(/for the whole feature/.test(JSON.stringify((run as { promptArgs?: unknown }).promptArgs ?? '')) ? { featureNote: true } : {}) })
          save()
          const steps = [script.stages[stage] ?? []].flat()
          const turn = times.get(stage) ?? 0
          times.set(stage, turn + 1)
          const step = steps[Math.min(turn, steps.length - 1)]
          if (!step) throw new Error(`The test's script says nothing for the stage "${stage}" (session ${name})`)
          for (const text of step.steps ?? []) {
            if (step.pace) await new Promise((r) => setTimeout(r, step.pace))
            if (step.pace && run.logging?.type === 'file') run.logging.onAgentStreamEvent?.({ type: 'text', message: `Next I will ${text.toLowerCase()}, to see where this stands.`, iteration: 1, timestamp: new Date() })
            if (run.logging?.type === 'file') run.logging.onAgentStreamEvent?.({ type: 'toolCall', name: text.split(' ')[0]!, formattedArgs: text.split(' ').slice(1).join(' '), iteration: 1, timestamp: new Date() })
          }
          if (step.pace) await new Promise((r) => setTimeout(r, step.pace))
          if (step.fail !== undefined) throw new Error(step.fail)
          const out = (run.agent as { env?: Record<string, string> } | undefined)?.env?.KILN_DESIGN_OUT
          if (step.design !== undefined && out) writeFileSync(join(out, 'design.html'), `${step.design}\n<!-- drawn in ${name} -->`)
          const commits: { sha: string }[] = []
          if (step.commit) {
            // A second try of the same ticket runs a session of the same name: its work must still differ, to be a commit.
            writeFileSync(join(worktreePath, `${name}.txt`), `Work by the scripted ${stage} agent.\n${existsSync(join(worktreePath, `${name}.txt`)) ? `Again, ${Date.now()}.\n` : ''}`)
            git(['add', '-A'], worktreePath)
            git(['commit', '--quiet', '-m', `${name}: scripted work`], worktreePath)
            commits.push({ sha: git(['rev-parse', 'HEAD'], worktreePath) })
          }
          if (step.usage && run.logging?.type === 'file') run.logging.onAgentStreamEvent?.({ type: 'raw', line: JSON.stringify({ type: 'result', usage: { input_tokens: step.usage.in, output_tokens: step.usage.out, cache_read_input_tokens: step.usage.cacheRead ?? 0, cache_creation_input_tokens: step.usage.cacheWrite ?? 0 } }), iteration: 1, timestamp: new Date() } as never)
          const stdout = [...tag('note', step.note), ...tag('summary', step.summary), ...tag('verdict', step.verdict), ...tag('findings', step.findings), ...tag('criteria', step.criteria), ...tag('riskiest', step.riskiest), ...tag('points', step.points), ...tag('blocked', step.blocked)].join('\n')
          return { stdout, commits, sessionId: `session-of-${name}` }
        },
        async close() {
          // The working copy goes, unless it is kept; the branch and its commits stay.
          if (!keep) git(['worktree', 'remove', '--force', worktreePath])
        }
      }
    }
  }
}
