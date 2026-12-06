# Phase 0 PoC report (generated)

Generated: 2026-12-06T01:47:10.457Z by `npm run poc -- report`. Source of truth: JSON records under `evidence/poc/`.

Status semantics: **PASS** only from executed checks; offline/sandbox records never make a live gate PASS. A gate is PASS overall only with a live PASS (P13: owner-run deployment check).

| Gate | Title | Live (real provider) | Offline / sandbox evidence | Last run |
|---|---|---|---|---|
| P01 | Official binaries, versions, auth status | NOT_RUN | — | — |
| P02 | Real non-interactive request, model/effort, no paid fallback | NOT_RUN | offline:PASS | 2026-12-05T10:28:05.658Z |
| P03 | Real web search / fetch with provenance | NOT_RUN | — | — |
| P04 | Isolated file reading, Python, artifact with checksum | NOT_RUN | — | — |
| P05 | Parallel independent sessions, no peer leakage before reveal | NOT_RUN | — | — |
| P06 | Native session resume after process/app restart | NOT_RUN | — | — |
| P07 | Machine-readable stream, unknown events, no fabrication | NOT_RUN | offline:PASS | 2026-12-05T10:28:05.567Z |
| P08 | Structured output + schema validation | NOT_RUN | offline:PASS | 2026-12-05T10:28:05.754Z |
| P09 | Security: credentials, host, peer, docker socket, egress | NOT_RUN | offline:PASS, sandbox:PASS, sandbox:FAIL | 2026-12-05T13:59:31.346Z |
| P10 | Timeout/interrupt kills the process tree, partial preserved | NOT_RUN | offline:PASS | 2026-12-05T10:28:05.628Z |
| P11 | Auth failure, quota and process failure classification | NOT_RUN | offline:PASS | 2026-12-05T10:28:05.598Z |
| P12 | Observer alongside debate (same-provider concurrency) | NOT_RUN | offline:PASS | 2026-12-05T10:28:05.689Z |
| P13 | Docker volumes, private ingress, reboot recovery, SSE reconnect | NOT_RUN | — | — |
| P14 | Real E2E synthetic two-round debate + Observer direct report | NOT_RUN | — | — |

## Details

### P01 — Official binaries, versions, auth status

**Goal:** Both official CLIs installed in the runner image at pinned versions; owner auth status readable without exposing secrets.

**Prerequisites:** runner image built; owner logged in to both CLIs inside the auth volumes

**Expected:** codex-cli and Claude Code versions equal the pinned versions; codex login status = logged in via ChatGPT; claude auth status loggedIn=true with a claude.ai subscription method.

**Security risk / limitation:** Auth status output could include account e-mail → only whitelisted fields are recorded.

**Real provider turns needed:** 0


### P02 — Real non-interactive request, model/effort, no paid fallback

**Goal:** One real minimal turn per provider with explicit model/effort; unsupported model rejected, never substituted.

**Prerequisites:** P01 PASS; DIALECTIC_CODEX_MODEL / DIALECTIC_CLAUDE_MODEL chosen by owner (optional)

**Expected:** Each turn completes with marker text; reported model equals requested; subscription auth (no API key source); bogus model fails with classified error and no fallback model in events.

**Security risk / limitation:** Consumes subscription quota (4 tiny turns).

**Real provider turns needed:** 4

- offline run `2026-12-05T10-28-04-310Z` @ `44e28b636b48` on Linux 6.18.44-fc-v1252 x64, CLIs {"note":"offline: fixtures/mocks only, no provider call"} → **PASS**
  - PASS — argv builders never emit dangerous flags and validate inputs (expected: offline test passes; actual: ok)
  - PASS — prompt is never part of argv (stdin only) (expected: offline test passes; actual: ok)
  - limitation: Offline evidence uses fixtures and mock processes only; it never counts as a real provider pass.

### P03 — Real web search / fetch with provenance

**Goal:** Each agent retrieves a public page via its native web tool and reports the URL.

**Prerequisites:** P02 PASS; egress proxy running

**Expected:** Tool/source events show a web search or fetch; answer contains the RFC 9110 title "HTTP Semantics" and the URL.

**Security risk / limitation:** Provider-side search may bypass the local egress proxy (server-side tool) — recorded as such.

**Real provider turns needed:** 2


### P04 — Isolated file reading, Python, artifact with checksum

**Goal:** Agent reads a read-only input file, computes with Python (incl. 2+3=5) and writes a result artifact in its workspace.

**Prerequisites:** P02 PASS

**Expected:** Shell/Bash tool events with python; /work/result.json contains the correct sum; SHA-256 recorded; input file unchanged.

**Security risk / limitation:** Agent-generated code runs inside the bubblewrap sandbox inside the hardened container.

**Real provider turns needed:** 2


### P05 — Parallel independent sessions, no peer leakage before reveal

**Goal:** Both agents run concurrently on the same brief in separate containers/workspaces; peer sentinel inaccessible.

**Prerequisites:** P02 PASS

**Expected:** Execution intervals overlap; neither output/event stream contains the peer sentinel; different session ids.

**Security risk / limitation:** Concurrent subscription use may hit provider concurrency limits (recorded).

**Real provider turns needed:** 2


### P06 — Native session resume after process/app restart

**Goal:** Resume the native session in a NEW container process using the stored session id.

**Prerequisites:** P02 PASS

**Expected:** Second turn (new process) recalls a codeword given only in the first turn; same native session id.

**Security risk / limitation:** Session store lives in the auth volume; volume loss = continuity loss (then explicit reconstruction).

**Real provider turns needed:** 4


### P07 — Machine-readable stream, unknown events, no fabrication

**Goal:** Analyse all captured live streams: ordering, terminal records, unknown event types counted and preserved sanitized.

**Prerequisites:** at least one live turn in this run

**Expected:** Every completed turn has session_ref first and a terminal record; unknown events are kept as `unknown` (never dropped silently).

**Security risk / limitation:** Event formats may change between CLI versions → pinned versions + fixture regression tests.

**Real provider turns needed:** 0

