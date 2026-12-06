#!/usr/bin/env bash
# Levuvo Dialectic — owner command for the private target server. Run it from the source checkout (~/src/dialectic).
#
#   scripts/dialectic.sh install [--with-apparmor]   operation dir ~/docker/dialectic (docker-compose.yml, update.sh, .env, data/),
#                                     auth volumes, harness dependencies, runner network + egress proxy (idempotent)
#   scripts/dialectic.sh login        official ChatGPT (Codex) and Claude sign-ins — tokens stay in the auth volumes
#   scripts/dialectic.sh poc          Phase 0 live gates; uses subscription quota, asks before it starts
#   scripts/dialectic.sh up           start the app on 127.0.0.1, import the P09 clearance, print the tailscale serve command
#   scripts/dialectic.sh status       containers, health, security clearance, P13 deployment check
#   scripts/dialectic.sh usage-check [since]  CLI-reported usage totals vs. stored records (read-only, acceptance)
#   scripts/dialectic.sh harness <poc args>   one PoC harness command (e.g. doctor), in the harness container
#   scripts/dialectic.sh all          install → login → poc → up (stops at the first step that does not succeed)
#
# Build the images first (DEPLOYMENT_GUIDE.md, update.sh). The host needs only Docker with Compose (and Git): no Node.js,
# no npm, no apt. Every harness step runs in a node:22 container (poc/docker/Dockerfile.harness) that mounts the source
# checkout, the operation dir and the host Docker socket at the same paths as outside.
# Operation dir: $DIALECTIC_DEPLOY_DIR, default ~/docker/dialectic.
#
# Exit codes: 0 = step fully succeeded; 1 = error / a check failed; 2 = usage; 3 = live gates skipped (not a success);
# 4 = app running but NOT ready for agent turns (no valid security clearance). Every step can be run again safely:
# existing .env, data, auth volumes and the database are kept.
#
# Never opens a public port, never enables Tailscale Funnel, never uses sudo or writes outside the source checkout and
# the operation dir (except, only with --with-apparmor, the runner AppArmor profile), never reads, prints or copies a
# provider token, and never touches Docker resources it did not create (dialectic labels / compose project).
set -euo pipefail
cd "$(dirname "$0")/.."
DEPLOY=${DIALECTIC_DEPLOY_DIR:-$HOME/docker/dialectic}
ENV=$DEPLOY/.env
HARNESS_IMAGE=dialectic-harness:local
say() { printf '\n==> %s\n' "$*"; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }
compose() { docker compose -f "$DEPLOY/docker-compose.yml" "$@"; }
envval() { grep -E "^$1=" "$ENV" 2>/dev/null | tail -1 | cut -d= -f2-; }
# The PoC harness must see the same runner settings as the app (they are part of the clearance fingerprint).
loadenv() { if [ -f "$ENV" ]; then set -a; . "$ENV"; set +a; fi; }
setenvval() { if grep -qE "^$1=" "$ENV"; then sed -i "s|^$1=.*|$1=$2|" "$ENV"; else echo "$1=$2" >> "$ENV"; fi; }

preflight() {
  command -v docker >/dev/null || die "Docker is not installed (https://docs.docker.com/engine/install/)"
  docker info >/dev/null 2>&1 || die "cannot reach the Docker engine (is your user in the docker group?)"
  [ -S /var/run/docker.sock ] || die "Docker socket /var/run/docker.sock not found (harness and app reach the host engine through it)"
  docker compose version --short 2>/dev/null | awk -F. '{exit !($1>2 || ($1==2 && $2>=20))}' || die "Docker Compose >= 2.20 required"
}

need_image() { docker image inspect "$1" >/dev/null 2>&1 || die "image $1 not found — build the images first (INSTALLATION_GUIDE.md step 1)"; }

