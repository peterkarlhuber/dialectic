# Owner acceptance guide (Peter)

Your steps only, in order. Everything else is done. Each step says what it costs and what "good" looks like.
If a step fails, stop and send the printed output (it never contains tokens).

Every `scripts/dialectic.sh` step ends with a clear exit code (`echo $?` right after it): **0** = fully succeeded,
**1** = error or failed check, **3** = live gates skipped (that is *not* a success), **4** = app running but not
ready for agent turns (no valid security clearance). `scripts/dialectic.sh all` stops at the first step that is not 0.
Every step can be repeated: `deploy/.env`, your data, sign-ins and the database are kept.

You need: your Linux server (AMD64 or ARM64) with Docker Engine ≥ 24, Docker Compose ≥ 2.20, Node.js 22, Git and
Tailscale (signed in). Your ChatGPT and Claude subscriptions. About 60–90 minutes in total.

## 1. Get the code (2 min)
```sh
sudo mkdir -p /srv/dialectic && sudo chown "$USER" /srv/dialectic
git clone https://github.com/peterkarlhuber/dialectic /srv/dialectic/app && cd /srv/dialectic/app
```

## 2. Install (10–20 min, no provider call)
```sh
scripts/dialectic.sh install
```
Builds the images, loads the runner AppArmor profile (Ubuntu/Debian; asks for sudo), creates the two credential
volumes, the private runner network and `deploy/.env` (from your Tailscale name and login).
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
(`DIALECTIC_LIVE=1 npm run poc -- live-test --gate P09 --i-authorize-live-calls`) and re-import the clearance.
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
`DIALECTIC_OBSERVER_PARALLEL=0` in `deploy/.env` and run step 5 again: the Observer then runs between debate turns.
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
clearance from your P09 evidence and publishes it inside your tailnet with Tailscale Serve (never Funnel).
Good: exit 0, `security clearance granted`, `app running and ready.`, and the printed `https://<host>.<tailnet>.ts.net`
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
**Usage & Costs (rc.3):** after these discussions open *Usage & Costs* → *Today*. Good: the call count matches the
turns you saw (agents, Observer, reviews), tokens are shown (not "not available") for both providers, a resumed
agent turn is not much larger than the first one (no double counting), subscription roles show no cost, and the
report shows "Usage for this version". If a role uses an API key: compare the cost with the provider console
(Claude: "reported"; OpenAI: "estimated"). Export CSV once and check it contains no prompt text.
**Usage correctness checks (rc.4, optional, ~3 small extra turns):** these confirm the CLI semantics listed in
`docs/USAGE_AND_COSTS.md` → "Assumptions to verify live" (L-U1–L-U8). (a) In a running discussion press *Pause*
while an agent is working (cancels the call), then *Resume*: the next call of that agent shows "not available" with
"N-call total …" in the call log, and the page notice says the calls are "only known together" — never a large
single-call number. (b) For an API-key role, compare the period total plus the "not attributable" amount with the
provider console for that day. (c) Totals marked "≥" must be at most the console figure. Report anything that
contradicts the table so the assumption can be corrected; do not run paid calls beyond what you authorise.

## 8. Backup and restore rehearsal (10 min)
Settings → *Create backup now*. Then follow `BACKUP_RESTORE_GUIDE.md` → "Verified restore" (restore into an empty staging
directory and open it). Good: the restored copy shows your discussions.

## 9. Decide
* Read `RELEASE_READINESS.md` (open risks) and `KNOWN_LIMITATIONS.md`.
* Tell Claude in the project thread: **"Abnahme erteilt"** (or what failed). Claude then records your acceptance
  per requirement, marks live tests PASS only where your evidence shows it, and tags `v1.0.0`.

Nothing in steps 1–8 sends data anywhere except to OpenAI and Anthropic through their official CLIs, and to
websites the agents look up when you allow web access for a discussion. Fetches from the runner reach only hosts on the approved research
allowlist (`DIALECTIC_EGRESS_ALLOW_HOSTS` in `deploy/.env`, default: the two providers plus encyclopedias, arXiv,
DOI/Crossref, PubMed, OEIS, Wolfram, StackExchange/MathOverflow, GitHub, python.org and major publishers); the
providers' own web search tools (Claude WebSearch, Codex web search) run on the provider side and are not limited by it.
