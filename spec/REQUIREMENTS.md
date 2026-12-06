# Functional requirements (84 + 8 addendum)
All mandatory by V1.0. Earliest complete target phase listed; partial V0.1 scope explicitly identified. Each acceptance test is required, not yet executed.

### F-001 — Free prompt
Decision: UJ-01 | target V0.1 | AT-001

Accept nonblank arbitrary text without mandatory fields; preserve exact original; blank with no files rejected.

### F-002 — Attachments and file-only discussion
Decision: UJ-04 | target V0.1 | AT-002

Upload PDF MD TXT CSV XLSX DOCX JSON code and images; validate size/type; file-only accepted; original bytes unchanged; unsupported extraction identified.

### F-003 — Profiles
Decision: UJ-04 | target V0.1 | AT-003

Auto and six selectable profiles; Auto sends topic adaptation instructions without extra classifier; chosen profile persisted.

### F-004 — Optional goals constraints language
Decision: UJ-04 | target V0.1 | AT-004

All optional values included in immutable brief; output language independent of UI.

### F-005 — Models and effort
Decision: UJ-05 | target V0.1 | AT-005

Select only verified capabilities per CLI; unsupported pair rejected before start; no silent substitution.

### F-006 — Editable system prompts
Decision: UJ-05 | target V0.1 | AT-006

Version, preview, reset and snapshot per role; edits cannot weaken enforced policy.

### F-007 — Independent start
Decision: UJ-06 | target V0.1 | AT-007

Default parallel independent initial turns; neither sees peer output/files until both committed; optional sequential mode; first round counted once.

### F-008 — Alternating debate
Decision: UJ-06 | target V0.1 | AT-008

After reveal one Analyst then one Explorer turn per round; no overlapping debate turns.

### F-009 — Native planning tools
Decision: UJ-05 | target V0.1 | AT-009

CLI determines research steps; application stores real emitted plan/tool events, no fabricated progress.

### F-010 — Web and website access
Decision: UJ-05 | target V0.1 | AT-010

Read-only research on approved public endpoints with permission; disable means blocked; demonstrate actual fetch/search in PoC.

### F-011 — Python experiments
Decision: UJ-05 | target V0.1 | AT-011

Run bounded Python calculation in isolated workspace; capture exit status and output.

### F-012 — Result files
Decision: UJ-07 | target V0.1 | AT-012

Create output only in permitted workspace; peer can read explicitly published versions and verify them.

### F-013 — Persistent sessions
Decision: UJ-06 | target V0.1 | AT-013

Store provider native IDs; resume verified or reconstruct from saved context with visible discontinuity.

### F-014 — Streaming
Decision: UJ-07 | target V0.1 | AT-014

Display actual available output incrementally; reconnect replays by event ID without duplicate messages.

### F-015 — Modes
Decision: UJ-05 | target V0.1 | AT-015

Adaptive, fixed and manual selectable; manual requires explicit next turn; fixed does not end on recommendation.

### F-016 — Hard limits
Decision: UJ-05 | target V0.1 | AT-016

Round, active-time and resource limits enforced before and during subprocesses; reserve final budget; no agent extension.

### F-017 — Saved defaults
Decision: UJ-05 | target V0.1 | AT-017

Save explicit preferences and reuse/override for next session; session snapshot not changed by later defaults.

### F-018 — Neutral Observer
Decision: UJ-08 | target V0.1 | AT-018

Third separate CLI session; no debate turns; provider configurable using existing auth.

### F-019 — Raw event log
Decision: UJ-08 | target V0.1 | AT-019

Append available sanitized messages/tool events and lifecycle transitions with provenance; no hidden thought reconstruction.

### F-020 — Living notebook
Decision: UJ-08 | target V0.1 | AT-020

Produce versioned structured notebook with atomic updates and read-only snapshots.

### F-021 — Profile categories
Decision: UJ-08 | target V0.2 | AT-021

Render research/math/creative/innovation/audit/free categories from common types and labels.

### F-022 — Knowledge registers
Decision: UJ-08 | target V0.2 | AT-022

Stable typed entries for hypotheses ideas findings evidence and questions; searchable and linked.

### F-023 — Sources and evidence
Decision: UJ-08 | target V0.2 | AT-023

