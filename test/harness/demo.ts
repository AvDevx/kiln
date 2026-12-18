// A practice floor to watch: a board on a spare port over a made-up repo, and one run of scripted agents that take
// their time. No Claude, no GitHub. Stop it with Ctrl-C; everything it made is deleted.
//
//   bun test/harness/demo.ts [port]

import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { everyonePasses, makeFactory, readyTicket, REPO_KEY } from './factory.ts'

const port = process.argv[2] ?? '4311'
const pace = Number(process.env.KILN_DEMO_PACE ?? 2500)
const work = (steps: string[]) => ({ steps, pace })
const factory = makeFactory({
  issues: [readyTicket(14, { title: 'Basket shows a delivery charge' }), readyTicket(15, { title: 'Discount codes' }), readyTicket(18, { title: 'Discount shown on the receipt', blockedBy: [15] })],
  stages: {
    ...everyonePasses(),
    design: { note: 'Add the charge inside total().', ...work(['Read src/basket.ts', 'Grep total(', 'Read test/basket.test.ts']) },
    ui: { note: 'No screen changes.', ...work(['Read src/basket.ts']) },
    build: [{ commit: true, summary: 'Built it test-first.', ...work(['Write test/basket.test.ts', 'Bash bun test (1 failing)', 'Edit src/basket.ts', 'Bash bun test (3 passing)']) }],
    review: [{ verdict: 'changes', findings: 'The charge is added even when the basket is empty.', ...work(['Read the diff (2 files)', 'Bash bun test']) }, { verdict: 'pass', findings: 'Reads well.', ...work(['Read the new commit']) }],
    test: { verdict: 'pass', findings: 'Every criterion held.', ...work(['Bash bun test (4 passing)', 'Bash try a negative quantity']) }
  }
})
// A grilling that has ended with a proposal, to try changing and publishing it. Publishing goes to the stand-in GitHub.
const at = new Date().toISOString()
const body = (what: string) => `## What to build\n\n${what}\n\n## Acceptance criteria\n\n- [ ] It works as described, with a test.\n\n## Out of scope\n\nAnything not named above.`
const grills = join(factory.dir, 'home', 'state', 'grills')
mkdirSync(grills, { recursive: true })
writeFileSync(join(grills, 'practice1.json'), JSON.stringify({
  id: 'practice1', card: 'Gift wrapping at checkout', repo: REPO_KEY, status: 'waiting', started: at, updated: at,
  turns: [{ who: 'team', at, text: 'Here is how I would cut it: one ticket for the option and its price, one for the courier label because it needs a key from you first, and a change to the open ticket #15 so a discount code does not apply to wrapping.' }],
  proposal: {
    spec: { repo: REPO_KEY, title: 'Gift wrapping at checkout', body: 'A shopper can ask for an order to be gift wrapped, for a fixed charge, with a short note.' },
    tickets: [
      { id: 'T1', repo: REPO_KEY, title: 'Gift wrap option with a fixed charge', body: body('Add a gift wrap choice to the basket and add its charge to the total.'), screen: true, blockedBy: [], waitsFor: [] },
      { id: 'T2', repo: REPO_KEY, title: 'Print the gift note on the courier label', body: body('Send the gift note to the courier when the label is made.'), why: 'It cannot start until the courier key exists, and the option is worth merging before that.', blockedBy: ['T1'], waitsFor: ['C1'] },
      { id: 'T3', repo: REPO_KEY, title: 'Gift note has a length limit', body: body('Refuse a gift note longer than 200 characters.'), why: 'Worth reviewing on its own.', blockedBy: ['T1'], waitsFor: [] },
      { id: 'T4', repo: REPO_KEY, title: 'Discount codes', body: body('Discount codes, as before, and they never reduce the gift wrap charge.'), change: { number: 15, summary: 'Adds one rule: a code does not apply to the gift wrap charge.' }, blockedBy: [], waitsFor: [] }
    ],
    forYou: [{ id: 'C1', text: 'Create a label key in the courier account and put it in the app settings.' }]
  },
  problems: []
}))

const env = { ...factory.env, KILN_BOARD_PORT: port } as NodeJS.ProcessEnv
const start = (file: string, args: string[]) => spawn(process.execPath, [fileURLToPath(new URL(file, import.meta.url)), ...args], { cwd: factory.dir, env, stdio: 'inherit' })
const board = start('./board-with-stand-ins.ts', [])
const end = () => {
  board.kill()
  factory.cleanup()
  process.exit(0)
}
process.on('SIGINT', end)
process.on('SIGTERM', end)
console.log(`Practice floor: http://127.0.0.1:${port}  (the ready tickets are prepared first; three are clicked in 10 seconds: one starts, two wait their turn)`)
await new Promise((r) => setTimeout(r, Number(process.env.KILN_DEMO_CLICK_AFTER ?? 10_000)))
// Clicked the way the page clicks, so the runs are the board's own and the second and third join its queue.
for (const issue of [14, 15, 18]) {
  const res = await fetch(`http://127.0.0.1:${port}/api/run`, { method: 'POST', headers: { 'content-type': 'application/json', origin: `http://127.0.0.1:${port}` }, body: JSON.stringify({ repo: REPO_KEY, issue }) })
  console.log(`Build #${issue}: ${JSON.stringify(await res.json()).slice(0, 160)}`)
}
console.log('The board stays up until you press Ctrl-C.')
