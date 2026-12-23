---
covers:
  - "fix(marketplace): an update keeps mini apps approved only on a person's own card yes (DOR-5660)"
---

### Fixed

- An update keeps its mini apps approved only when you said yes on that update's card, or applied it yourself in the app. Any other update still installs, and its mini apps ask you again in Activity (DOR-5660).
- The update card's full details now say, under each mini app, what it can do that the version you have now could not (DOR-5660).
- The audit log entry for a mini app that stayed approved through an update now names the package, both versions, the approved files and who said yes (DOR-5660).
