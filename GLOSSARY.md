# Glossary

The words Kiln uses, each with one meaning.

## Event

One record of something that happened in the factory, written when it happens. It says what happened, when, who caused it, and what it is about: a feature, a ticket or a run.

_Avoid_: log line, record.

## Run

One pass of the runner over a repo's ready tickets, started by a person, by Natasha, or from the command line.

## Stage

One step of the flow that a ticket goes through, done by one role: architecture, UI design, building, code review, testing.

## Step

One action an agent takes inside a stage, such as reading a file or running a command.

_Avoid_: using "step" for a stage.

## Wait

A stretch of time in which a ticket or a run makes no progress and the reason is known: setting up the sandbox, a desk that is taken, a blocker, or a person's answer.

## Status

Where a ticket or an agent stands, as a state and a reason. The states are working, waiting, stopped and done.

## Quiet

An agent that has taken no step for a short time. A warning, not a failure.

## Stuck

An agent that has taken no step for long enough that it is treated as stopped until someone acts.

_Avoid_: hung, frozen.
