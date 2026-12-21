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
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { allRepos, config, HERE, repoOrFail, repos } from './config.ts'
import { github as gh } from './github.ts'
import { KILN_HOME } from './home.ts'
import { problemsWith, PROPOSING, publish, readProposal, settleRepos } from './proposal.ts'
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

// In a terminal there is no page to show the proposal on, so the session leaves it in a file and this script asks.
const key = `f${Date.now().toString(36)}`
const proposalFile = join(KILN_HOME, 'state', 'proposals', `${key}.json`)
prompt += `\n\n## How to hand over the proposal here\n\nThis session runs in a terminal, not on the board's page, so there are no kiln-questions or kiln-proposal blocks: ask your questions in plain text. You cannot publish issues and must not try. When the proposal is ready, write it with the Write tool to \`${proposalFile}\` as one JSON object and nothing else, in this shape, and follow every rule below about what goes in it. Then tell the user to exit the session (type \`/exit\`): Kiln shows them the list and asks before it publishes.\n\n${'```'}\n{"spec": {"repo": "<repo's short name>", "title": "...", "body": "..."}, "tickets": [{"id": "T1", "repo": "<repo's short name>", "title": "...", "body": "...", "why": "...", "screen": true, "blockedBy": [], "waitsFor": ["C1"], "change": {"number": 12, "summary": "..."}, "priority": false}], "forYou": [{"id": "C1", "text": "..."}]}\n${'```'}\n\nThe repos' short names: ${Object.keys(repos).join(', ')}.\n\nThe rules, written for the board's page; where they say to end your message with a block, write the file instead:${PROPOSING}`

if (PRINT) {
  console.log(prompt)
  process.exit(0)
}
console.log(`Kiln: starting "${card}" ${repoKey ? `in ${repoKey}` : `across ${Object.keys(repos).join(', ')}`}. A Claude session opens now; exit it when it says the proposal is ready.\n`)

const dirs = folders.flatMap((d) => ['--add-dir', d])
// On the record, a feature with no repo of its own is filed under "*".
const filedUnder = repoKey ?? '*'
// The prompt goes first: --add-dir takes every word after it as a folder, and would swallow the prompt.
mkdirSync(join(KILN_HOME, 'state', 'proposals'), { recursive: true })
const session = spawn('claude', [prompt, ...dirs], { cwd: where, stdio: 'inherit' })
if (session.pid) record({ repo: filedUnder, kind: 'grilling', card, pid: session.pid })
const code = await new Promise<number>((resolve) => {
  session.on('exit', (c) => resolve(c ?? 1))
  session.on('error', (e) => fail(`Could not start claude: ${e.message}`))
})
record({ repo: filedUnder, kind: 'grilled', card })
if (code !== 0) fail(`\nThe Claude session ended with code ${code}. Nothing was built.`)

// Nothing is on GitHub yet. Show what the session proposes, and publish only on a yes.
let proposal: ReturnType<typeof readProposal>
try {
  proposal = existsSync(proposalFile) ? readProposal(JSON.parse(readFileSync(proposalFile, 'utf8'))) : undefined
} catch {
  fail(`\nThe session's proposal at ${proposalFile} could not be read. Nothing was published.`)
}
if (!proposal) fail('\nThe session left no proposal. Nothing was published.')
for (const item of [...proposal.tickets, ...(proposal.spec ? [proposal.spec] : [])]) if (!item.repo && repoKey) item.repo = repoKey
settleRepos(proposal, repos)
console.log('\nKiln: the session proposes:\n')
if (proposal.spec) console.log(`  spec      ${proposal.spec.repo}: ${proposal.spec.title}`)
for (const t of proposal.tickets) {
  console.log(`  ${t.change ? `change #${t.change.number}` : 'new'.padEnd(9)} ${t.repo}: ${t.title}${t.screen ? ' (has a screen)' : ''}`)
  if (t.change?.summary) console.log(`            changes: ${t.change.summary}`)
  if (t.why) console.log(`            separate because: ${t.why}`)
  if (t.blockedBy.length) console.log(`            after: ${t.blockedBy.join(', ')}`)
  for (const c of t.waitsFor) console.log(`            waits for you: ${proposal.forYou.find((x) => x.id === c)?.text ?? c}`)
}
if (proposal.forYou.length) console.log(`\n  For you, not tickets:\n${proposal.forYou.map((c) => `    - ${c.text}`).join('\n')}`)
const problems = problemsWith(proposal, Object.keys(repos))
if (problems.length) fail(`\nThis proposal cannot be published:\n${problems.map((p) => `  - ${p}`).join('\n')}\nIt is kept at ${proposalFile}. Start the feature from the board to change the list there.`)
const ask = createInterface({ input: process.stdin, output: process.stdout })
const yes = (await ask.question('\nPublish these to GitHub? [y/N] ')).trim().toLowerCase()
ask.close()
if (yes !== 'y' && yes !== 'yes') {
  console.log(`Nothing was published. The proposal is kept at ${proposalFile}.`)
  process.exit(0)
}
const made = publish(proposal, { repos, readyLabel: config.labels.ready, priorityLabel: config.labels.priority || 'priority', me: gh.login(), feature: card, key })
for (const i of made.issues) console.log(`  ${i.changed ? 'changed' : 'created'} ${repos[i.repo]?.github}#${i.number}  ${i.title}`)
for (const n of made.notes) console.log(`  note: ${n}`)
if (made.error) fail(`\nPublishing stopped partway: ${made.error}\nWhat was made is listed above.`)
rmSync(proposalFile, { force: true })

console.log('\nKiln: published. Tickets that are ready to build:\n')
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
