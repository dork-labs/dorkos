#!/usr/bin/env bash
# secrets-scope-check.sh
# --help
# Purpose: the signing, publishing and automation secrets live only in their GitHub environments.
# Runs in: by hand, with a token that may list secrets (Security's check; the collector's token may not).
# To fix:  follow contributing/ci.md, "Secrets and environments": add to the environment, then delete
#          the repository copy, then rotate. Exit 2 means your token was refused a read.
# Usage:   bash scripts/secrets-scope-check.sh
# --help end
#
# Which secret lives where is ci/config.yaml's `secret_environments`, the same
# list the CI Steward census and collector use (DOR-4030, Security's posture
# note F2). Read-only: names and settings only; GitHub never returns a value.
# Exit 0: all in place. Exit 1: each gap named. Exit 2: it could not read what
# it needs. The check: packages/ci-steward/src/secrets-scope.ts.

# --help (DOR-4950).
gate_help="$(dirname "$0")/lib/gate-help.sh"
# shellcheck source=lib/gate-help.sh
[ ! -r "$gate_help" ] || . "$gate_help"

set -euo pipefail
root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
exec node "$root/packages/ci-steward/src/secrets-scope.ts" "$root"
