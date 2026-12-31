// What a repo's base branch fails before any ticket touches it. The runner runs a failing check on the base once
// per commit of the base and keeps the result here, so a ticket is never blamed for it and the person sees it once,
// as the repo's problem.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { KILN_HOME } from './home.ts'

export interface Health {
  repo: string
  /** The base branch that was checked, and the commit it was at. */
  base: string
  sha: string
  at: string
  /** Each command run on the base at that commit. */
  ran: { command: string; ok: boolean; tail?: string }[]
}

const fileOf = (repo: string) => join(KILN_HOME, 'state', 'health', `${repo.replace(/[^\w.-]/g, '_')}.json`)

export function readHealth(repo: string): Health | undefined {
  try {
    return existsSync(fileOf(repo)) ? (JSON.parse(readFileSync(fileOf(repo), 'utf8')) as Health) : undefined
  } catch {
    return undefined
  }
}

export function saveHealth(h: Health): void {
  mkdirSync(dirname(fileOf(h.repo)), { recursive: true })
  writeFileSync(fileOf(h.repo), JSON.stringify(h, null, 1))
}

/** The commands that fail on the base. */
export const failingOn = (h: Health | undefined): string[] => (h?.ran ?? []).filter((r) => !r.ok).map((r) => r.command)
