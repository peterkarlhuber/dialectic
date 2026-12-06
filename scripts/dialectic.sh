#!/usr/bin/env bash
# Levuvo Dialectic — one owner command for the private target server (run from the repository root).
#
#   scripts/dialectic.sh install      images, auth volumes, egress network, deploy/.env (idempotent)
#   scripts/dialectic.sh login        official ChatGPT (Codex) and Claude sign-ins — tokens stay in the auth volumes
#   scripts/dialectic.sh poc          Phase 0 live gates; uses subscription quota, asks before it starts
#   scripts/dialectic.sh up           start the app on 127.0.0.1, import the P09 clearance, Tailscale Serve (tailnet only)
#   scripts/dialectic.sh status       containers, health, security clearance, P13 deployment check
#   scripts/dialectic.sh usage-check [since]  CLI-reported usage totals vs. stored records (read-only, acceptance)
#   scripts/dialectic.sh all          install → login → poc → up (stops at the first step that does not succeed)
#
# Exit codes: 0 = step fully succeeded; 1 = error / a check failed; 2 = usage; 3 = live gates skipped (not a success);
# 4 = app running but NOT ready for agent turns (no valid security clearance). Every step can be run again safely:
# existing deploy/.env, data, auth volumes and the database are kept.
#
# Never opens a public port, never enables Tailscale Funnel, never reads, prints or copies a provider token,
# and never touches Docker resources it did not create (they carry the dialectic labels / compose project).
set -euo pipefail
cd "$(dirname "$0")/.."
ENV=deploy/.env
say() { printf '\n==> %s\n' "$*"; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }
compose() { docker compose -f deploy/compose.yaml "$@"; }
envval() { grep -E "^$1=" "$ENV" 2>/dev/null | tail -1 | cut -d= -f2-; }
# The PoC harness on the host must see the same runner settings as the app (they are part of the clearance fingerprint).
loadenv() { if [ -f "$ENV" ]; then set -a; . "./$ENV"; set +a; fi; }
setenvval() { if grep -qE "^$1=" "$ENV"; then sed -i "s|^$1=.*|$1=$2|" "$ENV"; else echo "$1=$2" >> "$ENV"; fi; }

apparmor() {
  [ "$(cat /sys/module/apparmor/parameters/enabled 2>/dev/null)" = Y ] || { setenvval DIALECTIC_RUNNER_APPARMOR ''; echo "AppArmor not active — no runner profile needed"; return; }
  command -v apparmor_parser >/dev/null || die "AppArmor is active but apparmor_parser is missing (sudo apt install apparmor)"
  # Older parsers (AppArmor < 4) do not know the `userns` rule; their kernels do not restrict user namespaces either.
  # Installed as its own file under /etc/apparmor.d so it is loaded again after a reboot; nothing else is changed.
  local src=poc/docker/apparmor-dialectic-runner
  apparmor_parser -QK "$src" >/dev/null 2>&1 || { sed '/^ *userns,/d' "$src" > /tmp/dlx-apparmor.$$; src=/tmp/dlx-apparmor.$$; }
  sudo install -m 0644 "$src" /etc/apparmor.d/dialectic-runner && sudo apparmor_parser -r /etc/apparmor.d/dialectic-runner
  rm -f /tmp/dlx-apparmor.$$
  setenvval DIALECTIC_RUNNER_APPARMOR dialectic-runner; echo "AppArmor profile dialectic-runner loaded (/etc/apparmor.d/dialectic-runner)"
}

preflight() {
  command -v docker >/dev/null || die "Docker is not installed (https://docs.docker.com/engine/install/)"
  docker info >/dev/null 2>&1 || die "cannot reach the Docker engine (is your user in the docker group?)"
  docker compose version --short 2>/dev/null | awk -F. '{exit !($1>2 || ($1==2 && $2>=20))}' || die "Docker Compose >= 2.20 required"
  command -v node >/dev/null && node -e 'process.exit(+process.versions.node.split(".")[0] >= 22 ? 0 : 1)' || die "Node.js >= 22 required for the PoC harness"
  for v in ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN CLAUDE_CODE_OAUTH_TOKEN OPENAI_API_KEY CODEX_API_KEY; do
    [ -z "${!v:-}" ] || die "$v is set — that would switch to API billing. Unset it first."
  done
}

ts_json() { tailscale status --json 2>/dev/null || true; }
ts_field() { ts_json | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const j=JSON.parse(s);const f=process.argv[1];const v=f==="host"?j.Self.DNSName.replace(/\.$/,""):(j.User[j.Self.UserID]||{}).LoginName;process.stdout.write(v||"")}catch{}})' "$1"; }

