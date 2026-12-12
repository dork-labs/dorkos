---
covers:
  - 'fix(cli): harness sync --allow-hooks refuses a package no yes could let run (DOR-3448)'
---

### Fixed

- `dorkos harness sync --allow-hooks` no longer says it allowed a package whose hooks can't be approved. On Full, it used to record your yes and print "Allowed 1 package" for a package DorkOS can't check, though its hooks still didn't run. It now records nothing, says why, and says how to run them: install the package through DorkOS, or, if it's your own package, link its folder as a dev link (DOR-3448).
