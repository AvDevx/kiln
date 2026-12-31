// Everything the factory can be told without editing code.
//
//   kiln.config.json   tracked. The pack of skills, the flow, the team,
//                         labels, model and repos. The same on every machine.
//   kiln.local.json    ignored. The repos this machine works on: each one's
//                         settings and where its checkout is. Private repo
//                         names stay here, out of git.
//   packs/<name>/         the role prompts and the list of skills they follow.
//
// Moving to another machine: copy the folder (or clone it), run `bun run setup`.

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { KILN_HOME } from './home.ts'

export const HERE = dirname(fileURLToPath(import.meta.url))

export interface Stage {
  /** Short name used in log file names and events. */
  id: string
  /** note: writes a handoff note, no code. build: writes the code. gate: gives a pass or changes verdict. */
  kind: 'note' | 'build' | 'gate'
  role: string
  /** Prompt file inside the pack's prompts folder. */
  prompt: string
  /** Board column title, subtitle and empty text. */
  station: string
  about: string
  empty: string
  /** How many tickets this role handles at once. Left out for the build stage, which uses team.developers. */
  desk?: number
  /** The manager may skip an optional stage, guided by useWhen and skipWhen. */
  optional?: boolean
  useWhen?: string
  skipWhen?: string
  /** An optional stage that is always used on a ticket rated critical, whatever the manager would plan. */
  critical?: boolean
  /** Which output tags become which pull request sections. */
  prSections?: Record<string, string>
}

interface SharedRepo {
  github: string
  baseBranch: string
  install: string
  checks: string[]
  copyToWorktree: string[]
  readOnlyFromCheckout: string[]
  /** Give the agents a headless browser (Playwright, Chromium) to reproduce and test what a user sees. */
  browser?: boolean
  /** This repo is a service the dev runner runs: its agents call it over the local backend, with the ticket's work running in it. */
  service?: boolean
  /** The one address the app must be served at for the local backend to accept it, like http://localhost:3000. Agents take turns on it. */
  liveUrl?: string
  /** Environment variables set inside the sandbox, for example where a language keeps its caches. */
  env?: Record<string, string>
  /** Folders outside the checkout the sandbox may read, or write when `write` is set: a module cache, a build cache. Full paths. */
  mounts?: { path: string; write?: boolean }[]
  /** Files the install writes into the working copy that must never be committed, such as a Go workspace file. Kept out of git locally. */
  exclude?: string[]
  /** Run in your checkout, with your network and logins, before the sandbox is tried: fetches what the sandbox cannot. */
  hostInstall?: string
}
export interface RepoConfig extends SharedRepo {
  path: string
}

/** A work tracker, reached through a connector on the user's Claude account. */
export interface Tracker {
  /** What people call it, for example "Linear". Used in prompts and messages. */
  name: string
  /** The connector as `claude mcp list` names it, for example "claude.ai Linear". */
  connector: string
  /** Tool names the updater may use. Leave out to allow the connector's whole tool set. */
  tools?: string[]
  /** The status a card moves to once every ticket is merged, as the tracker names it. Left out: its review status. */
  afterMerge?: string
}

export interface FactoryConfig {
  pack: string
  model: string
  /** `priority` puts a ready ticket at the front of the queue. */
  labels: { ready: string; handBack: string; priority?: string }
  /** A work tracker to keep in step with each feature. Optional. A machine can set its own in kiln.local.json. */
  tracker?: Tracker
  /** `freshAfterSteps`: a role sent work back carries on in its session unless that session took more steps than this (150 if left out). */
  team: { developers: number; sendBacks: number; ticketsPerRun: number; freshAfterSteps?: number }
  /** Dollars at list price: a day's limit across everything, and one ticket's. Left out or 0: no limit. */
  limits?: { daily?: number; ticket?: number }
  /** After how many minutes without a step an agent is shown as quiet (5 if left out) and as stuck (15), and for how many days after a merge a ticket's steps are kept (30). */
  watch?: { quietMinutes?: number; stuckMinutes?: number; keepStepsDays?: number }
  /** First names for the team, by 'pipeline', 'manager' or flow stage id; one per seat. Shown on the board only. */
  names?: Record<string, string[]>
  /** What a role is called on the board and in pull requests, by role id. 'manager' and 'pipeline' are read. */
  titles?: Record<string, string>
  /** Where the factory may go on without you. Each is a stop it would otherwise make. */
  policy?: {
    /** A check ticket whose report found nothing and left nothing unchecked is closed by the runner. On unless set to false. */
    closeCleanReports?: boolean
    /** 'always' (the default): every drawn design waits for you. 'careful': a ticket rated routine is built to its design without waiting, and you can still look at it. */
    designApproval?: 'always' | 'careful'
  }
  flow: Stage[]
  /** Repos that are safe to name in git. Private ones go in kiln.local.json instead. */
  repos?: Record<string, SharedRepo>
}

