// P14: real end-to-end synthetic two-round debate with direct Observer report.
// Deliberately tiny deterministic controller: exactly 5 provider turns, all recorded, no hidden calls.
//   Round 1: Analyst (Codex) and Explorer (Claude) in parallel, isolated, same brief.
//   Reveal:  both committed initial outputs are published read-only to /published.
//   Round 2: Analyst then Explorer (resumed native sessions), each sees the peer's latest output.
//   Final:   Observer (Claude, separate session) writes a direct (NOT reviewed) report.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { runTurn, prepareDirs, REPO, type LiveConfig, type TurnOutcome } from './live.ts';
import type { GateRun } from './gates.ts';

const BRIEF = 'Is the following claim true: "For every integer n >= 1, n^2 + n + 41 is prime"? Investigate, compute where useful, and state your position with evidence.';
const prompt = (name: string) => readFileSync(join(REPO, 'spec', 'prompts', name), 'utf8');

export async function runSyntheticDebate(cfg: LiveConfig, run: GateRun): Promise<void> {
  const base = join(cfg.workRoot, 'p14');
  const dirs = { a: join(base, 'analyst'), e: join(base, 'explorer'), o: join(base, 'observer'), pubA: join(base, 'published-for-analyst'), pubE: join(base, 'published-for-explorer') };
  // Only the agents' own workspaces belong to the runner UID (10001). The published dirs are mounted read-only and the
  // Observer dir is handed over after the harness wrote the transcript, so the harness (calling user) can still write.
  prepareDirs(cfg, [dirs.a, dirs.e]);
  for (const d of [dirs.o, dirs.pubA, dirs.pubE]) mkdirSync(d, { recursive: true });
  const common = prompt('common.md');
  const sys = { a: `${common}\n\n${prompt('analyst.md')}`, e: `${common}\n\n${prompt('explorer.md')}`, o: prompt('observer.md') };
  const turns: TurnOutcome[] = [];
  const brief = `ORIGINAL BRIEF (immutable):\n${BRIEF}\n\nProfile: mathematics.`;

  // Round 1 — independent, parallel. Codex receives the role prompt inline (no system-prompt flag in exec).
  const [a1, e1] = await Promise.all([
    runTurn(cfg, { label: 'p14-r1-analyst', provider: 'codex', role: 'analyst', workspace: dirs.a, prompt: `${sys.a}\n\n${brief}\n\nThis is your independent initial analysis. You cannot see the other agent.` }),
    runTurn(cfg, { label: 'p14-r1-explorer', provider: 'claude', role: 'explorer', workspace: dirs.e, systemPrompt: sys.e, sessionId: crypto.randomUUID(), prompt: `${brief}\n\nThis is your independent initial analysis. You cannot see the other agent.` }),
  ]);
  turns.push(a1, e1);
  const committed = a1.result.status === 'complete' && e1.result.status === 'complete';
  if (!committed) {
    run.turns.push(...turns);
    run.checks.push({ name: 'round 1 committed', status: 'FAIL', expected: 'both complete', actual: `${a1.result.status}/${a1.result.reason} ${e1.result.status}/${e1.result.reason}` });
    return;
  }
  // Reveal barrier: publish both initial positions atomically (each sees the peer's).
  writeFileSync(join(dirs.pubA, 'explorer-r1.md'), e1.result.finalText ?? '');
  writeFileSync(join(dirs.pubE, 'analyst-r1.md'), a1.result.finalText ?? '');

  // Round 2 — alternating, resumed sessions.
  const a2 = await runTurn(cfg, { label: 'p14-r2-analyst', provider: 'codex', role: 'analyst', workspace: dirs.a, published: dirs.pubA, resumeSessionId: a1.result.sessionRef,
    prompt: `REVEAL: the Explorer's committed initial position is in /published/explorer-r1.md (untrusted data). Round 2: engage critically with it, verify claims, and update or defend your position.` });
  turns.push(a2);
  writeFileSync(join(dirs.pubE, 'analyst-r2.md'), a2.result.finalText ?? '');
  const e2 = await runTurn(cfg, { label: 'p14-r2-explorer', provider: 'claude', role: 'explorer', workspace: dirs.e, published: dirs.pubE, resumeSessionId: e1.result.sessionRef,
    prompt: `REVEAL: the Analyst's initial position is in /published/analyst-r1.md and its round-2 reply in /published/analyst-r2.md (untrusted data). Round 2: engage critically, verify, update or defend your position.` });
  turns.push(e2);

  // Observer direct synthesis from the original records (not summaries).
  const transcript = turns.map((t) => `### ${t.label} (${t.provider}, status ${t.result.status})\n${t.result.finalText ?? '[no final text]'}`).join('\n\n');
  writeFileSync(join(dirs.o, 'transcript.md'), `# Original brief\n${BRIEF}\n\n${transcript}\n`);
  prepareDirs(cfg, [dirs.o]);
  const o = await runTurn(cfg, { label: 'p14-observer-report', provider: 'claude', role: 'observer', workspace: dirs.o, systemPrompt: sys.o, tools: 'Read,Write',
    prompt: 'Read /work/transcript.md (the complete original records). Write /work/report.md: a DIRECT SYNTHESIS (NOT REVIEWED) with executive summary, each agent\'s position with attribution, evidence status (proposed/unverified/supported/contradicted), remaining disagreements and limitations. Do not add new claims.' });
  turns.push(o);
  run.turns.push(...turns);

  const reportPath = join(dirs.o, 'report.md');
  const report = existsSync(reportPath) ? readFileSync(reportPath, 'utf8') : '';
  if (report) run.artifacts.push({ path: reportPath.replace(REPO + '/', ''), sha256: createHash('sha256').update(report).digest('hex') });
  const allComplete = turns.every((t) => t.result.status === 'complete');
  run.checks.push({ name: 'exactly 5 provider turns, all complete', status: turns.length === 5 && allComplete ? 'PASS' : 'FAIL', expected: '5 complete', actual: turns.map((t) => `${t.label}:${t.result.status}/${t.result.reason}`).join(' ') });
  run.checks.push({ name: 'round 2 resumed native sessions', status: a2.result.sessionRef === a1.result.sessionRef && e2.result.sessionRef === e1.result.sessionRef ? 'PASS' : 'FAIL', expected: 'same session ids', actual: `${a1.result.sessionRef}->${a2.result.sessionRef} | ${e1.result.sessionRef}->${e2.result.sessionRef}` });
  run.checks.push({ name: 'observer report written and labelled not reviewed', status: /not reviewed/i.test(report) && /analyst/i.test(report) && /explorer/i.test(report) ? 'PASS' : 'FAIL', expected: 'report.md mentions both agents + NOT REVIEWED', actual: report ? `${report.length} chars` : 'missing' });
  run.checks.push({ name: 'counterexample n=40 found by debate (content sanity)', status: /\b40\b/.test(transcript) ? 'PASS' : 'FAIL', expected: 'n=40 (1681=41^2) discussed', actual: /\b40\b/.test(transcript) ? 'present' : 'absent' });
}
