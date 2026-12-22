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

// The board's own frame (board.html) allows a design the same and no more: sandbox="allow-scripts".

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

/**
 * What in a design page would arrive broken under the lock: anything it loads, calls or submits. Empty when the
 * page keeps to the rules. The lock stops these whatever this says; this is so the page's maker is told, not the
 * person looking at a blank design.
 */
export function designProblems(html: string): string[] {
  const out: string[] = []
  const has = (re: RegExp) => re.test(html)
  if (!/<(?:html|body|main|div|section|svg)\b/i.test(html)) out.push('This is not an HTML page.')
  if (has(/<script\b[^>]*\bsrc\s*=/i)) out.push('It loads a script from a file or an address (<script src>). Put every script inside the page.')
  if (has(/<link\b[^>]*\brel\s*=\s*["']?(?:stylesheet|preload|modulepreload|preconnect|icon)/i)) out.push('It links to a style sheet, font or icon (<link>). Put the styles inside the page.')
  if (has(/@import\b/i)) out.push('Its styles use @import. Put the styles inside the page.')
  if (has(/\burl\(\s*["']?(?!data:|#|["']?\))/i)) out.push('Its styles load a file with url(...). Use a data: address or inline SVG.')
  if (has(/<(?:img|video|audio|source|track|embed|input)\b[^>]*\bsrc\s*=\s*["']?(?!data:|blob:)[^"'\s>]/i) || has(/\bsrcset\s*=/i)) out.push('It loads a picture or media from a file or an address. Use inline SVG or a data: address.')
  if (has(/<(?:iframe|frame|object)\b/i)) out.push('It holds a frame or an embedded object. A design is one page.')
  if (has(/\bfetch\s*\(|XMLHttpRequest|\bWebSocket\s*\(|\bEventSource\s*\(|sendBeacon|\bimport\s*\(/)) out.push('Its script calls out (fetch, XMLHttpRequest, a socket or a dynamic import). Write made-up data into the page.')
  if (has(/<form\b[^>]*\baction\s*=/i)) out.push('It has a form that submits somewhere (<form action>). Handle the press in the page\'s own script.')
  if (has(/<base\b/i)) out.push('It sets a <base> address. Leave it out.')
  return out
}