Distinguish mentioned/retrieved/claim-checked; evidence references actual events/artifacts; not equate retrieval with validation.

### F-024 — Disagreements
Decision: UJ-08 | target V0.2 | AT-024

Store attributed competing positions and unresolved state even if other points agreed.

### F-025 — Rejected ideas
Decision: UJ-08 | target V0.2 | AT-025

Rejected entries retained with reason and origin, not deleted or silently overwritten.

### F-026 — Position history
Decision: UJ-08 | target V0.2 | AT-026

Display old/new position and cited reason, original contribution immutable.

### F-027 — Stable IDs and provenance
Decision: UJ-08 | target V0.1 | AT-027

Every notebook item links to existing discussion/message/event/file IDs; invalid links rejected.

### F-028 — Historical notebook
Decision: UJ-08 | target V0.2 | AT-028

View previous snapshots exactly as recorded; current update cannot mutate past snapshot.

### F-029 — Search and pin
Decision: UJ-08 | target V0.2 | AT-029

Search within notebook and pin by stable ID; pin persists through revisions.

### F-030 — Observer cadence
Decision: UJ-08 | target V0.1 | AT-030

Every 1/2/3/5 completed rounds or final only; manual refresh; coalesce duplicates.

### F-031 — Async Observer
Decision: UJ-08 | target V0.1 | AT-031

Independent job on committed watermark; serialized per notebook; debate continues unless provider concurrency requires queuing.

### F-032 — User participation
Decision: UJ-09 | target V0.1 | AT-032

Add durable messages during run/pause; deliver at next safe turn; status visible.

### F-033 — Address agent
Decision: UJ-09 | target V0.2 | AT-033

Select both/Analyst/Explorer; targeted agent receives instruction, peer gets public context after isolation barrier.

### F-034 — Observer instruction
Decision: UJ-09 | target V0.2 | AT-034

Documentation-only instruction queued to Observer, not routed as debate task.

### F-035 — Notebook intervention
Decision: UJ-09 | target V0.2 | AT-035

Choose item and action deepen/challenge/verify/revisit/experiment; attach immutable item revision.

### F-036 — New files mid-run
Decision: UJ-09 | target V0.2 | AT-036

Stage validated immutable files; deliver at safe boundary; preserve earlier manifests.

### F-037 — Versioned direction
Decision: UJ-09 | target V0.2 | AT-037

Append new goal revision with author/time; both agents receive updated objective; original unchanged.

### F-038 — Persistent queue
Decision: UJ-09 | target V0.1 | AT-038

Message commit before ack; stable idempotency key and per-recipient state survive restart.

### F-039 — Withdraw queued
Decision: UJ-09 | target V0.2 | AT-039

Withdraw/edit only before delivery claim; race handled transactionally; audit retained.

### F-040 — Revision of instructions
Decision: UJ-09 | target V0.2 | AT-040

New revision references previous delivered instruction; past work not erased.

### F-041 — Pause interrupt resume end
Decision: UJ-09 | target V0.1 | AT-041

Pause at safe boundary, interrupt cancels process group and marks partial, resume restores checkpoint, end starts finalization.

### F-042 — Change limits
Decision: UJ-09 | target V0.1 | AT-042

Only authenticated user may extend limits; validate, persist audit event and effective boundary; no hidden reset.

### F-043 — Change cadence live
Decision: UJ-09 | target V0.2 | AT-043

New cadence applies to future committed rounds; no duplicate watermark updates.

### F-044 — Model/effort change
Decision: UJ-09 | target V0.2 | AT-044

At safe boundary use supported session change or new native session and explicit context continuity notice.

### F-045 — Profile-specific reports
Decision: UJ-10 | target V0.1 | AT-045

Final Markdown and structured metadata reflect brief/profile; handle no solution, incomplete work and uncertainty.

### F-046 — Summary and full report
Decision: UJ-10 | target V0.1 | AT-046

Both generated in same synthesis; consistent evidence status and original objective.

### F-047 — Independent reviews
Decision: UJ-10 | target V0.3 | AT-047

Both receive same draft hash and frozen dataset; reviews unaware of each other; no unbounded new debate.

