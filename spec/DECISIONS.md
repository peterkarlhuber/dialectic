# Approved decisions and user journey
All options B explicitly approved by owner; overall approval granted Dec 5 2026.
| ID | Choice | binding intent |
|---|---|---|
| UJ-01 | Self-hosted web app | central Docker deployment, private Tailscale, browser mobile and desktop |
| UJ-02 | Smart Setup | guided environment, official CLI auth, preferences, advanced later |
| UJ-03 | Discovery Studio | central input, optional profiles, recent work, collapsible nav |
| UJ-04 | Adaptive Discussion Brief | prompt and/or files, optional goals, language constraints, no mandatory form, original preserved |
| UJ-05 | Controlled Autonomy | quick/balanced/deep, fixed/adaptive/manual, user limits and tool permission enforcement |
| UJ-06 | Independent Exploration & Mutual Reveal | separated parallel first round, optional sequential, commit both before reveal |
| UJ-07 | Adaptive Research Workspace | chronological debate, actual tool events, collapsible Observer, files/sources, mobile, reconnect |
| UJ-08 | Living Knowledge Notebook | neutral third CLI, versioned structured knowledge, provenance, revisions, dissent, search pin and cadence |
| UJ-09 | Human-in-the-Loop Discovery | address agents, intervene from items, files, change goals/limits, pause interrupt resume end |
| UJ-10 | Reviewed Knowledge Product | observer draft, independent reviews by both, one revision, optional direct, versioned portable reports |
| UJ-11 | Connected Discovery Library | search organization, resume reopen, branch with explicit frozen context, lineage and backups |
## Journey
1 Connect: check environment, authenticate separately, choose defaults.
2 Discover: prompt, profiles, recent discussions and library.
3 Describe: exact input and attachments, optional brief metadata.
4 Configure: presets, agent settings, tools, caps, observer, review reserve.
5 Explore: preflight, independent initial contributions, reveal.
6 Discuss: streaming alternating contributions; sources and artifacts accessible.
7 Understand: parallel observer updates and historical notebook.
8 Intervene: public targeted input, queue, goal and budget control.
9 Synthesize: final snapshot, draft, optional independent reviews, revision, export.
10 Rediscover: search, resume or reopen, branch from snapshot/item, backup.
Stages 6–8 interleave. User may leave browser; server maintains bounded work. Approval does not prove technical capabilities. Names/model IDs, default time budgets, schema and phase allocation are implementation proposals subject to PoC, not authority to change scope.

## Addendum 2026-12-05 (owner decision, additions only — F-001–F-084 unchanged)
* **Roles decoupled from providers.** Analyst, Explorer and Observer each choose OpenAI or Anthropic, a sign-in method
  (subscription or API key), model and effort; all combinations allowed. Existing installs default to subscription.
  No automatic switch between subscription and API, no substitution, no paid automatic retry; API billing visible
  before start. Keys server-side only, never returned, only the selected credential reachable per call; P09 covers
  every path in use. Requirements F-085–F-090.
* **Premium UI/UX** for all 11 stations; role colours belong to roles; mobile is a dedicated design; real-browser
  screenshot gallery with labelled sample data. Requirements F-091–F-092.
* No final V1.0 release without the owner's acceptance.

## Addendum 2026-12-06 (owner decision, additions only — F-001–F-092 unchanged)
* **Usage & Costs.** One immutable usage record per provider call from the CLIs' own machine-readable output (no
  extra calls, cumulative values converted to per-call deltas, unknown = not available, never 0); main page with
  periods and breakdowns; API cost reported/estimated with a small versioned USD price list stored per record;
  subscriptions show calls, time, tokens and limit errors, no fictional quota or API-equivalent cost; per-discussion
  and per-report-version summaries; CSV of usage data only. Requirements F-093–F-099.
* **Mobile long discussions** usable (controls, tabs, composer, keyboard, safe areas). Requirement F-100.

## Addendum 2026-12-06b (owner decision, addition only — F-001–F-100 unchanged)
* **Interface language English/German.** Peter (project thread, 2026-12-06): "auch die Oberfläche soll zwischen
  Englisch und Deutsch umschaltbar sein". Lifts the feature freeze for this feature only. English stays the default;
  the switch changes only the interface. The discussion and report language (F-004) stays a separate per-discussion
  choice; prompts, exports and the runner (security fingerprint, P09 clearance) are untouched. Requirement F-101.
