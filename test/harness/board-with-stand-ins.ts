// Runs the board with the stand-in GitHub in place of the real one, beside a
// runner started by run-with-stand-ins.ts. For watching the floor by hand and
// for tests of the board: nothing real is read or changed.
//
//   KILN_HOME=... KILN_TEST_DIR=... KILN_BOARD_PORT=4311 bun test/harness/board-with-stand-ins.ts

import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { useGitHub } from '../../github.ts'
import { fakeGitHub } from '../fake-github.ts'
import { useSessions } from '../../sessions.ts'

const dir = process.env.KILN_TEST_DIR
if (!dir || !process.env.KILN_HOME || !process.env.KILN_BOARD_PORT) {
  console.error('board-with-stand-ins needs KILN_TEST_DIR, KILN_HOME and KILN_BOARD_PORT, so it can never be the real board.')
  process.exit(2)
}

useGitHub(fakeGitHub(join(dir, 'github.json')))
// A chat on this board is answered by a script, a word at a time, so the page can be watched without Claude.
useSessions({
  open(options) {
    let closed = false
    let n = 0
    return {
      async send(text, hear) {
        hear({ type: 'session', id: options.resume ?? 'practice-session' })
        // The manager's stand-in uses her real tools, so the levels can be watched: "fold 15 into 14" asks, "send this back" acts.
        const use = async (name: string, args: object) => JSON.parse((await options.tools!.find((t) => t.name === name)!.run(args)).content[0]!.text)
        const open = /ticket #(\d+) in the repo "([^"]+)" open/.exec(text)
        let did = ''
        if (options.tools && /fold 15 into 14/i.test(text)) {
          hear({ type: 'tool', name: 'mcp__board__change_tickets', input: {} })
          did = JSON.stringify(await use('change_tickets', { repo: open?.[2] ?? 'demo', why: 'Fold ticket 15 into 14: they change the same screen.', changes: [{ do: 'edit', issue: 14, title: 'Totals and export on the orders page', body: 'Show the totals row and add the export button.\n\n- Totals under the table\n- Export as CSV' }, { do: 'close', issue: 15, why: 'Folded into #14.' }] }))
        } else if (options.tools && /send this back/i.test(text) && open) {
          hear({ type: 'tool', name: 'mcp__board__send_back', input: {} })
          did = JSON.stringify(await use('send_back', { repo: open[2], issue: Number(open[1]), to: 'tester', say: text.split('\n').at(-1) }))
        }
        // In the design studio the stand-in designer really writes a page, so a new version shows on the right.
        if (options.cwd.includes('/state/designs/') && /bold|bigger|change|make/i.test(text)) {
          const { readdirSync, readFileSync, writeFileSync } = await import('node:fs')
          const latest = readdirSync(options.cwd).filter((f) => /^v\d+\.html$/.test(f)).sort((x, y) => Number(x.slice(1, -5)) - Number(y.slice(1, -5))).at(-1)
          hear({ type: 'tool', name: 'Read', input: { file_path: `${options.cwd}/${latest}` } })
          await new Promise((r) => setTimeout(r, 600))
          const page = latest ? readFileSync(`${options.cwd}/${latest}`, 'utf8') : '<!doctype html><title>Design</title><main><h1>Your basket</h1></main>'
          hear({ type: 'tool', name: 'Write', input: { file_path: `${options.cwd}/design.html` } })
          writeFileSync(`${options.cwd}/design.html`, page.replace('</style>', `.total{font-size:${18 + 2 * n}px;color:#b3261e}</style>`).replace('<h1>Your basket</h1>', `<h1>Your basket</h1><p>Changed in the studio, message ${n + 1}.</p>`))
          did = 'studio'
        }
        if (did === 'studio') {
          n++
          const short = 'Practice board: I made the total larger and red, and added a line under the heading. Look at the Total row on the right.'
          for (const word of short.split(/(?<= )/)) { await new Promise((r) => setTimeout(r, 40)); hear({ type: 'words', text: word }) }
          hear({ type: 'said', text: short })
          return {}
        }
        if (did) {
          const short = `Practice board: her tool answered ${did.slice(0, 220)}`
          for (const word of short.split(/(?<= )/)) hear({ type: 'words', text: word })
          hear({ type: 'said', text: short })
          return {}
        }
        const reply = `This is the practice board, so a script answers, not Claude. That was message ${++n} of this open session, and you wrote ${text.split(/\s+/).length} words. The answer arrives a word at a time, as a real one does.`
        for (const word of reply.split(/(?<= )/)) {
          await new Promise((r) => setTimeout(r, 70))
          hear({ type: 'words', text: word })
        }
        hear({ type: 'said', text: reply })
        return {}
      },
      async interrupt() {},
      close: () => void (closed = true),
      get closed() {
        return closed
      }
    }
  }
})
// A run started from this board is the scripted runner, never the real one.
process.env.KILN_RUNNER_STAND_IN = JSON.stringify([process.execPath, fileURLToPath(new URL('./run-with-stand-ins.ts', import.meta.url))])
await import(fileURLToPath(new URL('../../board.ts', import.meta.url)))