### F-048 — Single revision cycle
Decision: UJ-10 | target V0.3 | AT-048

Observer applies or explains each review finding; exactly one automatic revision.

### F-049 — Optional direct synthesis
Decision: UJ-10 | target V0.3 | AT-049

User can disable review; status explicitly says not reviewed; V0.1 direct mode clearly marked.

### F-050 — Structured review findings
Decision: UJ-10 | target V0.3 | AT-050

IDs severity evidence references proposed change and disposition; invalid output safely handled.

### F-051 — Evidence and review status
Decision: UJ-10 | target V0.1 | AT-051

Report labels proposed/unverified/supported/contradicted and review status; no false validity or quality scores.

### F-052 — Remaining disagreements
Decision: UJ-10 | target V0.1 | AT-052

Report includes unresolved conflicting positions and limits with traceable references.

### F-053 — Idea provenance
Decision: UJ-10 | target V0.3 | AT-053

Distinguish existing literature, original user input and new discussion ideas; novelty not claimed without evidence.

### F-054 — Report revisions
Decision: UJ-10 | target V0.3 | AT-054

Store immutable prior published versions; targeted revision creates new version with reason.

### F-055 — HTML reader
Decision: UJ-10 | target V0.1 | AT-055

Safe responsive rendered report with headings, math, code, tables, links.

### F-056 — Document exports
Decision: UJ-10 | target V0.3 | AT-056

PDF DOCX MD JSON exports contain report metadata and correct content; verify openability, formulas and provenance; V0.1 MD/JSON.

### F-057 — ZIP research package
Decision: UJ-10 | target V0.3 | AT-057

Manifest with checksums, requested transcript notebook references artifacts and reports; no auth material or path traversal.

### F-058 — Library
Decision: UJ-11 | target V0.1 | AT-058

List owned discussions with status title profile date; open previous work after restart.

### F-059 — Full text search
Decision: UJ-11 | target V0.4 | AT-059

FTS5 indexes prompt messages notebook reports; test matching and deletion cleanup; V0.1 title search.

### F-060 — Organization
Decision: UJ-11 | target V0.4 | AT-060

Favorites tags filters and sort persisted and combinable.

### F-061 — Archive restore
Decision: UJ-11 | target V0.4 | AT-061

Archived records excluded by default, restorable without data loss.

### F-062 — Controlled deletion
Decision: UJ-11 | target V0.4 | AT-062

Explicit confirm and show affected snapshots/branches; no cascade to child discussions; clean index and files safely.

### F-063 — Reopen completed
Decision: UJ-11 | target V0.4 | AT-063

Explicit additional limits; previous reports and round counts preserved; new epoch/session recovery visible.

### F-064 — Branching
Decision: UJ-11 | target V0.4 | AT-064

Create fresh draft from parent version; new IDs, sessions, notebook and report.

### F-065 — Branch from item
Decision: UJ-11 | target V0.4 | AT-065

From hypothesis idea question finding rejected item or message; origin revision retained.

### F-066 — Selective context
Decision: UJ-11 | target V0.4 | AT-066

Minimal Relevant Complete presets plus custom items/files; review selected context before launch.

### F-067 — Immutable snapshots
Decision: UJ-11 | target V0.4 | AT-067

Parent later edit/deletion cannot mutate transferred snapshot; retained local copy and manifest.

### F-068 — Discovery map
Decision: UJ-11 | target V0.4 | AT-068

List and simple accessible tree of parent-child links, no graph DB; missing parent shown explicitly.

### F-069 — Backup restore
Decision: UJ-11 | target V0.4 | AT-069

Consistent DB+files snapshot, checksum and schema version; restore into empty staging and verify; secrets excluded.

### F-070 — Smart setup
Decision: UJ-02 | target V0.1 | AT-070

Guided environment connections preferences; errors actionable; no fake ready state.

### F-071 — CLI checks
Decision: UJ-02 | target V0.1 | AT-071

Check version auth Python workspace network capabilities and show verified/unknown/fail.

### F-072 — Official authentication
Decision: UJ-02 | target V0.1 | AT-072

Supported native login on server; no pasted tokens in UI, no automatic paid API fallback.

### F-073 — Discovery studio
Decision: UJ-03 | target V0.1 | AT-073

