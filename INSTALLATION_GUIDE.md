# Installation guide

Target: one private Linux server (AMD64 or ARM64) with Docker Engine ≥ 24, Docker Compose ≥ 2.20, Node.js 22, Git
and Tailscale. Nothing is exposed publicly. Provider access uses **your own ChatGPT and Claude subscriptions through
the official, unmodified CLIs** — no API keys, no API billing.

> Status: **1.0.0-rc.1**, real-provider behaviour not yet verified. Agent turns stay blocked until the live PoC gate
> P09 has passed on this server (security clearance). The full owner sequence is `OWNER_ACCEPTANCE_GUIDE.md`.

## One command, four steps
```sh
sudo mkdir -p /srv/dialectic && sudo chown "$USER" /srv/dialectic
git clone https://github.com/peterkarlhuber/dialectic /srv/dialectic/app && cd /srv/dialectic/app
scripts/dialectic.sh install   # images, runner AppArmor profile (if AppArmor is active), auth volumes, network, deploy/.env
scripts/dialectic.sh login     # official ChatGPT (Codex) and claude.ai (Claude Code) sign-ins
scripts/dialectic.sh poc       # sandbox checks, then — after asking — the live gates on your subscriptions
scripts/dialectic.sh up        # passphrase, app on 127.0.0.1, security clearance import, Tailscale Serve (tailnet only)
```
Every step can be repeated safely. `scripts/dialectic.sh status` shows containers, health, clearance and the P13
deployment checks. `scripts/dialectic.sh all` runs the four steps in order.

What the script does **not** do: open a public port, enable Tailscale Funnel, read or copy a provider token, or touch
Docker resources it did not create. It refuses to run when an API-key variable (`OPENAI_API_KEY`,
`ANTHROPIC_API_KEY`, …) is set. It asks for `sudo` only to install the runner AppArmor profile as
`/etc/apparmor.d/dialectic-runner` and to configure Tailscale Serve.

## Configuration
`deploy/.env` is generated from `deploy/.env.example` with your Tailscale name and login, the docker group id and
your user id; it holds no secrets. Edit it to change the data directory (`DLX_DATA_DIR`, default
`/srv/dialectic/data`), runner limits or the port; then `scripts/dialectic.sh up`.

After the first sign-in open `https://<host>.<tailnet>.ts.net`, go to **Setup**, run the checks and save your
default agents (provider, sign-in, model and effort per role; passed unchanged to the CLIs).

**API keys (optional).** Subscriptions are enough. If a role should use an API key, store it under
Settings → Provider connections; it is written into its own volume (`DIALECTIC_CODEX_API_AUTH_VOLUME`,
`DIALECTIC_CLAUDE_API_AUTH_VOLUME`, created on demand) and never shown again. Then run P09 again so the clearance
covers that sign-in path. `DIALECTIC_SERIAL_CREDENTIALS` (comma-separated, e.g. `openai:subscription`) queues turns
of a path that P05/P12 showed cannot run two sessions at once.

## Upgrade
```sh
cd /srv/dialectic/app && git pull && scripts/dialectic.sh install && scripts/dialectic.sh up
```
If the runner image or a policy file changed, the security clearance becomes stale: run `scripts/dialectic.sh poc`
again (P09 is enough: `npm run poc -- live-test --gate P09 --i-authorize-live-calls` with `DIALECTIC_LIVE=1`), then `up`.
The database is copied to `$DLX_DATA_DIR/backups/pre-migrate-v<N>-<time>.sqlite` before any schema migration.
