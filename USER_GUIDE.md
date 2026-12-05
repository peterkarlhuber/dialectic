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
