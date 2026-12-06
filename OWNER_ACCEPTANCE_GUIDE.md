# Owner acceptance guide (Peter)

Your steps only, in order. Everything else is done. Each step says what it costs and what "good" looks like.
If a step fails, stop and send the printed output (it never contains tokens).

Every `scripts/dialectic.sh` step ends with a clear exit code (`echo $?` right after it): **0** = fully succeeded,
**1** = error or failed check, **3** = live gates skipped (that is *not* a success), **4** = app running but not
ready for agent turns (no valid security clearance). `scripts/dialectic.sh all` stops at the first step that is not 0.
Every step can be repeated: `~/docker/dialectic/.env`, your data, sign-ins and the database are kept.
All `scripts/dialectic.sh` commands run in `~/src/dialectic`; the layout is described in `INSTALLATION_GUIDE.md`.

You need: your Linux server (AMD64 or ARM64) with Docker Engine ≥ 24, Docker Compose ≥ 2.20, Git and Tailscale
(signed in) — no Node.js, no npm, nothing via apt. Your ChatGPT and Claude subscriptions. About 60–90 minutes in total.

## 1. Get the code (2 min)
```sh
mkdir -p ~/src && git clone git@github.com:peterkarlhuber/dialectic.git ~/src/dialectic && cd ~/src/dialectic
```

## 2. Install (10–20 min, no provider call)
```sh
docker build -t dialectic-app:local -f deploy/Dockerfile.app .
scripts/build-runner.sh   # = docker build -t dialectic-runner:poc …, skipped when Dockerfile.runner is unchanged
docker build -t dialectic-runner:srt-test -f poc/docker/Dockerfile.srt-test poc/docker   # test-only, after the runner image
docker build -t dialectic-harness:local -f poc/docker/Dockerfile.harness poc/docker
scripts/dialectic.sh install          # optional: install --with-apparmor (see below)
```
Builds the four images (app, runner, test-only srt-test, harness), creates `~/docker/dialectic/` (`docker-compose.yml`, `.env` from your Tailscale name and login,
`data/`), the two credential volumes, the private runner network and the egress proxy. By default nothing is written
to the host. On Ubuntu/Debian (AppArmor) the runner sandbox then cannot start and step 4 fails (fail closed): load the
runner profile by hand (`DEPLOYMENT_GUIDE.md` → *AppArmor*) or use `install --with-apparmor` (asks for sudo once).
Good: ends with `install complete`. Running it again changes nothing.

## 3. Sign in to both providers (5 min, no paid call)
```sh
scripts/dialectic.sh login
```
Official sign-ins only: Codex shows a device code for your **ChatGPT** account; Claude Code shows a link for your
**claude.ai** account. Tokens stay in the Docker volumes; Dialectic never reads or shows them.
Good: both sign-ins end without an error; running `login` again says "already signed in" for both.

**Optional — API keys (rc.2).** Only if a role should use an API key instead of a subscription: after step 5 open
Settings → Provider connections, store the key (OpenAI `sk-…`, Anthropic `sk-ant-…`), then run P09 again
(`DIALECTIC_LIVE=1 scripts/dialectic.sh harness live-test --gate P09 --i-authorize-live-calls`) and re-import the clearance.
P09 then tests that path too (the forced login method must refuse the other credential; no key may appear in any
event). API turns are billed by the provider. Without this, API paths stay blocked — subscriptions keep working.
Good: Settings shows the path as connected; Status lists it; a discussion with that role starts.

