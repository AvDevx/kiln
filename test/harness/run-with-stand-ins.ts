// Runs the factory runner with the stand-in GitHub and the stand-in agents in
// place of the real ones. The tests start this file as a process of its own,
// because run.ts does its work when it is imported and ends with process.exit.
//
//   bun test/harness/run-with-stand-ins.ts <the runner's own arguments>
//
// KILN_TEST_DIR is the folder holding github.json and agents.json. KILN_HOME
// must be set too, so a run started by mistake can never reach the real state.

import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { useAgents } from '../../agents.ts'
import { useGitHub } from '../../github.ts'
import { fakeAgents } from '../fake-agents.ts'
import { fakeGitHub } from '../fake-github.ts'

const dir = process.env.KILN_TEST_DIR
if (!dir || !process.env.KILN_HOME) {
  console.error('run-with-stand-ins needs KILN_TEST_DIR and KILN_HOME. It is started by the tests, not by hand.')
  process.exit(2)
}

useGitHub(fakeGitHub(join(dir, 'github.json')))
useAgents(fakeAgents(join(dir, 'agents.json'), join(dir, 'agents-log.json')))

// The runner reads its arguments from process.argv, as if it had been started itself.
const runner = fileURLToPath(new URL('../../run.ts', import.meta.url))
process.argv = [process.argv[0]!, runner, ...process.argv.slice(2)]
await import(runner)