Central prompt with attachment, profiles and recent sessions, collapsible nav.

### F-074 — Research workspace
Decision: UJ-07 | target V0.1 | AT-074

Chronological main stream and toggleable notebook sidebar/mobile tab.

### F-075 — Rich rendering
Decision: UJ-07 | target V0.1 | AT-075

Sanitized Markdown tables fenced code and math; escape dangerous HTML and URL schemes.

### F-076 — Tool activities
Decision: UJ-07 | target V0.1 | AT-076

Expandable provider event summaries and errors; distinguish actual vs unavailable.

### F-077 — File/source views
Decision: UJ-07 | target V0.2 | AT-077

Session-scoped lists with safe preview/download and jump to originating turn.

### F-078 — Versioned artifacts
Decision: UJ-07 | target V0.2 | AT-078

Immutable content hash and parent version; no invisible overwrite; published peer access read-only.

### F-079 — Responsive
Decision: UJ-03 | target V0.1 | AT-079

320px mobile through desktop without horizontal page overflow; keyboard and touch navigation.

### F-080 — Theme
Decision: UJ-03 | target V0.1 | AT-080

Light dark system setting persisted; test contrast and non-color role identifiers.

### F-081 — Server execution
Decision: UJ-07 | target V0.1 | AT-081

Close browser/disconnect, server run continues within authorized limits; no reliance on client timers.

### F-082 — Reconnect
Decision: UJ-07 | target V0.1 | AT-082

SSE cursor replay and state snapshot after connection loss; no duplicates or lost committed turns.

### F-083 — System status
Decision: UJ-02 | target V0.1 | AT-083

Show capability, auth, quota, errors, pause, recovery and actionable details without leaking secrets.

### F-084 — Deployment
Decision: UJ-01 | target V0.1 | AT-084

Docker Compose on private Tailscale endpoint only; restart persistence, no public binding; verify ARM64/AMD64 support.


# Addendum 2026-12-05 — flexible agents and premium UI (owner decision; additions, F-001–F-084 unchanged)

### F-085 — Per-role agent choice
Decision: UJ-05 | target V1.0 | AT-085

Each of Analyst, Explorer and Observer independently chooses provider (OpenAI or Anthropic), sign-in method (subscription or API key), model and effort; all combinations allowed, including both debaters on one provider; debaters always keep separate native sessions, workspaces and initial positions; model and effort pass unchanged to the official CLI.

### F-086 — Provider connections
Decision: UJ-02 | target V1.0 | AT-086

Settings shows four sign-in paths (ChatGPT subscription, OpenAI API key, Claude subscription, Anthropic API key) with status; API keys are stored once server-side in a separate credential volume via stdin, never returned (4-character hint only), replaceable and removable; keys never in prompts, transcripts, exports, logs, tests, browser storage or agent-readable files; only the selected credential is mounted per turn; a subscription-only install needs no key.

### F-087 — No billing substitution
Decision: UJ-05 | target V1.0 | AT-087

No automatic switch between subscription and API in either direction, no provider or model substitution, no paid automatic retry; the CLI login method is forced per turn; quota, credit and invalid-key errors block with a clear message; API billing per role is visible before start.

### F-088 — Clearance per sign-in path
Decision: UJ-02 | target V1.0 | AT-088

Live gate P09 covers every sign-in path in use; the security clearance lists the tested paths and a turn over an untested path is refused.

### F-089 — Credential concurrency
Decision: UJ-07 | target V1.0 | AT-089

Sign-in paths that cannot run two sessions at once (P05/P12) are serialized in a simple FIFO queue; otherwise turns run in parallel; the reveal barrier is unchanged.

### F-090 — Personal defaults and swap
Decision: UJ-05 | target V1.0 | AT-090

Personal defaults per role (provider, sign-in, model, effort) feed new drafts; one action swaps the Analyst and Explorer configuration; existing installations and stored configs default to subscription; provider and sign-in are frozen at start and history keeps the agents used.

### F-091 — Premium design system
Decision: UJ-01 | target V1.0 | AT-091

