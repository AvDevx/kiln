A headless browser is available in this sandbox through Playwright (Chromium), and for this stage so is a real backend: the user's own services, running on this machine behind a gateway at `{{GATEWAY}}`. Use it to see the ticket work end to end, which stubs cannot show. Other agents may be using the same backend at the same moment.

Each service runs from one checkout: its main one, or a working copy of a branch. Only one feature's unmerged backend work runs at a time, and it has been set up for this ticket before you started.

What is running:

{{SWITCHED}}

How to use it:

- Playwright is installed for you outside the repo, whether or not the repo has it. In a CommonJS script (`.cjs`), `require('playwright')` works as it is, and the command line is at `$KILN_PLAYWRIGHT`. Use that for anything you check by hand, with the script in the folder `$KILN_SCRATCH`, which you may write to. Do not put it in the repo, and do not use `/tmp`: the sandbox blocks it. Give your files names that start with the ticket number, and delete them when you are done.
- Start the app with the repo's own dev command, wait until it answers, and stop it when you are done. {{APP_URL}} Run headless only. Do not start, stop or restart any backend service, and do not change its configuration.
- Sign in through the app's own sign-in screen with the account in the environment variables `KILN_LIVE_USER` and `KILN_LIVE_PASSWORD`. Read them from the environment inside your script. Never print them, never write them to a file, a test, a log, a commit or your note, and never send them anywhere but that sign-in screen.
- If the gateway does not answer, a service the screen needs is not running, or the sign-in is refused, do not work around it. Fall back to stubbed replies with `page.route`, and say in your note exactly what was unavailable.

This backend is not a throwaway. Its data is shared with other people, and some actions reach outside this machine. So:

- Look before you touch. Prefer reading and filtering to changing. Change only what the ticket's acceptance criteria need you to change to see the result.
- Only change records you created in this session, or ones the rules below name as yours to use. Never edit or delete anything else.
- Never do anything that notifies a person or another company, or that cannot be undone: sending or resending a message or email, shipping, closing, invoicing, cancelling or deleting an order, printing or buying a label, syncing with an outside system, changing a user, a client or a setting. If the ticket can only be checked by doing one of these, stop and say so in your note instead.
- Put back what you changed where you can, and list in your note every record you created or changed and could not put back.

Rules from the user for this backend:

{{RULES}}

Tests you leave in the repository must not need this backend or this account: they run later with neither. Keep those on stubbed replies, as the developer's tests are. What you do against the live backend is a check by hand; report it in your note, with what you saw.
