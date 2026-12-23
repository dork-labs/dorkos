#!/usr/bin/env bash
# Fixtures for the judgements QA's release rows make without a server
# (scripts/release-qa/rows/rowlib.py): declared table drops and config key
# removals, and the backup timing verdict, with fixed numbers. Needs python3.
#
#   bash scripts/test-release-qa-rows.sh
set -euo pipefail

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
# -B: no __pycache__ left in the tree; -I: as rows.py itself runs.
exec python3 -I -B "$repo_root/scripts/release-qa/rows/test_rowlib.py"
