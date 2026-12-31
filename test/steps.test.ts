// A step on the board says what the agent is doing in plain words, never the command.
import { expect, test } from 'bun:test'
import { plainStep, plainStepsIn } from '../steps.ts'

test('a command is shown as the agent’s own description of it', () => {
  expect(plainStep('Bash', { command: 'B=origin/feat/edit-qty; git ls-tree -r --name-only $B | grep -iE "components/.*(help|tip)"', description: 'look for existing help and hint components' })).toBe('Look for existing help and hint components')
})

test('a command with no description is named by what it plainly does, and otherwise is just a command', () => {
  expect(plainStep('Bash', { command: 'bun run test' })).toBe('Running the tests')
  expect(plainStep('Bash', { command: 'bun run typecheck' })).toBe('Checking the types')
  expect(plainStep('Bash', { command: 'git diff main...HEAD --stat' })).toBe('Looking at what changed')
  expect(plainStep('Bash', { command: 'git grep -n "v-alert" -- components | head -8' })).toBe('Looking through the code')
  expect(plainStep('Bash', { command: 'python3 - <<EOF\nprint(1)\nEOF' })).toBe('Running a command')
  // With only the printed call to go on.
  expect(plainStep('Bash', undefined, 'bun test')).toBe('Running the tests')
})

test('reading, changing and searching name the file or the words, not the whole path', () => {
  expect(plainStep('Read', { file_path: '/home/agent/workspace/src/components/OrderLine.vue' })).toBe('Reading components/OrderLine.vue')
  expect(plainStep('Edit', { file_path: '/home/agent/workspace/src/basket.ts' })).toBe('Changing src/basket.ts')
  expect(plainStep('Write', { file_path: 'test/basket.test.ts' })).toBe('Writing test/basket.test.ts')
  expect(plainStep('Grep', { pattern: 'Choose lots' })).toBe('Searching the code for "Choose lots"')
  expect(plainStep('Glob', { pattern: '**/*.vue' })).toBe('Looking for files named like **/*.vue')
  expect(plainStep('Read', undefined, 'src/basket.ts')).toBe('Reading src/basket.ts')
})

test('other tools read as what they are for', () => {
  expect(plainStep('Agent', { description: 'find the lot picker' })).toBe('Asking a helper: find the lot picker')
  expect(plainStep('TodoWrite', {})).toBe('Updating its to-do list')
  expect(plainStep('Skill', { skill: 'mattpocock-skills:tdd' })).toBe('Following the tdd method')
  expect(plainStep('mcp__playwright__browser_take_screenshot', {})).toBe('Taking a picture of the screen')
  expect(plainStep('mcp__playwright__browser_click', {})).toBe('Using the browser')
})

test('a long description is cut short', () => {
  expect(plainStep('Bash', { description: 'x'.repeat(200) }).length).toBe(90)
})

test('the tool calls in a raw line of output are read, and any other line gives none', () => {
  const line = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Next.' }, { type: 'tool_use', name: 'Bash', input: { command: 'ls', description: 'list the test files' } }, { type: 'tool_use', name: 'Read', input: { file_path: '/w/src/a.ts' } }] } })
  expect(plainStepsIn(line)).toEqual([{ tool: 'Bash', text: 'List the test files' }, { tool: 'Read', text: 'Reading src/a.ts' }])
  expect(plainStepsIn('{"type":"result","usage":{}}')).toEqual([])
  expect(plainStepsIn('not json "tool_use"')).toEqual([])
})