# PoC harness in a container. Paths the HOST engine resolves for bind mounts (source checkout incl. tmp/ and poc/.work/,
# operation dir, DLX_DATA_DIR) are mounted at the same path inside and outside. Runs as the calling user with the
# Docker socket's group; only DIALECTIC_*/DLX_*/EGRESS_* settings are passed in (never provider tokens or API keys).
in_harness() {
  need_image "$HARNESS_IMAGE"
  local data v; local -a opt=(--rm -i --init); data=$(envval DLX_DATA_DIR)
  [ -t 0 ] && [ -t 1 ] && opt+=(-t)
  [ -d "$DEPLOY" ] && opt+=(-v "$DEPLOY:$DEPLOY")
  case "$data" in ''|"$DEPLOY"/*) ;; *) [ -d "$data" ] && opt+=(-v "$data:$data") ;; esac
  for v in $(compgen -e | grep -E '^(DIALECTIC_|DLX_|EGRESS_)' || true); do opt+=(-e "$v"); done
  [ -f "$DEPLOY/docker-compose.yml" ] && opt+=(-e "DIALECTIC_COMPOSE_FILE=$DEPLOY/docker-compose.yml")
  mkdir -p tmp/harness
  docker run "${opt[@]}" --user "$(id -u):$(id -g)" --group-add "$(stat -c %g /var/run/docker.sock)" \
    -v /var/run/docker.sock:/var/run/docker.sock -v "$PWD:$PWD" -w "$PWD" \
    -e HOME="$PWD/tmp/harness" -e TMPDIR="$PWD/tmp/harness" -e npm_config_cache="$PWD/tmp/harness/npm-cache" \
    "$HARNESS_IMAGE" "$@"
}
harness_deps() { [ node_modules/.package-lock.json -nt package-lock.json ] || in_harness npm ci --no-audit --no-fund >/dev/null; }
pocx() { harness_deps; in_harness npm run -s poc -- "$@"; }

ts_json() { tailscale status --json 2>/dev/null || true; }
ts_field() { command -v tailscale >/dev/null || return 0; need_image "$HARNESS_IMAGE"
  ts_json | docker run --rm -i --network none --user 65534:65534 "$HARNESS_IMAGE" node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const j=JSON.parse(s);const f=process.argv[1];const v=f==="host"?j.Self.DNSName.replace(/\.$/,""):(j.User[j.Self.UserID]||{}).LoginName;process.stdout.write(v||"")}catch{}})' "$1"; }

apparmor() {
  local active=0; [ "$(cat /sys/module/apparmor/parameters/enabled 2>/dev/null)" = Y ] && active=1
  if [ "${1:-}" != --with-apparmor ]; then
    if [ "$active" = 1 ] && [ -z "$(envval DIALECTIC_RUNNER_APPARMOR)" ]; then
      echo "AppArmor is active, but no runner profile is configured (default; nothing was written to the host)."
      echo "On Ubuntu/Debian the Docker default profile blocks the CLIs' bubblewrap sandbox: sandbox-test and P09 then FAIL"
      echo "and agent turns stay blocked (fail closed). Load the profile yourself or re-run: scripts/dialectic.sh install --with-apparmor"
      echo "(DEPLOYMENT_GUIDE.md, 'AppArmor')."
    else echo "runner AppArmor profile: ${DIALECTIC_RUNNER_APPARMOR:-none} (unchanged)"; fi
    return
  fi
  [ "$active" = 1 ] || { setenvval DIALECTIC_RUNNER_APPARMOR ''; echo "AppArmor not active — no runner profile needed"; return; }
  command -v apparmor_parser >/dev/null || die "AppArmor is active but apparmor_parser is missing"
  # Older parsers (AppArmor < 4) do not know the `userns` rule; their kernels do not restrict user namespaces either.
  # Installed as its own file under /etc/apparmor.d so it is loaded again after a reboot; nothing else is changed.
  local src=poc/docker/apparmor-dialectic-runner
  apparmor_parser -QK "$src" >/dev/null 2>&1 || { sed '/^ *userns,/d' "$src" > /tmp/dlx-apparmor.$$; src=/tmp/dlx-apparmor.$$; }
  sudo install -m 0644 "$src" /etc/apparmor.d/dialectic-runner && sudo apparmor_parser -r /etc/apparmor.d/dialectic-runner
  rm -f /tmp/dlx-apparmor.$$
  setenvval DIALECTIC_RUNNER_APPARMOR dialectic-runner; echo "AppArmor profile dialectic-runner loaded (/etc/apparmor.d/dialectic-runner)"
}

write_env() {
  [ -f "$ENV" ] && { echo "$ENV exists — kept unchanged"; return; }
  if [ -f deploy/.env ]; then cp deploy/.env "$ENV"; chmod 600 "$ENV"; echo "copied the existing deploy/.env to $ENV (review DLX_DATA_DIR)"; return; fi
  local host login sp hp; host=$(ts_field host); login=$(ts_field login); sp=${DLX_SERVE_PORT:-443}
  hp=$host; [ "$sp" = 443 ] || hp=$host:$sp
  [ -n "$host" ] || echo "note: Tailscale hostname not found; edit DLX_ALLOWED_HOSTS/ORIGINS in $ENV later"
  sed -e "s|^DLX_DATA_DIR=.*|DLX_DATA_DIR=${DLX_DATA_DIR:-$DEPLOY/data}|" \
      -e "s|^DLX_ALLOWED_HOSTS=.*|DLX_ALLOWED_HOSTS=${host:+$hp,}127.0.0.1:8787|" \
      -e "s|^DLX_ALLOWED_ORIGINS=.*|DLX_ALLOWED_ORIGINS=${host:+https://$hp}|" \
      -e "s|^DLX_SERVE_PORT=.*|DLX_SERVE_PORT=$sp|" \
      -e "s|^DLX_TAILSCALE_LOGIN=.*|DLX_TAILSCALE_LOGIN=${login}|" \
      -e "s|^DOCKER_GID=.*|DOCKER_GID=$(stat -c %g /var/run/docker.sock)|" \
      -e "s|^APP_UID=.*|APP_UID=$(id -u)|" -e "s|^APP_GID=.*|APP_GID=$(id -g)|" deploy/.env.example > "$ENV"
  chmod 600 "$ENV"; echo "wrote $ENV (no secrets in it)"
}

install() {
  preflight
  need_image "$HARNESS_IMAGE"; need_image "${DIALECTIC_APP_IMAGE:-dialectic-app:local}"; need_image "${DIALECTIC_RUNNER_IMAGE:-dialectic-runner:poc}"; need_image dialectic-runner:srt-test
  say "Operation dir $DEPLOY"
  mkdir -p "$DEPLOY"
  if [ ! -f "$DEPLOY/docker-compose.yml" ]; then cp deploy/docker-compose.yml "$DEPLOY/docker-compose.yml"; echo "copied docker-compose.yml"
  elif ! cmp -s deploy/docker-compose.yml "$DEPLOY/docker-compose.yml"; then echo "note: $DEPLOY/docker-compose.yml differs from deploy/docker-compose.yml (kept; compare with: diff deploy/docker-compose.yml $DEPLOY/docker-compose.yml)"
  else echo "docker-compose.yml up to date"; fi
  if [ ! -f "$DEPLOY/update.sh" ]; then cp deploy/update.sh "$DEPLOY/update.sh"; chmod +x "$DEPLOY/update.sh"; echo "copied update.sh"
  elif ! cmp -s deploy/update.sh "$DEPLOY/update.sh"; then echo "note: $DEPLOY/update.sh differs from deploy/update.sh (kept; compare with: diff deploy/update.sh $DEPLOY/update.sh)"
  else echo "update.sh up to date"; fi
  write_env
  local data image codex claude; data=$(envval DLX_DATA_DIR); image=$(envval DIALECTIC_RUNNER_IMAGE); codex=$(envval DIALECTIC_CODEX_AUTH_VOLUME); claude=$(envval DIALECTIC_CLAUDE_AUTH_VOLUME)
  mkdir -p "$data" && chmod 700 "$data"
  say "Runner AppArmor profile"; apparmor "${1:-}"; loadenv
  need_image "$image"
  say "PoC harness dependencies (npm ci in the harness container when package-lock.json changed)"; harness_deps
  say "Auth volumes (credentials never leave them)"
  for vol in "$codex" "$claude"; do
    docker volume inspect "$vol" >/dev/null 2>&1 || docker volume create --label dialectic.infra=auth "$vol" >/dev/null
    docker run --rm --user 0 --network none -v "$vol:/auth" "$image" sh -c 'mkdir -p /auth/codex /auth/claude && chown -R 10001:10001 /auth && chmod 700 /auth'
  done
  docker run --rm --user 0 --network none -v "$codex:/auth" -v "$PWD/poc/config/codex.dialectic.config.toml:/policy.toml:ro" "$image" \
    sh -c 'cp /policy.toml /auth/codex/config.toml && chown 10001:10001 /auth/codex/config.toml && chmod 600 /auth/codex/config.toml'
  say "Runner network + egress proxy (compose project 'dialectic')"; pocx net-up
  echo; echo "install complete. Next: scripts/dialectic.sh login"
}

login() {
  preflight
  [ -f "$ENV" ] || die "run scripts/dialectic.sh install first"
  local image codex claude; image=$(envval DIALECTIC_RUNNER_IMAGE); codex=$(envval DIALECTIC_CODEX_AUTH_VOLUME); claude=$(envval DIALECTIC_CLAUDE_AUTH_VOLUME)
  if docker run --rm --network none -v "$codex:/auth" -e CODEX_HOME=/auth/codex "$image" codex login status 2>&1 | grep -qi chatgpt; then echo "Codex: already signed in with ChatGPT"
  else say "OpenAI Codex — official ChatGPT sign-in (device code)"; docker run --rm -it -v "$codex:/auth" -e CODEX_HOME=/auth/codex "$image" codex login --device-auth; fi
  if docker run --rm --network none -v "$claude:/auth" "$image" test -s /auth/claude/.credentials.json; then echo "Claude Code: already signed in (credentials file present; contents not read)"
  else say "Anthropic Claude Code — official claude.ai sign-in"; docker run --rm -it -v "$claude:/auth" -e CLAUDE_CONFIG_DIR=/auth/claude "$image" claude auth login; fi
  pocx doctor || echo "note: doctor reported problems (see above)"
  # Billing guard: only a ChatGPT sign-in counts; an API-key login is a failure, not a success.
  docker run --rm --network none -v "$codex:/auth" -e CODEX_HOME=/auth/codex "$image" codex login status 2>&1 | grep -qi chatgpt || die "Codex is not signed in with ChatGPT"
  docker run --rm --network none -v "$claude:/auth" "$image" test -s /auth/claude/.credentials.json || die "Claude Code sign-in not completed"
  echo "login complete. Next: scripts/dialectic.sh poc"
}

poc() {
  preflight
  [ -f "$ENV" ] || die "run scripts/dialectic.sh install first"
  need_image dialectic-runner:srt-test   # test-only image for the offline Claude sandbox check
  say "Offline sandbox checks (no provider call)"; pocx sandbox-test || die "sandbox checks failed — live gates not started"
  say "Phase 0 live gates"
  echo "This runs ~26 small turns on YOUR ChatGPT and Claude subscriptions (no API billing)."
  if [ "${1:-}" != "--yes" ]; then
    read -r -p "Start the live gates now? [y/N] " a || a=
    [ "$a" = y ] || [ "$a" = Y ] || { echo "live gates SKIPPED — nothing was verified (exit 3)"; exit 3; }
  fi
  local rc=0
  DIALECTIC_LIVE=1 pocx live-test --all --i-authorize-live-calls || rc=$?
  pocx report || rc=1
  bash scripts/p13-deploy-check.sh || rc=1
  [ "$rc" = 0 ] || die "some live gates or checks did NOT pass — see the evidence directory; the release stays blocked"
  echo "all live gates passed. Next: scripts/dialectic.sh up"
}

latest_p09() { ls -1t evidence/poc/live-*/P09.live.json 2>/dev/null | head -1 || true; }  # no evidence yet is not an error