write_env() {
  [ -f "$ENV" ] && { echo "deploy/.env exists — kept unchanged"; return; }
  local host login; host=$(command -v tailscale >/dev/null && ts_field host || true); login=$(command -v tailscale >/dev/null && ts_field login || true)
  [ -n "$host" ] || echo "note: Tailscale hostname not found; edit DLX_ALLOWED_HOSTS/ORIGINS in deploy/.env later"
  sed -e "s|^DLX_DATA_DIR=.*|DLX_DATA_DIR=${DLX_DATA_DIR:-/srv/dialectic/data}|" \
      -e "s|^DLX_ALLOWED_HOSTS=.*|DLX_ALLOWED_HOSTS=${host:+$host,}127.0.0.1:8787|" \
      -e "s|^DLX_ALLOWED_ORIGINS=.*|DLX_ALLOWED_ORIGINS=${host:+https://$host}|" \
      -e "s|^DLX_TAILSCALE_LOGIN=.*|DLX_TAILSCALE_LOGIN=${login}|" \
      -e "s|^DOCKER_GID=.*|DOCKER_GID=$(getent group docker | cut -d: -f3)|" \
      -e "s|^APP_UID=.*|APP_UID=$(id -u)|" -e "s|^APP_GID=.*|APP_GID=$(id -g)|" deploy/.env.example > "$ENV"
  chmod 600 "$ENV"; echo "wrote deploy/.env (no secrets in it)"
}

install() {
  preflight
  say "Configuration"; write_env
  local data image codex claude; data=$(envval DLX_DATA_DIR); image=$(envval DIALECTIC_RUNNER_IMAGE); codex=$(envval DIALECTIC_CODEX_AUTH_VOLUME); claude=$(envval DIALECTIC_CLAUDE_AUTH_VOLUME)
  mkdir -p "$data" && chmod 700 "$data"
  say "Runner AppArmor profile"; apparmor; loadenv
  say "PoC harness dependencies"; npm ci --no-audit --no-fund >/dev/null
  say "Runner image $image ($(uname -m)) with the pinned official CLIs"; docker build -q -t "$image" -f poc/docker/Dockerfile.runner poc/docker >/dev/null
  say "Auth volumes (credentials never leave them)"
  for vol in "$codex" "$claude"; do
    docker volume inspect "$vol" >/dev/null 2>&1 || docker volume create --label dialectic.infra=auth "$vol" >/dev/null
    docker run --rm --user 0 --network none -v "$vol:/auth" "$image" sh -c 'mkdir -p /auth/codex /auth/claude && chown -R 10001:10001 /auth && chmod 700 /auth'
  done
  docker run --rm --user 0 --network none -v "$codex:/auth" -v "$PWD/poc/config/codex.dialectic.config.toml:/policy.toml:ro" "$image" \
    sh -c 'cp /policy.toml /auth/codex/config.toml && chown 10001:10001 /auth/codex/config.toml && chmod 600 /auth/codex/config.toml'
  say "Runner network + egress proxy (compose project 'dialectic')"; npm run -s poc -- net-up
  say "Application image"; compose build -q app
  echo; echo "install complete. Next: scripts/dialectic.sh login"
}

login() {
  preflight
  local image codex claude; image=$(envval DIALECTIC_RUNNER_IMAGE); codex=$(envval DIALECTIC_CODEX_AUTH_VOLUME); claude=$(envval DIALECTIC_CLAUDE_AUTH_VOLUME)
  if docker run --rm --network none -v "$codex:/auth" -e CODEX_HOME=/auth/codex "$image" codex login status 2>&1 | grep -qi chatgpt; then echo "Codex: already signed in with ChatGPT"
  else say "OpenAI Codex — official ChatGPT sign-in (device code)"; docker run --rm -it -v "$codex:/auth" -e CODEX_HOME=/auth/codex "$image" codex login --device-auth; fi
  if docker run --rm --network none -v "$claude:/auth" "$image" test -s /auth/claude/.credentials.json; then echo "Claude Code: already signed in (credentials file present; contents not read)"
  else say "Anthropic Claude Code — official claude.ai sign-in"; docker run --rm -it -v "$claude:/auth" -e CLAUDE_CONFIG_DIR=/auth/claude "$image" claude auth login; fi
  npm run -s poc -- doctor || echo "note: doctor reported problems (see above)"
  # Billing guard: only a ChatGPT sign-in counts; an API-key login is a failure, not a success.
  docker run --rm --network none -v "$codex:/auth" -e CODEX_HOME=/auth/codex "$image" codex login status 2>&1 | grep -qi chatgpt || die "Codex is not signed in with ChatGPT"
  docker run --rm --network none -v "$claude:/auth" "$image" test -s /auth/claude/.credentials.json || die "Claude Code sign-in not completed"
  echo "login complete. Next: scripts/dialectic.sh poc"
}