Calm research design: local Inter, light/dark, role colours bound to roles (Analyst #16856C, Explorer #BD8464, Observer #6584BD), professional Markdown, formulas and tables, dedicated mobile layout at 320–1440 px, accessibility in both themes.

### F-092 — Screenshot gallery
Decision: UJ-01 | target V1.0 | AT-092

Real browser screenshots of all stations (desktop/mobile, light/dark) with clearly labelled FakeRunner sample data and a before/after comparison in docs/screenshots.

## Addendum 2026-12-06 — Usage & Costs and mobile operation (owner-approved, rc.3)

### F-093 — Usage & Costs page
Decision: UJ-11 | target V1.0 | AT-093

Main navigation entry “Usage & Costs” with its own page in the design system: API cost (reported or estimated), agent calls, input/output/cache/reasoning tokens where available, number of discussions and active discussion time; periods Today, Last 7 days, This month, All time and a custom date range; breakdowns by discussion, provider, model, role, reasoning effort and subscription vs API with one daily chart and plain tables.

### F-094 — Per-call usage ledger
Decision: UJ-07 | target V1.0 | AT-094

Exactly one immutable usage record per provider call (turn attempt) with turn id, timestamps, discussion, phase, role, provider, configured model (and the model ids the CLI reports), effort, sign-in method, duration, status and reason; initial analysis, debate, Observer updates, final synthesis, reviews, revisions, failed, cancelled, restart-interrupted and repeated calls are all recorded; streaming events, resume, reconnect and restart never record a call twice.

### F-095 — Official CLI usage data only
Decision: UJ-07 | target V1.0 | AT-095

Only machine-readable usage the pinned CLIs actually report is used (Codex turn.completed.usage; Claude Code result usage/modelUsage/total_cost_usd); cumulative session totals are reduced to per-call deltas; cache and reasoning tokens are never counted twice; no extra provider call is made for usage; unknown values are stored as null and shown as “not available”, never as 0.

### F-096 — API cost with versioned prices
Decision: UJ-05 | target V1.0 | AT-096

API cost is the cost Claude Code reports (its own estimate) or an estimate from a small, hand-maintained, versioned price list (input, cached input, cache writes 5m/1h, output, web search); the price-list version and amount are stored with each call and never recomputed; reported, estimated, unavailable and subscription are distinguished; unknown models or missing usage give no cost, partial estimates are marked incomplete; USD only; the provider invoice is authoritative.

### F-097 — Subscription usage
Decision: UJ-05 | target V1.0 | AT-097

Subscription calls show count, duration, reported tokens and usage-limit errors; no fictitious remaining quota, no hypothetical API-equivalent cost added to API costs, no subscription fee allocation and no automatic switch to API billing.

### F-098 — Usage per discussion and report version
Decision: UJ-10 | target V1.0 | AT-098

A quiet, collapsed usage summary in the research workspace and on each report version (calls, active time, usage per role, API cost, providers, models, billing methods); report metadata and Markdown/JSON/PDF/DOCX/ZIP exports carry the usage of that version only (calls finished before it was created); discussions without records show “not recorded”; nothing is reconstructed retroactively.

### F-099 — Usage CSV export
Decision: UJ-10 | target V1.0 | AT-099

CSV download of the filtered usage ledger with usage and attribution data only (ids, phase, role, provider, sign-in, model, effort, status, tokens, cost, price version) — no credentials, prompts, answers, titles or discussion content; unknown values empty; spreadsheet formula injection neutralized.

### F-100 — Mobile operation of long discussions
Decision: UJ-07 | target V1.0 | AT-100

On phones the composer stays reachable at the bottom, the tab bar (Discussion / Notebook / Activity / Files) and the essential controls (pause, resume, next, write) stay reachable at the top while scrolling, inputs use 16 px (no iOS focus zoom), safe areas and the on-screen keyboard are respected, and no control is covered.

### F-101 — Interface language English/German
Decision: UJ-01 | target V1.0 | AT-101

Interface language switchable between English (default) and German at any time — on the sign-in page, in the sidebar and in Settings; applies immediately to every view without a reload, is saved with the owner preferences (also when chosen before sign-in) and in the browser, sets the document language, and uses German number and date formats; every interface text has a German translation (fixed server labels included); the discussion/report language (F-004), prompts, exports and the runner security fingerprint are not affected.
