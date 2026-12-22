// Check that this machine has everything the factory needs, and say how to
// fix what is missing.
//
//   bun run setup          check only; changes nothing
//   bun run setup --fix    also apply the safe fixes: create .env and
//                          kiln.local.json from their templates, install
//                          the pack's plugin, create missing labels
//
// It never writes credentials. Those you fill in yourself.

import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { github as gh } from './github.ts'
import { allRepos, tracker, config, flow, flowProblems, HERE, pack, packDir, packSkills, pluginDir, repos, skillFile, unplaced } from './config.ts'
import { KILN_HOME } from './home.ts'

const FIX = process.argv.includes('--fix')
let failed = 0
let fixed = 0

function tryRun(cmd: string, args: string[], cwd?: string): string | undefined {
  try {
    return execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000 }).trim()
  } catch {
    return undefined
  }
}

const ok = (what: string) => console.log(`  ok    ${what}`)
function bad(what: string, fix: string, apply?: () => boolean): void {
  if (FIX && apply?.()) {
    fixed++
    console.log(`  fixed ${what}`)
    return
  }
  failed++
  console.log(`  MISSING ${what}\n          ${fix.replaceAll('\n', '\n          ')}`)
}
const head = (title: string) => console.log(`\n${title}`)

console.log(`Kiln setup check${FIX ? ' (applying safe fixes)' : ''}. Method: ${pack.title}.`)

head('This machine')
if (process.platform === 'darwin') ok('macOS (the sandbox needs it)')
else bad('macOS', 'The sandbox the factory uses only exists on macOS.')
for (const [tool, how] of [
  ['git', 'Install Xcode command line tools: xcode-select --install'],
  ['bun', 'Install Bun: https://bun.sh'],
  ['gh', 'Install the GitHub CLI: brew install gh'],
  ['claude', 'Install Claude Code: https://claude.com/claude-code']
] as const) {
  if (tryRun('sh', ['-c', `command -v ${tool}`])) ok(tool)
  else bad(tool, how)
}
if (existsSync(join(HERE, 'node_modules', '@ai-hero', 'sandcastle'))) ok('Kiln dependencies installed')
else bad('Kiln dependencies', `Run: cd ${HERE} && bun install`, () => tryRun('bun', ['install'], HERE) !== undefined)

head('Logins')
const me = gh.loginOrUndefined()
if (me) ok(`GitHub, as ${me}`)
else bad('GitHub login', 'Run: gh auth login')

const envFile = join(KILN_HOME, '.env')
const hasKey = existsSync(envFile) && /^(CLAUDE_CODE_OAUTH_TOKEN|ANTHROPIC_API_KEY)=\S+/m.test(readFileSync(envFile, 'utf8'))
if (hasKey) ok('agent credential in .env')
else {
  if (!existsSync(envFile) && FIX) {
    copyFileSync(join(HERE, '.env.example'), envFile)
    console.log('  fixed created .env from .env.example (still empty)')
  }
  bad('agent credential', `Run "claude setup-token" in your terminal and paste the token after CLAUDE_CODE_OAUTH_TOKEN= in\n${envFile}\nIt is a secret: do not paste it into a chat.`)
}

head(`Skills: the "${pack.name}" pack`)
const plugin = pluginDir()
const id = `${pack.plugin.name}@${pack.plugin.marketplace}`
if (plugin) {
  const version = plugin.split('/').at(-1)
  ok(`${pack.plugin.name} plugin ${version}${version === pack.plugin.testedVersion ? '' : ` (the pack was written against ${pack.plugin.testedVersion})`}`)
} else bad(`${pack.plugin.name} plugin`, `Run: claude plugin install ${id}`, () => tryRun('claude', ['plugin', 'install', id]) !== undefined && pluginDir() !== undefined)
if (pluginDir()) {
  const missing = packSkills().filter((s) => !skillFile(s))
  if (missing.length === 0) ok(`all ${packSkills().length} skills the pack uses: ${packSkills().join(', ')}`)
  else bad(`skills: ${missing.join(', ')}`, `The installed ${pack.plugin.name} plugin does not have them. Update the plugin, or edit ${join(packDir, 'pack.json')}.`)
}
const broken = flowProblems(flow, packDir)
if (broken.length === 0) ok(`flow: ${flow.map((s) => s.station + (s.optional ? '?' : '')).join(' -> ')}`)
else for (const b of broken) bad('flow', `${b}\nFix it in ${join(KILN_HOME, 'kiln.config.json')}`)

