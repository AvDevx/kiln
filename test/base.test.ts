// A ticket can name the branch it is built on.
import { expect, test } from 'bun:test'
import { namedBase } from '../base.ts'

test('a ticket names its base branch on a line of its own', () => {
  expect(namedBase('## Where to work\n\nBase branch: feat/edit-qty\n\nMore.')).toBe('feat/edit-qty')
  expect(namedBase('- **Base branch:** `feat/edit-qty`.')).toBe('feat/edit-qty')
  expect(namedBase('base branch = release-2.4')).toBe('release-2.4')
})

test('the sentence a person would write is read too', () => {
  expect(namedBase('- Base your work on the branch `feat/edit-qty` (PR #215), not on `develop`. The code exists only there.')).toBe('feat/edit-qty')
  expect(namedBase('Base this work on `feat/x`.')).toBe('feat/x')
})

test('a ticket that names no base branch gives none', () => {
  expect(namedBase('Add a total. A check can already fail on the base branch: say so.')).toBeUndefined()
  expect(namedBase('')).toBeUndefined()
  expect(namedBase('Base branch: ../../etc')).toBeUndefined()
})