export interface Pack {
  name: string
  title: string
  about: string
  plugin: { name: string; marketplace: string; testedVersion: string }
  repoSetupSkill?: string
  /** `promptAcross` is the prompt for a feature started without a repo: it finds the repos first. */
  start: { prompt: string; promptAcross?: string; invokes: string[]; reads: Record<string, string> }
  prompts: Record<string, { follows: string[]; note: string }>
}

function readJson<T>(file: string, what: string): T {
  if (!existsSync(file)) throw new Error(`${what} is missing: ${file}`)
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T
  } catch (error) {
    throw new Error(`${what} is not valid JSON (${file}): ${error instanceof Error ? error.message : error}`)
  }
}

/** Problems with the flow that would make a run misbehave. Empty when it is sound. */
export function flowProblems(flow: Stage[], packDir: string): string[] {
  const problems: string[] = []
  const builds = flow.filter((s) => s.kind === 'build')
  if (builds.length !== 1) problems.push(`The flow needs exactly one "build" stage; it has ${builds.length}.`)
  const at = flow.findIndex((s) => s.kind === 'build')
  flow.forEach((s, i) => {
    if (!['note', 'build', 'gate'].includes(s.kind)) problems.push(`Stage "${s.id}" has an unknown kind "${s.kind}".`)
    if (s.kind === 'note' && at >= 0 && i > at) problems.push(`Stage "${s.id}" writes a note, so it must come before the build stage.`)
    if (s.kind === 'gate' && i < at) problems.push(`Stage "${s.id}" gives a verdict, so it must come after the build stage.`)
    if (s.kind === 'build' && s.optional) problems.push('The build stage cannot be optional.')
    if (flow.findIndex((o) => o.id === s.id) !== i) problems.push(`Two stages share the id "${s.id}".`)
    if (!/^[a-z][a-z0-9]*$/.test(s.id)) problems.push(`Stage id "${s.id}" must be lowercase letters and digits.`)
    if (!existsSync(join(packDir, 'prompts', s.prompt))) problems.push(`Stage "${s.id}" names the prompt ${s.prompt}, which the pack does not have.`)
  })
  return problems
}

export const config = readJson<FactoryConfig>(join(KILN_HOME, 'kiln.config.json'), 'The factory config')
export const packDir = join(HERE, 'packs', config.pack)
export const pack = readJson<Pack>(join(packDir, 'pack.json'), `The "${config.pack}" pack`)

export const LOCAL_FILE = join(KILN_HOME, 'kiln.local.json')

/** Repos that have a folder on this machine. */
export const repos: Record<string, RepoConfig> = {}
/** Repos named in a config file that are missing their GitHub name or folder. */
export const unplaced: string[] = []
/** Every repo named in either file, local settings laid over shared ones. */
export const allRepos: Record<string, Partial<RepoConfig>> = {}
/** The repos written in the local file only: the ones the board can edit. */
export const localRepos: Record<string, Partial<RepoConfig>> = {}

let chosen: Tracker | undefined
/** The tracker this machine keeps in step, if any: the local file's choice, else the shared one. Off unless a config file names one. */
export const tracker = (): Tracker | undefined => chosen
export const trackerOn = () => chosen !== undefined
/** The prefix Claude gives a connector's tools: "claude.ai Linear" becomes mcp__claude_ai_Linear. */
export const toolPrefix = (connector: string) => `mcp__${connector.trim().replace(/[^A-Za-z0-9_-]/g, '_')}`

