// What the pipeline manager asked to do that waits for the person's press.
//
// She works from the Claude app, so there is no chat on the board to keep her requests with, as the manager's are
// kept. They are kept here, in one file, and shown on the floor. A request changes nothing: the page shows the
// person what would change, before and after, and only their press on the page carries it out (carryOut, in
// controls.ts). She is never told "yes" by anything she can write to.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { carryOut, type Ask, type Board } from './controls.ts'
import { KILN_HOME } from './home.ts'

const FILE = () => join(KILN_HOME, 'state', 'held.json')
/** The answered ones are kept for a while, so she can be told what came of each. */
const KEEP = 60

function read(): Ask[] {
  try {
    return existsSync(FILE()) ? (JSON.parse(readFileSync(FILE(), 'utf8')) as Ask[]) : []
  } catch {
    return []
  }
}
function write(all: Ask[]): void {
  mkdirSync(dirname(FILE()), { recursive: true })
  const open = all.filter((a) => a.state === 'open')
  const done = all.filter((a) => a.state !== 'open').slice(-KEEP)
  writeFileSync(FILE(), JSON.stringify([...done, ...open].sort((a, b) => a.at.localeCompare(b.at)), null, 1))
}

/** Keep a request for the person's press. */
export function hold(ask: Ask): void {
  write([...read(), ask])
}

/** Every request, oldest first: what waits, and what came of the ones that were answered. */
export const heldAll = (): Ask[] => read()
export const heldOpen = (): Ask[] => read().filter((a) => a.state === 'open')

/**
 * The person's press. On yes it is carried out, in her name, by the board it is given. Returns the request as it
 * now stands, or why it could not be answered.
 */
export async function answerHeld(board: Board, id: string, yes: boolean): Promise<Ask | string> {
  const all = read()
  const ask = all.find((a) => a.id === id)
  if (!ask) return 'No such request.'
  if (ask.state !== 'open') return 'That was already answered.'
  // Marked before it runs, so a second press cannot do it twice.
  ask.state = yes ? 'yes' : 'no'
  write(all)
  if (yes) {
    await carryOut(board, ask)
    write(all)
  }
  return ask
}
