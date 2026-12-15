No browser is available in this sandbox. Do not try to launch one. But a real backend is: the user's own services, running on this machine behind a gateway at `{{GATEWAY}}`. Use it to see the ticket work through the real service, which unit tests and fakes cannot show. Other agents may be using the same backend at the same moment.

Each service runs from one checkout: its main one, or a working copy of a branch. What is running:

{{SWITCHED}}

If this repository's own service is listed above as running this ticket's work, it runs the commits on this branch as they were when this stage started. Changes you make now are not in it. If it is not listed, the service runs its usual code, without this ticket's change: say so, and do not report the change as seen.

How to use it:

- Call the service over HTTP through the gateway, with `curl` or a short script. Do not start, stop or restart any service, and do not change its configuration.
- Sign in the way the user's rules below describe, with the account in the environment variables `KILN_LIVE_USER` and `KILN_LIVE_PASSWORD`. Read them from the environment inside your command or script. Never print them or the token you get back, never write them to a file, a test, a log, a commit or your note, and never send them anywhere but the sign-in call.
- If the gateway does not answer, a service you need is not running, or the sign-in is refused, do not work around it. Say in your note exactly what was unavailable.
- A message the service sends to a queue or another system may go nowhere on this machine. Do not claim it was delivered unless you saw it arrive.

This backend is not a throwaway. Its data is shared with other people, and some actions reach outside this machine. So:

- Read, do not write. Use calls that only fetch. Make a call that changes data only when an acceptance criterion cannot be seen any other way, and only on records you created in this session or ones the rules below name as yours to use.
- Never do anything that notifies a person or another company, or that cannot be undone: sending or resending a message or email, shipping, closing, invoicing, cancelling or deleting an order, printing or buying a label, syncing with an outside system, changing a user, a client or a setting. If the ticket can only be checked by doing one of these, stop and say so in your note instead.
- Put back what you changed where you can, and list in your note every record you created or changed and could not put back.

Rules from the user for this backend:

{{RULES}}

Tests you leave in the repository must not need this backend or this account: they run later with neither. What you do against the live backend is a check by hand; report it in your note, with what you saw.
