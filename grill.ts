// Grilling from the board: the same first session a feature gets in the
// terminal, run as a background Claude process the board passes messages to.
//
// Each turn is one `claude -p` call, resumed from the last by its session id.
// The session cannot stop to ask for permission, so it is given a fixed list
// of what it may do: read code, use gh for issues, use the tracker, and write
// docs. It asks its questions in a block the page turns into a form.

import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { HERE, toolPrefix, tracker } from './config.ts'
import { startOf } from './start.ts'

const DIR = join(HERE, 'state', 'grills')

export interface Question {
  id: string
  title: string
  /** Plain words on what is being decided and why it matters. */
  why?: string
  options: { label: string; detail?: string }[]
  /** Index of the option the session recommends. */
  recommended?: number
  /** More than one option may be picked. */
  multi?: boolean
}

export interface Turn {
  who: 'you' | 'team'
  at: string
  text: string
  questions?: Question[]
  /** What it did along the way, newest last: "Read app/orders.go". */
  steps?: string[]
}

export interface Grill {
  id: string
  card: string
  repo?: string
  /** Claude's own id for the conversation, used to carry on. */
  session?: string
  /** working: Claude is on a turn. waiting: it is your move. done: tickets are published. failed: the last turn broke. */
  status: 'working' | 'waiting' | 'done' | 'failed'
  /** What it is doing right now. */
  activity?: string
  error?: string
  started: string
  updated: string
  turns: Turn[]
}

/** How the session must talk, since a page is on the other end and not a terminal. */
const RULES = `You are talking to the user through a web page, not a terminal. The page shows your message as formatted text and turns your questions into a form. These rules replace any other format a skill gives for asking questions.

Whenever you need an answer, a choice or a confirmation from the user, end your message with exactly one fenced block tagged kiln-questions that holds a JSON array, and stop. Nothing may come after the block. Each item:

{"id": "Q1", "title": "a short question, under 90 characters", "why": "one to three plain sentences: what is being decided, what you found, and what hangs on it", "options": [{"label": "a short answer, under 60 characters", "detail": "what picking this means in practice"}], "recommended": 0, "multi": false}

- Give 2 to 4 options that a person can tell apart at a glance. They exclude each other unless "multi" is true. Put your recommended one first and set "recommended" to its index.
- The user can always type their own answer instead, so never add an "Other" option.
- A confirmation is a question too: options like "Yes, that is right" and "No, change something". The user's note says what to change.
- Write for someone who has not read the code. No file paths or identifiers in "title" or "label"; put them in "why" or "detail" only when they help.
- Above the block, write what you found or decided, briefly, in prose or a short list. Do not repeat the questions there. Do not number questions in prose.
- Ask everything you can ask now in one block, as the grilling skill says about rounds.

The user's reply arrives as lines like "Q1: <the label they picked>", sometimes with a note after it, or as free text.

You cannot be given permission during this conversation. If a tool call is refused, do not retry it: find another way, or tell the user plainly what you could not do.

When the tickets are published and you have handed over, end your last message with a line that says only KILN-DONE. Do not tell the user to exit or to type any command: the page takes it from there.`

const READ_ONLY = ['ls', 'cat', 'head', 'tail', 'wc', 'grep', 'rg', 'find', 'sed -n', 'sort', 'uniq', 'cut', 'awk', 'jq', 'echo', 'pwd', 'date', 'git -C', 'git log', 'git show', 'git grep', 'git diff', 'git status', 'git branch', 'git ls-files', 'git ls-tree', 'git rev-parse', 'git blame', 'gh issue', 'gh api', 'gh label', 'gh pr list', 'gh pr view', 'gh repo view']

function allowedTools(): string {
  const t = tracker()
  return ['Read', 'Glob', 'Grep', 'Skill', 'Agent', 'Task', 'TodoWrite', 'Write', 'Edit', ...READ_ONLY.map((c) => `Bash(${c}:*)`), ...(t ? [toolPrefix(t.connector)] : [])].join(',')
}

const grills = new Map<string, Grill>()
const running = new Map<string, ChildProcess>()

const fileOf = (id: string) => join(DIR, `${id}.json`)
function save(g: Grill): void {
  g.updated = new Date().toISOString()
  mkdirSync(DIR, { recursive: true })
  writeFileSync(fileOf(g.id), JSON.stringify(g, null, 1))
}

