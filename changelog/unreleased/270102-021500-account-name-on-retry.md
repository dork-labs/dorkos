---
covers:
  - 'fix(chat): name the account a retry or DorkOS credits runs on (DOR-5849)'
  - 'fix(chat): "Use your own sign-in" shows the right account and is not forgotten (DOR-5849)'
  - 'fix(chat): signing in clears an account held for a retry (DOR-5849)'
  - 'fix(chat): sign in to the account the chat is on (DOR-5849)'
  - 'fix(chat): never hold DorkOS credits for a later send (DOR-5849)'
---

### Fixed

- A chat on DorkOS credits is named in words from its first message, and a retry on your own sign-in is remembered if it couldn't reach DorkOS the first time. Signing in from a chat's error card opens the account that chat uses (DOR-5849)
