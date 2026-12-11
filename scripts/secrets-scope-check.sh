#!/usr/bin/env bash
# secrets-scope-check.sh: are the signing, publishing and automation secrets
# reachable only through their GitHub environments (DOR-4030, Security's
# posture note F2)? Which secret lives where is ci/config.yaml's
# `secret_environments`, the same list the CI Steward census and collector use.
#
#   bash scripts/secrets-scope-check.sh
#
# Read-only, with your own `gh` token, which must be allowed to list secrets
# (the collector's is not, so it leaves this part to Security). Names and
# settings only; GitHub never returns a value. Exit 0: all in place. Exit 1:
# each gap named. Exit 2: it could not read what it needs.
# The check: packages/ci-steward/src/secrets-scope.ts.
set -euo pipefail
root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
exec node "$root/packages/ci-steward/src/secrets-scope.ts" "$root"
