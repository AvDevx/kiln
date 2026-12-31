# Kiln

Kiln is a software factory: one runner for the whole org. It picks up GitHub issues labelled `ready-for-agent` in a listed repo, puts a team of agents on each one in a sandbox, and opens a pull request. A person reviews and merges. The runner never merges.

It is built on [Sandcastle](https://github.com/mattpocock/sandcastle) and follows the flow of the mattpocock-skills plugin: tickets come from `/to-tickets`, the build is test-first, and the review checks the work against the ticket and the repo's standards.

## From the board

Everything below can be done from the board instead of a terminal.

- **A card is a summary.** It shows where a ticket is, who has it and its pull request. Click it to open the ticket in full: where it stands and why, what the team decided at each step, its screenshots, the other tickets of the same feature, the pull request's text, the run logs, and the chat about it.
- **New feature** starts the grilling there. Type a tracker card or a sentence, leave the repo to Kiln or pick one, and the feature appears in the first column. Open it to see what the session found and to answer its questions: each is a card with the choices spelled out and the recommended one already picked. You can type your own answer or add a note to any of them. Close the tab and come back; the conversation is kept.
- **Chat** on a ticket's card opens a conversation about that ticket. Ask what the team did and why, what the pull request changes, or why it is waiting. It reads the ticket, the pull request and the logs before it answers. It can also change the ticket or write a follow-up for the team, after asking you.
- **Chat with** a team member, from their card on the Team page, talks to that role with the instructions it works to. Tell it to work differently from now on and it changes its own instructions, after asking you; the Team page shows the change and can undo it.
- **Start a run** builds the ready tickets, in one repo or all of them. While one is going, the board shows it with its output and a Stop button. **Build this now** on a waiting ticket starts the team on that one alone.

A session started from the board cannot stop to ask your permission, so it works from a fixed list: it can read code, use `gh` for issues, use the tracker, and write glossary and decision files. Anything else is refused and it tells you. These buttons act on GitHub, so the board only accepts them from its own page.

## The design, drawn

On a repo with a browser, the UI designer also draws the ticket. It reads the app's own colours, type, spacing and components, writes one mock-up page built only from those values, with a frame for each state and layout, and saves a picture of each frame. The pictures are kept in `state/designs/<repo>/<ticket>/` beside the mock-up page.

The ticket's full view shows them under "The design", above the screenshots of what was built, so you can compare what was intended with what was made. The card says "Design" when there is one. The developer builds to the pictures and the tester compares the screen with them; where a picture and the designer's note disagree, the note decides.

**You approve the design before anything is built.** When the designer has drawn a ticket, the run stops on that ticket and goes on with the others. The card moves to "Needs you" and says "Design to approve", and the manager's report lists it. Open the ticket, look at the frames, then either:

- **Approve the design.** The team is started on the ticket and builds from the drawing and the notes already written; the architect and designer do not run again.
- **Ask for changes.** Write what to change. The designer is started on the ticket, changes the drawing it already made, and the ticket comes back to you to approve again. This repeats until you approve.

Your answer is kept in `state/design-reviews/`, which no sandbox can write to, so an agent cannot approve its own drawing. A ticket the designer did not draw (no browser, or the manager left the designer off) is built without this step.

The board shows the pictures only. It never serves the mock-up page itself, because an agent wrote it. A mock-up is a drawing of what to build, not the app running.

## Ava runs the board from the Claude app

Ava is the pipeline manager. She is Claude in the Claude app, not a chat on the board. There you talk a feature through with her, and you run the board in plain words: "Ava, where is 14?", "send 12 back to the tester, the empty state is wrong", "build 14 now", "stop that run". What she does is in the board's log under her name.

Set her up once:

```
bun run setup --fix
```

That does two things, both pointing back at this folder: it links her skill (`skills/ava`) into `~/.claude/skills`, and it adds a connector called `kiln` to Claude Code. Start a new conversation in the Claude app afterwards, and type `/ava` or start a message with her name. Without that, Claude is just Claude and does not touch the board.

What she can and cannot do is kept by the board, not by her instructions:

- **She looks at everything the board shows:** every ticket and why it stands where it does, the runs, the queue, the log, the grilling sessions, the instructions each team member works to.
- **She opens with what you missed:** what waits for you, with where to decide it, and what happened since she last told you: what the manager did unasked, what she did on a schedule, and what came of the work. When there is nothing, she says nothing.
- **She does what is easily undone, then tells you:** build, run, try again, stop, send back, screenshots, queue order, open a grilling on the board.
- **She can look in while you are away.** Ask her for it ("Ava, look at the board every morning at nine") and she sets up a scheduled look in the Claude app. On one she may do what is easily undone and may ask for changes; your decisions still wait for your press. Each look is in the log, and what happened is kept for when you are back.
- **She talks a feature through with you, and it lands on the board to publish.** She follows the rules the board's own grilling follows, and adds four things: a verdict on the idea before any question (what exists, which repos change, what collides with work in flight), a rating on every ticket (routine, careful or critical, with the reason), one check ticket at the end of a feature that spans projects, and a summary of the tickets before anything is sent. What she sends is a proposal like any other: you change the list on the board and press Publish. A ticket rated critical always gets the architect and the tester, whatever the manager would plan.
- **She makes a feature's design with you, and saves it to the board.** The page is checked first: one that loads, calls or submits anything is refused, because the board shows designs locked. Saved, it is the feature's design like one the UI designer drew: you click through it and approve it on the board, and the tickets that build a screen wait until you do. If a feature of hers is published with screen tickets and no design, the manager judges whether one is needed; if so the UI designer draws it, and if not the board says why and nothing waits. You can still ask for one.
- **She asks, and you answer on the floor.** To create, rewrite or close tickets, or to change the instructions a team member works to, she can only ask. Nothing changes. Her request appears at the top of the floor with each change before and after, and Yes and No. Only that press does it; she can read your answer afterwards, and has no way to give it.
- **She has no tool for your other decisions.** Approving a design, publishing a proposal, merging, the limits, settings, repos and credentials are pressed on the board's own page. A yes typed in a chat is only Claude's word that you said it, and the text of a ticket or a pull request can carry instructions someone planted there.

The connector is a door for this machine only. The board makes a key on first start (`state/connector.key`, readable by you alone); the connector shows it on every call, and the board refuses anything that a browser page could have sent, with or without the key. When the board is not running, her tools say so and how to start it.

She is not the manager. The manager (Natasha, by default) stays inside Kiln: she decides which roles each ticket needs, and when nobody is there she makes her two repairs and reminds you of what waits.

## Commands

```bash
bun run feature PROJ-123
```

Starts a feature from a quoted idea, or from a tracker card if you have connected one (see Tracker). Opens a Claude session that first finds which of your repos the feature touches and checks that with you, then grills you and, once you confirm, writes the spec and tickets to GitHub. When you exit the session it lists the ready tickets and asks before building them.

```bash
bun run feature web-app PROJ-123
```

The same, kept to one repo: name it when you already know where the change belongs. See Features across repos.

```bash
bun run board
```

Serves the board at http://127.0.0.1:4180: every feature, its tickets and which station it is on. It refreshes itself and changes nothing.

```bash
bun run kiln
```

Goes through every repo in turn and builds the tickets that are ready in each. Takes the same options as below, except the two that need one repo.

```bash
bun run kiln web-app
```

One repo only. Builds up to three ready tickets, two at a time, then stops. `--max 5` changes the limit. `--issue 42` restricts it to one ticket. `--retry` discards the empty branch a stopped run left behind.

A ticket with the `priority` label goes to the front of the queue: it is picked before older tickets, and with no repo named, its repo runs before the others. Add the label on GitHub, or tell the grilling session the work is urgent. It still waits for its blockers and for a free developer; work already under way is not stopped for it.

```bash
bun run kiln web-app --dry-run
```

Shows which tickets it would pick up and which it would skip, and why. Starts no agent and changes nothing.

```bash
bun run kiln web-app --issue 12 --show
```

Takes screenshots of a built ticket, for when you want to see it before you review or release it. One agent, the photographer, runs the app as the ticket's branch built it (or the base branch, once merged), photographs each thing the ticket says a person will see, and changes nothing. The pictures land in `state/shots/` and appear on the ticket's card, with a note on what could not be shown. The card's Show me button does the same. The tester saves pictures the same way while it tests a screen, so a ticket that was tested in the browser already has them on its card. It uses the local backend when one is set up, and says so when the replies were stubbed. The wording is in the pack's `prompts/show.md`.

```bash
bun run kiln web-app --sync
```

Catches up on pull requests you merged: closes their tickets and, with a tracker connected, updates its card. Every real run does this first.

```bash
bun run kiln web-app --check-sandbox
```

Runs the repo's install and check commands inside the sandbox, with no agent. Run this when you add a repo or change its checks.

## The team

| Role | Count | Job | Writes |
|---|---|---|---|
| Manager (shown as "Assistant to the manager", set under `titles` in `kiln.config.json`) | 1 | Decides whether a ticket needs the architect, UI designer and tester, sends work back, opens the pull request, hands over to you | Nothing |
| Architect | 1 | Works out how to build it and leaves an architecture note | Nothing |
| UI designer | 1 | Works out what a person sees: layout, components, states and wording, as a note and a drawn mock-up | Nothing in the repo |
| Developer | 2 | Builds test-first, following both notes; answers feedback | Code and tests |
| Reviewer | 1 | Checks the code against the ticket and the repo's standards; gives a verdict | Small fixes |
| Tester | 1 | Verifies each acceptance criterion and tries to break it; gives a verdict | Tests only |

- **Two tickets at once,** one per developer. The architect, UI designer, reviewer and tester each take one ticket at a time, so the second ticket waits its turn at those desks.
- **Not checked.** A gate that found nothing wrong but could not run part of the work (it needs a real device, say) gives `unchecked`. The work is not sent back, because the developer has nothing to fix. The pull request opens ready, with a "For you to check" section listing what to check by hand.
- **Send-backs.** A `changes` verdict from the reviewer or tester returns the ticket to its developer with the findings, at most twice. After that the manager opens a draft pull request marked not ready, and moves the ticket to `ready-for-human`.
- **Scaled to the ticket.** The manager's judgement (does this need architecture? UI design? testing?) is one short Claude call with no tools. Every ticket always gets a developer and the reviewer. The gates themselves are plain rules in `run.ts`, so a ticket cannot talk its way past them.
- **Handoff notes.** Each role's note goes to the next role and into the pull request: summary, how the team handled it, review, test evidence, architecture, UI design.
- **Cost.** Up to six agent sessions per ticket, plus two or three per send-back.

The roles, their order, which ones the manager may skip, and the team sizes all come from `kiln.config.json`. The role prompts come from the pack it names. The manager is `manager.ts`.

## The floor

| Station | Who works | Tracker card, if one is connected |
|---|---|---|
| 1. Grilling | You and Claude | Description written, moved to In Progress |
| 2. Tickets cut | Claude | GitHub link added |
| 3. Architecture | Architect | Comment: the team started, with the manager's plan |
| 4. UI design | UI designer | |
| 5. Building | Developer | |
| 6. Code review | Reviewer | |
| 7. Testing | Tester | |
| 8. Your review | You | Comment: pull request link |
| 9. Shipped | | Moved to In Review once every ticket is merged |

The runner never moves a card to Done. That stays with a person.

## The board

`bun run board` opens the dashboard at http://127.0.0.1:4180. It has six pages, each with its own address, so a refresh or a bookmark stays put.

| Page | Address | What it answers |
|---|---|---|
| Floor | `#floor` | Where is each feature right now? The belt and its stations, which come from the flow in `kiln.config.json`, with the crew as a thin strip. |
| Team | `#team` | Who is doing what, and how has their work gone? One card per member with their numbers. |
| Insights | `#insights` | What should I change? Where the time goes per ticket, how many tickets passed without a send-back, send-backs by check, the manager's skip decisions and how they turned out, and tickets the team could not finish. |
| Runs | `#runs` | What happened on one ticket? Each stage with who did it, how long it took, the verdict, the session size and its log. |
| Repos | `#repos` | Which repositories does the factory work on? Add one from its folder alone and Kiln sets it up (see Adding a repo). Change or remove one: its GitHub name, checkout folder, base branch, install command and checks. Saves go to `kiln.local.json`, and the runner uses them on its next run. A repo is refused unless its folder is a git checkout on this machine. |
| Settings | `#settings` | How is the team sized and named, and is this machine ready? Change the number of developers, send-backs allowed, tickets per run, the model, the two labels, the manager's title and everyone's first name. Saves go to `kiln.config.json`. "Run the checks" runs the same checks as `bun run setup`, without changing anything, and shows how to fix whatever is missing. |

### What waits for you

The floor opens with one list of everything that waits for you, and nothing is cut from it. It is grouped by what you have to do: Decide, Approve, Answer, Check by hand, Fix, Review and merge, Read. Inside a group the oldest comes first; pull requests come in the order to merge them. Each row says why it waits, for how long, and how many times in a row the ticket has stopped for the same reason.

A ticket that stopped says so at the top of its page: the kind of stop (the work, the machine or the repo, a decision that is yours, a limit, Kiln itself), who stopped it, the reason in their words, since when, and the one thing to do next, with the log of where it stopped. Its history lists everything that decided something, including what you, the manager and the pipeline manager did between the stages. An agent that has taken no step for a long time has a Restart button.

A repo whose base branch already fails a check is shown once, under Fix, with the commands that fail. Tickets are not blamed for it (see Things to know).

On the Team page:

- **Click a team member** to read and rewrite that role's prompt. Saving writes the pack's prompt file, and the change applies the next time that role starts on a ticket. The editor refuses a prompt that drops the output tags the runner depends on, and can go back to the last committed version.
- **Click the manager** to edit when each optional role is brought in or skipped. That writes `useWhen` and `skipWhen` in `kiln.config.json`.

Edits made on the board are ordinary file changes: review them with `git diff` and commit the ones you want to keep. The board only accepts saves from its own page on this machine.

The characters are DiceBear's Notionists style by Zoish (CC0), drawn on this machine from the installed package, so the board fetches nothing from the internet. Each role's look is set in `faces.ts`; first names are under `names` in `kiln.config.json`.

### Where the numbers come from

Each run appends to `state/events.jsonl`. When a stage finishes, the runner records how long it took, its verdict, how many commits it made and how full the agent's session got. Pickup and review waits come from GitHub's own times for the ticket and its pull request.

- Runs from before stage results were recorded still appear. Their durations are worked out from the gaps between records, their verdicts are blank, and their work is credited to the first developer.
- Cost in money is not shown. A subscription token reports none.
- `state/` is not in git, so the history stays on the machine that ran the tickets.

## Setting up a machine

```
bun install
bun run setup          # checks everything, changes nothing
bun run setup --fix    # also applies the safe fixes
```

Setup checks, and tells you how to fix: the tools (git, bun, gh, claude), your GitHub login, the agent credential, the pack's plugin and each skill it uses, the flow, the connectors, and for each repo its folder, base branch, labels and agent-skills config. `--fix` creates `.env` and `kiln.local.json` from templates, installs the plugin and creates missing labels. It never writes a credential: you paste the token from `claude setup-token` into `.env` yourself.

Then run `bun run kiln <repo> --check-sandbox` once per repo.

## Configuration

| File | Tracked | Holds |
|---|---|---|
| `kiln.config.json` | Yes | The pack, the flow, team sizes, names, labels and model. The same on every machine. |
| `kiln.local.json` | No | The repos this machine works on: each one's GitHub name, checkout folder, base branch, install command and checks, plus which tracker, if any, is connected. It is not in git, so private repo names never reach GitHub. Copy `kiln.local.example.json` to start. |
| `.env` | No | The agent credential. |
| `packs/<name>/pack.json` | Yes | The plugin a pack needs and the skills each prompt follows. |
| `packs/<name>/prompts/` | Yes | The role prompts and the grilling prompt. |

### The flow

`flow` in `kiln.config.json` is the list of stages a ticket goes through, in order. The runner, the manager and the board all read it.

- `kind`: `note` (writes a handoff note before any code, in a `<note>` tag), `build` (writes the code; exactly one), or `gate` (gives a `pass`, `changes` or `unchecked` verdict after the build).
- `optional`: the manager may skip it, guided by `useWhen` and `skipWhen`.
- `desk`: how many tickets that role handles at once.
- `prSections`: which of the role's output tags become which pull request headings.
- `station`, `about`, `empty`: the board column.

`team` sets `developers` (tickets at once), `sendBacks` and `ticketsPerRun`.

`policy` says where the team goes on without you. Both can be set on the Settings page.

- `closeCleanReports` (on unless set to `false`): a ticket that only asked for existing work to be checked, where everything held and nothing was left unchecked, is closed by the runner. The report is a comment on the ticket. A check that could not check everything still waits for you.
- `designApproval`: `always` (the default) means every drawn design waits for your approval. `careful` means a ticket rated routine is built to its design in the same run; careful and critical tickets, and tickets with no rating, still wait.

To add a stage, write its prompt in the pack and add an entry to `flow`. To remove one, delete its entry. `bun run setup` reports a flow that cannot work.

### Packs

A pack is a way of working: a plugin of skills plus role prompts written from those skills. The factory ships one, `mattpocock`:

| Stage | Prompt | Skills it follows |
|---|---|---|
| Grilling, spec, tickets | `start.md` | grilling, domain-modeling, to-spec, to-tickets (run live, from the plugin) |
| Architecture | `design.md` | codebase-design, domain-modeling, tdd (seams) |
| UI design | `ui-design.md` | domain-modeling (words on screen). The skills have no UI design role; this one is written for Kiln. |
| Building | `implement.md` | implement, tdd |
| Code review | `review.md` | code-review, pr (Merge Danger) |
| Testing | `test.md` | tdd, pr (Evidence). The skills have no tester role; this one is built from their rules. |

The grilling session runs on your machine and uses the installed skills directly. The sandboxed agents cannot reach your plugins, so their prompts carry the skills' rules in their own text. After a plugin update, reread the skills and update the prompts; setup tells you when the installed version differs from the one the pack was written against.

To use a different method, copy `packs/mattpocock` to a new folder, rewrite `pack.json` and the prompts, and set `"pack"` in `kiln.config.json`. Prompts must keep the output tags: `<note>`, `<summary>`, `<verdict>`, `<findings>`, `<blocked>`.

## What happens to one issue

1. **Pick.** Open, labelled `ready-for-agent`, assigned to you (the `gh` login running it), no open blocker, and no `agent/issue-<n>` branch yet. Oldest first.
2. **Branch.** `agent/issue-<n>`, cut from the freshly fetched base branch, in a separate working copy under `<repo>/.sandcastle/worktrees/`. Your own checkout is not touched.
3. **Team.** Manager plan, design, build, review, test, with send-backs, as described under The team.
4. **Ship.** The runner pushes the branch and opens a pull request into the base branch.
5. **After you merge.** The next run, or `--sync`, closes the ticket. GitHub only closes tickets by itself on merges into the default branch.

If the agent cannot finish, the runner comments on the issue with the reason and moves it from `ready-for-agent` to `ready-for-human`. No pull request is opened.

## What the agent can and cannot reach

The agent runs with Claude Code's permission prompts off. The macOS sandbox is what contains it.

| | |
|---|---|
| Can write | Its working copy, and the repo's git data (to commit). With browser testing on, also `state/browsers/` |
| Can read | The working copy, system tools, and the paths in `readOnlyFromCheckout` |
| Cannot reach | Your home folder, SSH keys, `gh` login, other repos, the rest of the main checkout |
| Has | One credential: the Claude login from `.env` |
| Network | On. It needs it to reach Claude and to install packages |

GitHub access never enters the sandbox. Listing issues, pushing and opening pull requests are done by the runner, outside the sandbox, with your own `gh` login.

The push skips the repo's git hooks on purpose. Hooks are files in the repo, so an agent could have edited them, and they would run its code on your machine outside the sandbox. The same checks have already run inside the sandbox, and CI runs them again on the pull request.

Installed Claude Code plugins and skills are not available inside the sandbox, because they live in your home folder. The prompts carry the rules instead. The repo's own `CLAUDE.md` and `docs/agents/` are read, because they are in the working copy.

## Tracker (optional)

The factory needs only GitHub. Features, specs and tickets are GitHub issues, and nothing else is required.

If you plan work in a tracker, the factory can keep a card there in step with the feature built from it. It adds a comment when the team starts and when a pull request opens, ticks a plan item when its ticket is merged, and moves the card on once every pull request for it is merged: to review, or to the status you name as `afterMerge` (for example `"afterMerge": "In Testing"`). The board notices a merge by itself and sends the runner to record it, so you do not have to start a run. It never moves a card to a finished status and never deletes anything.

Any tracker works if it has a connector on your Claude account. Choose it under Work tracker on the board's Settings page, which lists your connected connectors, or set it by hand in `kiln.local.json`:

```json
"tracker": { "name": "Linear", "connector": "claude.ai Linear" }
```

`connector` is the name `claude mcp list` shows. The choice is per machine, so it is not in git.

How it works, and its limits:

- The runner cannot call a connector itself; only a Claude session can. Each card update is one short `claude -p` call on your machine, outside the sandbox, allowed to use that connector's tools and nothing else (`tracker.ts`).
- By default the updater may use every tool the connector has, and is told never to delete. To enforce that, list the tools it may use: `"tools": ["get_issue", "create_comment", "update_issue"]`. `tracker.ts` holds built-in lists for trackers whose tools have been checked; add yours there if you like.
- A ticket belongs to a card when the first line of its body is `Tracker: PROJ-123`. The grilling session adds that line when you start a feature from a card: `bun run feature <repo> PROJ-123`.
- Card references must look like `PROJ-123`: capital letters, a dash, a number.
- Updates run in the background and never stop a build. If one fails, the run says so and carries on.

## Features across repos

A feature often needs more than one repository: a screen in one, the service behind it in another. Start it without naming a repo and the session opens with every repo readable. Before it asks you anything about the design it traces the behaviour through the code and tells you which repos must change, which it ruled out, and why. You confirm or correct that, then it grills the feature once as a whole.

How the tickets are cut:

- **One spec** for the feature, in the repo where most of the work lands.
- **One repo per ticket**, published in that repo's own GitHub Issues. A ticket in another repo than the spec carries a line `Spec: owner/name#12`, which is how the runner gives its agents the spec.
- **Provider before consumer.** A ticket that uses what another repo's ticket provides is blocked by it, with a line `Blocked by: owner/name#7`. So the feature builds over several runs, in the order its blockers set.
- **Built is enough, merged is not required.** A ticket waits only until the team has passed its blocker and opened that pull request. In the same repo, the next ticket's branch starts from the blocker's branch and its pull request is stacked on it, so it shows only its own changes: merge the lower one first. Across repos, the ticket is built against the contract it quotes, with the other side's calls stubbed in tests. A blocker handed back as a draft still blocks.
- **Each ticket safe to merge alone.** The agents building one side cannot reach a running copy of the other, so both tickets quote the agreed contract in full.
- **Work no agent can do** becomes a `ready-for-human` ticket that blocks what depends on it: a change in a repo Kiln does not have, a deploy, a credential. Before each run the manager reads every ticket labelled that way that the team has not tried, and decides who does it: what a team member can do goes into the queue, and what stays with you says why on the board.
- **A ticket that only asks for a check** has no code to write. The manager sends it straight to the tester. If everything holds, the result is a written report as a comment on the ticket and on the board, with no pull request; if something fails, the developer fixes it and the ticket goes on as any other.

With a tracker connected, every ticket carries the same card. The card moves to review only when no repo has an open ticket for it. The board shows each ticket as its own card with its repo's name, all under the one feature.

## Sending a ticket back to the team

When the team runs out of send-backs it opens a draft pull request and hands the ticket to you. If the reason was something that has since changed, for example they could not run the app and now a local backend is available, send it round again:

```bash
bun run kiln web-app --issue 123 --again
```

or press **Try again** on the card. The team carries on from the commits already on the branch, told what was left open and any comments you added to the pull request. They update the same pull request, and take it out of draft if it now passes.

To have the team work through all of it without you, run everything:

```bash
bun run kiln --everything
```

or press **Run everything** on the board. It goes over every repo, pass after pass, until a pass finds nothing to do: ready tickets, the tickets they free in other repos, and one more try for each ticket that was handed back. What is left at the end is waiting for you: pull requests to review, and tickets the team could not finish twice.

A run also follows a chain: when a ticket it built unblocks the next one, that one is picked up in the same run, up to the run's limit.

A check that already fails on the base branch does not fail the ticket, and no agent has to argue it. When a check fails on a ticket's branch, the runner runs it on the base branch too, once per commit of the base. If it fails there, the pull request lists it under "Already failing on the base" and is opened ready; the board shows the repo itself as needing a fix, once, with the commands that fail. The same holds for a check command a ticket's acceptance criteria ask to pass: the runner runs it and gives that criterion its result. The runner cannot tell whether a change adds a new failure to a check that was already red, so the tester still says what it saw.

## Working against a backend on your machine

By default an agent that runs the app in a browser stubs every server call. If you run your services locally behind a gateway, the developers and the tester can use them instead. A frontend ticket is then built and checked end to end, including against a backend ticket that is built but not merged, so you do not have to merge one feature to move on to the next.

Set it up on the board's Settings page, under Local backend: the gateway address, the command that switches a service, any rules for the agents, and the account they sign in with. Or add a `live` section to `kiln.local.json`:

```json
"live": {
  "gateway": "http://localhost:8090",
  "use": ["your-dev-runner", "use"],
  "worktrees": ".claude/worktrees",
  "rules": "Use only the warehouse named Test and the client named Kiln."
}
```

- `gateway` is where the services answer. If nothing answers there, agents fall back to stubs and the pull request says so.
- `use` is the command that makes your dev runner run a service from a working copy; Kiln adds the path. `worktrees` is the folder inside a repo that it accepts working copies from.
- `rules` is told to the agents as you wrote it. Say here how to sign in without a browser (which call, which fields), because a repo with no browser calls the services directly.
- A repo that is itself one of those services gets the backend too: set `"service": true` on it in `kiln.local.json`. Once its ticket has commits, Kiln runs that repo's own service from them, so the reviewer and tester can call the real service with the change in it. The wording is in the pack's `prompts/backend-live.md`.
- If your backend only accepts the app from one address, set `"liveUrl": "http://localhost:3000"` on that repo in `kiln.local.json`. Agents are told to serve the app there and take turns on it, across runs.
- `needs` lists the services a run needs up: `[{ "name": "gateway", "url": "http://localhost:8090", "path": "/path/to/its/checkout" }]`. Before the first agent uses the backend, Kiln starts each one that does not answer, with the `use` command and its path, and waits for it. It leaves them running in your dev runner. The Settings page edits the same list.
- Every repo with a browser may use it. To limit it, list them: `"repos": ["web-app"]`.

The account is kept in `.env` as `KILN_LIVE_USER` and `KILN_LIVE_PASSWORD`. The Settings page writes it there and never shows the password again. It reaches the sandbox only for the stages that run the app. With no account saved, agents use stubs.

When a ticket relies on unmerged work in a backend repo, Kiln makes a working copy of that branch and asks your runner to run the service from it. Tickets share the backend: any number can use it at once as long as they agree on which branch each service runs. One that needs a service on a different branch waits until the backend is free, so a service never restarts under an agent. When nobody is using it, every service is put back on its own checkout.

Know what your local services are connected to. If they use a shared database, an agent's clicks land in it. Agents are told to change only what the ticket needs, never to do anything that notifies someone or cannot be undone, and to list what they changed; they are agents following instructions, not a guarantee. Tests they leave in the repo still use stubs.

## Adding a repo

On the board's Repos page, choose Add a repo and give the folder of your checkout. Kiln reads the rest from it: the GitHub name from `origin`, the base branch, the language and package manager, the install command and the checks. It shows what it found and what adding the repo will do, and nothing happens until you confirm.

Adding it then runs these steps, shown live on the page:

1. **Labels.** Creates the ready and hand-back labels on GitHub if they are missing.
2. **Dependencies.** Runs the install command in your checkout if it has never been run.
3. **Agent docs.** If the base branch lacks them, Claude follows the pack's repo setup skill in a separate working copy and commits the result on a local branch, `kiln/agent-docs`. Your checkout is not touched and nothing is pushed. A button then offers to push the branch and open the pull request.
4. **Sandbox.** Runs the install and each check inside the sandbox on the base branch. A check that fails there fails before any agent has changed a line, so it is taken off the repo's checks and reported.

Two cases it handles on its own:

- **A repo whose `.gitignore` ignores the agent docs.** They cannot be committed, so Kiln writes them into your checkout, where git ignores them, and copies them into each sandbox. No branch, no pull request.
- **Go.** The sandbox has a private home and no GitHub login, so modules are fetched in your checkout and the sandbox reads that module cache without being able to change it. Builds get their own cache under `state/cache/`. If `go.mod` replaces a module with a neighbouring folder (`replace shared => ../shared`), the install writes a `go.work` file pointing at the real folder and keeps it out of git. Agents read that neighbour as your checkout has it, and they cannot add a new module: a ticket that needs one is handed back.

Kiln recognises JavaScript and TypeScript (Bun, pnpm, Yarn, npm), Go, Rust and Python with uv. For anything else, or to adjust what it found, use Fill in by hand or edit the repo's card. You can also write the repo under `repos` in `kiln.local.json` following `kiln.local.example.json`, then run `bun run setup` and `bun run kiln <repo> --check-sandbox`.

The runner adds `.sandcastle/` to the repo's local `.git/info/exclude` on first use.

## Browser testing (optional)

Turn on Browser testing for a repo on the Repos page, or set `"browser": true` on it in `kiln.local.json`. The developer and the tester then get a headless browser (Playwright with Chromium) inside the sandbox. They use it to reproduce a bug on screen before fixing it, and they keep the reproduction as a test in the repo.

- Server replies are stubbed. The agents are told never to sign in and never to let the page reach a real backend, so no login goes into the sandbox and nothing is written to a live system.
- That means a browser test shows how the screen behaves given known replies. It does not show what your real server answers. Checks against staging or a device stay with a person.
- Kiln keeps its own Playwright in `state/playwright/`, installed on the first run that needs it, so agents can drive a browser by hand in a repo that has none.
- To keep a browser test in the repo, the repo needs `@playwright/test`. If it has none, the first ticket that leaves such a test adds it, and the pull request shows that.
- Browsers are downloaded once into `state/browsers/` (a few hundred MB) and shared by every sandbox.
- With the setting off, the sandbox cannot start a browser at all, and the agents are told so.
- The wording the agents get is in the pack's `prompts/browser.md`.
- To have every pull request run the browser tests, add their command to the repo's checks.

## Things to know

- A real run spends Claude usage: up to six agent sessions per ticket, more with send-backs.
- A run is quiet for several minutes per agent. It prints a `tail -f` command you can run in another terminal to watch.
- If you stop a run (Ctrl-C) before the agent commits, an empty `agent/issue-<n>` branch stays and the issue is skipped. Add `--retry` to discard that branch and start again.
- If a run fails after the agent committed, the branch is kept with its work, and the next run carries on from those commits: the developer is told the work is there and finishes it. Nothing has to be deleted by hand.
- A reviewer or tester whose answer has no verdict is asked once more. Only a second silence lets the work through, with a note in the pull request.
- Each try of a ticket is numbered. A ticket that stops twice for the same reason, or that waits on a decision of yours, gets no further try from Run everything: another round as it is would end the same way.
- Logs are in `<repo>/.sandcastle/logs/`.
- One run works two tickets at a time. Do not start a second run on the same repo while one is going.
- Two tickets that touch the same files can conflict when you merge the second pull request.
- Sandcastle is version 0.x; expect its options to change on upgrade.

## Licence and credits

MIT; see `LICENSE`.

- The role prompts are adapted from Matt Pocock's `mattpocock-skills` plugin, which is MIT licensed. See `packs/mattpocock/NOTICE.md`.
- The agents run in sandboxes made by Sandcastle (`@ai-hero/sandcastle`).
- The team's characters are DiceBear's Notionists style by Zoish, CC0.