up() {
  preflight
  [ -f "$ENV" ] || die "run scripts/dialectic.sh install first"
  local data port sp; data=$(envval DLX_DATA_DIR); port=$(envval DLX_PORT); port=${port:-8787}; sp=$(envval DLX_SERVE_PORT); sp=${sp:-443}
  say "Starting the app (127.0.0.1:$port only) and the egress proxy"; compose up -d --wait
  # With DLX_TAILSCALE_LOGIN set, the app accepts only requests carrying that identity (on loopback, as Tailscale Serve
  # adds it); this local status request carries the owner's own login from .env (owner live run 2026-12-06: 403).
  local who sess; who=$(envval DLX_TAILSCALE_LOGIN)
  sess=$(curl -fsS -H "host: 127.0.0.1:$port" ${who:+-H "tailscale-user-login: $who"} "http://127.0.0.1:$port/api/session") || die "the app does not answer on 127.0.0.1:$port"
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
    local host; host=$(ts_field host)
    say "Tailnet access (by hand, tailnet only — never Funnel)"
    echo "  sudo tailscale serve --bg --https=$sp http://127.0.0.1:$port"
    [ -n "$host" ] && { [ "$sp" = 443 ] && echo "  then open https://$host" || echo "  then open https://$host:$sp"; }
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
  install) shift; install "$@" ;;
  login) login ;;
  poc) shift; poc "$@" ;;
  up) up ;;
  status) status ;;
  harness) shift; preflight; pocx "$@" ;;
  usage-check) shift; compose exec -T app node --disable-warning=ExperimentalWarning server/src/main.ts usage-check "$@" ;;
  all) install; login; poc; up ;;
  *) sed -n '2,22p' "$0" | sed 's/^# \{0,1\}//'; exit 2 ;;
esac
