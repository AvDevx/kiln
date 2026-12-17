// The manager's controls for the board, as one command her chat is allowed to run.
//
// It talks to the running board, so a run it starts shows on the board like any
// other. The board takes it only with a key that the board hands to the
// manager's chat alone, in that chat's environment. No other chat is allowed to
// run this command, and without the key it does nothing.
//
//   tsx control.ts board
//   tsx control.ts send <repo> <issue> <role> "<what to do>"
//   tsx control.ts build <repo> <issue> [--restart]
//   tsx control.ts run [<repo> [<how many tickets>]]
//   tsx control.ts stop <pid>
//   tsx control.ts screens <repo> <issue>
//   tsx control.ts design <repo> <issue> approve|changes ["<what to change>"]

const port = Number(process.env.KILN_BOARD_PORT ?? 4180)
const [action, ...rest] = process.argv.slice(2)

function stop(message: string): never {
  console.error(message)
  process.exit(1)
}

const flags = new Set(rest.filter((a) => a.startsWith('--')))
const [a, b, c, ...more] = rest.filter((x) => !x.startsWith('--'))
const said = more.join(' ')
const bodies: Record<string, () => Record<string, unknown>> = {
  board: () => ({}),
  send: () => (a && b && c ? { repo: a, issue: Number(b), to: c, say: said } : stop('Usage: send <repo> <issue> <role> "<what to do>"')),
  build: () => (a && b ? { repo: a, issue: Number(b), restart: flags.has('--restart') } : stop('Usage: build <repo> <issue> [--restart]')),
  run: () => ({ repo: a ?? '', max: b ?? '' }),
  stop: () => (a ? { pid: Number(a) } : stop('Usage: stop <pid>')),
  screens: () => (a && b ? { repo: a, issue: Number(b) } : stop('Usage: screens <repo> <issue>')),
  design: () => (a && b && (c === 'approve' || c === 'changes') ? { repo: a, issue: Number(b), answer: c, say: said } : stop('Usage: design <repo> <issue> approve|changes ["<what to change>"]'))
}
const make = action ? bodies[action] : undefined
if (!make) stop(`Say what to do: ${Object.keys(bodies).join(', ')}.`)

const key = process.env.KILN_CONTROL_KEY ?? ''
if (!key) stop('This only works from the manager\'s chat on the board.')
try {
  const res = await fetch(`http://127.0.0.1:${port}/api/control`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-kiln-control': key }, body: JSON.stringify({ do: action, ...make() }) })
  const out = (await res.json()) as { error?: string }
  console.log(JSON.stringify(out, null, 1))
  process.exit(out.error ? 1 : 0)
} catch (error) {
  stop(`The board did not answer: ${error instanceof Error ? error.message : String(error)}`)
}