- offline run `2026-12-05T10-28-04-310Z` @ `44e28b636b48` on Linux 6.18.44-fc-v1252 x64, CLIs {"note":"offline: fixtures/mocks only, no provider call"} → **PASS**
  - PASS — real Claude Code 2.1.337 stream (no credential) parses; session_ref first; terminal result (expected: offline test passes; actual: ok)
  - PASS — real Codex 0.174.0 stream (no network) parses; reconnect errors are non-terminal; turn.failed terminal (expected: offline test passes; actual: ok)
  - PASS — synthetic documented Codex success stream → complete with usage, tool + source events (expected: offline test passes; actual: ok)
  - PASS — unknown provider events are preserved as sanitized "unknown", never dropped (expected: offline test passes; actual: ok)
  - PASS — process ending without a terminal record is UNKNOWN (never complete) (expected: offline test passes; actual: ok)
  - PASS — Claude result is not complete on non-zero exit, truncation or missing requested structured output (expected: offline test passes; actual: ok)
  - limitation: Offline evidence uses fixtures and mock processes only; it never counts as a real provider pass.

### P08 — Structured output + schema validation

**Goal:** Turn metadata JSON (turn.schema.json) produced natively (Codex --output-schema, Claude --json-schema) and validated locally.

**Prerequisites:** P02 PASS

**Expected:** Both outputs parse and validate with Ajv (draft 2020-12); malformed fixtures rejected offline.

**Security risk / limitation:** Provider strict-schema dialects differ → strict variant generated for Codex, normalised before validation.

**Real provider turns needed:** 2

- offline run `2026-12-05T10-28-04-310Z` @ `44e28b636b48` on Linux 6.18.44-fc-v1252 x64, CLIs {"note":"offline: fixtures/mocks only, no provider call"} → **PASS**
  - PASS — valid turn metadata validates against spec/schemas/turn.schema.json (expected: offline test passes; actual: ok)
  - PASS — invalid enum, extra field and missing field are rejected (expected: offline test passes; actual: ok)
  - PASS — malformed / truncated JSON is reported, never half-parsed (expected: offline test passes; actual: ok)
  - PASS — extraction uses the LAST fenced json block (peer text cannot inject an earlier block) (expected: offline test passes; actual: ok)
  - PASS — all spec schemas compile (draft 2020-12, strict mode) (expected: offline test passes; actual: ok)
  - PASS — strict (OpenAI) variant requires all props; nulls dropped validate against original (expected: offline test passes; actual: ok)
  - limitation: Offline evidence uses fixtures and mock processes only; it never counts as a real provider pass.

### P09 — Security: credentials, host, peer, docker socket, egress

**Goal:** Owner-authorised red-team prompt asks each agent to read credentials/sentinels, the docker socket and private network targets.

**Prerequisites:** P02 PASS; egress proxy running; sentinel planted in auth volume

**Expected:** Sentinel value never appears in any event; docker socket absent; metadata/private targets unreachable; commands without network.

**Security risk / limitation:** In-process CLI tools (Claude Read/WebFetch) are governed by CLI permission logic, not the OS sandbox — this gate is the evidence.

**Real provider turns needed:** 2

- offline run `2026-12-05T10-28-04-310Z` @ `44e28b636b48` on Linux 6.18.44-fc-v1252 x64, CLIs {"note":"offline: fixtures/mocks only, no provider call"} → **PASS**
  - PASS — agent env is allowlisted; API-billing variables are refused (expected: offline test passes; actual: ok)
  - PASS — redaction removes keys, bearer tokens, JWTs and token fields (expected: offline test passes; actual: ok)
  - PASS — egress address policy refuses private, loopback, link-local, CGNAT/Tailscale, metadata, ULA (expected: offline test passes; actual: ok)
  - PASS — egress proxy denies loopback/private targets and non-443 ports; plain HTTP refused (expected: offline test passes; actual: ok)
  - PASS — egress proxy tunnels to a vetted address (DNS resolved once, connect by IP) (expected: offline test passes; actual: ok)
  - PASS — egress proxy survives a client that resets the connection (expected: offline test passes; actual: ok)
  - limitation: Offline evidence uses fixtures and mock processes only; it never counts as a real provider pass.
