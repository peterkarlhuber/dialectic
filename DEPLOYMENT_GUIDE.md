# Deployment guide

Installation and update steps: `INSTALLATION_GUIDE.md`. Source in `~/src/dialectic`, operation in
`~/docker/dialectic/` (`docker-compose.yml` with `image:` only, `.env`, `data/`, `update.sh`). The host needs only
Docker with Compose; everything that needs Node.js runs in containers.

## Topology
```
Browser (tailnet device) ──HTTPS──► Tailscale Serve (host) ──► 127.0.0.1:8787  dialectic-app (network_mode: host)
                                                                   │ docker.sock (trusted controller only)
                                                                   ▼
                                   per-turn runner container (UID 10001, cap-drop ALL, read-only root, seccomp,
                                   bubblewrap sandbox, own provider auth volume only) ──► dialectic-egress (internal)
                                                                                           └► dialectic-egress-proxy ──► public :443
                                                                (dialectic-app image, own container, no socket)

PoC harness (scripts/dialectic.sh install|login|poc|harness): short-lived dialectic-harness container (Node 22 +
Docker CLI) with ~/src/dialectic, ~/docker/dialectic and docker.sock mounted at identical paths; runs as your user.
```
* **No public ports.** The app refuses to bind anything but loopback/private addresses (`DLX_BIND`).
* **Tailscale is transport, not the only control:** Host and Origin allowlists, owner passphrase session,
  CSRF tokens, and optional identity binding (`DLX_TAILSCALE_LOGIN`, accepted only from loopback ingress).
  Restrict the device in your Tailscale ACL to your own user. Do not enable Funnel.
* **Runners** never get the Docker socket, the app database, other discussions or the other provider's credential.
  See ADR-0001/0002 and SECURITY_REPORT.md.
* **Data** (`DLX_DATA_DIR`, default `~/docker/dialectic/data` as an absolute path): `dialectic.sqlite` (WAL), `blobs/` (content-addressed uploads/exports, read-only),
  `work/` (per-discussion role workspaces), `raw/` (sanitized raw event captures), `backups/`, `runtime-config/`.
  The directory must be mounted at the **same path** inside the app container (runner mounts are resolved by the host engine).
* **Provider auth** lives only in the Docker volumes `dialectic-auth-codex` / `dialectic-auth-claude` — keep them out of backups you share.

## Operations
Run these in `~/docker/dialectic` (Compose reads `.env` there) unless noted.

| Task | Command |
|---|---|
| Health (private) | `curl http://127.0.0.1:8787/api/health` (loopback probe without Tailscale header is exempt from host/identity checks and returns only `{"ok":true}`; the container healthcheck uses it) |
| Logs | `docker compose logs -f app` (no secrets are logged; prompts are not logged) |
| Restart | `docker compose restart app` — running turns become UNKNOWN and the discussion is BLOCKED for your review (never resubmitted automatically) |
| Update | `./update.sh` |
| Re-login provider | `cd ~/src/dialectic && scripts/dialectic.sh login` — then *Setup → Run checks* |
| Status, clearance, P13 checks | `cd ~/src/dialectic && scripts/dialectic.sh status` |
| Security clearance | `docker compose exec app node server/src/main.ts clearance status\|import <P09.live.json>\|revoke [reason]` |
| Change passphrase | `docker compose exec -T app node server/src/main.ts set-password` (passphrase on stdin; revokes all sessions) |
| Tailnet access | `sudo tailscale serve --bg --https=443 http://127.0.0.1:8787` (by hand; `tailscale serve status`; never Funnel) |
| Teardown | `docker compose down` (data and auth volumes are kept); remove `data/` and the auth volumes only deliberately |

## AppArmor (Ubuntu/Debian)
`scripts/dialectic.sh install` writes nothing to the host by default. On a host with AppArmor enabled, Docker's
default profile (`docker-default`) blocks the user namespaces and mounts that the CLIs' own sandbox (bubblewrap) needs.
**Without the runner profile:** the offline sandbox checks and P09 FAIL, no security clearance is granted and every
agent turn stays blocked (fail closed — nothing runs with a weaker sandbox). The app itself starts and stays usable for
reading existing discussions. To enable agent turns, load the profile once (it survives reboots) — either by hand:
```sh
cd ~/src/dialectic
sudo install -m 0644 poc/docker/apparmor-dialectic-runner /etc/apparmor.d/dialectic-runner
sudo apparmor_parser -r /etc/apparmor.d/dialectic-runner     # AppArmor < 4: remove the line `userns,` first
sed -i 's|^DIALECTIC_RUNNER_APPARMOR=.*|DIALECTIC_RUNNER_APPARMOR=dialectic-runner|' ~/docker/dialectic/.env
```
— or with `scripts/dialectic.sh install --with-apparmor`, which runs the same commands. The profile applies only to
runner containers that request it; nothing else on the host changes. Remove it with
`sudo apparmor_parser -R /etc/apparmor.d/dialectic-runner && sudo rm /etc/apparmor.d/dialectic-runner`.
The profile name is part of the clearance fingerprint: after changing it, run `scripts/dialectic.sh poc` and `up` again.

## Unchanged security assumptions
* **Docker socket:** only the trusted app container (the controller) and the short-lived harness container mount it;
  runner containers never get it (checked by the sandbox test "runner: no docker socket" and P09). Access to the socket
  is root-equivalent on the host — the harness runs only when you start a `scripts/dialectic.sh` step.
* **Egress proxy:** same code (`poc/src/egress-proxy.ts`), same allowlist and same networks (`dialectic-egress` internal,
  `dialectic-outbound` for the proxy only); it now runs from the app image instead of mounting the file from the source
  checkout. Compose project `dialectic` still owns proxy and networks exactly once (A04); a test keeps the proxy block in
  `deploy/docker-compose.yml` and `deploy/compose.infra.yaml` identical.
* **Security clearance:** unchanged rule — agent turns only with a fingerprint-matching live P09 PASS. The fingerprint
  still covers Docker host, runner image, policy files, runner code and settings; the app image now contains
  `deploy/compose.infra.yaml`, so app and harness hash the same egress default.

## Pinning
npm dependencies are pinned exactly (`package-lock.json`); runner CLIs are pinned in `poc/docker/Dockerfile.runner`
(`CODEX_VERSION`, `CLAUDE_CODE_VERSION`). Base images are referenced by tag; pin digests on the target after the
live gates pass (`docker buildx imagetools inspect node:22-bookworm-slim`). The harness image (`node:22-bookworm` + Docker CLI
`docker:27-cli`) is not part of the clearance: it only drives the host engine. Upgrading a CLI, rebuilding the runner
image or changing a policy file invalidates the security clearance: re-run `scripts/dialectic.sh poc` and `up`.

## Disk
Agent work directories live under `DLX_DATA_DIR/work` without a hard quota (artifact snapshots are capped at 20 MB per
file and 100 MB per turn). For a hard limit put `DLX_DATA_DIR` on its own filesystem or LVM volume.
