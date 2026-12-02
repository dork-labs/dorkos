---
id: 261202-091457
title: Installs of the packed CLI take only dependency versions published a day earlier
kind: incident-fix
status: proposed
actor: agent
gates: []
prs: []
hypothesis:
  metric: tracked.escaped
  baseline: 1
  baseline_source: "Dec 1 2026, main red on test / community-packaged (run 46765558933): the image's npm install of the packed CLI resolved a transitive range to openai 7.67.0, published 23:10:55Z, whose tarball still answered 404 at 23:14:39Z. No change of ours caused it."
  target: 0
  after_days: 30
ratchet-release: []
field-changes: []
---

Every CI install of the packed CLI that resolves dependencies from the public registry passes
`npm install --before=<now minus 24h, UTC>` (DOR-5609): smoke-test-bare, and the Docker builds of
smoke-test-docker, integration-test, codex-docker-sandbox and hub-smoke-test (cli-smoke-test.yml
computes the cutoff once per job and passes it as the `NPM_BEFORE` build arg), and the
community-packaged image (apps/space/acceptance/run.sh computes it; its Dockerfile refuses to build
without it). Left alone on purpose: release-publish.yml's smoke (it installs what users get at publish
time), mac-browser-reading.yml (reads fresh Playwright pins) and the Dockerfile's npm mode (installs
the version just released). `scripts/__tests__/packaged-install-publish-age.test.ts` finds every such
install and requires `--before` or a listed reason.

Cost: a dependency of the CLI bumped to a version under a day old fails these installs (ETARGET)
until it is a day old. Revert, or add an ETARGET fallback, if that reddens main more often than fresh
publishes did.
