// The lock on an agent-written design, and who the board takes an action from.
import { expect, test } from 'bun:test'
import { designHeaders, designPolicy, fromBoardPage } from '../designlock.ts'

const DESIGN_POLICY = designPolicy(4180)

const page = { host: '127.0.0.1:4180', origin: 'http://127.0.0.1:4180', 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' }

test("the board takes an action from its own page", () => {
  expect(fromBoardPage(page, 4180)).toBe(true)
})

test('it refuses a page on another local port, which the browser marks same-site', () => {
  expect(fromBoardPage({ ...page, origin: 'http://127.0.0.1:5173', 'sec-fetch-site': 'same-site' }, 4180)).toBe(false)
  // Even if such a page could forge the origin, the browser's own mark gives it away.
  expect(fromBoardPage({ ...page, 'sec-fetch-site': 'same-site' }, 4180)).toBe(false)
})

test('it refuses the locked design frame, whose origin is nobody', () => {
  expect(fromBoardPage({ ...page, origin: 'null', 'sec-fetch-site': 'cross-site' }, 4180)).toBe(false)
})

test('it refuses a request with no mark at all, a form post, and a request for another host', () => {
  const { 'sec-fetch-site': _, ...unmarked } = page
  expect(fromBoardPage(unmarked, 4180)).toBe(false)
  expect(fromBoardPage({ ...page, 'content-type': 'application/x-www-form-urlencoded' }, 4180)).toBe(false)
  expect(fromBoardPage({ ...page, host: 'evil.test:4180' }, 4180)).toBe(false)
})

test('a design may run its own scripts and nothing else', () => {
  expect(DESIGN_POLICY).toContain('sandbox allow-scripts;')
  expect(DESIGN_POLICY).not.toContain('allow-same-origin')
  for (const rule of ["default-src 'none'", "connect-src 'none'", "form-action 'none'", "base-uri 'none'"]) expect(DESIGN_POLICY).toContain(rule)
  // Nothing is loaded from anywhere: the only address in it is the board's, as the one page that may frame it.
  expect(DESIGN_POLICY.replace(/frame-ancestors [^;]+/, '')).not.toMatch(/https?:|\*/)
  expect(DESIGN_POLICY).toContain('frame-ancestors http://127.0.0.1:4180 http://localhost:4180')
})

test('the lock travels with the page, and a download is one named file', () => {
  expect(designHeaders(4180)['content-security-policy']).toBe(DESIGN_POLICY)
  expect(designHeaders(4180)['content-disposition']).toBeUndefined()
  expect(designHeaders(4180, 'Totals row "v2".html')['content-disposition']).toBe('attachment; filename="Totals-row-v2-.html"')
})
