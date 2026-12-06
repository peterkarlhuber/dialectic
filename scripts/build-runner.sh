#!/usr/bin/env bash
# Levuvo Dialectic — build the agent runner image only when its build input changed.
# The security clearance is bound to the runner image ID (poc/src/fingerprint.ts). A rebuild of an unchanged
# Dockerfile can still produce a new ID (moved base-image tag, pruned build cache → fresh apt packages), which
# would make the clearance stale and force a new live P09 after every update. So the image carries the SHA-256
# of Dockerfile.runner as a label (the Dockerfile copies nothing from its context, so it is the whole input);
# when the existing image already has that label it is kept as is. A changed Dockerfile (e.g. new CLI versions)
# rebuilds and then needs P09 again, as intended. Force a rebuild (e.g. for OS security updates):
#   DIALECTIC_REBUILD_RUNNER=1 scripts/build-runner.sh
set -euo pipefail
cd "$(dirname "$0")/.."
IMG=${DIALECTIC_RUNNER_IMAGE:-dialectic-runner:poc}
LABEL=org.levuvo.dialectic.runner-src
SRC_SHA=$(sha256sum poc/docker/Dockerfile.runner | cut -c1-64)
cur=$(docker image inspect --format "{{index .Config.Labels \"$LABEL\"}}" "$IMG" 2>/dev/null || true)
if [ "$cur" = "$SRC_SHA" ] && [ "${DIALECTIC_REBUILD_RUNNER:-0}" != 1 ]; then
  echo "runner image unchanged (Dockerfile.runner identical) — kept $IMG $(docker image inspect --format '{{.Id}}' "$IMG" | cut -c1-19)"
  exit 0
fi
docker build --label "$LABEL=$SRC_SHA" -t "$IMG" -f poc/docker/Dockerfile.runner poc/docker
echo "runner image built: $IMG $(docker image inspect --format '{{.Id}}' "$IMG" | cut -c1-19) — a new runner image needs a new live P09 (scripts/dialectic.sh poc)"
