---
covers:
  - 'chore(api): step-up drops the answer it kept for pages from before 0.141.0 (DOR-5089)'
---

### Removed

- A DorkOS tab left open since before version 0.141.0 no longer gets its own special message when you confirm something there. It gets the same message as every other tab. If confirming in a very old tab doesn't work, reload the tab.
- If you call the "Confirm it's you" routes (`/api/step-up/...`) from your own scripts: a refusal is now always a standard problem document, with the code `stale_sign_in` or `stale_page`. The old `{ error, code: 'extension-risk', stale }` answer is gone.
