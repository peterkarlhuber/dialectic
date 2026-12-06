#!/usr/bin/env bash
# Levuvo Dialectic — update script for ~/docker/dialectic/update.sh (scripts/dialectic.sh install copies it there; DEPLOYMENT_GUIDE.md).
# Same pattern as your other services: pull the source, build the images (app, runner, test-only srt-test, harness), restart the stack, show it.
# No Node.js/npm on the host; nothing is written outside ~/src/dialectic and ~/docker/dialectic.
set -euo pipefail
SRC=${DIALECTIC_SRC_DIR:-$HOME/src/dialectic}
OPS=${DIALECTIC_DEPLOY_DIR:-$HOME/docker/dialectic}

cd "$SRC"
git pull --ff-only
docker build -t dialectic-app:local -f deploy/Dockerfile.app .
scripts/build-runner.sh   # rebuilds the runner only when Dockerfile.runner changed (keeps the security clearance valid)
docker build -t dialectic-runner:srt-test -f poc/docker/Dockerfile.srt-test poc/docker   # test-only (offline Claude sandbox check), FROM the runner image
docker build -t dialectic-harness:local -f poc/docker/Dockerfile.harness poc/docker
cmp -s deploy/docker-compose.yml "$OPS/docker-compose.yml" \
  || echo "note: deploy/docker-compose.yml changed upstream — review: diff $SRC/deploy/docker-compose.yml $OPS/docker-compose.yml"
cmp -s deploy/update.sh "$OPS/update.sh" \
  || echo "note: deploy/update.sh changed upstream — copy it: cp $SRC/deploy/update.sh $OPS/update.sh"

cd "$OPS"
docker compose up -d
docker compose ps
# A changed runner Dockerfile, a forced runner rebuild or a changed policy/runner code file makes the security clearance stale (agent turns stay blocked until
# P09 passes again: cd ~/src/dialectic && scripts/dialectic.sh poc && scripts/dialectic.sh up).
docker compose exec -T app node --disable-warning=ExperimentalWarning server/src/main.ts clearance status \
  || echo "security clearance not valid — run: cd $SRC && scripts/dialectic.sh poc && scripts/dialectic.sh up"
