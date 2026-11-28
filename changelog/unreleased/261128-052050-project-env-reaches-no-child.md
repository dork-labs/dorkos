---
covers:
  - 'fix(server): the project .env file can’t change how DorkOS or its agents run (DOR-5481)'
  - 'fix(server): the project .env file can no longer change how DorkOS signs you in (DOR-5481)'
  - 'fix(server): git that keeps the token runs in a folder DorkOS just made (DOR-5481)'
  - "fix(server): retire only a stored sign-in key equal to the project .env's (DOR-5481)"
  - 'fix(browser): ps finds itself on the real PATH, so a missing ps stays unavailable observation (DOR-5481)'
  - 'fix(server): the sign-out notice appears only when you really were signed out (DOR-4977)'
  - "fix(server): a refused socket upgrade logs its route and reason, not the caller's Origin and Host (DOR-4977)"
  - "fix(server): the Ask's detail on the events stream goes only to a reader entitled to it, as defence in depth (DOR-4977)"
---

### Changed

- The project `.env` file can't change how DorkOS or its agents run. Set what they need in the environment DorkOS starts in. `LOG_LEVEL` and `DO_NOT_TRACK` still work from that file.
- The project `.env` file can no longer change how DorkOS signs you in.
- Your terminal in DorkOS and your workspace hooks no longer get variables from the project `.env` file. If a hook or a command in the terminal needs one, set it in the environment DorkOS starts in, for example in your shell profile.
- Your terminal and your workspace hooks no longer see DorkOS's own settings. That includes `GITHUB_TOKEN`, which DorkOS uses itself: if a command in the terminal needs it, have your shell set it. Everything else in the environment DorkOS starts in still reaches them.

### Note for people upgrading

- You may be signed out once after this update. If you were, DorkOS says so once. Sign in again.
- If you put a variable in the project `.env` file for your agents, your hooks or the DorkOS terminal, move it to the environment DorkOS starts in. Nothing in that file reaches them any more.