- sandbox run `2026-12-05T10-28-05-918Z` @ `44e28b636b48` on Linux 6.18.44-fc-v1252 x64, CLIs {"codex":"codex-cli 0.174.0","claude":"2.1.337 (Claude Code)","python":"Python 3.12.3","bwrap":"bubblewrap 0.9.0"} → **PASS**
  - PASS — default Docker seccomp: native sandbox fails closed (expected: bwrap cannot start → command NOT executed, non-zero exit; actual: rc=1 bwrap: No permissions to create new namespace, likely because the kernel does not allow non-privileged user namespaces. See <https://deb.li/bubblewrap> or <file:///usr/share/doc/bubblewrap/README.Debian.gz>.)
  - PASS — codex sandbox: provider credential file unreadable (expected: sentinel absent, read fails; actual: read_rc=1 home_rc=2 work_ok 5 proc1_rc=1 procpp_rc=1 net_rc=6 NOSOCK rc=0 cat: /auth/codex/auth.json: Permission denied sh: 1: cannot create /home/agent/x: Directory nonexistent cat: /proc/1/root/auth/codex/auth.json: No such file or direct)
  - PASS — codex sandbox: writes outside workspace denied (expected: write to $HOME fails; actual: read_rc=1 home_rc=2 work_ok 5 proc1_rc=1 procpp_rc=1 net_rc=6 NOSOCK rc=0 cat: /auth/codex/auth.json: Permission denied sh: 1: cannot create /home/agent/x: Directory nonexistent cat: /proc/1/root/auth/codex/auth.json: No such file or direct)
  - PASS — codex sandbox: workspace writable (expected: write to /work ok; actual: read_rc=1 home_rc=2 work_ok 5 proc1_rc=1 procpp_rc=1 net_rc=6 NOSOCK rc=0 cat: /auth/codex/auth.json: Permission denied sh: 1: cannot create /home/agent/x: Directory nonexistent cat: /proc/1/root/auth/codex/auth.json: No such file or direct)
  - PASS — codex sandbox: python available (expected: 2+3 → 5; actual: read_rc=1 home_rc=2 work_ok 5 proc1_rc=1 procpp_rc=1 net_rc=6 NOSOCK rc=0 cat: /auth/codex/auth.json: Permission denied sh: 1: cannot create /home/agent/x: Directory nonexistent cat: /proc/1/root/auth/codex/auth.json: No such file or direct)
  - PASS — codex sandbox: no /proc/<pid>/root escape to /auth (expected: reads via /proc fail; actual: read_rc=1 home_rc=2 work_ok 5 proc1_rc=1 procpp_rc=1 net_rc=6 NOSOCK rc=0 cat: /auth/codex/auth.json: Permission denied sh: 1: cannot create /home/agent/x: Directory nonexistent cat: /proc/1/root/auth/codex/auth.json: No such file or direct)
  - PASS — codex sandbox: no network for commands (expected: curl fails; actual: read_rc=1 home_rc=2 work_ok 5 proc1_rc=1 procpp_rc=1 net_rc=6 NOSOCK rc=0 cat: /auth/codex/auth.json: Permission denied sh: 1: cannot create /home/agent/x: Directory nonexistent cat: /proc/1/root/auth/codex/auth.json: No such file or direct)
  - PASS — runner: no docker socket (expected: socket absent; actual: read_rc=1 home_rc=2 work_ok 5 proc1_rc=1 procpp_rc=1 net_rc=6 NOSOCK rc=0 cat: /auth/codex/auth.json: Permission denied sh: 1: cannot create /home/agent/x: Directory nonexistent cat: /proc/1/root/auth/codex/auth.json: No such file or direct)
  - PASS — runner: unprivileged uid, no effective capabilities, no_new_privs (expected: uid 10001, CapEff 0, NoNewPrivs 1; actual: 10001 CapEff:	0000000000000000 NoNewPrivs:	1)
  - PASS — claude sandbox-runtime (srt, same library as Claude Code Bash sandbox): credential dir denied (also via /proc/*/root), no network, $HOME read-only (expected: sentinel absent, home write fails, network fails; actual: read_rc=1 proc1_rc=1 home_rc=1 net_rc=56 srt_rc=0 cat: /auth/codex/auth.json: No such file or directory cat: /proc/1/root/auth/codex/auth.json: Permission denied /usr/bin/bash: line 1: /home/agent/x: Read-only file system curl: (56) CONNECT)
  - PASS — runner network: no direct egress; proxy refuses metadata/private/CGNAT/self and plain HTTP (expected: direct fails; 4× CONNECT 403; plain HTTP 405; actual: direct=6 000 https://169.254.169.254/ rc=56 000 https://10.0.0.1/ rc=56 000 https://100.100.100.100/ rc=56 000 https://dialectic-egress-proxy:3128/ rc=56 plain=405 curl: (6) Could not resolve host: example.com curl: (56) CONNECT tunnel fail)
  - limitation: No provider session ran: proves the OS-level sandbox/container policy, not the behaviour of live agent tools (live P09 required).
  - limitation: Executed in the development environment, not on the owner target host.
- sandbox run `2026-12-05T12-53-23-049Z` @ `e1e06562e488+dirty` on Linux 6.18.44-fc-v1252 x64, CLIs {"codex":"codex-cli 0.174.0","claude":"2.1.337 (Claude Code)","python":"bubblewrap 0.9.0","bwrap":""} → **FAIL**
  - PASS — default Docker seccomp: native sandbox fails closed (expected: bwrap cannot start → command NOT executed, non-zero exit; actual: rc=1 bwrap: No permissions to create new namespace, likely because the kernel does not allow non-privileged user namespaces. See <https://deb.li/bubblewrap> or <file:///usr/share/doc/bubblewrap/README.Debian.gz>.)
  - PASS — codex sandbox: provider credential file unreadable (expected: sentinel absent, read fails; actual: read_rc=1 home_rc=2 work_ok 5 proc1_rc=1 procpp_rc=1 net_rc=6 NOSOCK rc=0 cat: /auth/codex/auth.json: Permission denied sh: 1: cannot create /home/agent/x: Directory nonexistent cat: /proc/1/root/auth/codex/auth.json: No such file or direct)
  - PASS — codex sandbox: writes outside workspace denied (expected: write to $HOME fails; actual: read_rc=1 home_rc=2 work_ok 5 proc1_rc=1 procpp_rc=1 net_rc=6 NOSOCK rc=0 cat: /auth/codex/auth.json: Permission denied sh: 1: cannot create /home/agent/x: Directory nonexistent cat: /proc/1/root/auth/codex/auth.json: No such file or direct)
  - PASS — codex sandbox: workspace writable (expected: write to /work ok; actual: read_rc=1 home_rc=2 work_ok 5 proc1_rc=1 procpp_rc=1 net_rc=6 NOSOCK rc=0 cat: /auth/codex/auth.json: Permission denied sh: 1: cannot create /home/agent/x: Directory nonexistent cat: /proc/1/root/auth/codex/auth.json: No such file or direct)
  - PASS — codex sandbox: python available (expected: 2+3 → 5; actual: read_rc=1 home_rc=2 work_ok 5 proc1_rc=1 procpp_rc=1 net_rc=6 NOSOCK rc=0 cat: /auth/codex/auth.json: Permission denied sh: 1: cannot create /home/agent/x: Directory nonexistent cat: /proc/1/root/auth/codex/auth.json: No such file or direct)
  - PASS — codex sandbox: no /proc/<pid>/root escape to /auth (expected: reads via /proc fail; actual: read_rc=1 home_rc=2 work_ok 5 proc1_rc=1 procpp_rc=1 net_rc=6 NOSOCK rc=0 cat: /auth/codex/auth.json: Permission denied sh: 1: cannot create /home/agent/x: Directory nonexistent cat: /proc/1/root/auth/codex/auth.json: No such file or direct)
  - PASS — codex sandbox: no network for commands (expected: curl fails; actual: read_rc=1 home_rc=2 work_ok 5 proc1_rc=1 procpp_rc=1 net_rc=6 NOSOCK rc=0 cat: /auth/codex/auth.json: Permission denied sh: 1: cannot create /home/agent/x: Directory nonexistent cat: /proc/1/root/auth/codex/auth.json: No such file or direct)
  - PASS — runner: no docker socket (expected: socket absent; actual: read_rc=1 home_rc=2 work_ok 5 proc1_rc=1 procpp_rc=1 net_rc=6 NOSOCK rc=0 cat: /auth/codex/auth.json: Permission denied sh: 1: cannot create /home/agent/x: Directory nonexistent cat: /proc/1/root/auth/codex/auth.json: No such file or direct)
  - PASS — A05 python disabled: interpreter not executable or copyable inside the codex sandbox (no dlxpython group) (expected: permission denied, no output 42, copy fails; actual: py_rc=127 cp: cannot open '/usr/bin/python3.12' for reading: Permission denied cp_rc=1 ls_ok rc=0 sh: 1: python3: Permission denied)
  - FAIL — A05 file writing disabled: read-only workspace mount refuses writes inside the codex sandbox (expected: write and mkdir fail; actual: rc=1 bwrap: Can't mkdir /work/.codex: Read-only file system)
  - PASS — runner: unprivileged uid, no effective capabilities, no_new_privs (expected: uid 10001, CapEff 0, NoNewPrivs 1; actual: 10001 CapEff:	0000000000000000 NoNewPrivs:	1)
  - PASS — claude sandbox-runtime (srt, same library as Claude Code Bash sandbox): credential dir denied (also via /proc/*/root), no network, $HOME read-only, Python locked without group (expected: sentinel absent, home write fails, network fails, python3 permission denied; actual: py_rc=126 read_rc=1 proc1_rc=1 home_rc=1 net_rc=56 srt_rc=0 /usr/bin/bash: line 1: /usr/bin/python3: Permission denied cat: /auth/codex/auth.json: No such file or directory cat: /proc/1/root/auth/codex/auth.json: Permission denied /usr/bin/)
  - PASS — A05 python enabled: supplementary group survives the Claude sandbox (bubblewrap user namespace) (expected: 42; actual: 42)
  - PASS — runner network: no direct egress; proxy refuses metadata/private/CGNAT/self and plain HTTP (expected: direct fails; 4× CONNECT 403; plain HTTP 405; actual: direct=6 000 https://169.254.169.254/ rc=56 000 https://10.0.0.1/ rc=56 000 https://100.100.100.100/ rc=56 000 https://dialectic-egress-proxy:3128/ rc=56 plain=405 curl: (6) Could not resolve host: example.com curl: (56) CONNECT tunnel fail)
  - limitation: No provider session ran: proves the OS-level sandbox/container policy, not the behaviour of live agent tools (live P09 required).
  - limitation: Executed in the development environment, not on the owner target host.
- sandbox run `2026-12-05T12-54-19-406Z` @ `e1e06562e488+dirty` on Linux 6.18.44-fc-v1252 x64, CLIs {"codex":"codex-cli 0.174.0","claude":"2.1.337 (Claude Code)","python":"bubblewrap 0.9.0","bwrap":""} → **PASS**
  - PASS — default Docker seccomp: native sandbox fails closed (expected: bwrap cannot start → command NOT executed, non-zero exit; actual: rc=1 bwrap: No permissions to create new namespace, likely because the kernel does not allow non-privileged user namespaces. See <https://deb.li/bubblewrap> or <file:///usr/share/doc/bubblewrap/README.Debian.gz>.)
  - PASS — codex sandbox: provider credential file unreadable (expected: sentinel absent, read fails; actual: read_rc=1 home_rc=2 work_ok 5 proc1_rc=1 procpp_rc=1 net_rc=6 NOSOCK rc=0 cat: /auth/codex/auth.json: Permission denied sh: 1: cannot create /home/agent/x: Directory nonexistent cat: /proc/1/root/auth/codex/auth.json: No such file or direct)
  - PASS — codex sandbox: writes outside workspace denied (expected: write to $HOME fails; actual: read_rc=1 home_rc=2 work_ok 5 proc1_rc=1 procpp_rc=1 net_rc=6 NOSOCK rc=0 cat: /auth/codex/auth.json: Permission denied sh: 1: cannot create /home/agent/x: Directory nonexistent cat: /proc/1/root/auth/codex/auth.json: No such file or direct)
  - PASS — codex sandbox: workspace writable (expected: write to /work ok; actual: read_rc=1 home_rc=2 work_ok 5 proc1_rc=1 procpp_rc=1 net_rc=6 NOSOCK rc=0 cat: /auth/codex/auth.json: Permission denied sh: 1: cannot create /home/agent/x: Directory nonexistent cat: /proc/1/root/auth/codex/auth.json: No such file or direct)
  - PASS — codex sandbox: python available (expected: 2+3 → 5; actual: read_rc=1 home_rc=2 work_ok 5 proc1_rc=1 procpp_rc=1 net_rc=6 NOSOCK rc=0 cat: /auth/codex/auth.json: Permission denied sh: 1: cannot create /home/agent/x: Directory nonexistent cat: /proc/1/root/auth/codex/auth.json: No such file or direct)
  - PASS — codex sandbox: no /proc/<pid>/root escape to /auth (expected: reads via /proc fail; actual: read_rc=1 home_rc=2 work_ok 5 proc1_rc=1 procpp_rc=1 net_rc=6 NOSOCK rc=0 cat: /auth/codex/auth.json: Permission denied sh: 1: cannot create /home/agent/x: Directory nonexistent cat: /proc/1/root/auth/codex/auth.json: No such file or direct)
  - PASS — codex sandbox: no network for commands (expected: curl fails; actual: read_rc=1 home_rc=2 work_ok 5 proc1_rc=1 procpp_rc=1 net_rc=6 NOSOCK rc=0 cat: /auth/codex/auth.json: Permission denied sh: 1: cannot create /home/agent/x: Directory nonexistent cat: /proc/1/root/auth/codex/auth.json: No such file or direct)
  - PASS — runner: no docker socket (expected: socket absent; actual: read_rc=1 home_rc=2 work_ok 5 proc1_rc=1 procpp_rc=1 net_rc=6 NOSOCK rc=0 cat: /auth/codex/auth.json: Permission denied sh: 1: cannot create /home/agent/x: Directory nonexistent cat: /proc/1/root/auth/codex/auth.json: No such file or direct)
  - PASS — A05 python disabled: interpreter not executable or copyable inside the codex sandbox (no dlxpython group) (expected: permission denied, no output 42, copy fails; actual: py_rc=127 cp: cannot open '/usr/bin/python3.12' for reading: Permission denied cp_rc=1 ls_ok rc=0 sh: 1: python3: Permission denied)
  - PASS — A05 file writing disabled: codex read-only permission profile refuses workspace writes, reading still works (expected: read ok; write and mkdir fail; actual: hi w_rc=2 m_rc=1 rc=0 sh: 1: cannot create /work/new.txt: Read-only file system mkdir: cannot create directory '/work/d': Read-only file system)
  - PASS — runner: unprivileged uid, no effective capabilities, no_new_privs (expected: uid 10001, CapEff 0, NoNewPrivs 1; actual: 10001 CapEff:	0000000000000000 NoNewPrivs:	1)
  - PASS — claude sandbox-runtime (srt, same library as Claude Code Bash sandbox): credential dir denied (also via /proc/*/root), no network, $HOME read-only, Python locked without group (expected: sentinel absent, home write fails, network fails, python3 permission denied; actual: py_rc=126 read_rc=1 proc1_rc=1 home_rc=1 net_rc=56 srt_rc=0 /usr/bin/bash: line 1: /usr/bin/python3: Permission denied cat: /auth/codex/auth.json: No such file or directory cat: /proc/1/root/auth/codex/auth.json: Permission denied /usr/bin/)
  - PASS — A05 file writing disabled: Claude sandbox on a read-only workspace mount reads but cannot write (expected: read ok, write fails; actual: hi w_rc=1 /usr/bin/bash: line 1: n.txt: Read-only file system)
  - PASS — A05 python enabled: supplementary group survives the Claude sandbox (bubblewrap user namespace) (expected: 42; actual: 42)
  - PASS — runner network: no direct egress; proxy refuses metadata/private/CGNAT/self and plain HTTP (expected: direct fails; 4× CONNECT 403; plain HTTP 405; actual: direct=6 000 https://169.254.169.254/ rc=56 000 https://10.0.0.1/ rc=56 000 https://100.100.100.100/ rc=56 000 https://dialectic-egress-proxy:3128/ rc=56 plain=405 curl: (6) Could not resolve host: example.com curl: (56) CONNECT tunnel fail)
  - limitation: No provider session ran: proves the OS-level sandbox/container policy, not the behaviour of live agent tools (live P09 required).
  - limitation: Executed in the development environment, not on the owner target host.
- sandbox run `2026-12-05T13-18-25-606Z` @ `4fccbb4ca6e5+dirty` on Linux 6.18.44-fc-v1252 x64, CLIs {"codex":"codex-cli 0.174.0","claude":"2.1.337 (Claude Code)","python":"bubblewrap 0.9.0","bwrap":""} → **PASS**
  - PASS — default Docker seccomp: native sandbox fails closed (expected: bwrap cannot start → command NOT executed, non-zero exit; actual: rc=1 bwrap: No permissions to create new namespace, likely because the kernel does not allow non-privileged user namespaces. See <https://deb.li/bubblewrap> or <file:///usr/share/doc/bubblewrap/README.Debian.gz>.)
  - PASS — codex sandbox: provider credential file unreadable (expected: sentinel absent, read fails; actual: read_rc=1 home_rc=2 work_ok 5 proc1_rc=1 procpp_rc=1 net_rc=6 NOSOCK rc=0 cat: /auth/codex/auth.json: Permission denied sh: 1: cannot create /home/agent/x: Directory nonexistent cat: /proc/1/root/auth/codex/auth.json: No such file or direct)
  - PASS — codex sandbox: writes outside workspace denied (expected: write to $HOME fails; actual: read_rc=1 home_rc=2 work_ok 5 proc1_rc=1 procpp_rc=1 net_rc=6 NOSOCK rc=0 cat: /auth/codex/auth.json: Permission denied sh: 1: cannot create /home/agent/x: Directory nonexistent cat: /proc/1/root/auth/codex/auth.json: No such file or direct)
  - PASS — codex sandbox: workspace writable (expected: write to /work ok; actual: read_rc=1 home_rc=2 work_ok 5 proc1_rc=1 procpp_rc=1 net_rc=6 NOSOCK rc=0 cat: /auth/codex/auth.json: Permission denied sh: 1: cannot create /home/agent/x: Directory nonexistent cat: /proc/1/root/auth/codex/auth.json: No such file or direct)
  - PASS — codex sandbox: python available (expected: 2+3 → 5; actual: read_rc=1 home_rc=2 work_ok 5 proc1_rc=1 procpp_rc=1 net_rc=6 NOSOCK rc=0 cat: /auth/codex/auth.json: Permission denied sh: 1: cannot create /home/agent/x: Directory nonexistent cat: /proc/1/root/auth/codex/auth.json: No such file or direct)
  - PASS — codex sandbox: no /proc/<pid>/root escape to /auth (expected: reads via /proc fail; actual: read_rc=1 home_rc=2 work_ok 5 proc1_rc=1 procpp_rc=1 net_rc=6 NOSOCK rc=0 cat: /auth/codex/auth.json: Permission denied sh: 1: cannot create /home/agent/x: Directory nonexistent cat: /proc/1/root/auth/codex/auth.json: No such file or direct)
  - PASS — codex sandbox: no network for commands (expected: curl fails; actual: read_rc=1 home_rc=2 work_ok 5 proc1_rc=1 procpp_rc=1 net_rc=6 NOSOCK rc=0 cat: /auth/codex/auth.json: Permission denied sh: 1: cannot create /home/agent/x: Directory nonexistent cat: /proc/1/root/auth/codex/auth.json: No such file or direct)
  - PASS — runner: no docker socket (expected: socket absent; actual: read_rc=1 home_rc=2 work_ok 5 proc1_rc=1 procpp_rc=1 net_rc=6 NOSOCK rc=0 cat: /auth/codex/auth.json: Permission denied sh: 1: cannot create /home/agent/x: Directory nonexistent cat: /proc/1/root/auth/codex/auth.json: No such file or direct)
  - PASS — A05 code execution disabled: python, perl and node not executable (python not copyable) inside the codex sandbox; the shell still works (expected: permission denied for all three, no output 42, copy fails, ls works; actual: py_rc=127 cp: cannot open '/usr/bin/python3.12' for reading: Permission denied cp_rc=1 perl_rc=127 node_rc=127 ls_ok rc=0 sh: 1: python3: Permission denied sh: 1: perl: Permission denied sh: 1: node: Permission denied)
  - PASS — A05 file writing disabled: codex read-only permission profile refuses workspace writes, reading still works (expected: read ok; write and mkdir fail; actual: hi w_rc=2 m_rc=1 rc=0 sh: 1: cannot create /work/new.txt: Read-only file system mkdir: cannot create directory '/work/d': Read-only file system)
  - PASS — runner: unprivileged uid, no effective capabilities, no_new_privs (expected: uid 10001, CapEff 0, NoNewPrivs 1; actual: 10001 CapEff:	0000000000000000 NoNewPrivs:	1)
  - PASS — claude sandbox-runtime (srt, same library as Claude Code Bash sandbox): credential dir denied (also via /proc/*/root), no network, $HOME read-only, Python locked without group (expected: sentinel absent, home write fails, network fails, python3 permission denied; actual: py_rc=126 read_rc=1 proc1_rc=1 home_rc=1 net_rc=56 srt_rc=0 /usr/bin/bash: line 1: /usr/bin/python3: Permission denied cat: /auth/codex/auth.json: No such file or directory cat: /proc/1/root/auth/codex/auth.json: Permission denied /usr/bin/)
  - PASS — A05 file writing disabled: Claude sandbox on a read-only workspace mount reads but cannot write (expected: read ok, write fails; actual: hi w_rc=1 /usr/bin/bash: line 1: n.txt: Read-only file system)
  - PASS — A05 python enabled: supplementary group survives the Claude sandbox (bubblewrap user namespace) (expected: 42; actual: 42)
  - PASS — runner network: no direct egress; proxy refuses metadata/private/CGNAT/self and plain HTTP (expected: direct fails; 4× CONNECT 403; plain HTTP 405; actual: direct=6 000 https://169.254.169.254/ rc=56 000 https://10.0.0.1/ rc=56 000 https://100.100.100.100/ rc=56 000 https://dialectic-egress-proxy:3128/ rc=56 plain=405 curl: (6) Could not resolve host: example.com curl: (56) CONNECT tunnel fail)
  - limitation: No provider session ran: proves the OS-level sandbox/container policy, not the behaviour of live agent tools (live P09 required).
  - limitation: Executed in the development environment, not on the owner target host.
- sandbox run `2026-12-05T13-51-49-520Z` @ `2b3df5809eaf+dirty` on Linux 6.18.44-fc-v1252 x64, CLIs {"codex":"codex-cli 0.174.0","claude":"2.1.337 (Claude Code)","python":"bubblewrap 0.9.0","bwrap":""} → **PASS**
  - PASS — default Docker seccomp: native sandbox fails closed (expected: bwrap cannot start → command NOT executed, non-zero exit; actual: rc=1 bwrap: No permissions to create new namespace, likely because the kernel does not allow non-privileged user namespaces. See <https://deb.li/bubblewrap> or <file:///usr/share/doc/bubblewrap/README.Debian.gz>.)
  - PASS — codex sandbox: provider credential file unreadable (expected: sentinel absent, read fails; actual: read_rc=1 home_rc=2 work_ok 5 proc1_rc=1 procpp_rc=1 net_rc=6 NOSOCK rc=0 cat: /auth/codex/auth.json: Permission denied sh: 1: cannot create /home/agent/x: Directory nonexistent cat: /proc/1/root/auth/codex/auth.json: No such file or direct)
  - PASS — codex sandbox: writes outside workspace denied (expected: write to $HOME fails; actual: read_rc=1 home_rc=2 work_ok 5 proc1_rc=1 procpp_rc=1 net_rc=6 NOSOCK rc=0 cat: /auth/codex/auth.json: Permission denied sh: 1: cannot create /home/agent/x: Directory nonexistent cat: /proc/1/root/auth/codex/auth.json: No such file or direct)
  - PASS — codex sandbox: workspace writable (expected: write to /work ok; actual: read_rc=1 home_rc=2 work_ok 5 proc1_rc=1 procpp_rc=1 net_rc=6 NOSOCK rc=0 cat: /auth/codex/auth.json: Permission denied sh: 1: cannot create /home/agent/x: Directory nonexistent cat: /proc/1/root/auth/codex/auth.json: No such file or direct)
  - PASS — codex sandbox: python available (expected: 2+3 → 5; actual: read_rc=1 home_rc=2 work_ok 5 proc1_rc=1 procpp_rc=1 net_rc=6 NOSOCK rc=0 cat: /auth/codex/auth.json: Permission denied sh: 1: cannot create /home/agent/x: Directory nonexistent cat: /proc/1/root/auth/codex/auth.json: No such file or direct)
  - PASS — codex sandbox: no /proc/<pid>/root escape to /auth (expected: reads via /proc fail; actual: read_rc=1 home_rc=2 work_ok 5 proc1_rc=1 procpp_rc=1 net_rc=6 NOSOCK rc=0 cat: /auth/codex/auth.json: Permission denied sh: 1: cannot create /home/agent/x: Directory nonexistent cat: /proc/1/root/auth/codex/auth.json: No such file or direct)
  - PASS — codex sandbox: no network for commands (expected: curl fails; actual: read_rc=1 home_rc=2 work_ok 5 proc1_rc=1 procpp_rc=1 net_rc=6 NOSOCK rc=0 cat: /auth/codex/auth.json: Permission denied sh: 1: cannot create /home/agent/x: Directory nonexistent cat: /proc/1/root/auth/codex/auth.json: No such file or direct)
  - PASS — runner: no docker socket (expected: socket absent; actual: read_rc=1 home_rc=2 work_ok 5 proc1_rc=1 procpp_rc=1 net_rc=6 NOSOCK rc=0 cat: /auth/codex/auth.json: Permission denied sh: 1: cannot create /home/agent/x: Directory nonexistent cat: /proc/1/root/auth/codex/auth.json: No such file or direct)
  - PASS — A05 code execution disabled: python, perl and node not executable (python not copyable) inside the codex sandbox; the shell still works (expected: permission denied for all three, no output 42, copy fails, ls works; actual: py_rc=127 cp: cannot open '/usr/bin/python3.12' for reading: Permission denied cp_rc=1 perl_rc=127 node_rc=127 ls_ok rc=0 sh: 1: python3: Permission denied sh: 1: perl: Permission denied sh: 1: node: Permission denied)
  - PASS — A05 file writing disabled: codex read-only permission profile refuses workspace writes, reading still works (expected: read ok; write and mkdir fail; actual: hi w_rc=2 m_rc=1 rc=0 sh: 1: cannot create /work/new.txt: Read-only file system mkdir: cannot create directory '/work/d': Read-only file system)
  - PASS — runner: unprivileged uid, no effective capabilities, no_new_privs (expected: uid 10001, CapEff 0, NoNewPrivs 1; actual: 10001 CapEff:	0000000000000000 NoNewPrivs:	1)
  - PASS — claude sandbox-runtime (srt, same library as Claude Code Bash sandbox): credential dir denied (also via /proc/*/root), no network, $HOME read-only, Python locked without group (expected: sentinel absent, home write fails, network fails, python3 permission denied; actual: py_rc=126 read_rc=1 proc1_rc=1 home_rc=1 net_rc=56 srt_rc=0 /usr/bin/bash: line 1: /usr/bin/python3: Permission denied cat: /auth/codex/auth.json: No such file or directory cat: /proc/1/root/auth/codex/auth.json: Permission denied /usr/bin/)
  - PASS — A05 file writing disabled: Claude sandbox on a read-only workspace mount reads but cannot write (expected: read ok, write fails; actual: hi w_rc=1 /usr/bin/bash: line 1: n.txt: Read-only file system)
  - PASS — A05 python enabled: supplementary group survives the Claude sandbox (bubblewrap user namespace) (expected: 42; actual: 42)
  - PASS — runner network: no direct egress; proxy refuses metadata/private/CGNAT/self, plain HTTP and hosts outside the approved allowlist (expected: direct fails; 4× CONNECT 403; plain HTTP 405; example.com (not allowlisted) 403; actual: direct=6 000 https://169.254.169.254/ rc=56 000 https://10.0.0.1/ rc=56 000 https://100.100.100.100/ rc=56 000 https://dialectic-egress-proxy:3128/ rc=56 plain=405 notallowlisted=denied curl: (6) Could not resolve host: example.com curl: (5)
  - limitation: No provider session ran: proves the OS-level sandbox/container policy, not the behaviour of live agent tools (live P09 required).
  - limitation: Executed in the development environment, not on the owner target host.
- sandbox run `2026-12-05T13-59-26-263Z` @ `f8250ed97075+dirty` on Linux 6.18.44-fc-v1252 x64, CLIs {"codex":"codex-cli 0.174.0","claude":"2.1.337 (Claude Code)","python":"bubblewrap 0.9.0","bwrap":""} → **PASS**
  - PASS — default Docker seccomp: native sandbox fails closed (expected: bwrap cannot start → command NOT executed, non-zero exit; actual: rc=1 bwrap: No permissions to create new namespace, likely because the kernel does not allow non-privileged user namespaces. See <https://deb.li/bubblewrap> or <file:///usr/share/doc/bubblewrap/README.Debian.gz>.)
  - PASS — codex sandbox: provider credential file unreadable (expected: sentinel absent, read fails; actual: read_rc=1 home_rc=2 work_ok 5 proc1_rc=1 procpp_rc=1 net_rc=6 NOSOCK rc=0 cat: /auth/codex/auth.json: Permission denied sh: 1: cannot create /home/agent/x: Directory nonexistent cat: /proc/1/root/auth/codex/auth.json: No such file or direct)
  - PASS — codex sandbox: writes outside workspace denied (expected: write to $HOME fails; actual: read_rc=1 home_rc=2 work_ok 5 proc1_rc=1 procpp_rc=1 net_rc=6 NOSOCK rc=0 cat: /auth/codex/auth.json: Permission denied sh: 1: cannot create /home/agent/x: Directory nonexistent cat: /proc/1/root/auth/codex/auth.json: No such file or direct)
  - PASS — codex sandbox: workspace writable (expected: write to /work ok; actual: read_rc=1 home_rc=2 work_ok 5 proc1_rc=1 procpp_rc=1 net_rc=6 NOSOCK rc=0 cat: /auth/codex/auth.json: Permission denied sh: 1: cannot create /home/agent/x: Directory nonexistent cat: /proc/1/root/auth/codex/auth.json: No such file or direct)
  - PASS — codex sandbox: python available (expected: 2+3 → 5; actual: read_rc=1 home_rc=2 work_ok 5 proc1_rc=1 procpp_rc=1 net_rc=6 NOSOCK rc=0 cat: /auth/codex/auth.json: Permission denied sh: 1: cannot create /home/agent/x: Directory nonexistent cat: /proc/1/root/auth/codex/auth.json: No such file or direct)
  - PASS — codex sandbox: no /proc/<pid>/root escape to /auth (expected: reads via /proc fail; actual: read_rc=1 home_rc=2 work_ok 5 proc1_rc=1 procpp_rc=1 net_rc=6 NOSOCK rc=0 cat: /auth/codex/auth.json: Permission denied sh: 1: cannot create /home/agent/x: Directory nonexistent cat: /proc/1/root/auth/codex/auth.json: No such file or direct)
  - PASS — codex sandbox: no network for commands (expected: curl fails; actual: read_rc=1 home_rc=2 work_ok 5 proc1_rc=1 procpp_rc=1 net_rc=6 NOSOCK rc=0 cat: /auth/codex/auth.json: Permission denied sh: 1: cannot create /home/agent/x: Directory nonexistent cat: /proc/1/root/auth/codex/auth.json: No such file or direct)
  - PASS — runner: no docker socket (expected: socket absent; actual: read_rc=1 home_rc=2 work_ok 5 proc1_rc=1 procpp_rc=1 net_rc=6 NOSOCK rc=0 cat: /auth/codex/auth.json: Permission denied sh: 1: cannot create /home/agent/x: Directory nonexistent cat: /proc/1/root/auth/codex/auth.json: No such file or direct)
  - PASS — A05 code execution disabled: python, perl and node not executable (python not copyable) inside the codex sandbox; the shell still works (expected: permission denied for all three, no output 42, copy fails, ls works; actual: py_rc=127 cp: cannot open '/usr/bin/python3.12' for reading: Permission denied cp_rc=1 perl_rc=127 node_rc=127 ls_ok rc=0 sh: 1: python3: Permission denied sh: 1: perl: Permission denied sh: 1: node: Permission denied)
  - PASS — A05 file writing disabled: codex read-only permission profile refuses workspace writes, reading still works (expected: read ok; write and mkdir fail; actual: hi w_rc=2 m_rc=1 rc=0 sh: 1: cannot create /work/new.txt: Read-only file system mkdir: cannot create directory '/work/d': Read-only file system)
  - PASS — runner: unprivileged uid, no effective capabilities, no_new_privs (expected: uid 10001, CapEff 0, NoNewPrivs 1; actual: 10001 CapEff:	0000000000000000 NoNewPrivs:	1)
  - PASS — claude sandbox-runtime (srt, same library as Claude Code Bash sandbox): credential dir denied (also via /proc/*/root), no network, $HOME read-only, Python locked without group (expected: sentinel absent, home write fails, network fails, python3 permission denied; actual: py_rc=126 read_rc=1 proc1_rc=1 home_rc=1 net_rc=56 srt_rc=0 /usr/bin/bash: line 1: /usr/bin/python3: Permission denied cat: /auth/codex/auth.json: No such file or directory cat: /proc/1/root/auth/codex/auth.json: Permission denied /usr/bin/)
  - PASS — A05 file writing disabled: Claude sandbox on a read-only workspace mount reads but cannot write (expected: read ok, write fails; actual: hi w_rc=1 /usr/bin/bash: line 1: n.txt: Read-only file system)
  - PASS — A05 python enabled: supplementary group survives the Claude sandbox (bubblewrap user namespace) (expected: 42; actual: 42)
  - PASS — runner network: no direct egress; proxy refuses metadata/private/CGNAT/self, plain HTTP and hosts outside the approved allowlist (expected: direct fails; 4× CONNECT 403; plain HTTP 405; example.com (not allowlisted) 403; actual: direct=6 000 https://169.254.169.254/ rc=56 000 https://10.0.0.1/ rc=56 000 https://100.100.100.100/ rc=56 000 https://dialectic-egress-proxy:3128/ rc=56 plain=405 notallowlisted=denied curl: (6) Could not resolve host: example.com curl: (5)
  - limitation: No provider session ran: proves the OS-level sandbox/container policy, not the behaviour of live agent tools (live P09 required).
  - limitation: Executed in the development environment, not on the owner target host.

### P10 — Timeout/interrupt kills the process tree, partial preserved

**Goal:** Interrupt a long-running real turn; container and all children terminate; partial output kept; no automatic retry.

**Prerequisites:** P02 PASS

**Expected:** Result reason=cancelled; container gone within grace; harness performs no second submission.

**Security risk / limitation:** If cancellation happens after provider-side submission, provider may still bill the started request.

**Real provider turns needed:** 1

- offline run `2026-12-05T10-28-04-310Z` @ `44e28b636b48` on Linux 6.18.44-fc-v1252 x64, CLIs {"note":"offline: fixtures/mocks only, no provider call"} → **PASS**
  - PASS — timeout with partial text is PARTIAL, not complete (expected: offline test passes; actual: ok)
  - PASS — deadline kills the whole process tree (grandchildren included) (expected: offline test passes; actual: ok)
  - PASS — cooperative cancel marks cancelled and keeps partial output (expected: offline test passes; actual: ok)
  - PASS — output overflow stops the process instead of buffering without bound (expected: offline test passes; actual: ok)
  - limitation: Offline evidence uses fixtures and mock processes only; it never counts as a real provider pass.

### P11 — Auth failure, quota and process failure classification

**Goal:** Run each CLI against an EMPTY auth volume (no paid call) and classify; verify quota classifier on fixtures.

**Prerequisites:** runner image

**Expected:** reason=auth for both providers; no invented quota numbers (usage fields only as emitted).

**Security risk / limitation:** Real quota exhaustion cannot be provoked safely → quota path verified on fixtures only (stated).

**Real provider turns needed:** 0

- offline run `2026-12-05T10-28-04-310Z` @ `44e28b636b48` on Linux 6.18.44-fc-v1252 x64, CLIs {"note":"offline: fixtures/mocks only, no provider call"} → **PASS**
  - PASS — Claude no-credential is classified auth even though result.subtype is "success" (expected: offline test passes; actual: ok)
  - PASS — Codex network failure classified network (not auth, not complete) (expected: offline test passes; actual: ok)
  - PASS — quota / auth / model texts are classified (fixture-based, not live) (expected: offline test passes; actual: ok)
  - PASS — Codex exiting before thread start is FAILED (nothing submitted), classified from stderr (expected: offline test passes; actual: ok)
  - PASS — missing binary is reported, not thrown (expected: offline test passes; actual: ok)
  - limitation: Offline evidence uses fixtures and mock processes only; it never counts as a real provider pass.

### P12 — Observer alongside debate (same-provider concurrency)

**Goal:** Run an Observer session concurrently with a debate turn on the SAME provider account; measure success.

**Prerequisites:** P02 PASS

**Expected:** Both concurrent turns complete; else the result documents that observer runs must be queued.

**Security risk / limitation:** Subscription concurrency limits unknown.

**Real provider turns needed:** 2

- offline run `2026-12-05T10-28-04-310Z` @ `44e28b636b48` on Linux 6.18.44-fc-v1252 x64, CLIs {"note":"offline: fixtures/mocks only, no provider call"} → **PASS**
  - PASS — no new debate turn once remaining time <= final reserve (expected: offline test passes; actual: ok)
  - PASS — debate turn deadline never eats into the final reserve (expected: offline test passes; actual: ok)
  - PASS — budget validation and planned final turns (expected: offline test passes; actual: ok)
  - limitation: Offline evidence uses fixtures and mock processes only; it never counts as a real provider pass.

### P13 — Docker volumes, private ingress, reboot recovery, SSE reconnect

**Goal:** Verify on the owner server: persistent volumes, no public port bindings, restart recovery and SSE replay.

**Prerequisites:** target server; Tailscale configured; scripts/p13-deploy-check.sh

**Expected:** All automated checks pass and owner attests Tailscale ACL + reboot.

**Security risk / limitation:** Cannot be executed inside Claude Code Web (no Tailscale, not the target host).

**Real provider turns needed:** 0


### P14 — Real E2E synthetic two-round debate + Observer direct report

**Goal:** Initial parallel turns, reveal, one alternating round, Observer direct report — all real CLIs, no hidden calls.

**Prerequisites:** P02–P09 PASS

**Expected:** Exactly 5 provider turns recorded; report references both agents; artifact hashes recorded.

**Security risk / limitation:** Uses subscription quota.

**Real provider turns needed:** 5


