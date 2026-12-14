// Testing against a backend that runs on this machine.
//
// By default a browser test in the sandbox stubs every server call. With a
// `live` section in kiln.local.json, the tester can instead use the services
// your own dev runner keeps running behind a local gateway. Before the tester
// starts, Kiln asks that runner to run each backend the ticket relies on from
// the unmerged branch it relies on, and puts it back afterwards.
//
// What those services talk to is yours to know: if they use a shared database,
// the tester's clicks land there. The sign-in the tester uses comes from .env
// (KILN_LIVE_USER, KILN_LIVE_PASSWORD), which you fill in yourself.

import { execFileSync, spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { HERE, live, type RepoConfig } from './config.ts'

const LOGIN_KEYS = ['KILN_LIVE_USER', 'KILN_LIVE_PASSWORD']

/** The sign-in for the tester, from .env. Never printed, never written anywhere else. */
export function liveLogin(): Record<string, string> | undefined {
  const file = join(HERE, '.env')
  const env: Record<string, string> = {}
  if (existsSync(file)) {
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line)
      const value = match?.[2]?.replace(/^(['"])(.*)\1$/, '$2')
      if (match && LOGIN_KEYS.includes(match[1]!) && value) env[match[1]!] = value
    }
  }
  return LOGIN_KEYS.every((k) => env[k]) ? env : undefined
}

/** Whether this repo's tester may use the live backend at all. */
export function liveFor(repoKey: string): boolean {
  return Boolean(live?.gateway && live.repos?.includes(repoKey))
}

/** Something answers at the gateway. Any reply counts, a refusal included: it means the stack is up. */
export async function gatewayUp(): Promise<boolean> {
  if (!live?.gateway) return false
  try {
    await fetch(live.gateway, { signal: AbortSignal.timeout(4000) })
    return true
  } catch {
    return false
  }
}

function git(args: string[], cwd: string): string | undefined {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  } catch {
    return undefined
  }
}

export interface Switched {
  /** One line for the tester and the pull request: what is running, or why it is not. */
  line: string
  ok: boolean
  /** Put the service back on its own checkout and remove the working copy. */
  restore: () => void
}

/**
 * Run a backend from the unmerged branch a ticket relies on. The dev runner only accepts working copies in its
 * own folder inside the repo, so one is made there from the pushed branch, used, and removed afterwards.
 */
export function switchTo(backend: RepoConfig, backendKey: string, issue: number, branch: string): Switched {
  const use = live?.use ?? []
  const nothing = () => {}
  if (use.length === 0) return { ok: false, line: `${backendKey} was not switched: no "use" command is set under "live" in kiln.local.json.`, restore: nothing }
  const copy = join(backend.path, live?.worktrees ?? '.worktrees', `kiln-issue-${issue}`)
  git(['fetch', '--quiet', 'origin', branch], backend.path)
  const made = existsSync(copy) ? git(['checkout', '--quiet', '--detach', `origin/${branch}`], copy) : git(['worktree', 'add', '--quiet', '--detach', copy, `origin/${branch}`], backend.path)
  // Keep the working copy out of the backend's git status.
  const exclude = git(['rev-parse', '--git-path', 'info/exclude'], backend.path)
  const folder = `${(live?.worktrees ?? '.worktrees').replace(/\/$/, '')}/`
  if (exclude) {
    const file = exclude.startsWith('/') ? exclude : join(backend.path, exclude)
    const now = existsSync(file) ? readFileSync(file, 'utf8') : ''
    if (git(['check-ignore', '-q', copy], backend.path) === undefined && !now.split('\n').includes(folder)) appendFileSync(file, `${now.endsWith('\n') || now === '' ? '' : '\n'}${folder}\n`)
  }
  if (made === undefined) return { ok: false, line: `${backendKey} was not switched: could not make a working copy of ${branch}.`, restore: nothing }

  const run = (path: string) => spawnSync(use[0]!, [...use.slice(1), path], { encoding: 'utf8', timeout: 150_000 })
  const restore = () => {
    run(backend.path)
    git(['worktree', 'remove', '--force', copy], backend.path)
    git(['worktree', 'prune'], backend.path)
  }
  const out = run(copy)
  const said = `${out.stdout ?? ''}${out.stderr ?? ''}`.trim().split('\n').at(-1) ?? ''
  if (out.status === 0) return { ok: true, line: `${backendKey} is running the unmerged work of #${issue} (${branch}). ${said}`, restore }
  restore()
  return { ok: false, line: `${backendKey} could not be switched to #${issue} (${branch}): ${said || out.error?.message || 'the dev runner failed'}. It runs its usual checkout, without that work.`, restore: nothing }
}

/** What the tester is told when the live backend is available for its stage. */
export function liveNote(template: string, switched: Switched[]): string {
  return template
    .replaceAll('{{GATEWAY}}', live?.gateway ?? '')
    .replaceAll('{{SWITCHED}}', switched.length ? switched.map((s) => `- ${s.line}`).join('\n') : '- Every backend runs its usual checkout.')
    .replaceAll('{{RULES}}', live?.rules?.trim() || 'No extra rules were given.')
}
