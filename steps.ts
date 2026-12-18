// What an agent is doing, in plain words. The board shows these on a ticket's card while the agent works.
// A command is never shown as the step: the agent's own short description of it is, where it gave one.

const short = (s: string, n = 90) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s)
/** A file as a person would name it: its last two parts, not the sandbox's whole path. */
const fileName = (path: unknown) => {
  const parts = String(path ?? '').split('/').filter(Boolean)
  return parts.slice(-2).join('/')
}
const text = (v: unknown) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '')
const sentence = (s: string) => (s ? s[0]!.toUpperCase() + s.slice(1) : s)

/** Commands whose purpose is plain from their first words, for when the agent gave no description. */
const COMMANDS: [RegExp, string][] = [
  [/\b(bun|npm|pnpm|yarn|npx|go|cargo|pytest|vitest|jest)\b.*\b(test|tests)\b|\bpytest\b|\bvitest\b|\bjest\b/, 'Running the tests'],
  [/\b(typecheck|tsc)\b/, 'Checking the types'],
  [/\b(lint|eslint|biome|vet)\b/, 'Running the linter'],
  [/\b(install|ci)\b.*|^\s*(bun|npm|pnpm|yarn) (i|install|add)\b/, 'Installing what the project needs'],
  [/\b(build|compile)\b/, 'Building the project'],
  [/^\s*git (commit)\b/, 'Saving the work as a commit'],
  [/^\s*git (diff|show|log|status|blame)\b/, 'Looking at what changed'],
  [/^\s*git (add|stash|checkout|switch|restore|merge|rebase|fetch|pull)\b/, 'Arranging the changes in git'],
  [/\b(grep|rg|git grep|git ls-tree|find|ls|tree|fd)\b/, 'Looking through the code'],
  [/\b(cat|head|tail|sed -n|wc|less)\b/, 'Reading files'],
  [/\b(curl|wget)\b/, 'Calling a web address'],
  [/\b(mkdir|mv|cp|rm|touch)\b/, 'Moving files around']
]

/**
 * One step in plain words. `input` is what the agent passed to the tool, when it is known; `args` is the tool call
 * as it was printed, for when it is not.
 */
export function plainStep(tool: string, input?: Record<string, unknown>, args = ''): string {
  const i = input ?? {}
  const said = text(i.description)
  switch (tool) {
    case 'Bash': {
      if (said) return short(sentence(said))
      const command = text(i.command) || args
      return COMMANDS.find(([re]) => re.test(command))?.[1] ?? 'Running a command'
    }
    case 'Read':
      return `Reading ${fileName(i.file_path ?? args) || 'a file'}`
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit':
      return `Changing ${fileName(i.file_path ?? i.notebook_path ?? args) || 'a file'}`
    case 'Write':
      return `Writing ${fileName(i.file_path ?? args) || 'a file'}`
    case 'Grep':
      return text(i.pattern) ? short(`Searching the code for "${text(i.pattern)}"`) : 'Searching the code'
    case 'Glob':
      return text(i.pattern) ? short(`Looking for files named like ${text(i.pattern)}`) : 'Looking for files'
    case 'WebFetch':
      return 'Reading a web page'
    case 'WebSearch':
      return text(i.query) ? short(`Searching the web for "${text(i.query)}"`) : 'Searching the web'
    case 'Task':
    case 'Agent':
      return said ? short(`Asking a helper: ${said}`) : 'Asking a helper'
    case 'TodoWrite':
    case 'TaskCreate':
    case 'TaskUpdate':
      return 'Updating its to-do list'
    case 'Skill':
      return text(i.skill) ? `Following the ${text(i.skill).split(':').at(-1)} method` : 'Following a method'
    case 'ToolSearch':
      return 'Finding the right tool'
  }
  if (/playwright|browser/i.test(tool)) return /screenshot/i.test(tool) ? 'Taking a picture of the screen' : /navigate/i.test(tool) ? 'Opening a page in the browser' : 'Using the browser'
  if (tool.startsWith('mcp__')) return `Using ${tool.split('__').at(-1)!.replace(/_/g, ' ')}`
  return said ? short(sentence(said)) : `Using ${tool}`
}

/** The tool calls in one line of the agent's raw output, each in plain words. A line that is not one gives none. */
export function plainStepsIn(line: string): { tool: string; text: string }[] {
  if (!line.includes('"tool_use"')) return []
  try {
    const m = JSON.parse(line) as { type?: string; message?: { content?: { type?: string; name?: string; input?: Record<string, unknown> }[] } }
    if (m.type !== 'assistant') return []
    return (m.message?.content ?? []).flatMap((p) => (p.type === 'tool_use' && p.name ? [{ tool: p.name, text: plainStep(p.name, p.input) }] : []))
  } catch {
    return []
  }
}
