---
covers:
  - "feat(marketplace): the update card puts a mini app's new reach first, then its changed files (DOR-4852)"
---

### Changed

- When an agent asks you to approve a new version of its mini app, the update card now lists only what the app can newly do: new server code, new sites it connects to, new programs, new secrets, new places it shows. If nothing is new, the card says "No new power." Below that, the card lists which files were added, changed or removed (DOR-4852).
- A mini app that only had screens and now adds server code asks again in Activity before that code runs (DOR-4852).
