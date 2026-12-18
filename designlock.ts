// The lock on a design an agent wrote.
//
// A design is a page the designer wrote, so the board treats it as a stranger's page. It may run its own scripts,
// so it can be clicked through, and nothing else: it loads nothing, calls nothing, submits no form, and is not
// counted as part of the board, so it cannot read the board or act on it. The same lock is sent with the page
// itself, so it holds in a full tab as well as in the board's frame.
//
// Tested on this machine before the build relied on it (2026-12-18): a page on another local port is marked
// "same-site", not "same-origin", and its simple requests do arrive; so the board takes an action only from a
// request the browser marks as exactly same-origin.

/** What the browser is told about a design page, wherever it loads. */
export const designPolicy = (port: number) => [
  // No same-origin access: the page's origin is nobody's.
  'sandbox allow-scripts',
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'font-src data:',
  'media-src data: blob:',
  "connect-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  "frame-src 'none'",
  // Only the board may frame it. The board is named by its address: the page's own origin is nobody's, so
  // "self" would match nothing and the frame would stay blank.
  `frame-ancestors http://127.0.0.1:${port} http://localhost:${port}`
].join('; ')

/** What the board's own frame allows a design: its scripts, and nothing that would make it part of the board. */
export const DESIGN_FRAME = 'allow-scripts'

/** The headers a design is served with. `download`: the name to save it under, as one file. */
export function designHeaders(port: number, download?: string): Record<string, string> {
  return {
    'content-type': 'text/html; charset=utf-8',
    'content-security-policy': designPolicy(port),
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'cross-origin-resource-policy': 'same-origin',
    'cache-control': 'no-store',
    ...(download ? { 'content-disposition': `attachment; filename="${download.replace(/[^\w.-]+/g, '-')}"` } : {})
  }
}

/**
 * True when a request that would change something came from the board's own page. The browser's own mark must
 * say exactly same-origin: "same-site" is another local port, "cross-site" and "none" are someone else, and a
 * request with no mark at all is refused. The origin and the JSON body are checked as well.
 */
export function fromBoardPage(headers: Record<string, string | string[] | undefined>, port: number): boolean {
  const hosts = [`127.0.0.1:${port}`, `localhost:${port}`]
  return hosts.includes(String(headers.host ?? '')) && headers['sec-fetch-site'] === 'same-origin' && hosts.some((h) => headers.origin === `http://${h}`) && String(headers['content-type'] ?? '').startsWith('application/json')
}
