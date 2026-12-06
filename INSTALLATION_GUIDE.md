# Installation guide

Target: one private Linux server (AMD64 or ARM64) with **Docker Engine ≥ 24 and Docker Compose ≥ 2.20 — nothing
else is installed on the host** (no Node.js, no npm, nothing via apt). Git clones the source, Tailscale publishes the
app inside your tailnet. Nothing is exposed publicly. Provider access uses **your own ChatGPT and Claude
subscriptions through the official, unmodified CLIs** — no API keys, no API billing.

> Agent turns stay blocked until the live PoC gate P09 has passed on this server (security clearance). The full owner
> sequence with acceptance criteria is `OWNER_ACCEPTANCE_GUIDE.md`.

Layout (same as your other services):

| Path | Content |
|---|---|
| `~/src/dialectic` | source checkout (git clone with a deploy key); images are built from here |
| `~/docker/dialectic/docker-compose.yml` | operation file: `image:` only, no `build:`, no path into the source |
| `~/docker/dialectic/.env` | settings, no secrets (`chmod 600`) |
| `~/docker/dialectic/data/` | `DLX_DATA_DIR` — database, files, backups; same path inside and outside the container |
| `~/docker/dialectic/update.sh` | pull, build, restart, show |
| Docker volumes `dialectic-auth-codex`, `dialectic-auth-claude` | provider sign-ins (never in the data dir, never in Git) |

Every `scripts/dialectic.sh` step runs from `~/src/dialectic`. Steps that need Node.js (the PoC harness, reading
the Tailscale name) run in the `dialectic-harness:local` container (Node 22 + Docker CLI), which mounts the source
checkout, `~/docker/dialectic` and the Docker socket at the same paths as on the host. Each step can be repeated;
exit codes: 0 ok, 1 failed, 3 live gates skipped, 4 app up but no security clearance.

## 0. Source
```sh
mkdir -p ~/src && git clone git@github.com:peterkarlhuber/dialectic.git ~/src/dialectic
```

## 1. Build the images
```sh
cd ~/src/dialectic
docker build -t dialectic-app:local -f deploy/Dockerfile.app .
scripts/build-runner.sh   # = docker build -t dialectic-runner:poc …, skipped when Dockerfile.runner is unchanged
docker build -t dialectic-runner:srt-test -f poc/docker/Dockerfile.srt-test poc/docker   # test-only, after the runner image
docker build -t dialectic-harness:local -f poc/docker/Dockerfile.harness poc/docker
```
App (also runs the egress proxy), runner (pinned official CLIs, one container per agent turn), the test-only
`srt-test` image (Claude sandbox-runtime for the offline sandbox check in `poc`; never used for real turns) and harness.
Check: `docker images 'dialectic-*'` lists all four.

## 2. Create the operation dir and `.env`
```sh
cd ~/src/dialectic
scripts/dialectic.sh install
```
Creates `~/docker/dialectic/` with `docker-compose.yml` (copied from `deploy/docker-compose.yml`), `.env` (from
`deploy/.env.example` with your Tailscale name and login, the Docker socket group, your user id,
`DLX_DATA_DIR=~/docker/dialectic/data` as an absolute path) and `data/`. It also installs the harness dependencies
inside the harness container (into `~/src/dialectic/node_modules`), creates the two auth volumes with the Codex policy,
and starts the private runner network and the egress proxy. An existing `.env` or `docker-compose.yml` is never
overwritten (a changed template is reported). Check: ends with `install complete`.

If you publish the app on another HTTPS port than 443, run `DLX_SERVE_PORT=8443 scripts/dialectic.sh install` the
first time (or edit `DLX_SERVE_PORT`, `DLX_ALLOWED_HOSTS` and `DLX_ALLOWED_ORIGINS` in `.env` to `host:8443`).

**AppArmor (Ubuntu/Debian):** by default nothing is written to the host, and then the runner sandbox cannot start
(see `DEPLOYMENT_GUIDE.md` → *AppArmor*). Either load the profile yourself (two commands there) or run
`scripts/dialectic.sh install --with-apparmor` (asks for sudo once).

## 3. Sign in to both providers
```sh
scripts/dialectic.sh login
```
Official device/browser sign-ins (ChatGPT for Codex, claude.ai for Claude Code); the tokens stay in the auth volumes.
Check: running it again says "already signed in" twice.

## 4. Proof of concept (live gates)
```sh
scripts/dialectic.sh poc
```
Offline sandbox checks first (must all PASS), then — after asking — ~26 small turns on your subscriptions.
Check: exit 0; the evidence is in `~/src/dialectic/evidence/poc/`.

## 5. Start the app
```sh
scripts/dialectic.sh up
```
Runs `docker compose up -d` in `~/docker/dialectic` (app on 127.0.0.1:8787 only, egress proxy), asks once for the
owner passphrase, imports the security clearance from the P09 evidence and prints the Tailscale command for step 6.
Check: exit 0 and `app running and ready.` (exit 4 = running, but agent turns stay blocked: no valid clearance).

## 6. Publish in your tailnet (by hand)
```sh
sudo tailscale serve --bg --https=443 http://127.0.0.1:8787
```
Tailnet only — never `tailscale funnel`. Then open `https://<host>.<tailnet>.ts.net`, go to **Setup**, run the
checks and save your default agents (provider, sign-in, model and effort per role; passed unchanged to the CLIs).

## 7. Update
`scripts/dialectic.sh install` has copied `update.sh` into `~/docker/dialectic/`. Every update:
```sh
~/docker/dialectic/update.sh
```
It runs `cd ~/src/dialectic`, `git pull`, the four `docker build` commands of step 1, `cd ~/docker/dialectic`,
`docker compose up -d`, `docker compose ps`, and shows the clearance status. If the runner image or a policy file
changed, the clearance becomes stale; then: `cd ~/src/dialectic && scripts/dialectic.sh poc && scripts/dialectic.sh up`.
If `deploy/docker-compose.yml` or `deploy/update.sh` changed upstream, update.sh says so; compare and copy by hand.
The database is copied to `$DLX_DATA_DIR/backups/pre-migrate-v<N>-<time>.sqlite` before any schema migration.

## Configuration notes
`.env` holds no secrets. Change the data directory, runner limits or the port there, then `scripts/dialectic.sh up`.
`DLX_DATA_DIR` must stay an absolute path that is identical inside and outside the container.

**API keys (optional).** Subscriptions are enough. If a role should use an API key, store it under
Settings → Provider connections; it is written into its own volume (`DIALECTIC_CODEX_API_AUTH_VOLUME`,
`DIALECTIC_CLAUDE_API_AUTH_VOLUME`, created on demand) and never shown again. Then run P09 again
(`DIALECTIC_LIVE=1 scripts/dialectic.sh harness live-test --gate P09 --i-authorize-live-calls`) and `up`, so the
clearance covers that sign-in path. `DIALECTIC_SERIAL_CREDENTIALS` (comma-separated, e.g. `openai:subscription`)
queues turns of a path that P05/P12 showed cannot run two sessions at once.

**Moving from the old layout** (`deploy/.env` inside the checkout, app built by `deploy/compose.yaml`): stop the old
stack first (`docker compose -p dialectic down` keeps data and volumes). `install` copies an existing `deploy/.env` to
`~/docker/dialectic/.env`; its `DLX_DATA_DIR` keeps pointing at your old data directory until you move it.
