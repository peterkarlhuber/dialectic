#!/usr/bin/env bash
# Kept for older instructions: Phase 0 owner setup is now part of the single owner command.
#   scripts/poc-owner-setup.sh [--skip-login]  ==  scripts/dialectic.sh install [+ login]
set -euo pipefail
cd "$(dirname "$0")/.."
scripts/dialectic.sh install
[ "${1:-}" = "--skip-login" ] || scripts/dialectic.sh login
echo "Next: scripts/dialectic.sh poc   (live gates; uses subscription quota, asks first)"
