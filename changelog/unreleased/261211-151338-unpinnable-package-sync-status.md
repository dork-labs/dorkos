### Fixed

- Say plainly when a package's hooks can't be approved. On Full, some packages DorkOS didn't install (or that changed since) run hooks DorkOS can't check. They used to show as waiting for your approval. The sync status and `dorkos harness sync` now say they can't be approved, and how to run them: install the package through DorkOS, or link its folder as a dev link (DOR-3448).