head('Tracker (optional)')
const chosen = tracker()
if (!chosen) ok('none connected: the factory builds without one')
else {
  const line = (tryRun('claude', ['mcp', 'list']) ?? '').split('\n').find((l) => l.startsWith(`${chosen.connector}:`))
  if (line && /connected/i.test(line) && !/fail|needs auth|not connected/i.test(line)) ok(`${chosen.name} connector`)
  else bad(`${chosen.name} connector`, `"${chosen.connector}" is not connected on your Claude account. Connect it (claude.ai > Settings > Connectors) and check with: claude mcp list\nOr choose another tracker, or none, on the board's Settings page. Without it the factory still builds, but cannot update ${chosen.name} cards.`)
}

// The pipeline manager works from the Claude app. Two things put her there: her skill, so "/ava" is understood in
// any conversation, and the connector, so that conversation can reach the board. Both point back at this folder.
head(`The Claude app: ${config.names?.pipeline?.[0] ?? 'the pipeline manager'}`)
const skillFrom = join(HERE, 'skills', 'ava')
const skillAt = join(homedir(), '.claude', 'skills', 'ava')
const linked = () => {
  try {
    return realpathSync(skillAt) === realpathSync(skillFrom)
  } catch {
    return false
  }
}
if (linked()) ok('the ava skill: type /ava in the Claude app')
else if (existsSync(skillAt)) bad('the ava skill', `${skillAt} exists and is not Kiln's. Move it away, then run this again.`)
else
  bad('the ava skill', `Run: ln -s ${skillFrom} ${skillAt}`, () => {
    mkdirSync(join(homedir(), '.claude', 'skills'), { recursive: true })
    symlinkSync(skillFrom, skillAt)
    return linked()
  })
const bun = tryRun('sh', ['-c', 'command -v bun']) ?? 'bun'
// The connector must find the same config and board as this run did.
const carried = (['KILN_HOME', 'KILN_BOARD_PORT'] as const).flatMap((k) => (process.env[k] ? ['-e', `${k}=${process.env[k]}`] : []))
const addConnector = ['mcp', 'add', '--scope', 'user', 'kiln', ...carried, '--', bun, join(HERE, 'ava.ts')]
const connected = () => (tryRun('claude', ['mcp', 'get', 'kiln']) ?? '').includes(join(HERE, 'ava.ts'))
if (connected()) ok('the kiln connector: the Claude app can reach the board')
else bad('the kiln connector', `Run: claude ${addConnector.join(' ')}\nThen start a new conversation in the Claude app.`, () => tryRun('claude', addConnector) !== undefined && connected())

