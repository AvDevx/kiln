# Glossary

The words Kiln uses, each with one meaning.

## Event

One record of something that happened in the factory, written when it happens. It says what happened, when, who caused it, and what it is about: a feature, a ticket or a run.

_Avoid_: log line, record.

## Run

One pass of the runner over a repo's ready tickets, started by a person, by the manager, by the pipeline manager, or from the command line.

## Stage

One step of the flow that a ticket goes through, done by one role: architecture, UI design, building, code review, testing.

## Step

One action an agent takes inside a stage, such as reading a file or running a command.

_Avoid_: using "step" for a stage.

## Wait

A stretch of time in which a ticket or a run makes no progress and the reason is known: setting up the sandbox, a desk that is taken, a blocker, or a person's answer.

## Status

Where a ticket or an agent stands, as a state and a reason. The states are working, waiting, stopped and done.

## Stop

A ticket that has come to rest and waits for the person. It has a kind (the work, something not checked, the environment, a decision, the factory itself, a limit, a design, a report, a pull request to review), who stopped it, the reason in one sentence, and the one thing to do next. Worked out from the ticket's events, so the board, the manager's reminders and the pipeline manager all say the same thing.

_Avoid_: "needs you" with no reason.

## Policy

Where the person has said the team may go on without them: closing a check that found nothing, and building a routine ticket to its design without waiting. Each replaces one stop. Set in `kiln.config.json` under `policy`, or on the Settings page.

## Caution

Something the person should look at before they publish a proposal, such as a criterion nobody on the team can check. A caution never stops Publish. What does stop it is a problem.

## Quiet

An agent that has taken no step for a short time. A warning, not a failure.

## Stuck

An agent that has taken no step for long enough that it is treated as stopped until someone acts.

_Avoid_: hung, frozen.

## Proposal

The spec and tickets a grilling session suggests for a feature, shown on the session's page. Nothing in it exists on GitHub. The person can change the list, and only their Publish turns it into issues.

## Publish

The person's act of putting a proposal on GitHub. No agent can do it, the manager included.

## Criticality

How much is at stake if a ticket is built wrong: routine (a contained change a revert undoes), careful (behaviour others rely on) or critical (a contract between services, stored data, sign-in, money, or anything a revert does not undo). Written on the ticket as a "Criticality:" line. A critical ticket always gets the stages marked `critical` in the config, whatever the manager would plan. Not the same as priority, which is only about order.

## Check ticket

The last ticket of a feature that spans projects. It builds nothing: once every other ticket is in, the roles that try the app run the whole flow across the projects.

## For you

The list of things on a feature that only the person can do: a decision, a credential, a deploy, a real device. These are never tickets. A ticket that waits for one is held back until the person ticks it off.

## Queue

Runs that were asked for while another run was going in the same repo. They wait in the order they were asked for, and each starts on its own when the repo is free. Nothing asked for is refused.

## Housekeeping

Work the factory does on its own when it sees a change on GitHub: recording merged pull requests, and having the manager decide who does a ticket labelled for a person. It never delays a run that was asked for.

## Kept workspace

A ticket's working copy with its packages installed, left on disk from one run to the next so a second try, a send-back or a redrawn design does not install again. It is cleared when the ticket is merged or closed, or by the person from the Repos page.

## Prepared

A ready ticket whose workspace is installed and whose plan the manager has made, before anyone clicked. An agent starts on it within seconds.

## Pipeline manager

The role that runs the board from the Claude app, with the person: Claude there, under the `ava` skill. She looks at everything the board shows and does what is easily undone. She is not the manager: the manager stays inside the factory, plans each ticket and watches when nobody is there.

_Avoid_: calling her the manager, or the manager's chat.

## Connector

The door the pipeline manager reaches the board through. It is on this machine only, asks for a key kept in a file here, and takes nothing a browser page could send. Behind it are only the tools the board offers her.

## Coming-back summary

What the pipeline manager opens a conversation with: what waits for the person now, and what happened on the board since she last told them. Read from the board and the log, never from her memory. Given only when there is something.

## Scheduled look

The pipeline manager looking at the board at a time the person set, with nobody in the conversation. She may do what is easily undone and may ask for changes, which wait for a press as always. What happened is kept, so the next conversation with the person still opens with all of it.

## Press

A decision the person makes on the board's own page: a yes on something held, approving a design, publishing. The pipeline manager can ask and can read the answer; she has no tool that gives it. A yes typed in another app is not a press, because the board cannot tell who typed it.

## Levels

How far the pipeline manager may go with an action, kept by the board. Easily undone: she does it and tells the person. Changes GitHub or how the factory works: held for the person's yes on the board. Approving a design, publishing, merging, deleting unmerged work, the limits and credentials: never, she has no tool for them.

## Held

An action the pipeline manager asked for that waits for the person's yes. Nothing has changed until they answer. It is shown at the top of the floor.

## Unasked

Something the manager did without being told to. Each is in the log under her name with her reason, and listed on the floor.

## Mode

How much the manager does unasked. Only when asked: nothing. Watch: she makes her two repairs and tells the person when something needs them. Keep building: as Watch, and she starts the next ready ticket when nothing is running, up to a daily limit.

## Repair

One of the two things the manager may do unasked to a ticket in trouble: try it again when the failure was not the work, or restart an agent that is stuck. Each is made once; if it does not hold, the ticket is left with the person.

## Clickable design

The designer's model of a screen as one page a person can open and use, with made-up data. It is not the app running. Each redraw is a new version, and the earlier ones are kept.

## Locked

How a clickable design is shown. It may run its own scripts, so it can be clicked through, and it cannot load anything, call anything, or reach the board.

## Studio

The view where the person changes a design with the designer: their conversation on the left, the clickable design on the right. Each change the designer makes is a new version. It is open while the design waits for the person's answer.

## Feature design

The one clickable design of a whole feature: every screen and state it adds. For a feature grilled on the board, the designer starts on it, unasked, when the grilling proposes a ticket that builds a screen. For one grilled in the Claude app, the pipeline manager can make it there with the person and save it; if it is published with screen tickets and no design, the manager judges whether the designer draws one. The person can ask for one where none was started, or choose to build without it.

## Screen ticket

A ticket that builds or changes something a person sees. It waits for its feature's design to be approved, and is then built to it. The feature's other tickets do not wait.

## Proof

What a pull request carries so that "ready" means something: a result for every acceptance criterion, the repo's checks as the runner ran them itself after the last commit, and what to look at first. A pull request whose proof is not complete is opened as a draft that says what is missing.

## Result

The team's word on one acceptance criterion: met, not met, or not checked, with how it was checked. A criterion nobody marked has no result, which is not the same as not checked.

**Usage**
What the sessions used, counted in tokens as each session reported it. The team's work, the manager, work prepared ahead, chats and the designer in the studio are counted on lines of their own.

**Estimate**
Usage priced at list price. It is not a bill: on a subscription nothing is charged per token.

**Daily limit**
An estimate for one day, set by the person. Once reached, nothing new starts; work in hand finishes its stage.

**Ticket limit**
An estimate for one ticket, set by the person. A ticket that passes it stops and is handed to the person with what it used.

**Pause**
Claude's own limit was reached. Nothing failed: the ticket is started again by itself when the limit lifts, and it is not a send-back.
