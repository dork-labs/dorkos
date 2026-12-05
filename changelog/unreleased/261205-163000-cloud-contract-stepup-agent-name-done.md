---
covers:
  - 'feat(cloud-api): step-up statements can name the agent, and the approve page can hear the result (DOR-4759)'
---

### Added

- `@dork-labs/cloud-api` gets two small additions for approving from the web with a passkey. An approval statement can now carry the name of the agent that asked, signed like the computer's name. A statement without it still reads. And the page you approve on can be told whether your computer accepted the approval, so it can say "Done" instead of waiting. That message only changes what the page says, never what your computer does. Nothing in the app sends either one yet, so nothing you see changes (DOR-4759).
