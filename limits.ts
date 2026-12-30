// What Kiln does when GitHub says "too many requests".
//
// GitHub has two kinds of limit. The hourly one is an allowance per login, counted apart for its GraphQL and its
// REST interface, and GitHub says when it is given back. The other trips on too many requests in a short time and
// has no stated end: GitHub asks for a wait of at least a minute, longer each time it trips again.
//
// Either way the request was not carried out, so asking again later is safe. This file only decides how long to
// wait. `github.ts` does the waiting.

/** True when what `gh` printed says a request limit stopped it. */
export const isRateLimit = (text: string): boolean => /rate limit|abuse detection|HTTP 429|submitted too quickly/i.test(text)

/** What is left of one hourly allowance, and when (seconds since 1970) it is given back. */
export interface Allowance {
  remaining: number
  reset: number
}

const MINUTE = 60_000
/** Past the reset, in case this machine's clock runs ahead of GitHub's. */
const MARGIN_MS = 5_000
const LONGEST_BLIND_WAIT_MS = 15 * MINUTE

/**
 * How long to wait before asking again, in milliseconds, and whether GitHub named the end.
 * `allowances` is what GitHub reports now, or undefined when it could not be asked. `attempt` counts from 0.
 */
export function waitFor(allowances: Allowance[] | undefined, attempt: number, now: number): { ms: number; known: boolean } {
  const spent = (allowances ?? []).filter((a) => a.remaining <= 0).map((a) => a.reset * 1000)
  if (spent.length) return { ms: Math.max(Math.max(...spent) - now, 0) + MARGIN_MS, known: true }
  return { ms: Math.min(MINUTE * 2 ** attempt, LONGEST_BLIND_WAIT_MS), known: false }
}

/** True for a `gh` call that changes something on GitHub. GitHub asks for a second between those. */
export function changes(args: string[]): boolean {
  if (args[0] === 'api') return args.includes('-X')
  return ['create', 'edit', 'comment', 'close', 'ready'].includes(args[1] ?? '')
}

/** "about 3 minutes", for a message a person reads. */
export function about(ms: number): string {
  if (ms < 90_000) return `about ${Math.max(Math.round(ms / 1000), 1)} seconds`
  return `about ${Math.round(ms / MINUTE)} minutes`
}
