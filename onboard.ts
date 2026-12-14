// Set a repo up from nothing but its folder.
//
// `inspectFolder` reads the checkout and works out the settings: GitHub name,
// base branch, language, install command and checks. It changes nothing.
//
// `setUp` then does the work a person used to do by hand, one step at a time:
// create the labels, install dependencies, write the pack's agent docs, and
// try install and every check inside the sandbox on the base branch. A check
// that fails there fails before any agent has touched the code, so it is taken
// off the repo's checks and reported.

import { execFile, execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { allRepos, config, HERE, MODEL, pack, pluginDir, skillFile, type RepoConfig } from './config.ts'

const run = promisify(execFile)
const tryRun = async (cmd: string, args: string[], cwd?: string, timeout = 120_000): Promise<string | undefined> => {
  try {
    return (await run(cmd, args, { cwd, timeout, maxBuffer: 16 * 1024 * 1024 })).stdout.trim()
  } catch {
    return undefined
  }
}

export interface Found {
  key: string
  path: string
  github: string
  baseBranch: string
  /** What the repo is written in, for people to read. */
  language: string
  install: string
  checks: string[]
  copyToWorktree: string[]
  readOnlyFromCheckout: string[]
  env?: Record<string, string>
  mounts?: { path: string; write?: boolean }[]
  exclude?: string[]
  hostInstall?: string
  /** What setting it up will do, in order, in plain words. */
  plan: string[]
  /** Things a person should know that Kiln cannot settle. */
  notes: string[]
}

const scriptsOf = (path: string): Record<string, string> => {
  try {
    return (JSON.parse(readFileSync(join(path, 'package.json'), 'utf8')) as { scripts?: Record<string, string> }).scripts ?? {}
  } catch {
    return {}
  }
}

/** Language, install command and checks, from the files a repo keeps at its root. */
function toolchain(path: string, key: string): Pick<Found, 'language' | 'install' | 'checks' | 'copyToWorktree' | 'readOnlyFromCheckout' | 'notes' | 'env' | 'mounts' | 'exclude' | 'hostInstall'> {
  const has = (file: string) => existsSync(join(path, file))
  const notes: string[] = []
  if (has('package.json')) {
    const [name, install, runner] = has('bun.lock') || has('bun.lockb')
      ? ['Bun', 'bun install --frozen-lockfile', 'bun run']
      : has('pnpm-lock.yaml')
        ? ['pnpm', 'pnpm install --frozen-lockfile', 'pnpm run']
        : has('yarn.lock')
          ? ['Yarn', 'yarn install --frozen-lockfile', 'yarn run']
          : // Not "npm ci": it deletes the node_modules copied into the sandbox and downloads everything again.
            ['npm', 'npm install --no-audit --no-fund', 'npm run']
    if (!has('bun.lock') && !has('bun.lockb') && !has('pnpm-lock.yaml') && !has('yarn.lock') && !has('package-lock.json')) notes.push('No lockfile found, so installs may not be repeatable.')
    const scripts = scriptsOf(path)
    const real = (s: string) => scripts[s] && !/no test specified/.test(scripts[s]!)
    const checks = ['lint', 'typecheck', 'test'].filter(real).map((s) => `${runner} ${s}`)
    if (checks.length === 0) notes.push('package.json has no lint, typecheck or test script, so there is nothing for the team to keep passing.')
    return { language: `JavaScript or TypeScript (${name})`, install, checks, copyToWorktree: ['node_modules'], readOnlyFromCheckout: ['package.json', 'node_modules'], notes }
  }
  if (has('go.mod')) {
    // The sandbox has a private home and no GitHub login. So modules are fetched in your checkout, where your
    // login works, and the sandbox reads that cache without being able to change it. Builds get a cache of their own.
    let modCache = ''
    try {
      modCache = execFileSync('go', ['env', 'GOMODCACHE'], { cwd: path, encoding: 'utf8' }).trim()
    } catch {
      notes.push('The go command was not found, so Kiln could not locate the module cache.')
    }
    const buildCache = join(HERE, 'state', 'cache', key, 'go-build')
    // "replace shared => ../shared": a neighbouring checkout the build needs. A working copy sits somewhere else, so
    // "../shared" points nowhere from it. A Go workspace file, written by the install, points at the real folder.
    const mod = readFileSync(join(path, 'go.mod'), 'utf8')
    const near = [...mod.matchAll(/^\s*(?:replace\s+)?(\S+)(?:\s+\S+)?\s*=>\s*(\.\.?\/\S+)/gm)].map((m) => ({ module: m[1]!, rel: m[2]!, real: resolve(path, m[2]!) }))
    for (const n of near) notes.push(`The code imports ${n.module} from ${n.rel}. Agents read your checkout of it as it stands, on whatever branch it is on${existsSync(n.real) ? '' : `, but there is no folder at ${n.real}`}.`)
    notes.push('Agents cannot add a new Go module: the sandbox reads the module cache but cannot download into it. A ticket that needs one is handed back to you.')
    const work = [`go ${/^go\s+(\S+)/m.exec(mod)?.[1] ?? '1.21'}`, 'use .', ...near.map((n) => `replace ${n.module} => ${n.real}`)]
    // With a neighbour in play, Go resolves the two modules together and can need versions a plain download skips.
    // So the fetch in your checkout resolves the same way the sandbox will, through a workspace file kept in Kiln's state.
    const hostWork = join(HERE, 'state', 'cache', key, 'go.work')
    const hostInstall = near.length
      ? `mkdir -p '${dirname(hostWork)}' && printf '%s\\n' ${[work[0]!, `use ${path}`, ...work.slice(2)].map((l) => `'${l}'`).join(' ')} > '${hostWork}' && GOWORK='${hostWork}' go list -deps -test ./... > /dev/null`
      : 'go mod download'
    return {
      language: 'Go',
      hostInstall,
      install: near.length ? `printf '%s\\n' ${work.map((l) => `'${l}'`).join(' ')} > go.work && go build ./...` : 'go build ./...',
      checks: ['go vet ./...', 'go test ./...'],
      copyToWorktree: [],
      readOnlyFromCheckout: [],
      env: { ...(modCache ? { GOMODCACHE: modCache } : {}), GOCACHE: buildCache, GOPROXY: 'off', GOSUMDB: 'off', GOTOOLCHAIN: 'local' },
      mounts: [...(modCache ? [{ path: modCache }] : []), { path: buildCache, write: true }, ...near.filter((n) => existsSync(n.real)).map((n) => ({ path: n.real }))],
      ...(near.length ? { exclude: ['go.work', 'go.work.sum'] } : {}),
      notes
    }
  }
  if (has('Cargo.toml')) return { language: 'Rust', install: 'cargo fetch', checks: ['cargo check', 'cargo test'], copyToWorktree: [], readOnlyFromCheckout: ['Cargo.toml', 'Cargo.lock'], notes }
  if (has('pyproject.toml') && has('uv.lock')) return { language: 'Python (uv)', install: 'uv sync --frozen', checks: ['uv run pytest'], copyToWorktree: ['.venv'], readOnlyFromCheckout: ['pyproject.toml', '.venv'], notes }
  if (has('pyproject.toml') || has('requirements.txt')) {
    notes.push('Python without a uv lockfile: fill in the install command and checks yourself.')
    return { language: 'Python', install: '', checks: [], copyToWorktree: [], readOnlyFromCheckout: [], notes }
  }
  notes.push('Kiln does not recognise this repo\'s language. Fill in the install command and checks yourself.')
  return { language: 'Unknown', install: '', checks: [], copyToWorktree: [], readOnlyFromCheckout: [], notes }
}

const AGENT_DOC = join('docs', 'agents', 'issue-tracker.md')
/** True when the repo's own .gitignore keeps the agent docs out of git: they then live in the checkout only. */
const docsIgnored = (path: string) => tryRun('git', ['check-ignore', '-q', AGENT_DOC], path).then((out) => out !== undefined)
const onBase = (path: string, base: string, file: string) => tryRun('git', ['cat-file', '-e', `origin/${base}:${file}`], path).then((out) => out !== undefined)

/** Work out a repo's settings from its folder. Reads only. Returns a refusal message when the folder cannot be used. */
export async function inspectFolder(folder: string): Promise<Found | string> {
  const typed = folder.trim().replace(/\/+$/, '')
  if (!typed.startsWith('/')) return 'Give the full path to the folder, starting with /.'
  if (!existsSync(typed)) return `There is no folder at ${typed}.`
  const path = await tryRun('git', ['rev-parse', '--show-toplevel'], typed)
  if (!path) return `${typed} is not a git checkout. Clone the repo first, then give its folder.`
  const origin = (await tryRun('git', ['remote', 'get-url', 'origin'], path)) ?? ''
  const github = /github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(origin)?.[1]
  if (!github) return `Kiln works through GitHub, and this checkout's origin is ${origin || 'not set'}.`
  const taken = Object.entries(allRepos).find(([, r]) => r.github?.toLowerCase() === github.toLowerCase())
  if (taken) return `${github} is already in Kiln as "${taken[0]}".`

  // The branch GitHub calls the default is where pull requests go unless told otherwise.
  const head = await tryRun('git', ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], path)
  const baseBranch = head?.replace(/^origin\//, '') ?? (await tryRun('gh', ['repo', 'view', github, '--json', 'defaultBranchRef', '--jq', '.defaultBranchRef.name'])) ?? 'main'

  let key = basename(path).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'repo'
  for (let n = 2; key in allRepos; n++) key = `${key.replace(/-\d+$/, '')}-${n}`

  const tools = toolchain(path, key)
  const have = ((await tryRun('gh', ['label', 'list', '--repo', github, '--limit', '200', '--json', 'name', '--jq', '.[].name'])) ?? '').split('\n')
  const missing = Object.values(config.labels).filter((l) => !have.includes(l))
  const plan: string[] = []
  if (missing.length) plan.push(`Create the label${missing.length > 1 ? 's' : ''} ${missing.join(' and ')} on GitHub.`)
  if (tools.hostInstall) plan.push(`Fetch dependencies in your checkout, where your logins work: ${tools.hostInstall}`)
  else if (tools.copyToWorktree.some((dir) => !existsSync(join(path, dir))) && tools.install) plan.push(`Install dependencies in your checkout: ${tools.install}`)
  await tryRun('git', ['fetch', '--quiet', 'origin', baseBranch], path)
  if (pack.repoSetupSkill && (await docsIgnored(path))) {
    if (!existsSync(join(path, AGENT_DOC))) plan.push(`Write the agent docs the ${pack.title} need (docs/agents/, and a section in CLAUDE.md) into your checkout. This repo's .gitignore keeps them out of git, so nothing is committed; Kiln copies them into each sandbox.`)
  } else if (pack.repoSetupSkill && !(await onBase(path, baseBranch, AGENT_DOC))) plan.push(`Write the agent docs the ${pack.title} need (docs/agents/, and a section in CLAUDE.md) on a new branch, kiln/agent-docs. Your checkout is not touched.`)
  if (tools.install || tools.checks.length) plan.push(`Try the install${tools.checks.length ? ` and ${tools.checks.length === 1 ? 'the check' : `each of the ${tools.checks.length} checks`}` : ''} inside the sandbox on ${baseBranch}. A check that already fails there is taken off the list and reported.`)
  return { key, path, github, baseBranch, ...tools, plan }
}

// ---------------------------------------------------------------------------
// Doing the work
// ---------------------------------------------------------------------------

export interface Step {
  id: 'labels' | 'install' | 'docs' | 'sandbox'
  title: string
  status: 'waiting' | 'running' | 'done' | 'failed' | 'skipped'
  detail?: string
}
export interface Job {
  key: string
  steps: Step[]
  finished: boolean
  /** A pull request Kiln opened for the agent docs. */
  pr?: string
}

const jobs = new Map<string, Job>()
export const jobFor = (key: string) => jobs.get(key)

const DOCS_BRANCH = 'kiln/agent-docs'

/** Ask Claude, with no person present, to follow the pack's repo setup skill in a working copy. */
function writeDocs(cwd: string, repo: RepoConfig): Promise<string | undefined> {
  const skill = skillFile(pack.repoSetupSkill!)
  const plugin = pluginDir()
  if (!skill || !plugin) return Promise.resolve(`The ${pack.plugin.name} plugin is not installed. Run: bun run setup --fix`)
  const prompt = [
    `Set this repository up for agent skills by following the skill at ${skill}. Read it and the template files beside it in ${dirname(skill)}.`,
    'Nobody is here to answer questions, so take these answers and do not ask:',
    `- Issue tracker: GitHub Issues of ${repo.github}, through the gh CLI.`,
    `- Triage labels: the defaults. The ready label is "${config.labels.ready}" and the hand-back label is "${config.labels.handBack}".`,
    '- Domain docs: single-context.',
    '- If neither CLAUDE.md nor AGENTS.md exists, create CLAUDE.md. If one exists, edit that one and leave the rest of it as it is.',
    'Write the files the skill describes and nothing else. Do not run git, do not install anything, do not change source code.',
    'When done, list the files you wrote, one per line.'
  ].join('\n')
  return new Promise((resolve) => {
    const child = spawn('claude', ['-p', prompt, '--model', MODEL, '--add-dir', plugin, '--allowedTools', 'Read,Write,Edit,Glob,Grep', '--permission-mode', 'acceptEdits'], { cwd, stdio: ['ignore', 'ignore', 'pipe'] })
    let err = ''
    child.stderr.on('data', (d) => (err += d))
    const timer = setTimeout(() => child.kill(), 10 * 60_000)
    child.on('error', (e) => resolve(`Could not start claude: ${e.message}`))
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve(code === 0 ? undefined : `claude stopped with code ${code}. ${err.trim().split('\n').at(-1) ?? ''}`)
    })
  })
}

