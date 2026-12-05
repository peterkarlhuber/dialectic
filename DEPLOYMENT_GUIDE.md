# Deployment guide

## Topology
```
Browser (tailnet device) ──HTTPS──► Tailscale Serve (host) ──► 127.0.0.1:8787  dialectic-app (network_mode: host)
                                                                   │ docker.sock (trusted controller only)
                                                                   ▼
                                   per-turn runner container (UID 10001, cap-drop ALL, read-only root, seccomp,
                                   bubblewrap sandbox, own provider auth volume only) ──► dialectic-egress (internal)
                                                                                           └► dialectic-egress-proxy ──► public :443
```
* **No public ports.** The app refuses to bind anything but loopback/private addresses (`DLX_BIND`).
* **Tailscale is transport, not the only control:** Host and Origin allowlists, owner passphrase session,
  CSRF tokens, and optional identity binding (`DLX_TAILSCALE_LOGIN`, accepted only from loopback ingress).
  Restrict the device in your Tailscale ACL to your own user. Do not enable Funnel.
* **Runners** never get the Docker socket, the app database, other discussions or the other provider's credential.
  See ADR-0001/0002 and SECURITY_REPORT.md.
* **Data** (`DLX_DATA_DIR`): `dialectic.sqlite` (WAL), `blobs/` (content-addressed uploads/exports, read-only),
  `work/` (per-discussion role workspaces), `raw/` (sanitized raw event captures), `backups/`, `runtime-config/`.
  The directory must be mounted at the **same path** inside the app container (runner mounts are resolved by the host engine).
* **Provider auth** lives only in the Docker volumes `dialectic-auth-codex` / `dialectic-auth-claude` — keep them out of backups you share.

## Operations
| Task | Command |
|---|---|
| Health (private) | `curl http://127.0.0.1:8787/api/health` (loopback probe without Tailscale header is exempt from host/identity checks and returns only `{"ok":true}`; the container healthcheck uses it) |
| Logs | `docker compose logs -f app` (no secrets are logged; prompts are not logged) |
| Restart | `docker compose restart app` — running turns become UNKNOWN and the discussion is BLOCKED for your review (never resubmitted automatically) |
| Re-login provider | `scripts/dialectic.sh login` — then *Setup → Run checks* |
| Status, clearance, P13 checks | `scripts/dialectic.sh status` |
| Security clearance | `docker compose exec app node server/src/main.ts clearance status\|import <P09.live.json>\|revoke [reason]` |
| Change passphrase | `docker compose run --rm -T app set-password` (revokes all sessions) |
| Teardown | `docker compose down` (data and auth volumes are kept); remove `DLX_DATA_DIR` and the auth volumes only deliberately |

## Pinning
npm dependencies are pinned exactly (`package-lock.json`); runner CLIs are pinned in `poc/docker/Dockerfile.runner`
(`CODEX_VERSION`, `CLAUDE_CODE_VERSION`). Base images are referenced by tag; pin digests on the target after the
live gates pass (`docker buildx imagetools inspect node:22-bookworm-slim`). Upgrading a CLI, rebuilding the runner
image or changing a policy file invalidates the security clearance: re-run `scripts/dialectic.sh poc` and `up`.

## Disk
Agent work directories live under `DLX_DATA_DIR/work` without a hard quota (artifact snapshots are capped at 20 MB per
file and 100 MB per turn). For a hard limit put `DLX_DATA_DIR` on its own filesystem or LVM volume.