/**
 * Testing against services that run on this machine. Set in kiln.local.json only: it names this machine's own tools.
 * `gateway` is where those services answer. `use` is the command that makes the dev runner run a service from a
 * working copy (the path is added as the last argument). `worktrees` is the folder inside a repo that runner accepts
 * working copies from. `repos` are the frontends whose tester may use it. `rules` is told to the tester as written.
 */
export interface Live {
  gateway: string
  use?: string[]
  worktrees?: string
  repos?: string[]
  rules?: string
  /** Services a run needs up before agents use the backend. One that does not answer is started with `use` and its path. */
  needs?: Need[]
}

export interface Need {
  name: string
  /** Where it answers when it is up. Any reply counts. */
  url: string
  /** Its checkout, handed to the `use` command to start it. */
  path: string
}

export let live: Live | undefined

/** Read the local file again. The board calls this after it saves the file. */
export function loadRepos(): void {
  const local = existsSync(LOCAL_FILE) ? readJson<{ tracker?: Tracker | null; repos?: Record<string, Partial<RepoConfig>>; live?: Live }>(LOCAL_FILE, 'The local file') : {}
  live = local.live?.gateway ? local.live : undefined
  // null in the local file means "none on this machine", even if the shared file names one.
  const pick = local.tracker === undefined ? config.tracker : local.tracker
  chosen = pick?.name && pick.connector ? pick : undefined
  for (const bag of [repos, allRepos, localRepos]) for (const key of Object.keys(bag)) delete bag[key]
  unplaced.length = 0
  Object.assign(localRepos, local.repos ?? {})
  for (const key of new Set([...Object.keys(config.repos ?? {}), ...Object.keys(localRepos)])) allRepos[key] = { ...config.repos?.[key], ...localRepos[key] }
  for (const [key, repo] of Object.entries(allRepos)) {
    if (repo.path && repo.github) repos[key] = { baseBranch: 'main', install: '', checks: [], copyToWorktree: [], readOnlyFromCheckout: [], ...repo } as RepoConfig
    else unplaced.push(key)
  }
}
loadRepos()

export const flow = config.flow
export const READY_LABEL = config.labels.ready
export const HANDBACK_LABEL = config.labels.handBack
export const PRIORITY_LABEL = config.labels.priority || 'priority'
export const MODEL = config.model

export const promptPath = (file: string) => join(packDir, 'prompts', file)

export function repoOrFail(key: string): RepoConfig {
  const repo = repos[key]
  if (repo) return repo
  const why = unplaced.includes(key) ? `"${key}" has no folder on this machine yet. Run: bun run setup` : `Unknown repo "${key}". Known repos: ${Object.keys(allRepos).join(', ') || 'none yet; add one to kiln.local.json (see kiln.local.example.json)'}`
  console.error(why)
  process.exit(1)
}

/** Newest installed folder of the pack's plugin, if it is installed. */
export function pluginDir(): string | undefined {
  const cache = join(homedir(), '.claude', 'plugins', 'cache')
  const found: string[] = []
  if (existsSync(cache)) {
    for (const marketplace of readdirSync(cache)) {
      const plugin = join(cache, marketplace, pack.plugin.name)
      if (!existsSync(plugin)) continue
      for (const version of readdirSync(plugin)) if (existsSync(join(plugin, version, 'skills'))) found.push(join(plugin, version))
    }
  }
  found.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
  return found.at(-1)
}

/** The SKILL.md of one of the plugin's skills, by name ("tdd") or by group and name ("engineering/tdd"). */
export function skillFile(name: string): string | undefined {
  const dir = pluginDir()
  if (!dir) return undefined
  const skills = join(dir, 'skills')
  const direct = join(skills, name, 'SKILL.md')
  if (existsSync(direct)) return direct
  for (const group of readdirSync(skills)) {
    const file = join(skills, group, name, 'SKILL.md')
    if (existsSync(file)) return file
  }
  return undefined
}

/** Every skill the pack depends on. */
export function packSkills(): string[] {
  const names = [...pack.start.invokes, ...Object.values(pack.start.reads), ...Object.values(pack.prompts).flatMap((p) => p.follows)]
  return [...new Set(names.map((n) => n.split('/').at(-1)!))].sort()
}

/** What the manager role is called. Its job is the same whatever the title. */
export const MANAGER_TITLE = config.titles?.manager ?? 'Manager'
