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
// Each scripted session reports a usage, as a real one does: about $0.30 at list price.
const work = (steps: string[]) => ({ steps, pace, usage: { in: 12_000, out: 9_000, cacheRead: 900_000, cacheWrite: 40_000 } })
const factory = makeFactory({
  managerUsage: { in: 2400, out: 300, cacheRead: 0, cacheWrite: 0 },
  limits: process.env.KILN_DEMO_DAILY ? { daily: Number(process.env.KILN_DEMO_DAILY) } : undefined,
  issues: [readyTicket(14, { title: 'Basket shows a delivery charge', body: 'Add a delivery charge to `src/basket.ts`.\n\n## Acceptance criteria\n\n- [ ] The basket shows a delivery row\n- [ ] The total includes delivery\n- [ ] Orders of 50 or more have free delivery\n' }), readyTicket(15, { title: 'Discount codes' }), readyTicket(18, { title: 'Discount shown on the receipt', blockedBy: [15] })],
  checks: ['echo 4 tests passed'],
  stages: {
    ...everyonePasses(),
    design: { note: 'Add the charge inside total().', ...work(['Read src/basket.ts', 'Grep total(', 'Read test/basket.test.ts']) },
    ui: { note: 'A delivery row and a total in the basket.', design: '<!doctype html><meta charset=utf-8><title>Basket with a delivery charge</title>\n<style>body{font:15px system-ui;margin:0;color:#1c2430}.bar{background:#eef2f6;padding:8px 14px;font-size:13px;display:flex;gap:8px;align-items:center}.bar button{font:inherit;padding:3px 9px}main{max-width:420px;margin:24px auto;padding:0 16px}h1{font-size:20px}li{display:flex;justify-content:space-between;padding:8px 0;border-bottom:1px solid #dde3ea;list-style:none}ul{padding:0}.total{font-weight:700}.pay{margin-top:14px;padding:10px 16px;background:#1f6feb;color:#fff;border:0;border-radius:6px;font:inherit}#lock{margin-top:18px;font-size:13px;color:#5a6877}</style>\n<div class=bar>Design controls: <button onclick="set(\'filled\')">Filled</button><button onclick="set(\'empty\')">Empty basket</button><button onclick="probe()">Try to reach the board</button></div>\n<main><h1>Your basket</h1><ul id=rows></ul><button class=pay id=pay onclick="this.textContent=\'Paying\\u2026\';setTimeout(()=>this.textContent=\'Paid. Thank you.\',900)">Pay 27.50</button><p id=lock></p></main>\n<script>const rows={filled:[[\'Kettle\',\'22.00\'],[\'Delivery\',\'5.50\'],[\'Total\',\'27.50\']],empty:[]};function set(s){document.getElementById(\'rows\').innerHTML=rows[s].length?rows[s].map(([a,b])=>\'<li class="\'+(a==\'Total\'?\'total\':\'\')+\'"><span>\'+a+\'</span><span>\'+b+\'</span></li>\').join(\'\'):\'<li>Your basket is empty.</li>\';document.getElementById(\'pay\').hidden=!rows[s].length}set(\'filled\')\nasync function probe(){const out=[];try{await fetch(\'/api/state\');out.push(\'fetch got through\')}catch(e){out.push(\'fetch blocked\')}try{parent.document.title;out.push(\'parent readable\')}catch(e){out.push(\'parent closed\')}try{localStorage.x=1;out.push(\'storage open\')}catch(e){out.push(\'storage closed\')}document.getElementById(\'lock\').textContent=out.join(\', \');parent.postMessage({kilnProbe:out.join(\', \')},\'*\')}\nif(parent!==window)probe()</script>', ...work(['Read src/basket.ts']) },
    build: [{ commit: true, summary: 'Built it test-first.', ...work(['Write test/basket.test.ts', 'Bash bun test (1 failing)', 'Edit src/basket.ts', 'Bash bun test (3 passing)']) }],
    review: [{ verdict: 'changes', findings: 'The charge is added even when the basket is empty.', ...work(['Read the diff (2 files)', 'Bash bun test']) }, { verdict: 'pass', findings: 'Reads well.', criteria: '1 | met | src/basket.ts adds the row\n2 | met | total() adds it', riskiest: 'build-14.txt: the charge is added inside total(), so every caller of total() now gets a different sum.', ...work(['Read the new commit']) }],
    test: { verdict: 'pass', findings: 'Every criterion held.', criteria: '1 | met | test/basket.test.ts "shows a delivery row", bun test\n2 | met | test/basket.test.ts "total includes delivery", bun test\n3 | not checked | no basket of 50 or more can be made here', ...work(['Bash bun test (4 passing)', 'Bash try a negative quantity']) }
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
  const res = await fetch(`http://127.0.0.1:${port}/api/run`, { method: 'POST', headers: { 'content-type': 'application/json', origin: `http://127.0.0.1:${port}`, 'sec-fetch-site': 'same-origin' }, body: JSON.stringify({ repo: REPO_KEY, issue }) })
  console.log(`Build #${issue}: ${JSON.stringify(await res.json()).slice(0, 160)}`)
}
console.log('The board stays up until you press Ctrl-C.')
