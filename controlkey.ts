// The key the manager's control command shows the board. Made new each time the board starts and kept in memory
// only: it is handed to the manager's chat in its environment and written nowhere, so nothing else on the machine,
// a sandboxed agent included, can read it from a file.
import { randomBytes } from 'node:crypto'

export const CONTROL_KEY = randomBytes(24).toString('hex')
