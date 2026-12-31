// Testing against a backend that runs on this machine.
//
// By default a browser test in the sandbox stubs every server call. With a
// `live` section in kiln.local.json, the tester can instead use the services
// `live` section in kiln.local.json, every agent that runs the app (developer
// and tester) can instead use the services your own dev runner keeps running
// behind a local gateway. Before an agent starts, Kiln asks that runner to run
// each backend the ticket relies on from the unmerged branch it relies on.
//
// Tickets share the backend. Several can use it at once; one only waits when
// it needs a service on a different branch from the one it is running.
//
// What those services talk to is yours to know: if they use a shared database,
// an agent's clicks land there. The sign-in the agents use is kept in .env
// (KILN_LIVE_USER, KILN_LIVE_PASSWORD), set there or on the board's Settings.

import { execFileSync, spawnSync } from 'node:child_process'
import { appendFileSync, chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { live, type RepoConfig } from './config.ts'
import { KILN_HOME } from './home.ts'

const LOGIN_KEYS = ['KILN_LIVE_USER', 'KILN_LIVE_PASSWORD']

/** The sign-in for the tester, from .env. Never printed, never written anywhere else. */
export function liveLogin(): Record<string, string> | undefined {
  const file = join(KILN_HOME, '.env')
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

/**
 * Save the sign-in, or remove it when both are empty. An empty password keeps the saved one.
 * Returns a refusal, or undefined when done. Other lines of .env are left as they are.
 */
export function saveLogin(user: string, password: string): string | undefined {
  const file = join(KILN_HOME, '.env')
  if (/[\r\n]/.test(user + password)) return 'A sign-in cannot contain a line break.'
  const old = liveLogin()
  const next: Record<string, string> = user ? { KILN_LIVE_USER: user, KILN_LIVE_PASSWORD: password || old?.KILN_LIVE_PASSWORD || '' } : {}
  if (user && !next.KILN_LIVE_PASSWORD) return 'Give the password too.'
  if (!user && password) return 'Give the user name too.'
  // The reader strips one pair of matching quotes, so a value that has its own is wrapped in the other kind.
  const write = (v: string) => (/^(['"]).*\1$/.test(v) || v !== v.trim() ? (v.includes('"') ? `'${v}'` : `"${v}"`) : v)
  const kept = (existsSync(file) ? readFileSync(file, 'utf8').split('\n') : []).filter((line) => !LOGIN_KEYS.some((k) => new RegExp(`^\\s*${k}\\s*=`).test(line)))
  while (kept.length && kept.at(-1) === '') kept.pop()
  const lines = [...kept, ...Object.entries(next).map(([k, v]) => `${k}=${write(v)}`)]
  writeFileSync(file, `${lines.join('\n')}\n`, { mode: 0o600 })
  chmodSync(file, 0o600)
  return undefined
}

/** Whether this repo's agents may use the live backend at all. With no repos listed, every repo may. */
export function liveFor(repoKey: string): boolean {
  return Boolean(live?.gateway && (!live.repos?.length || live.repos.includes(repoKey)))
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

async function answers(url: string): Promise<boolean> {
  try {
    await fetch(url, { signal: AbortSignal.timeout(4000) })
    return true
  } catch {
    return false
  }
}

let ensured: Promise<string[]> | undefined

/**
 * Bring up what a run needs: each service under `needs` that does not answer is started through the dev runner's
 * `use` command, the same one that switches branches, and waited for. Once per run. Kiln stops nothing it started
 * here: the services stay with the dev runner, where the user sees and stops them.
 */
export function ensureUp(): Promise<string[]> {
  ensured ??= (async () => {
    const lines: string[] = []
    const use = live?.use ?? []
    for (const need of live?.needs ?? []) {
      if (await answers(need.url)) continue
      if (use.length === 0 || !existsSync(need.path)) {
        lines.push(`${need.name} is not running and could not be started: ${use.length === 0 ? 'no "use" command is set' : `${need.path} does not exist`}.`)
        continue
      }
      const out = spawnSync(use[0]!, [...use.slice(1), need.path], { encoding: 'utf8', timeout: 180_000 })
      const said = `${out.stdout ?? ''}${out.stderr ?? ''}`.trim().split('\n').at(-1) ?? ''
      let up = false
      for (let i = 0; i < 20 && !(up = await answers(need.url)); i++) await new Promise((r) => setTimeout(r, 3000))
      lines.push(up ? `${need.name} was not running, so it was started. ${said}` : `${need.name} is not running and did not come up: ${said || out.error?.message || 'the dev runner failed'}.`)
    }
    return lines
  })()
  return ensured
}

function git(args: string[], cwd: string): string | undefined {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  } catch {
    return undefined
  }
}

export interface Switched {
  /** One line for the agent and the pull request: what is running, or why it is not. */
  line: string
  ok: boolean
  /** Put the service back on its own checkout and remove the working copy. */
  restore: () => void
}

/**
 * A Go module can name a folder beside the repo (`replace x => ../x`). From a working copy that sits deeper, the same
 * relative path leads nowhere and the build fails. Put a link where the path lands, pointing at the real folder.
 */
function linkSiblings(repoPath: string, copy: string): void {
  const mod = join(copy, 'go.mod')
  if (!existsSync(mod)) return
  for (const m of readFileSync(mod, 'utf8').matchAll(/=>\s*(\.\.\/[^\s]+)/g)) {
    const real = resolve(repoPath, m[1]!)
    const lands = resolve(copy, m[1]!)
    const there = (() => {
      try {
        lstatSync(lands)
        return true
      } catch {
        return false
      }
    })()
    if (there || !existsSync(real) || lands === real) continue
    try {
      symlinkSync(relative(dirname(lands), real), lands)
    } catch {
      // Without the link the build says what is missing, which is the right place to learn of it.
    }
  }
}

/**
 * Run a backend from the unmerged branch a ticket relies on. The dev runner only accepts working copies in its
 * own folder inside the repo, so one is made there from the pushed branch, used, and removed afterwards.
 */
export function switchTo(backend: RepoConfig, backendKey: string, issue: number, branch: string, local = false): Switched {
  const use = live?.use ?? []
  const nothing = () => {}
  if (use.length === 0) return { ok: false, line: `${backendKey} was not switched: no "use" command is set under "live" in kiln.local.json.`, restore: nothing }
  const copy = join(backend.path, live?.worktrees ?? '.worktrees', `kiln-issue-${issue}`)
  // A ticket's own work is on this machine and not pushed yet; work it relies on comes from what was pushed.
  const ref = local ? branch : `origin/${branch}`
  if (!local) git(['fetch', '--quiet', 'origin', branch], backend.path)
  const made = existsSync(copy) ? git(['checkout', '--quiet', '--detach', ref], copy) : git(['worktree', 'add', '--quiet', '--detach', copy, ref], backend.path)
  // Keep the working copy out of the backend's git status.
  const exclude = git(['rev-parse', '--git-path', 'info/exclude'], backend.path)
  const folder = `${(live?.worktrees ?? '.worktrees').replace(/\/$/, '')}/`
  if (exclude) {
    const file = exclude.startsWith('/') ? exclude : join(backend.path, exclude)
    const now = existsSync(file) ? readFileSync(file, 'utf8') : ''
    if (git(['check-ignore', '-q', copy], backend.path) === undefined && !now.split('\n').includes(folder)) appendFileSync(file, `${now.endsWith('\n') || now === '' ? '' : '\n'}${folder}\n`)
  }
  if (made === undefined) return { ok: false, line: `${backendKey} was not switched: could not make a working copy of ${branch}.`, restore: nothing }
  linkSiblings(backend.path, copy)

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

// ---------------------------------------------------------------------------
// Sharing. A service runs from one checkout, so what matters is which branch
// each backend is on. Agents whose tickets agree on that use the backend
// together; one that needs a different branch waits until nobody is on it.
// They go in the order they asked, so a waiting one is not passed over forever.
// ---------------------------------------------------------------------------

export interface Want {
  key: string
  repo: RepoConfig
  issue: number
  branch: string
  /** The branch is this ticket's own, on this machine, not yet pushed. */
  local?: boolean
}

const held = new Map<string, { branch: string; sw: Switched }>()
const queue: { wants: Want[]; go: (lines: string[]) => void }[] = []
let users = 0

const fits = (wants: Want[]) => wants.every((w) => held.get(w.key)?.branch === w.branch)

/** Put every switched backend back on its own checkout. Also called when the run is stopped. */
export function restoreAll(): void {
  for (const h of held.values()) h.sw.restore()
  held.clear()
}

function admit(): void {
  while (queue[0] && (users === 0 || fits(queue[0].wants))) {
    const { wants, go } = queue.shift()!
    const lines: string[] = []
    // Nobody is on the backend when a switch is needed, so a service never restarts under an agent.
    for (const [key, h] of users === 0 ? [...held] : []) {
      if (wants.some((w) => w.key === key && w.branch === h.branch)) continue
      h.sw.restore()
      held.delete(key)
    }
    for (const w of wants) {
      const have = held.get(w.key)
      const sw = have?.sw ?? switchTo(w.repo, w.key, w.issue, w.branch, w.local)
      if (!have && sw.ok) held.set(w.key, { branch: w.branch, sw })
      lines.push(sw.line)
    }
    users++
    go(lines)
  }
}

/** Wait for a turn on the backend with the branches this ticket relies on. Call `release` when the agent is done. */
export function borrow(wants: Want[]): Promise<{ lines: string[]; release: () => void }> {
  return new Promise((resolve) => {
    let released = false
    const release = () => {
      if (released) return
      released = true
      users--
      if (users === 0 && queue.length === 0) restoreAll()
      admit()
    }
    queue.push({ wants, go: (lines) => resolve({ lines, release }) })
    admit()
  })
}

/**
 * Wait for a turn on an address only one app can be served at. A file holds the turn, so runs in other processes wait
 * too; a file left by a process that has died does not count.
 */
export async function holdAddress(url: string): Promise<() => void> {
  const dir = join(KILN_HOME, 'state', 'locks')
  mkdirSync(dir, { recursive: true })
  const file = join(dir, `${url.replace(/[^a-z0-9]+/gi, '-')}.lock`)
  const mine = `${process.pid}:${Math.random().toString(36).slice(2)}`
  for (;;) {
    try {
      writeFileSync(file, mine, { flag: 'wx' })
      return () => {
        if (existsSync(file) && readFileSync(file, 'utf8') === mine) rmSync(file)
      }
    } catch {
      const pid = Number(readFileSync(file, 'utf8').split(':')[0])
      let alive = true
      try {
        process.kill(pid, 0)
      } catch {
        alive = false
      }
      if (!alive) rmSync(file, { force: true })
      else await new Promise((r) => setTimeout(r, 5000))
    }
  }
}

/** What an agent is told when the live backend is available for its stage. */
export function liveNote(template: string, lines: string[], appUrl?: string): string {
  return template
    .replaceAll('{{APP_URL}}', appUrl ? `Serve the app at exactly \`${appUrl}\`: the backend refuses a page from any other address or port, and sign-in then fails. That address is yours alone until this stage ends. If something else already holds the port, do not stop it: say so in your note and fall back to stubs.` : 'Serve the app on a free port.')
    .replaceAll('{{GATEWAY}}', live?.gateway ?? '')
    .replaceAll('{{SWITCHED}}', lines.length ? lines.map((l) => `- ${l}`).join('\n') : '- Every backend runs its usual checkout.')
    .replaceAll('{{RULES}}', live?.rules?.trim() || 'No extra rules were given.')
}
