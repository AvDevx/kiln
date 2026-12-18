// A practice floor to watch: a board on a spare port over a made-up repo, and one run of scripted agents that take
// their time. No Claude, no GitHub. Stop it with Ctrl-C; everything it made is deleted.
//
//   bun test/harness/demo.ts [port]

import { spawn } from 'node:child_process'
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
console.log(`Practice floor: http://127.0.0.1:${port}  (a run starts in 4 seconds)`)
await new Promise((r) => setTimeout(r, 4000))
const run = start('./run-with-stand-ins.ts', [REPO_KEY, '--max', '3'])
run.on('exit', () => console.log('The practice run ended. The board stays up until you press Ctrl-C.'))