poc() {
  preflight
  say "Offline sandbox checks (no provider call)"; npm run -s poc -- sandbox-test || die "sandbox checks failed — live gates not started"
  say "Phase 0 live gates"
  echo "This runs ~26 small turns on YOUR ChatGPT and Claude subscriptions (no API billing)."
  if [ "${1:-}" != "--yes" ]; then
    read -r -p "Start the live gates now? [y/N] " a || a=
    [ "$a" = y ] || [ "$a" = Y ] || { echo "live gates SKIPPED — nothing was verified (exit 3)"; exit 3; }
  fi
  local rc=0
  DIALECTIC_LIVE=1 npm run -s poc -- live-test --all --i-authorize-live-calls || rc=$?
  npm run -s poc -- report || rc=1
  bash scripts/p13-deploy-check.sh || rc=1
  [ "$rc" = 0 ] || die "some live gates or checks did NOT pass — see the evidence directory; the release stays blocked"
  echo "all live gates passed. Next: scripts/dialectic.sh up"
}

latest_p09() { ls -1t evidence/poc/live-*/P09.live.json 2>/dev/null | head -1; }

up() {
  preflight
  [ -f "$ENV" ] || die "run scripts/dialectic.sh install first"
  local data port; data=$(envval DLX_DATA_DIR); port=$(envval DLX_PORT); port=${port:-8787}
  say "Starting the app (127.0.0.1:$port only)"; compose up -d --wait app
  local sess; sess=$(curl -fsS -H "host: 127.0.0.1:$port" "http://127.0.0.1:$port/api/session") || die "the app does not answer on 127.0.0.1:$port"
  if printf '%s' "$sess" | grep -q '"setup_required":true'; then
    say "Owner passphrase (at least 12 characters; typed, not shown)"
    read -rs -p "Passphrase: " pw; echo; [ ${#pw} -ge 12 ] || die "passphrase too short"
    printf '%s' "$pw" | compose exec -T app node --disable-warning=ExperimentalWarning server/src/main.ts set-password >/dev/null; unset pw
  fi
  local ev ready=0; ev=$(latest_p09)
  if [ -n "$ev" ]; then
    say "Security clearance from $ev"
    mkdir -p "$data/evidence"; cp "$ev" "$data/evidence/P09.live.json"
    if compose exec -T app node --disable-warning=ExperimentalWarning server/src/main.ts clearance import "$data/evidence/P09.live.json"; then ready=1
    else echo "clearance NOT granted — agent turns stay blocked (see the message above)"; fi
  else echo "No live P09 evidence yet: agent turns stay blocked until 'scripts/dialectic.sh poc' passes P09."; fi
  if command -v tailscale >/dev/null; then
    if tailscale funnel status 2>/dev/null | grep -qi 'funnel on'; then die "Tailscale Funnel is ON — turn it off (tailscale funnel reset); Dialectic must stay private"; fi
    say "Tailscale Serve (tailnet only, HTTPS)"
    sudo tailscale serve --bg --https=443 "http://127.0.0.1:$port" >/dev/null || die "tailscale serve failed"
    echo "open https://$(ts_field host)"
  else echo "Tailscale not found: the app is reachable only on this host (127.0.0.1:$port)."; fi
  [ "$ready" = 1 ] || { echo "app is running but NOT ready for agent turns (no valid security clearance) — exit 4"; exit 4; }
  echo "app running and ready."
}

status() {
  compose ps
  local port rc=0; port=$(envval DLX_PORT); port=${port:-8787}
  if curl -fsS -H "host: 127.0.0.1:$port" "http://127.0.0.1:$port/api/health"; then echo; else echo "health: not reachable"; rc=1; fi
  compose exec -T app node --disable-warning=ExperimentalWarning server/src/main.ts clearance status || { [ "$rc" = 1 ] || rc=4; }
  bash scripts/p13-deploy-check.sh || rc=1
  return "$rc"
}

loadenv
case "${1:-}" in
  install) install ;;
  login) login ;;
  poc) shift; poc "$@" ;;
  up) up ;;
  status) status ;;
  usage-check) shift; compose exec -T app node --disable-warning=ExperimentalWarning server/src/main.ts usage-check "$@" ;;
  all) install; login; poc; up ;;
  *) sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//'; exit 2 ;;
esac
