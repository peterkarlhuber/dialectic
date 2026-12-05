# Troubleshooting

| Symptom | Cause / action |
|---|---|
| Setup: *Codex login* fail "API key" | The Codex CLI is logged in with an API key. Dialectic refuses API billing. Log out and sign in with ChatGPT via `scripts/poc-owner-setup.sh`. |
| Setup: *Claude login* fail | Not logged in, expired, or not a subscription login. Re-run the official login (`scripts/poc-owner-setup.sh`). |
| *Configuration: not a verified capability* | The model/effort pair has not been verified on this server. Setup → Models → add the exact model ID → Verify (one tiny real call). |
| Discussion **BLOCKED: provider usage limit** | Your subscription quota is exhausted. Resume later; nothing is retried automatically. |
| Discussion **BLOCKED: outcome unknown** | The server restarted or a stream ended without a terminal record. The provider may have processed the request. Review, then *Resume* (acknowledges the unknown attempt; one new attempt is made). |
| **No time budget left for the final report** | The active-time cap was used up. Raise *Limits → Active time*, then Resume to finalize. |
| Runner fails "bwrap: … Operation not permitted" | The custom seccomp profile is missing or AppArmor restricts user namespaces. Check `DIALECTIC_SECCOMP_PROFILE`; on Ubuntu 24.04 see ADR-0001 (AppArmor userns). |
| 403 `host_not_allowed` / `origin_not_allowed` | `DLX_ALLOWED_HOSTS` / `DLX_ALLOWED_ORIGINS` do not match the URL you use. |
| 403 `identity_not_allowed` | `DLX_TAILSCALE_LOGIN` is set but the request did not come through Tailscale Serve as that user. |
| UI shows "reconnecting" | The event stream dropped; it reconnects with backoff and replays missed events. Committed turns are never lost. |
| `database schema vN is newer than this application` | You started an older app on a newer DB. Upgrade the app or restore a matching backup. |
