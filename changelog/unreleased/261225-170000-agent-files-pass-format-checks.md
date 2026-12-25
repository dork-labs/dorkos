---
covers:
  - "fix(agents): keep a repo's checks green around the files DorkOS writes (DOR-3025, DOR-2063)"
---

### Fixed

- The `SOUL.md`, `NOPE.md` and `HEARTBEAT.md` files DorkOS sets up for a new agent now pass a Prettier check, so they no longer fail it in your repo. Saving `SOUL.md` or `HEARTBEAT.md` keeps the layout Prettier expects around your words. A `SOUL.md` an older version wrote is tidied the next time you save the agent's instructions or personality.
- `dorkos harness sync --fix --write-gitignore` no longer adds lines to your `.gitignore` for files git already ignores through `.git/info/exclude` or your personal ignore file.
