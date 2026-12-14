// Start a feature: grill, then spec and tickets, then offer to build.
//
//   bun run feature [<repo>] <card or idea> [--print-prompt]
//   bun run feature PROJ-123                          Kiln finds which repos it touches
//   bun run feature "add a dark mode toggle"
//   bun run feature web-app PROJ-123                  keep it in one repo
//
// Opens a normal interactive Claude session (outside the sandbox, with your
// own skills and connectors): in the repo you named, or with every repo
// readable when you named none. When you exit it, the factory lists
// the tickets that are ready and asks before building them.

import { spawn, spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { allRepos, HERE, repoOrFail, repos } from './config.ts'
import { startOf } from './start.ts'
import { record } from './state.ts'

function fail(message: string): never {
  console.error(message)
  process.exit(1)
}

// --print-prompt shows the prompt the session would get, and starts nothing.
const PRINT = process.argv.includes('--print-prompt')
const words = process.argv.slice(2).filter((a) => a !== '--print-prompt')
// A first word that names a repo keeps the feature in that repo. Anything else is the feature itself,
// and the session works out which repos it touches before it asks anything.
const repoKey = words[0] !== undefined && words[0] in allRepos && words.length > 1 ? words[0] : undefined
const card = (repoKey ? words.slice(1) : words).join(' ').trim()
if (!card) fail(`Usage: bun run feature [<repo>] <card or idea> [--print-prompt]\nLeave the repo out and Kiln finds which ones the feature touches.\nRepos: ${Object.keys(allRepos).join(', ')}`)
if (repoKey) repoOrFail(repoKey)
let prompt: string, where: string, folders: string[]
try {
  ;({ prompt, cwd: where, dirs: folders } = startOf(card, repoKey))
} catch (error) {
  fail(error instanceof Error ? error.message : String(error))
}

if (PRINT) {
  console.log(prompt)
  process.exit(0)
}
console.log(`Kiln: starting "${card}" ${repoKey ? `in ${repoKey}` : `across ${Object.keys(repos).join(', ')}`}. A Claude session opens now; exit it when it says the tickets are published.\n`)

const dirs = folders.flatMap((d) => ['--add-dir', d])
// On the record, a feature with no repo of its own is filed under "*".
const filedUnder = repoKey ?? '*'
// The prompt goes first: --add-dir takes every word after it as a folder, and would swallow the prompt.
const session = spawn('claude', [prompt, ...dirs], { cwd: where, stdio: 'inherit' })
if (session.pid) record({ repo: filedUnder, kind: 'grilling', card, pid: session.pid })
const code = await new Promise<number>((resolve) => {
  session.on('exit', (c) => resolve(c ?? 1))
  session.on('error', (e) => fail(`Could not start claude: ${e.message}`))
})
record({ repo: filedUnder, kind: 'grilled', card })
if (code !== 0) fail(`\nThe Claude session ended with code ${code}. Nothing was built.`)

console.log('\nKiln: the session ended. Tickets that are ready to build:\n')
const tsx = join(HERE, 'node_modules', '.bin', 'tsx')
const runner = join(HERE, 'run.ts')
// With no repo named, the runner goes through every repo.
const target = repoKey ? [repoKey] : []
const preview = spawnSync(tsx, [runner, ...target, '--dry-run'], { cwd: HERE, encoding: 'utf8' })
process.stdout.write(preview.stdout)
process.stderr.write(preview.stderr)
if (preview.status !== 0 || !/^\s+pick /m.test(preview.stdout)) process.exit(preview.status ?? 1)

const rl = createInterface({ input: process.stdin, output: process.stdout })
const answer = (await rl.question('\nBuild these now? Each ticket takes several minutes. [y/N] ')).trim().toLowerCase()
rl.close()
if (answer !== 'y' && answer !== 'yes') {
  console.log(`Not building. Run it later with: bun run kiln${repoKey ? ` ${repoKey}` : ''}`)
  process.exit(0)
}
const build = spawnSync(tsx, [runner, ...target], { cwd: HERE, stdio: 'inherit' })
process.exit(build.status ?? 1)
