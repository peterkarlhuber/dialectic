# User guide

**Levuvo Dialectic** lets two AI agents — the rigorous **Analyst** and the creative **Explorer** — work on your
question independently, then debate, while a neutral **Observer** keeps a structured notebook and writes the final
report. Roles are not tied to providers: each role chooses OpenAI (Codex CLI) or Anthropic (Claude Code).

1. **Setup** (once): run checks, connect the sign-in methods you want, and choose your default agents (provider,
   sign-in, model and reasoning effort per role; passed unchanged to the official CLI — if the CLI rejects a choice
   the discussion stops with a clear message and you pick another one; nothing is substituted). Save defaults.
2. **Studio**: type a question and/or attach files (PDF, Markdown, text, CSV, XLSX, DOCX, JSON, code, images).
   Pick a profile (Auto, Research, Mathematics, Creativity, Innovation, Critical review, Free exploration).
   Optional: objective, output language, constraints. Your original text is stored exactly.
3. **Configure**: *Quick / Balanced / Deep* presets, or advanced: mode (adaptive, fixed, manual), first round
   (independent in parallel, or sequential), round and time limits, final reserve, Observer cadence, tools.
4. **Independent start**: both agents work separately on the same brief. Neither sees the other until both have
   finished; then both positions are revealed together.
5. **Debate**: Analyst then Explorer per round. You can write to both or one agent at any time; messages are
   delivered at the next safe point (or *pause first*). Pending messages can be withdrawn until claimed.
   *Pause* lets the current turn finish; *Interrupt* stops it immediately (partial output is kept and labelled);
   *End* finishes the current turn and starts the final report.
6. **Notebook**: the Observer's versioned knowledge items (hypotheses, evidence, disagreements, rejected ideas…)
   with attributed positions and references. Older versions stay readable.
7. **Report**: summary and full report, reviewed by both agents when final review is on (see V0.3 below).

Limits are hard: agents cannot extend them. Usage of your subscriptions depends on the providers; Dialectic shows
what the CLIs actually report and never invents numbers.

## Interface language (rc.7)
The interface is available in **English** (default) and **German**. Switch with the **DE / EN** button at the bottom
of the sidebar (also on the sign-in page) or under **Settings → Appearance → Interface language**. The change applies
immediately, is remembered on the server for all your devices, and uses German number and date formats. It changes
only the interface: the language the agents write in and the report language are set per discussion (*Output
language* in the Studio, default *Discussion language* in Settings). Free-form server messages such as CLI output or
error details stay in English.

## Agents, providers and sign-in (rc.2)
* **Agent cards** (Configure, Setup): per role choose *Provider* (OpenAI or Anthropic), *Sign-in* (Subscription or
  API key), *Model* (official id; suggestions offered) and *Effort*. Any combination works, also both debaters on the
  same provider with different models — they always keep separate sessions and workspaces.
  *Swap Analyst ↔ Explorer* exchanges their settings; *Save as my defaults* stores them for new discussions.
* **Billing** is shown before start: subscription roles use your plan's limits; API-key roles are billed per use by
  the provider. Dialectic never switches between the two and never retries a paid call by itself. If a quota or
  credit runs out, the discussion pauses with a clear message.
* **Provider connections** (Settings): status of ChatGPT subscription, OpenAI API key, Claude subscription and
  Anthropic API key. Paste a key once (it goes straight to the server's credential store; you will only see its last
  4 characters again), replace or remove it there. Revoke unused keys in the provider's console too.
* Provider and sign-in are fixed once a discussion starts; model and effort can change at the next turn.

## Usage & Costs (rc.3)
* **Usage & Costs** (navigation): calls, tokens (input, cached, output, reasoning), discussions and active time for
  Today, Last 7 days, This month, All time or a custom range, with a daily chart and breakdowns by discussion,
  provider, model, role, effort, billing and phase. *Export CSV* downloads the filtered call list (usage data only,
  no prompts or content).
* **Cost** appears only for API-key roles: "reported" (Claude Code's own figure), "estimated" (tokens × the price
  list of the date shown) or "not available". Marked *incomplete* when something was missing. Subscription calls show
  no cost and no invented quota; usage-limit errors are listed.
* The workspace shows one quiet usage line per discussion; each report version shows the usage up to that version.
  Discussions from before rc.3 show "not recorded". Details: `docs/USAGE_AND_COSTS.md`.
* **Phone**: in a running discussion the tab bar stays at the top with Pause/Resume, Next turn and Write; the
  composer stays above the keyboard.

## Living knowledge (V0.2)
* **Notebook**: items are grouped by the categories of your profile (e.g. Conjectures, Proofs, Counterexamples in
  mathematics). Search, filter by type or status, **pin** items, open an item's **History** to see every revision with
  the attributed positions and reasons, and pick an older version to view a read-only snapshot exactly as recorded.
* **Ask about this**: queue a request (deepen, challenge, verify, revisit, experiment) on a specific item revision for
  one or both agents, or for the Observer (documentation only).
* **Messages**: queued messages can be edited or withdrawn until an agent picks them up; delivered ones can be revised
  (the earlier version and the work done on it stay).
* **Direction and files**: change the objective or constraints, or add files while the discussion runs. This creates a
  new brief version; both agents get it at their next turn. The original prompt never changes.
* **Files tab**: every file an agent published, as immutable versions with preview, download and a link to the turn
  that produced it; plus sources with their state (mentioned, retrieved, claim-checked — retrieval is not validation).
* **Limits, cadence and models**: change at any time; applied from the next turn. A model change starts a fresh agent
  session that reads the transcript, and the agent is told about the change.

## Reviewed reports and exports (V0.3)
* With **independent final review** on (default in all presets), the Observer writes a draft; Analyst and Explorer
  review the same draft separately; the Observer revises it once and answers every finding. The report page shows
  the findings and what happened with each. If time runs out, the report stays labelled *Draft* or *Partially reviewed*.
* **Request a targeted revision** on a completed discussion's report: a new version is stored with your reason;
  nothing else restarts.
* **Exports**: Markdown, JSON, PDF, DOCX, and a ZIP research package (choose transcript, notebook, sources, reviews,
  artifacts, your input files) with a SHA-256 manifest. PDF/DOCX show formulas as LaTeX source.

## Connected discovery (V0.4)
* **Library**: search everything (prompts, messages, notebook items, reports) with highlighted matches; star
  favorites; add tags; filter by tag, profile, status, favorites or archive; sort; *Save view* keeps your default.
  The **Map** tab shows every discussion with the branches created from it.
* **Archive / restore**: archived discussions are hidden from the library (see *Archive* filter) and come back
  unchanged. A running discussion must be paused or ended first.
* **Delete**: shows what will be removed and which branches exist (they are never deleted and keep their own copies);
  type the title to confirm. Backups taken earlier still contain the discussion.
* **Reopen** a completed discussion with explicit extra rounds and minutes. The agents continue in fresh sessions
  with the full earlier transcript and their files; all earlier reports stay; a new final report is written.
* **Branch**: from the whole discussion, a message (*Branch from here*) or a notebook item (*Branch from this*).
  Pick the context (Minimal, Relevant, Complete or Custom), preview exactly what is copied, then create the branch —
  a new draft with its own sessions, notebook and reports. The copied context never changes afterwards.
* **Backups**: *Settings → Backups* creates a consistent, checksummed backup at any time; restore is described in
  the Backup and Restore Guide.
