# User guide

**Levuvo Dialectic** lets two AI agents — the **Analyst** (OpenAI Codex CLI) and the **Explorer** (Claude Code) —
work on your question independently, then debate, while a neutral **Observer** keeps a structured notebook and
writes the final report.

1. **Setup** (once): run checks, add the exact model IDs you want and *Verify* them (one tiny real call each), save defaults.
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
7. **Report**: summary and full report. In V0.1 the report is a **direct synthesis — not reviewed**; independent
   reviews by both agents come with V0.3. Export as Markdown or JSON.

Limits are hard: agents cannot extend them. Usage of your subscriptions depends on the providers; Dialectic shows
what the CLIs actually report and never invents numbers.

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
