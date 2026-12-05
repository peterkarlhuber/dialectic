# ADR-0002 — Network: internal runner network + minimal egress proxy

Status: proposed (Phase 0) · Date: 2026-12-05

## Context
Agents need the provider APIs and read-only web research, but SECURITY.md forbids private/loopback/link-local/
metadata destinations, DNS rebinding, unsafe schemes and arbitrary shell networking. Claude's WebFetch runs in
the CLI process (outside its Bash sandbox), so a CLI-only policy is insufficient.

## Decision
Runner containers join a Docker `--internal` network. The only egress is `poc/src/egress-proxy.ts` (~100 lines,
no dependencies): HTTP CONNECT to port 443 only; resolves the host itself, requires **all** resolved addresses to
be public unicast (refuses 10/8, 172.16/12, 192.168/16, 127/8, 169.254/16 incl. metadata, 100.64/10 incl.
Tailscale, ULA/link-local IPv6, multicast, documentation ranges), then connects to the vetted IP (no second
lookup → rebinding-safe). Plain HTTP is refused. Optional hostname allowlist via `EGRESS_ALLOW_HOSTS`.
Agent shell commands additionally have no network at all (native sandboxes).

## Evidence so far
Unit tests (P09) + container test: no direct egress from the internal network; CONNECT to metadata,
10/8, Tailscale CGNAT and the proxy itself → 403; plain HTTP → 405. The *allowed* path (public HTTPS) could not
be exercised in the development environment (no direct DNS) and is covered by the live gates on the target.

## Consequences
* Docker's embedded DNS still resolves external names inside the internal network (possible DNS-tunnel channel
  for the trusted CLI process only; agent commands have no network). Documented residual risk.
* Provider-side tools (hosted web search) do not traverse the proxy; they are provider operations, not local egress.