## 4. Run the proof of concept (20–40 min, ≈26 small turns on your subscriptions)
```sh
scripts/dialectic.sh poc
```
First the offline sandbox checks (must be 15× PASS, otherwise it stops), then it **asks** before starting the live
gates (answering "no" ends with exit 3: nothing verified).
Good: exit 0; P01–P10, P12, P14 show PASS; `evidence/poc/REPORT.md` is written; the P13 check shows PASS for ports,
volumes and "no Tailscale Funnel". Any FAIL ends with exit 1 and the release stays blocked.
**P05/P12** also decide whether a sign-in path may run two sessions at once; if not, list it in
`DIALECTIC_SERIAL_CREDENTIALS` (e.g. `openai:subscription`). **P12** decides the Observer mode: it runs two sessions of your subscriptions at the same time. PASS → the Observer
works in parallel with the debate (default). If P12 shows that your plan refuses parallel sessions, set
`DIALECTIC_OBSERVER_PARALLEL=0` in `~/docker/dialectic/.env` and run step 5 again: the Observer then runs between debate turns.
Then send the evidence back (only the JSON summaries and the report: the PoC test prompts and answers, no credentials; raw event captures stay on the server):
```sh
git checkout -b owner-evidence && git add -f evidence/poc/live-*/*.json evidence/poc/REPORT.md \
  && git commit -m "Owner live evidence" && git push -u origin owner-evidence
```

## 5. Start the app (5 min)
```sh
scripts/dialectic.sh up
```
Asks once for your Dialectic passphrase (≥ 12 characters), starts the app on 127.0.0.1 only, imports the security
clearance from your P09 evidence and prints the Tailscale command. Publish it in your tailnet by hand (never Funnel):
```sh
sudo tailscale serve --bg --https=443 http://127.0.0.1:8787
```
Good: exit 0, `security clearance granted`, `app running and ready.`, and `https://<host>.<tailnet>.ts.net`
opens the sign-in page. Exit 4 means the app runs but agent turns stay blocked (no valid clearance).
If the clearance is refused, the message says what differs (for example: the image was rebuilt after the PoC);
re-run step 4, then step 5.

## 6. Check privacy of the server (5 min)
1. Tailscale admin console → Access controls: only your own user may reach this machine.
2. Reboot the server, then: `scripts/dialectic.sh status` → app healthy, clearance valid, P13 checks PASS.

## 7. Real end-to-end use (20–40 min)
In the app: **Setup → Run checks** (all green) → save defaults. Then one *Quick* discussion each in two different
profiles (for example mathematics and research). For one of them also: send a message to one agent, End, read the
reviewed report, export PDF and ZIP, reopen it once, and create one branch.
Good: both reports are labelled "Reviewed by Analyst and Explorer", exports open, nothing shows "BLOCKED".
**Parallel Observer (F-031):** in one discussion with Observer cadence "every round", watch the notebook sidebar
during the debate. Good: "Observer is updating the notebook in the background — the discussion continues." appears
while an Analyst/Explorer turn is running at the same time, and the notebook version rises without the debate waiting.
(With `DIALECTIC_OBSERVER_PARALLEL=0` the update runs between turns instead.)
**Usage & Costs:** after these discussions open *Usage & Costs* → *Today*. Good: the call count matches the turns
you saw (agents, Observer, reviews), tokens are shown (not "not available") for both providers, subscription roles show
no cost, and the report shows "Usage for this version". Export CSV once and check it contains no prompt text.
Do **not** judge the size of a call by eye: a later call of the same agent can legitimately use far more tokens than
the first, because its context grows. Instead compare the values the CLIs actually reported with the stored records:

    scripts/dialectic.sh usage-check            # all calls; or: usage-check 2026-12-20T00:00:00Z

It prints one line per call: `cli_input/cli_output` = the session total the CLI reported for that call,
`stored_input/stored_output` = what Dialectic recorded as the call's own usage, `span_*` = a total that is only known
for several calls together, and `check` = `ok` (the record follows exactly from the reported totals), `mismatch`
(exit code 1: report it), `no_usage` (the CLI reported nothing) or `not_derivable` (no usable earlier total, nothing
recorded). Read-only; it sends nothing anywhere.
**Limit:** `usage-check` only proves the **internal consistency** of the recording (the stored records follow correctly from what the CLI reported). It is **not** independent evidence that the CLI totals are really cumulative, nor of the actual API billing: those need the plausibility checks below (e.g. `cli_output` never decreasing, answer length) and, for API keys, the provider console or invoice.

