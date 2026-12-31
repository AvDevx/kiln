// Work that was asked for while a run was going in the same repo. Two runs in one repo would fight over its
// branches, so the second click waits here, in the order it came, and the board starts it when the repo is free.
// Kept in a file, so a restart of the board loses nothing.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { KILN_HOME } from './home.ts'

export interface Queued {
  id: string
  at: string
  /** The repo it needs to itself. Empty for a run over every repo, which needs them all. */
  repo: string
  /** In words, as a run is described: "demo: ticket #12". */
  what: string
  /** What was asked, to start it with when its turn comes. */
  body: Record<string, unknown>
}

const FILE = join(KILN_HOME, 'state', 'queue.json')

export function queued(): Queued[] {
  try {
    return JSON.parse(readFileSync(FILE, 'utf8')) as Queued[]
  } catch {
    return []
  }
}

function save(list: Queued[]): void {
  mkdirSync(dirname(FILE), { recursive: true })
  writeFileSync(FILE, JSON.stringify(list, null, 2))
}

/** Add to the end. Asking twice for the same thing keeps one place in the queue, the first. */
export function enqueue(item: Omit<Queued, 'id' | 'at'>): { item: Queued; already: boolean } {
  const list = queued()
  const same = list.find((q) => q.what === item.what)
  if (same) return { item: same, already: true }
  const added: Queued = { id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, at: new Date().toISOString(), ...item }
  save([...list, added])
  return { item: added, already: false }
}

/** Take one out: because its turn came, or because the person changed their mind. False when it was not there. */
export function dequeue(id: string): boolean {
  const list = queued()
  if (!list.some((q) => q.id === id)) return false
  save(list.filter((q) => q.id !== id))
  return true
}

/** Move a waiting item to the front. */
export function toFront(id: string): boolean {
  const list = queued()
  const item = list.find((q) => q.id === id)
  if (!item) return false
  save([item, ...list.filter((q) => q.id !== id)])
  return true
}

/**
 * Which waiting items can start now, given the repos with a run going. Nothing jumps the queue: an item waits
 * behind every earlier item that needs the same repo, and behind an earlier run over every repo.
 */
export function canStart(list: Queued[], busy: { everything: boolean; repos: Set<string> }): Queued[] {
  const out: Queued[] = []
  const taken = new Set(busy.repos)
  let all = busy.everything
  for (const q of list) {
    if (all) break
    if (!q.repo) {
      // It needs every repo: it starts only with nothing going and nothing ahead of it, and then nothing follows it.
      if (taken.size === 0) out.push(q)
      all = true
    } else if (!taken.has(q.repo)) {
      out.push(q)
      taken.add(q.repo)
    }
  }
  return out
}
