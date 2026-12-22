#!/usr/bin/env bash
# QA's post-publish check for one released DorkOS version, runnable in CI (POSTPUB.md lists what
# it needs). The `release: published` workflow calls it once the publish workflows have finished:
#
#   postpub.sh --version X.Y.Z --out <dir> [--repo owner/name] [--port N]
#
# Rows: 1 npm, 1b tarball scan, 2 Homebrew, 3 Docker images, 4 community image, 5 GitHub Release
# and desktop assets (postpub/postpub.py says what each checks). Writes <out>/summary.txt (one
# PASS/FAIL line per row) and <out>/summary.json, and exits 0 only when every row passed (1 a row
# failed, 3 a row is PENDING because a publish run is still going, 2 bad arguments).
#
# Read-only: it installs the published package into a throwaway prefix under --out (or
# $RUNNER_TEMP), boots it on loopback with a fresh home, and reads public registries and the
# GitHub API. No Docker daemon, no secret, no real home.
set -euo pipefail

# A test run never sends analytics, wherever it is started (DOR-5726).
export DO_NOT_TRACK=1

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec python3 -I "$here/postpub/postpub.py" "$@"
