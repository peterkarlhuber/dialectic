# Installation guide

Target: one private Linux server (AMD64 or ARM64) with Docker Engine ≥ 24, Docker Compose v2, Tailscale, Git.
Nothing is exposed publicly. Provider access uses **your own ChatGPT and Claude subscriptions through the
official, unmodified CLIs** — no API keys, no API billing.

> Status: the application code exists but real-provider behaviour is **not yet verified**. Run the Phase 0
> live gates first (step 4); V0.1 is only released after they pass (DEVELOPMENT_STATUS.md).

## 1. Get the code
```sh
sudo mkdir -p /srv/dialectic && sudo chown "$USER" /srv/dialectic
git clone https://github.com/peterkarlhuber/dialectic /srv/dialectic/app && cd /srv/dialectic/app
```

## 2. Build images, auth volumes, egress network
```sh
scripts/poc-owner-setup.sh       # builds dialectic-runner:poc, creates the two auth volumes, egress proxy, official logins
```
The script runs the **official login flows** (`codex login` with ChatGPT, `claude` login with your subscription)
inside the runner image and stores the credentials only in the named volumes `dialectic-auth-codex` and
`dialectic-auth-claude`. Dialectic never reads, copies or displays them.

## 3. Configure
```sh
cp deploy/.env.example deploy/.env
$EDITOR deploy/.env               # DLX_DATA_DIR, Tailscale hostname, your Tailscale login, DOCKER_GID, APP_UID/GID
mkdir -p /srv/dialectic/data && chmod 700 /srv/dialectic/data
getent group docker | cut -d: -f3 # → DOCKER_GID
```

## 4. Verify the platform (Phase 0 live gates — owner run)
See `poc/README.md`. In short:
```sh
npm ci && npm run poc -- doctor && npm run poc -- sandbox-test
DIALECTIC_LIVE=1 npm run poc -- live-test --all --i-authorize-live-calls   # ~26 small subscription turns
npm run poc -- report && scripts/p13-deploy-check.sh
```

## 5. Start
```sh
cd deploy
docker compose --profile build build runner-image   # if not built in step 2
docker compose build app
read -rs PW && printf '%s' "$PW" | docker compose run --rm -T app set-password; unset PW
docker compose up -d
sudo tailscale serve --bg --https=443 http://127.0.0.1:8787   # tailnet only — never use Funnel
```
Open `https://<your-host>.<tailnet>.ts.net`, sign in, then follow **Setup**: run checks, add and verify your
model IDs (one tiny real call each), save defaults.

## Upgrade
```sh
cd /srv/dialectic/app && git pull && cd deploy && docker compose build app && docker compose up -d
```
The database is copied to `$DLX_DATA_DIR/backups/pre-migrate-v<N>-<time>.sqlite` before any schema migration.
