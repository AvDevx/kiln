A headless browser is available in this sandbox through Playwright (Chromium). Use it when the ticket is about something a user sees or does on screen and a unit or component test cannot show it. For a bug, reproduce it in the browser first, then keep that reproduction as a test that fails before your fix and passes after.

- If the repo has no `@playwright/test` yet, add it as a dev dependency and run `npx playwright install chromium --only-shell`. Put browser tests in their own folder with their own script, apart from the unit tests, unless the repo already does it another way.
- Start the app with the repo's own dev command on a free port, wait until it answers, and stop it when you are done. Run headless only.
- Never sign in, and never let the page reach a real backend. Answer every server call with `page.route` and canned replies built from the code's types, fixtures or recorded samples. If the app needs a signed-in user, put the session state in place the way the code reads it. A request that no stub answers must fail the test.
- A browser test shows how the screen behaves given known replies. It does not show what the real server answers; say so wherever that matters.
- In your note, say what you reproduced or checked in the browser, and what you could not.
