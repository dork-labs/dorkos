---
id: 261216-211828
title: community-packaged pulls Docker Hub base images through a mirror
kind: incident-fix
status: active
actor: agent
gates:
  - wf.test.community-packaged
  - wf.test.community-pg
prs: []
hypothesis:
  metric: gate.wf.test.community-packaged.failure_rate
  slo: wasted-queue-builds
  baseline: 0
  baseline_source: 'origin/ci-steward-data@495329b4a4095c606133b326643d5e41802d8767, snapshots/2026-12-15.json: community-packaged 0 failures in 47 pull_request, 23 merge_group and 20 push runs. That day predates the Docker Hub 429s; on 2026-12-16 the job failed three times in a row on PR #5767 (run 49894276031).'
  target: 0.02
  after_days: 7
ratchet-release: []
field-changes: []
---

On 2026-12-16 community-packaged started failing at the acceptance image's
`FROM node:24-bookworm-slim`: auth.docker.io answered `429 Too Many Requests:
too many failed login attempts for username or IP address` (and before that
`incorrect username or password`). The job never logs in; the hosted runner's
shared IP is what Docker Hub is throttling. The job is in the required `test`
fan-in, so every PR touching the community slice was blocked.

Change: before the acceptance build, a step merges
`"registry-mirrors": ["https://mirror.gcr.io"]` into the runner's own
`/etc/docker/daemon.json`, restarts Docker, and fails if `docker info` does not
list the mirror. The daemon's embedded BuildKit, run.sh's `docker pull
postgres:17-alpine` and the release `space` image build all read Docker Hub
images through Google's public pull-through cache, which needs no login. The
daemon falls back to Docker Hub for anything the mirror lacks, so in this job
the setting cannot make a pull fail that works today. It assumes the default
`docker` build driver; a buildx `docker-container` builder would skip the
daemon mirror and bring the 429s back as a red, never a false green. The
mirror can trail Docker Hub by a short while on a moving tag, so CI may test a
slightly older base than a release pulls; accepted, since the tags already
move. Both Dockerfiles stay as they are, because
releases build from the root one. Rejected: a CI-only registry build-arg in the
Dockerfiles, which would put a CI concern in the release image's source.

community-pg pulls `postgres:17-alpine` as a service container, which starts
before any step, so it names `mirror.gcr.io/library/postgres:17-alpine`
directly (same official image). That one has no fallback: if the mirror is
down, community-pg goes red even when Docker Hub would work. It runs on main
and release PRs only, never on
an ordinary PR or the queue. No other job pulls a Docker Hub image on a PR or
in the queue: cli-smoke-test runs on main only, publish-docker on tags.

No trigger, job name, `if:`, timeout, retry or required context changes. No
secret is added. Revert or revise if the mirror step itself fails (restart or
config), or if a Docker Hub auth 429 still shows in this job's log after the
change.