/**
 * Set one saved repo up. Returns at once; follow it with `jobFor`.
 * `save` is called when the setup learns something the repo's settings must keep: checks that fail on the base branch come off, docs kept out of git are copied into each sandbox.
 */
export function setUp(key: string, repo: RepoConfig, save: (patch: Partial<RepoConfig>) => void): Job {
  const running = jobs.get(key)
  if (running && !running.finished) return running
  const job: Job = {
    key,
    finished: false,
    steps: [
      { id: 'labels', title: 'Labels on GitHub', status: 'waiting' },
      { id: 'install', title: 'Dependencies in your checkout', status: 'waiting' },
      { id: 'docs', title: 'Agent docs', status: 'waiting' },
      { id: 'sandbox', title: 'Install and checks inside the sandbox', status: 'waiting' }
    ]
  }
  jobs.set(key, job)
  const step = async (id: Step['id'], work: () => Promise<[Step['status'], string]>) => {
    const s = job.steps.find((x) => x.id === id)!
    s.status = 'running'
    try {
      ;[s.status, s.detail] = await work()
    } catch (error) {
      s.status = 'failed'
      s.detail = error instanceof Error ? error.message : String(error)
    }
  }

  void (async () => {
    await step('labels', async () => {
      const have = ((await tryRun('gh', ['label', 'list', '--repo', repo.github, '--limit', '200', '--json', 'name', '--jq', '.[].name'])) ?? '').split('\n')
      const made: string[] = []
      for (const label of Object.values(config.labels)) {
        if (have.includes(label)) continue
        if ((await tryRun('gh', ['label', 'create', label, '--repo', repo.github])) === undefined) return ['failed', `Could not create "${label}". Check that your GitHub login can write to ${repo.github}.`]
        made.push(label)
      }
      return ['done', made.length ? `Created ${made.join(' and ')}.` : 'Both labels were already there.']
    })

    await step('install', async () => {
      const absent = repo.copyToWorktree.filter((dir) => !existsSync(join(repo.path, dir)))
      const command = repo.hostInstall ?? (absent.length ? repo.install : '')
      if (!command) return ['skipped', repo.install ? 'Already installed.' : 'No install command.']
      const out = await tryRun('sh', ['-c', command], repo.path, 15 * 60_000)
      return out === undefined ? ['failed', `"${command}" failed in ${repo.path}. Run it yourself to see why.`] : ['done', `Ran ${command}.`]
    })

    await step('docs', async () => {
      if (!pack.repoSetupSkill) return ['skipped', 'This pack needs none.']
      if (await docsIgnored(repo.path)) {
        // The repo ignores these files, so they cannot be committed. Keep them in the checkout and copy them into each sandbox.
        const had = existsSync(join(repo.path, AGENT_DOC))
        if (!had) {
          const refusal = await writeDocs(repo.path, repo)
          if (refusal) return ['failed', refusal]
          if (!existsSync(join(repo.path, AGENT_DOC))) return ['failed', `Claude finished without writing ${AGENT_DOC}.`]
        }
        const carry = ['docs/agents', ...['CLAUDE.md', 'AGENTS.md'].filter((f) => existsSync(join(repo.path, f)))]
        repo.copyToWorktree = [...new Set([...repo.copyToWorktree, ...carry])]
        save({ copyToWorktree: repo.copyToWorktree })
        return ['done', `${had ? 'Already in your checkout.' : 'Written into your checkout.'} This repo's .gitignore keeps them out of git, so nothing was committed; Kiln copies ${carry.join(' and ')} into each sandbox.`]
      }
      await tryRun('git', ['fetch', '--quiet', 'origin', repo.baseBranch], repo.path)
      if (await onBase(repo.path, repo.baseBranch, AGENT_DOC)) return ['skipped', `Already on ${repo.baseBranch}.`]
      const open = await tryRun('gh', ['pr', 'list', '--repo', repo.github, '--head', DOCS_BRANCH, '--state', 'open', '--json', 'url', '--jq', '.[0].url'])
      if (open) {
        job.pr = open
        return ['done', `A pull request for them is already open: ${open}`]
      }
      // A working copy of the base branch, away from the person's own checkout.
      const dir = join(HERE, 'state', 'onboard', key)
      await tryRun('git', ['worktree', 'remove', '--force', dir], repo.path)
      rmSync(dir, { recursive: true, force: true })
      mkdirSync(dirname(dir), { recursive: true })
      await tryRun('git', ['branch', '-D', DOCS_BRANCH], repo.path)
      if ((await tryRun('git', ['worktree', 'add', '-b', DOCS_BRANCH, dir, `origin/${repo.baseBranch}`], repo.path)) === undefined) return ['failed', 'Could not make a working copy of the base branch.']
      const refusal = await writeDocs(dir, repo)
      if (refusal) return ['failed', refusal]
      if (!existsSync(join(dir, AGENT_DOC))) return ['failed', `Claude finished without writing ${AGENT_DOC}.`]
      // Only the files the skill is meant to write; anything else stays out of the commit.
      await tryRun('git', ['add', '--', 'docs/agents'], dir)
      for (const f of ['CLAUDE.md', 'AGENTS.md']) if (existsSync(join(dir, f))) await tryRun('git', ['add', '--', f], dir)
      if ((await tryRun('git', ['commit', '-m', `docs: agent docs for the ${pack.title}\n\nWritten by Kiln from the ${pack.repoSetupSkill} skill: where issues live, the triage labels and where domain docs go.`], dir)) === undefined) return ['failed', 'The commit was refused, probably by a git hook in the repo. The files are in ' + dir]
      await tryRun('git', ['worktree', 'remove', '--force', dir], repo.path)
      return ['done', `Written and committed on the local branch ${DOCS_BRANCH}. Agents see them once that branch is merged into ${repo.baseBranch}.`]
    })

    await step('sandbox', async () => {
      if (!repo.install && repo.checks.length === 0) return ['skipped', 'No install command or checks to try.']
      const out = await new Promise<string>((resolve) => {
        const child = spawn('bun', ['run', 'kiln', key, '--check-sandbox'], { cwd: HERE, stdio: ['ignore', 'pipe', 'pipe'] })
        let text = ''
        child.stdout.on('data', (d) => (text += d))
        child.stderr.on('data', (d) => (text += d))
        const timer = setTimeout(() => child.kill(), 30 * 60_000)
        child.on('close', () => {
          clearTimeout(timer)
          resolve(text)
        })
        child.on('error', (e) => resolve(String(e)))
      })
      const line = out.split('\n').find((l) => l.startsWith('KILN-SANDBOX-RESULT '))
      if (!line) return ['failed', `The sandbox did not start. ${out.trim().split('\n').slice(-3).join(' ')}`]
      const results = JSON.parse(line.slice('KILN-SANDBOX-RESULT '.length)) as { kind: string; command: string; ok: boolean; tail?: string }[]
      const failedInstall = results.find((r) => r.kind === 'install' && !r.ok)
      if (failedInstall) return ['failed', `The install failed inside the sandbox: ${failedInstall.command}\n${failedInstall.tail ?? ''}`]
      if (results.some((r) => r.kind === 'claude' && !r.ok)) return ['failed', 'The claude command is not reachable inside the sandbox.']
      const broken = results.filter((r) => r.kind === 'check' && !r.ok).map((r) => r.command)
      if (broken.length === 0) return ['done', `Install${repo.checks.length ? ` and ${repo.checks.length === 1 ? 'the check' : `all ${repo.checks.length} checks`}` : ''} pass on ${repo.baseBranch}.`]
      const kept = repo.checks.filter((c) => !broken.includes(c))
      save({ checks: kept })
      return ['done', `${broken.length === 1 ? 'One check already fails' : `${broken.length} checks already fail`} on ${repo.baseBranch}, before any agent has changed a line, so ${broken.length === 1 ? 'it was' : 'they were'} taken off this repo's checks: ${broken.join('; ')}. ${kept.length ? `Kept: ${kept.join('; ')}.` : 'No checks are left, so nothing automatic guards the team\'s work here until one passes on the base branch.'}`]
    })
    job.finished = true
  })()
  return job
}

