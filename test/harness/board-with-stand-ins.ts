// Runs the board with the stand-in GitHub in place of the real one, beside a
// runner started by run-with-stand-ins.ts. For watching the floor by hand and
// for tests of the board: nothing real is read or changed.
//
//   KILN_HOME=... KILN_TEST_DIR=... KILN_BOARD_PORT=4311 bun test/harness/board-with-stand-ins.ts

import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { useGitHub } from '../../github.ts'
import { fakeGitHub } from '../fake-github.ts'

const dir = process.env.KILN_TEST_DIR
if (!dir || !process.env.KILN_HOME || !process.env.KILN_BOARD_PORT) {
  console.error('board-with-stand-ins needs KILN_TEST_DIR, KILN_HOME and KILN_BOARD_PORT, so it can never be the real board.')
  process.exit(2)
}

useGitHub(fakeGitHub(join(dir, 'github.json')))
await import(fileURLToPath(new URL('../../board.ts', import.meta.url)))