/** Read what an earlier board left. A turn it was in the middle of is gone with it. */
export function loadGrills(): void {
  if (!existsSync(DIR)) return
  for (const name of readdirSync(DIR)) {
    if (!name.endsWith('.json')) continue
    try {
      const g = JSON.parse(readFileSync(join(DIR, name), 'utf8')) as Grill
      if (g.status === 'working') Object.assign(g, { status: 'failed', activity: undefined, error: 'The board was restarted in the middle of this turn. Send your last answer again, or say "carry on".' })
      grills.set(g.id, g)
    } catch {
      // A file that does not parse is left alone and not listed.
    }
  }
}

export const listGrills = () => [...grills.values()].sort((a, b) => b.updated.localeCompare(a.updated))
export const getGrill = (id: string) => grills.get(id)

/** The questions a message ends with, and the message without them. */
export function splitQuestions(text: string): { text: string; questions?: Question[] } {
  const m = /```kiln-questions\s*\n([\s\S]*?)```\s*$/.exec(text.trimEnd())
  if (!m) return { text }
  try {
    const raw = JSON.parse(m[1]!) as unknown
    const list = (Array.isArray(raw) ? raw : []).flatMap((q, i): Question[] => {
      const o = q as Partial<Question>
      const options = (Array.isArray(o.options) ? o.options : []).flatMap((x) => (x && typeof x.label === 'string' && x.label.trim() ? [{ label: x.label.trim(), ...(typeof x.detail === 'string' && x.detail.trim() ? { detail: x.detail.trim() } : {}) }] : []))
      if (typeof o.title !== 'string' || !o.title.trim()) return []
      return [{ id: typeof o.id === 'string' && o.id.trim() ? o.id.trim() : `Q${i + 1}`, title: o.title.trim(), ...(typeof o.why === 'string' && o.why.trim() ? { why: o.why.trim() } : {}), options, ...(Number.isInteger(o.recommended) && options[o.recommended!] ? { recommended: o.recommended } : {}), ...(o.multi === true ? { multi: true } : {}) }]
    })
    return list.length ? { text: text.slice(0, m.index).trimEnd(), questions: list } : { text }
  } catch {
    // Not valid JSON: show it as written, and the user answers in their own words.
    return { text }
  }
}

/** One short line for a tool call, in words a person follows. */
function stepOf(name: string, input: Record<string, unknown>): string {
  const short = (v: unknown, n = 70) => String(v ?? '').replace(/\s+/g, ' ').slice(0, n)
  const file = (v: unknown) => String(v ?? '').split('/').slice(-2).join('/')
  if (name === 'Read') return `Reading ${file(input.file_path)}`
  if (name === 'Grep') return `Searching for "${short(input.pattern, 40)}"`
  if (name === 'Glob') return `Looking for files like ${short(input.pattern, 40)}`
  if (name === 'Write' || name === 'Edit') return `Writing ${file(input.file_path)}`
  if (name === 'Skill') return `Following the ${short(input.skill ?? input.command, 40)} skill`
  if (name === 'Agent' || name === 'Task') return `Sending a helper to look: ${short(input.description, 50)}`
  if (name === 'Bash') return /^\s*gh\s+(issue|api)/.test(String(input.command)) ? `Talking to GitHub: ${short(input.description ?? input.command, 60)}` : `Running: ${short(input.description ?? input.command, 60)}`
  if (name.startsWith('mcp__')) return `Using the tracker: ${name.split('__').at(-1)?.replaceAll('_', ' ')}`
  return name
}

