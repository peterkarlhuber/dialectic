#!/usr/bin/env bash
# Levuvo Dialectic — Phase 0 owner setup on the target Docker server (run from the repo root).
# Builds the pinned runner image, creates the separate auth volumes, starts the egress proxy and
# walks you through the OFFICIAL logins. The script never reads, prints or copies any token.
set -euo pipefail
IMAGE="${DIALECTIC_RUNNER_IMAGE:-dialectic-runner:poc}"
CODEX_VOL="${DIALECTIC_CODEX_AUTH_VOLUME:-dialectic-auth-codex}"
CLAUDE_VOL="${DIALECTIC_CLAUDE_AUTH_VOLUME:-dialectic-auth-claude}"

for v in ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN CLAUDE_CODE_OAUTH_TOKEN OPENAI_API_KEY CODEX_API_KEY; do
  if [ -n "${!v:-}" ]; then echo "Refusing: $v is set (would switch to API billing). Unset it first."; exit 1; fi
done

echo "==> Building runner image $IMAGE ($(uname -m))"
docker build -t "$IMAGE" -f poc/docker/Dockerfile.runner poc/docker

for vol in "$CODEX_VOL" "$CLAUDE_VOL"; do
  docker volume inspect "$vol" >/dev/null 2>&1 || docker volume create "$vol" >/dev/null
  docker run --rm --user 0 --network none -v "$vol:/auth" "$IMAGE" sh -c 'mkdir -p /auth/codex /auth/claude && chown -R 10001:10001 /auth && chmod 700 /auth'
done
# Defense in depth: the base Codex config is ALSO the Dialectic policy (live turns layer it again via -p dialectic).
docker run --rm --user 0 --network none -v "$CODEX_VOL:/auth" -v "$PWD/poc/config/codex.dialectic.config.toml:/policy.toml:ro" "$IMAGE" sh -c 'cp /policy.toml /auth/codex/config.toml && chown 10001:10001 /auth/codex/config.toml && chmod 600 /auth/codex/config.toml'

echo "==> Egress network + proxy"
npm ci --no-audit --no-fund >/dev/null
npm run -s poc -- net-up

if [ "${1:-}" != "--skip-login" ]; then
  echo
  echo "==> OpenAI Codex: official ChatGPT sign-in (device code). Follow the URL/code shown."
  docker run --rm -it -v "$CODEX_VOL:/auth" -e CODEX_HOME=/auth/codex "$IMAGE" codex login --device-auth
  echo
  echo "==> Anthropic Claude Code: official claude.ai sign-in. Open the URL, then paste the code."
  docker run --rm -it -v "$CLAUDE_VOL:/auth" -e CLAUDE_CONFIG_DIR=/auth/claude "$IMAGE" claude auth login
fi

echo
npm run -s poc -- doctor || true
echo
echo "Next (consumes subscription quota, see poc/README.md):"
echo "  DIALECTIC_LIVE=1 npm run poc -- live-test --all --i-authorize-live-calls"
echo "  npm run poc -- report"