**Usage live checks L-U1–L-U8** (assumptions from `docs/USAGE_AND_COSTS.md`; no extra paid calls are needed — use the
discussions above). Record each one as **PASS**, **FAIL**, **NOT RUN** or **NOT OBSERVABLE** (the situation did not
occur). *Required* = for every provider and sign-in you actually use; *optional* = only if you choose to use that
path (for example an API key you do not otherwise use). Never provoke provider outages, quota exhaustion or model
rerouting for these checks.

| ID | Required? | Check | PASS when | FAIL when |
|---|---|---|---|---|
| L-U1 | Required for OpenAI (Codex) | `usage-check`, Analyst/Codex lines of one `session` | `cli_output` never decreases within the session, every resumed line is `ok`, and `stored_output` is of the order of that call's visible answer (plus reasoning) | a `mismatch`, or `cli_output` drops within a session without a context-window overflow |
| L-U2 | Required for Anthropic (Claude) | same, Claude lines of one `session` | same as L-U1; with an API key also: the day's total roughly matches the Console | same as L-U1 |
| L-U3 | Optional | *Pause* while an agent works (cancels the call), then *Resume* | the next call of that agent shows "not available" with an "N-call total"; for Claude the page notice calls that total a lower bound | a large single-call number or a total without marker |
| L-U4 | Required (observe only) | `usage-check` after a long discussion | no `mismatch`; `not_derivable` only right after a Codex context-window overflow (or in a session that started before this release) | a `mismatch`, or `not_derivable` without such a cause |
| L-U5 | Optional (OpenAI API key) | one API-key Codex call vs. the OpenAI usage dashboard | input tokens agree (cache writes inside input) | they disagree |
| L-U6 | Required if web access is allowed and Codex is used | web-enabled discussion: web searches in the call log vs. the searches shown in the discussion | counts agree (API key: also the dashboard) | counts disagree |
| L-U7 | Optional (Anthropic API key) | one API-key Claude call vs. the Console | the cost is shown without "≥"/"≈" and agrees with the Console | it disagrees |
| L-U8 | Observe only | only if a "model rerouted" note appears | the call shows its cost as not available with that note | rerouted call priced with the configured model |

Cost markers when comparing with a provider console (API key only): an amount without marker has a complete calculation basis but is not a verified bill — it should agree closely; "≥" must
be **at most** the console figure; "≈" (incomplete price basis) may be off in **either** direction — note the size of
the difference. Report the result table, and anything that contradicts it, in the project thread; do not run paid
calls beyond what you authorise.

## 8. Backup and restore rehearsal (10 min)
Settings → *Create backup now*. Then follow `BACKUP_RESTORE_GUIDE.md` → "Verified restore" (restore into an empty staging
directory and open it). Good: the restored copy shows your discussions.

## 9. Decide
* Read `RELEASE_READINESS.md` (open risks) and `KNOWN_LIMITATIONS.md`.
* Tell Claude in the project thread: **"Abnahme erteilt"** (or what failed). Claude then records your acceptance
  per requirement, marks live tests PASS only where your evidence shows it, and tags `v1.0.0`.

Nothing in steps 1–8 sends data anywhere except to OpenAI and Anthropic through their official CLIs, and to
websites the agents look up when you allow web access for a discussion. Fetches from the runner reach only hosts on the approved research
allowlist (`DIALECTIC_EGRESS_ALLOW_HOSTS` in `~/docker/dialectic/.env`, default: the two providers plus encyclopedias, arXiv,
DOI/Crossref, PubMed, OEIS, Wolfram, StackExchange/MathOverflow, GitHub, python.org and major publishers); the
providers' own web search tools (Claude WebSearch, Codex web search) run on the provider side and are not limited by it.
