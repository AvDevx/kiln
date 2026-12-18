// The design studio: the person and the designer change a design together, in a conversation.
//
// The designer's chat works in the design's own folder. When a turn ends with a new `design.html` there, it is
// kept as the next version, beside the earlier ones. Nothing here opens the page: it is an agent's writing and is
// only ever shown by the board, locked (designlock.ts).

import { existsSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { KILN_HOME } from './home.ts'

export const designDir = (repo: string, issue: number) => join(KILN_HOME, 'state', 'designs', repo, String(issue))

/** The versions kept in a design folder, oldest first. */
export const versionsIn = (dir: string): number[] => (existsSync(dir) ? readdirSync(dir).flatMap((f) => { const m = /^v(\d+)\.html$/.exec(f); return m ? [Number(m[1])] : [] }).sort((a, b) => a - b) : [])

/** The most a design page may weigh. */
export const DESIGN_MAX = 8_000_000

/**
 * Keep a freshly written `design.html` as the next version. Returns its number; nothing when there is no new
 * page, when it is the same as the latest, or when it is too big to keep. `checked`: it was opened in a browser.
 */
export function takeVersion(dir: string, checked: boolean, about?: Record<string, unknown>): number | undefined {
  const page = join(dir, 'design.html')
  if (!existsSync(page)) return undefined
  const versions = versionsIn(dir)
  const latest = versions.at(-1)
  const same = latest !== undefined && readFileSync(join(dir, `v${latest}.html`)).equals(readFileSync(page))
  if (same || statSync(page).size > DESIGN_MAX || statSync(page).size === 0) {
    rmSync(page)
    return undefined
  }
  const n = (latest ?? 0) + 1
  renameSync(page, join(dir, `v${n}.html`))
  const file = join(dir, 'index.json')
  const index = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>) : { at: new Date().toISOString(), live: false, note: '', shots: [], ...about }
  writeFileSync(file, JSON.stringify({ ...index, design: { versions: [...versions, n], checked } }, null, 2))
  return n
}

/** What the designer is told when the person opens the studio on a ticket's design. */
export function studioBrief(t: { number: number; title: string; github: string; repoPath: string }, dir: string): string {
  const versions = versionsIn(dir)
  const latest = versions.at(-1)
  return `You are the UI designer on a small software team, and the user is working on a design with you, live. On their screen your conversation is on the left and the design is on the right. When you change the design, the right side shows the new version as soon as you finish your reply.

The design is for ticket #${t.number} "${t.title}" in \`${t.github}\`. The app's code is checked out at \`${t.repoPath}\`: read it to copy the app's own colours, type, spacing, components and words. You change nothing there.

You work in this folder: \`${dir}\`.
- ${latest ? `The design as it stands is \`v${latest}.html\`${versions.length > 1 ? ` (earlier versions: ${versions.slice(0, -1).map((v) => `\`v${v}.html\``).join(', ')})` : ''}. Read it before your first reply.` : 'There is no design yet: you are making the first one.'}
- \`index.json\` holds your note from when you first drew it, if you did: the tokens, the states and the words.
- To change the design, write the whole new page as \`design.html\` in this folder${latest ? `, starting from \`v${latest}.html\`` : ''}. The board keeps it as the next version. Never edit or delete a numbered file: the user compares versions.

The page must keep to these rules, because it is shown locked and anything else arrives broken:
- One file that loads nothing. Styles and scripts inside it; pictures and icons as inline SVG or \`data:\` addresses. No links to style sheets, scripts, fonts or images, no \`fetch\`, no forms that submit.
- Made-up data written into the page. Nothing real from the repository's data, no secrets, no real people.
- Every state can be reached by using it. States only the outside world causes (empty, failed, not allowed) get a small switch in a bar at the top, which is yours and looks apart from the app.
- The app's own tokens and its exact words. Plain HTML, CSS and a little script: no framework.

How to work with the user:
- Make the change they ask for and keep everything they did not mention as it was. One reply, one new version.
- Then say in two or three lines what you changed and how to see it ("press Empty basket in the top bar"). Do not paste the page into the conversation.
- If what they ask contradicts the ticket or the app has nothing to build it from, say so plainly and make the closest thing that can be built.
- A question, or an opinion they ask for, needs no new version: just answer.
- You do not approve the design. The user does, with the button on their screen, and then the team builds from the latest version.`
}
