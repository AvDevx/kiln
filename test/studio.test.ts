// The design studio: a page the designer writes in the design's folder becomes the next version.
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test } from 'bun:test'
import { studioBrief, takeVersion, versionsIn } from '../studio.ts'

let dir = ''
const fresh = () => (dir = mkdtempSync(join(tmpdir(), 'kiln-studio-')))
afterEach(() => rmSync(dir, { recursive: true, force: true }))

test('a new page is kept as the next version, beside the earlier ones', () => {
  fresh()
  writeFileSync(join(dir, 'design.html'), '<p>one</p>')
  expect(takeVersion(dir, false)).toBe(1)
  writeFileSync(join(dir, 'design.html'), '<p>two</p>')
  expect(takeVersion(dir, false)).toBe(2)

  expect(versionsIn(dir)).toEqual([1, 2])
  expect(readFileSync(join(dir, 'v1.html'), 'utf8')).toBe('<p>one</p>')
  expect(existsSync(join(dir, 'design.html'))).toBe(false)
  expect(JSON.parse(readFileSync(join(dir, 'index.json'), 'utf8')).design).toEqual({ versions: [1, 2], checked: false })
})

test('a reply that changed nothing makes no version', () => {
  fresh()
  expect(takeVersion(dir, false)).toBeUndefined()
  writeFileSync(join(dir, 'design.html'), '<p>one</p>')
  takeVersion(dir, false)
  writeFileSync(join(dir, 'design.html'), '<p>one</p>')
  expect(takeVersion(dir, false)).toBeUndefined()
  expect(versionsIn(dir)).toEqual([1])
})

test('what the index already says of the design is kept', () => {
  fresh()
  writeFileSync(join(dir, 'index.json'), JSON.stringify({ note: 'The tokens.', shots: [{ file: '01.png', caption: 'Filled' }] }))
  writeFileSync(join(dir, 'design.html'), '<p>one</p>')
  takeVersion(dir, true)
  expect(JSON.parse(readFileSync(join(dir, 'index.json'), 'utf8'))).toMatchObject({ note: 'The tokens.', shots: [{ file: '01.png' }], design: { versions: [1], checked: true } })
})

test('the designer is told which version stands and never to touch a numbered one', () => {
  fresh()
  writeFileSync(join(dir, 'v1.html'), 'a')
  writeFileSync(join(dir, 'v2.html'), 'b')
  const brief = studioBrief({ number: 14, title: 'Basket', github: 'acme/app', repoPath: '/repo' }, dir)
  expect(brief).toContain('The design as it stands is `v2.html` (earlier versions: `v1.html`)')
  expect(brief).toContain('Never edit or delete a numbered file')
})
