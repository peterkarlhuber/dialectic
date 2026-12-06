#!/usr/bin/env bash
# PoC gate P13 — run ON THE TARGET SERVER. Automated part: public port bindings, volumes,
# restart persistence. Manual attestation: Tailscale ACL owner-only, no Funnel, host reboot.
set -uo pipefail
IMAGE="${DIALECTIC_RUNNER_IMAGE:-dialectic-runner:poc}"
fail=0; pass() { echo "PASS  $1"; }; bad() { echo "FAIL  $1"; fail=1; }; note() { echo "NOTE  $1"; }

echo "# P13 deployment check  host=$(hostname) arch=$(uname -m) date=$(date -u +%FT%TZ)"
# Owner decision 2026-12-06 04:38 (Vienna): only Dialectic's own containers (compose project "dialectic" or name
# dialectic-*) can fail this check; other services on the host are the owner's business and are only reported.
pub=$(docker ps --format '{{.Names}}|{{.Label "com.docker.compose.project"}}|{{.Ports}}' | grep -E '0\.0\.0\.0:|\[::\]:|:::' || true)
own=$(printf '%s\n' "$pub" | awk -F'|' '$2=="dialectic" || $1 ~ /^dialectic-/' | sed '/^$/d')
other=$(printf '%s\n' "$pub" | awk -F'|' '!($2=="dialectic" || $1 ~ /^dialectic-/)' | sed '/^$/d' | cut -d'|' -f1,3 | tr '|' ' ')
[ -z "$own" ] && pass "no Dialectic container publishes a port on all interfaces" || bad "public Dialectic bindings: $own"
[ -z "$other" ] || note "other (non-Dialectic) containers publish on all interfaces — not part of this check: $(echo $other)"
if command -v ss >/dev/null; then
  wild=$(ss -ltnH | awk '{print $4}' | grep -E '^(0\.0\.0\.0|\*|\[::\]):' || true)
  [ -z "$wild" ] && pass "no host TCP listener on all interfaces" || note "host listeners on all interfaces (check firewall/sshd): $(echo $wild | tr '\n' ' ')"
fi
for vol in dialectic-auth-codex dialectic-auth-claude; do
  docker volume inspect "$vol" >/dev/null 2>&1 && pass "volume $vol exists" || bad "volume $vol missing"
done
# Restart persistence with a throwaway container + volume; both are removed again (owner request 2026-12-06), also on
# an early exit. Reboot persistence is checked on the real stack: after a host reboot, `scripts/dialectic.sh status`.
vol=dialectic-p13-persist; marker="p13-$(date +%s)"
cleanup() { docker rm -f dialectic-p13 >/dev/null 2>&1; docker volume rm "$vol" >/dev/null 2>&1; true; }
trap cleanup EXIT
cleanup
docker volume create "$vol" >/dev/null
docker run --rm --user 0 -v "$vol:/d" "$IMAGE" sh -c "echo $marker > /d/marker"
docker run -d --name dialectic-p13 --restart unless-stopped -v "$vol:/d" "$IMAGE" sleep infinity >/dev/null
docker restart dialectic-p13 >/dev/null
got=$(docker exec dialectic-p13 cat /d/marker 2>/dev/null)
[ "$got" = "$marker" ] && pass "volume data survives container restart" || bad "marker mismatch after restart"
cleanup
note "after a HOST REBOOT run: scripts/dialectic.sh status  (app container up, health ok, data and auth volumes intact)"
if command -v tailscale >/dev/null; then
  tailscale status >/dev/null 2>&1 && pass "tailscale running" || bad "tailscale not running"
  (tailscale funnel status 2>/dev/null | grep -qi 'funnel on') && bad "Tailscale Funnel is ON (public exposure)" || pass "no Tailscale Funnel"
else bad "tailscale CLI not found"; fi
note "MANUAL: confirm Tailscale ACL grants access only to your own identity (admin console → Access controls)."
note "SSE reconnect + app restart recovery are verified in W1 (T-REPLAY) once the application exists."
exit $fail