function turn(g: Grill, text: string, first: boolean): void {
  let start
  try {
    start = startOf(g.card, g.repo)
  } catch (error) {
    Object.assign(g, { status: 'failed', error: error instanceof Error ? error.message : String(error) })
    return save(g)
  }
  const reply: Turn = { who: 'team', at: new Date().toISOString(), text: '', steps: [] }
  g.turns.push(reply)
  Object.assign(g, { status: 'working', activity: 'Starting', error: undefined })
  save(g)

  // The prompt goes first, and --add-dir last: both it and --allowedTools take every word after them.
  const args = ['-p', first ? start.prompt : text, '--allowedTools', allowedTools(), '--permission-mode', 'acceptEdits', '--append-system-prompt', RULES, '--output-format', 'stream-json', '--verbose', ...(first || !g.session ? [] : ['--resume', g.session]), ...start.dirs.flatMap((d) => ['--add-dir', d])]
  const child = spawn('claude', args, { cwd: start.cwd, stdio: ['ignore', 'pipe', 'pipe'] })
  running.set(g.id, child)
  let buffer = ''
  let errors = ''
  let failed: string | undefined
  let lastSave = 0
  child.stdout.on('data', (chunk: Buffer) => {
    buffer += String(chunk)
    const lines = buffer.split('\n')
    buffer = lines.pop() ?? ''
    for (const line of lines) {
      let e: { type?: string; subtype?: string; session_id?: string; is_error?: boolean; result?: string; parent_tool_use_id?: string | null; message?: { content?: { type: string; text?: string; name?: string; input?: Record<string, unknown> }[] } }
      try {
        e = JSON.parse(line)
      } catch {
        continue
      }
      if (e.type === 'system' && e.subtype === 'init' && e.session_id) g.session = e.session_id
      // A helper's own messages are its business; only what the session itself says is shown.
      if (e.type === 'assistant' && !e.parent_tool_use_id) {
        for (const part of e.message?.content ?? []) {
          if (part.type === 'text' && part.text?.trim()) {
            reply.text += (reply.text ? '\n\n' : '') + part.text.trim()
            g.activity = 'Writing'
          } else if (part.type === 'tool_use' && part.name) {
            g.activity = stepOf(part.name, part.input ?? {})
            reply.steps!.push(g.activity)
          }
        }
      }
      if (e.type === 'result' && e.is_error) failed = e.result || 'The session ended with an error.'
    }
    if (Date.now() - lastSave > 1500) {
      lastSave = Date.now()
      save(g)
    }
  })
  child.stderr.on('data', (chunk: Buffer) => (errors = (errors + String(chunk)).slice(-2000)))
  child.on('error', (error) => (failed = `Could not start claude: ${error.message}`))
  child.on('close', (code) => {
    running.delete(g.id)
    const stopped = g.status !== 'working'
    const done = /^\s*KILN-DONE\s*$/m.test(reply.text)
    Object.assign(reply, splitQuestions(reply.text.replace(/^\s*KILN-DONE\s*$/m, '').trimEnd()))
    g.activity = undefined
    if (stopped) return save(g)
    if (failed || (code !== 0 && !reply.text)) Object.assign(g, { status: 'failed', error: failed ?? (errors.trim().split('\n').at(-1) || `claude ended with code ${code}.`) })
    else g.status = done ? 'done' : 'waiting'
    save(g)
  })
}

/** Start grilling a feature. `repo` keeps it in one repo; without it the session finds the repos first. */
export function startGrill(card: string, repo?: string): Grill {
  const now = new Date().toISOString()
  const g: Grill = { id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, card, ...(repo ? { repo } : {}), status: 'working', started: now, updated: now, turns: [] }
  grills.set(g.id, g)
  turn(g, '', true)
  return g
}

/** Send the user's answer and let the session carry on. */
export function replyGrill(id: string, text: string): string | undefined {
  const g = grills.get(id)
  if (!g) return 'No such session.'
  if (g.status === 'working') return 'It is still working on the last message.'
  if (!g.session) return 'This session never started properly. Start the feature again.'
  g.turns.push({ who: 'you', at: new Date().toISOString(), text })
  turn(g, text, false)
  return undefined
}

/** Stop the turn in progress. What it has said so far is kept. */
export function stopGrill(id: string): string | undefined {
  const g = grills.get(id)
  if (!g) return 'No such session.'
  if (g.status !== 'working') return undefined
  Object.assign(g, { status: 'waiting', activity: undefined })
  running.get(id)?.kill('SIGTERM')
  save(g)
  return undefined
}

/** Take a session off the board. Anything it published on GitHub or the tracker stays. */
export function closeGrill(id: string): string | undefined {
  if (!grills.has(id)) return 'No such session.'
  running.get(id)?.kill('SIGTERM')
  grills.delete(id)
  rmSync(fileOf(id), { force: true })
  return undefined
}