/** Push the agent-docs branch and open its pull request. Only ever called on a person's click. */
export async function openDocsPr(key: string, repo: RepoConfig): Promise<{ url: string } | string> {
  if ((await tryRun('git', ['cat-file', '-e', `refs/heads/${DOCS_BRANCH}:${AGENT_DOC}`], repo.path)) === undefined) return `The agent docs are not on the ${DOCS_BRANCH} branch in ${repo.path} yet. Run the setup first.`
  if ((await tryRun('git', ['push', '--set-upstream', 'origin', `refs/heads/${DOCS_BRANCH}:refs/heads/${DOCS_BRANCH}`], repo.path)) === undefined) return 'The push was refused. Check that your GitHub login can write to the repository.'
  const body = [`Adds the per-repo files the ${pack.title} read before they work here:`, '', '- `docs/agents/`: where issues live, the triage labels, and where the glossary and decisions go', '- an "Agent skills" section in `CLAUDE.md` (or `AGENTS.md`) pointing to them', '', 'No source code changes. Written by Kiln when this repo was added to it.'].join('\n')
  const url = (await tryRun('gh', ['pr', 'create', '--repo', repo.github, '--base', repo.baseBranch, '--head', DOCS_BRANCH, '--title', 'docs: agent docs for the team\'s skills', '--body', body])) ?? (await tryRun('gh', ['pr', 'list', '--repo', repo.github, '--head', DOCS_BRANCH, '--state', 'open', '--json', 'url', '--jq', '.[0].url']))
  if (!url) return 'The branch is pushed, but GitHub refused the pull request. Open it yourself from the branch.'
  const job = jobs.get(key)
  if (job) job.pr = url
  return { url }
}

/** True when the agent docs sit on a local branch, waiting for a pull request. */
export const docsWaiting = async (repo: RepoConfig): Promise<boolean> =>
  // The branch must already hold the committed docs: while they are being written it exists but is empty.
  (await tryRun('git', ['cat-file', '-e', `refs/heads/${DOCS_BRANCH}:${AGENT_DOC}`], repo.path)) !== undefined && !(await onBase(repo.path, repo.baseBranch, AGENT_DOC)) && !(await tryRun('gh', ['pr', 'list', '--repo', repo.github, '--head', DOCS_BRANCH, '--state', 'open', '--json', 'url', '--jq', '.[0].url']))
