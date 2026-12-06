# Troubleshooting

| Symptom | Cause / action |
|---|---|
| Setup: *Codex login* fail "API key" | The Codex CLI is logged in with an API key. Dialectic refuses API billing. Log out and sign in with ChatGPT via `scripts/dialectic.sh login`. |
| Setup: *Claude login* fail | Not logged in, expired, or not a subscription login. Re-run the official login (`scripts/dialectic.sh login`). |
| **BLOCKED: the CLI rejected the configured model or effort** | The official CLI does not accept that model/effort for your account. Choose another one in *Run settings* (or Setup → Defaults), then Resume. Dialectic never substitutes a model. |
| **security_clearance_required** / every turn refused | No valid security clearance: run `scripts/dialectic.sh poc` (P09 must pass), then `scripts/dialectic.sh up`. `clearance status` names what changed (for example a rebuilt runner image or edited policy file). `update.sh` keeps the runner image unless `poc/docker/Dockerfile.runner` changed (`scripts/build-runner.sh`); if the clearance went stale after an update with an old `~/docker/dialectic/update.sh`, copy the current one from `deploy/update.sh` first. |
| Discussion **BLOCKED: provider usage limit** | Your subscription quota is exhausted. Resume later; nothing is retried automatically. |
| Discussion **BLOCKED: outcome unknown** | The server restarted or a stream ended without a terminal record. The provider may have processed the request. Review, then *Resume* (acknowledges the unknown attempt; one new attempt is made). |
| **No time budget left for the final report** | The active-time cap was used up. Raise *Limits → Active time*, then Resume to finalize. |
| Runner fails "bwrap: … Operation not permitted" or "Failed to make / slave: Permission denied" | The custom seccomp profile is missing, or the host uses AppArmor and the runner profile is not loaded. Run `scripts/dialectic.sh install` again (loads `poc/docker/apparmor-dialectic-runner` and sets `DIALECTIC_RUNNER_APPARMOR`). The sandbox fails closed: no command runs unsandboxed. |
| 403 `host_not_allowed` / `origin_not_allowed` | `DLX_ALLOWED_HOSTS` / `DLX_ALLOWED_ORIGINS` do not match the URL you use. |
| 403 `identity_not_allowed` | `DLX_TAILSCALE_LOGIN` is set but the request did not come through Tailscale Serve as that user. |
| UI shows "reconnecting" | The event stream dropped; it reconnects with backoff and replays missed events. Committed turns are never lost. |
| `database schema vN is newer than this application` | You started an older app on a newer DB. Upgrade the app or restore a matching backup. |
