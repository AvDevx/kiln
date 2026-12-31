// A feature seen whole: what one ticket's reviewer is told about the rest, and how the review of all of it is read.

import { expect, test } from 'bun:test'
import { featureNote, findingText, isWhole, markOf, readReview, reviewPrompt, type Piece, type Whole } from '../whole.ts'

const piece = (number: number, more: Partial<Piece> = {}): Piece => ({ repo: number === 1 ? 'api' : 'web', github: number === 1 ? 'acme/api' : 'acme/web', number, title: `Part ${number}`, check: false, body: `Ask ${number}`, work: 'open', pr: `https://github.test/pull/${number}`, diff: `+line ${number}`, ...more })
const whole = (pieces: Piece[]): Whole => ({ id: 'f-1', title: 'Remove LPs', tickets: pieces, pieces, specText: '#9: Remove LPs\n\nThe spec.' })

test('a ticket’s reviewer is told what every other ticket asks for and changed, and nothing about its own', () => {
  const note = featureNote(whole([piece(1), piece(2), piece(3, { check: true, work: 'none', pr: undefined, diff: undefined })]), { repo: 'web', number: 2 })
  expect(note).toContain('one of 3 in the feature "Remove LPs"')
  expect(note).toContain('### acme/api#1 "Part 1"')
  expect(note).toContain('+line 1')
  expect(note).toContain('It builds nothing')
  expect(note).not.toContain('### acme/web#2')
  expect(featureNote(undefined, { repo: 'web', number: 2 })).toContain('Leave the Feature axis out')
})

test('a feature is whole once every ticket that builds has a pull request; the check ticket does not count', () => {
  const check = piece(3, { check: true, work: 'none' })
  expect(isWhole(whole([piece(1), piece(2, { work: 'draft' }), check]))).toBe(true)
  expect(isWhole(whole([piece(1), piece(2, { work: 'none' }), check]))).toBe(false)
  expect(isWhole(whole([piece(1, { work: 'merged' }), piece(2)]))).toBe(true)
  // One ticket that builds is reviewed as itself.
  expect(isWhole(whole([piece(1), check]))).toBe(false)
})

test('the same work has the same mark, and changed work a new one', () => {
  expect(markOf(whole([piece(1), piece(2)]))).toBe(markOf(whole([piece(1), piece(2)])))
  expect(markOf(whole([piece(1), piece(2, { diff: '+other' })]))).not.toBe(markOf(whole([piece(1), piece(2)])))
})

test('the reviewer is asked to read as the user, and told that hard is not a reason', () => {
  const prompt = reviewPrompt(whole([piece(1), piece(2)]))
  expect(prompt).toContain('The spec.')
  expect(prompt).toContain('Both sides of every contract')
  expect(prompt).toContain('Difficulty is not a reason the user accepts')
  expect(prompt).toContain('by its repo (api, web)')
})

test('findings are kept with the ticket each belongs to; an answer that cannot be read is kept as written', () => {
  const w = whole([piece(1), piece(2)])
  const read = readReview('Here it is:\n```json\n{"verdict":"gaps","summary":"One gap.","findings":[{"repo":"web","issue":2,"title":"No wording","what":"not_attempted is never shown","lost":"The user cannot tell"},{"repo":"nowhere","issue":7,"what":"Belongs to no ticket"},{"title":"empty"}]}\n```', w, '2026-01-01T00:00:00.000Z')
  expect(read.verdict).toBe('gaps')
  expect(read.findings).toHaveLength(2)
  expect(read.findings[0]).toMatchObject({ repo: 'web', issue: 2, title: 'No wording' })
  expect(read.findings[1]!.repo).toBeUndefined()
  expect(findingText(read.findings[0]!)).toBe('From the review of the whole feature: No wording. not_attempted is never shown What the user loses: The user cannot tell')
  expect(readReview('{"verdict":"gaps","summary":"Fine.","findings":[]}', w, 'x').verdict).toBe('whole')
  expect(readReview('I could not decide.', w, 'x')).toMatchObject({ verdict: 'unread', findings: [] })
  expect(readReview(undefined, w, 'x').summary).toContain('could not be reached')
})