head('Repos')
const localFile = join(KILN_HOME, 'kiln.local.json')
if (unplaced.length) {
  bad(`incomplete repos: ${unplaced.join(', ')}`, `Each repo needs at least "github" (owner/name) and "path" (its checkout on this machine) in ${localFile}. See kiln.local.example.json.`)
}
if (Object.keys(allRepos).length === 0) {
  bad('no repos yet', `Name the repos this machine works on in ${localFile}. Copy kiln.local.example.json and edit it. That file is not in git, so private repo names stay off GitHub.`)
  if (FIX && !existsSync(localFile)) {
    writeFileSync(localFile, readFileSync(join(HERE, 'kiln.local.example.json'), 'utf8'))
    console.log(`  fixed created ${localFile} from the example; edit it before running`)
  }
}
for (const [key, repo] of Object.entries(repos)) {
  console.log(`  ${key} (${repo.github})`)
  if (!existsSync(join(repo.path, '.git'))) {
    bad(`${key}: checkout`, `${repo.path} is not a git checkout. Fix the path in ${localFile}, or run: gh repo clone ${repo.github} ${repo.path}`)
    continue
  }
  const origin = tryRun('git', ['remote', 'get-url', 'origin'], repo.path) ?? ''
  if (origin.toLowerCase().replace(/\.git$/, '').endsWith(repo.github.toLowerCase())) ok(`${key}: checkout at ${repo.path}`)
  else bad(`${key}: checkout`, `${repo.path} points at ${origin || 'no remote'}, not ${repo.github}.`)
  if (tryRun('git', ['ls-remote', '--exit-code', '--heads', 'origin', repo.baseBranch], repo.path)) ok(`${key}: base branch ${repo.baseBranch}`)
  else bad(`${key}: base branch`, `origin has no branch called ${repo.baseBranch}.`)
  if (repo.browser) {
    const hasPlaywright = existsSync(join(repo.path, 'node_modules', '.bin', 'playwright'))
    ok(`${key}: browser testing on${hasPlaywright ? '' : ' (the repo has no Playwright yet; the first ticket that needs a browser adds it)'}`)
  }
  if (me) {
    const have = gh.labels(repo.github)
    for (const label of Object.values(config.labels)) {
      if (have.includes(label)) ok(`${key}: label ${label}`)
      else bad(`${key}: label ${label}`, `Run: gh label create ${label} --repo ${repo.github}`, () => gh.createLabel(repo.github, label))
    }
  }
  // Agents work from the base branch, so that is where the docs must be.
  if (tryRun('git', ['cat-file', '-e', `origin/${repo.baseBranch}:docs/agents/issue-tracker.md`], repo.path) !== undefined || existsSync(join(repo.path, 'docs', 'agents', 'issue-tracker.md'))) ok(`${key}: agent skills configured in the repo`)
  else if (pack.repoSetupSkill) bad(`${key}: agent skills config`, tryRun('git', ['cat-file', '-e', 'refs/heads/kiln/agent-docs:docs/agents/issue-tracker.md'], repo.path) !== undefined ? `The docs are written on the local branch kiln/agent-docs but not on ${repo.baseBranch} yet. Open the pull request from the board's Repos page and merge it.` : `On the board's Repos page, run the setup for ${key}. Or open Claude in ${repo.path} and run /${pack.repoSetupSkill}`)
  // Only where the sandbox copies an installed folder from the checkout is there something to look for here.
  const absent = repo.copyToWorktree.filter((dir) => !existsSync(join(repo.path, dir)))
  if (absent.length === 0) ok(`${key}: ${repo.copyToWorktree.length ? 'everything the sandbox copies from the checkout is there' : 'nothing to copy from the checkout'}`)
  else bad(`${key}: ${absent.join(', ')}`, `The sandbox copies ${absent.join(' and ')} from your checkout, and ${absent.length > 1 ? 'they are' : 'it is'} not there. Run: cd ${repo.path} && ${repo.hostInstall ?? repo.install}`)
}

console.log('')
if (fixed) console.log(`Fixed ${fixed} thing(s).`)
if (failed) {
  console.log(`${failed} thing(s) still need you. Fix them and run this again${FIX ? '' : ', or run "bun run setup --fix" to apply the safe ones'}.`)
  process.exit(1)
}
console.log('Everything is in place. Last step, once per repo (takes a few minutes):')
for (const key of Object.keys(repos)) console.log(`  bun run kiln ${key} --check-sandbox`)
console.log('Then: bun run board, and bun run feature <repo> <card>.')
