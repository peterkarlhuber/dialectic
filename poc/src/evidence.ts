// Evidence records + Markdown report. Records contain only sanitized data (no auth material).
import { writeFileSync, readFileSync, mkdirSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import { GATES, type GateStatus, type Check, type GateRun } from './gates.ts';
import { REPO } from './live.ts';
import type { Fingerprint } from './fingerprint.ts';

export interface EvidenceRecord {
  gate: string; title: string; kind: 'live' | 'offline' | 'sandbox';
  status: GateStatus; runId: string; commit: string; dirty: boolean;
  host: { os: string; arch: string; node: string; docker?: string };
  cliVersions: Record<string, string>;
  startedAt: string; endedAt: string;
  checks: Check[];
  turns?: Array<{ label: string; provider: string; container: string; argv: string[]; status: string; reason: string; sessionRef?: string;
    durationMs: number; exitCode: number | null; eventCounts: Record<string, number>; usage?: unknown; eventsFile: string }>;
  artifacts?: Array<{ path: string; sha256: string }>;
  notes?: string[];
  limitations: string[];
  /** Live records: security fingerprint of the runner environment the gate ran in (audit A01). */
  fingerprint?: Fingerprint;
}

export function gitInfo(): { commit: string; dirty: boolean } {
  try {
    const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: REPO, encoding: 'utf8' }).trim();
    const dirty = execFileSync('git', ['status', '--porcelain', '--', '.', ':!evidence'], { cwd: REPO, encoding: 'utf8' }).trim().length > 0;
    return { commit, dirty };
  } catch { return { commit: 'unknown', dirty: true }; }
}

export function hostInfo(): EvidenceRecord['host'] {
  let dockerV: string | undefined;
  try { dockerV = execFileSync('docker', ['version', '--format', '{{.Server.Version}}'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { /* none */ }
  return { os: `${os.type()} ${os.release()}`, arch: process.arch, node: process.version, docker: dockerV };
}

export function aggregate(checks: Check[]): GateStatus {
  if (checks.length === 0) return 'NOT_RUN';
  if (checks.some((c) => c.status === 'FAIL')) return 'FAIL';
  if (checks.some((c) => c.status === 'BLOCKED')) return 'BLOCKED';
  if (checks.some((c) => c.status === 'NOT_RUN')) return 'NOT_RUN';
  return 'PASS';
}

export function toRecord(gate: string, kind: EvidenceRecord['kind'], runId: string, run: GateRun, startedAt: string, cliVersions: Record<string, string>, limitations: string[] = [], fingerprint?: Fingerprint): EvidenceRecord {
  const meta = GATES.find((g) => g.id === gate);
  const g = gitInfo();
  return {
    gate, title: meta?.title ?? gate, kind, status: aggregate(run.checks), runId, commit: g.commit, dirty: g.dirty, host: hostInfo(), cliVersions,
    startedAt, endedAt: new Date().toISOString(), checks: run.checks,
    turns: run.turns.map((t) => ({ label: t.label, provider: t.provider, container: t.containerName, argv: t.argvSanitized, status: t.result.status, reason: t.result.reason,
      sessionRef: t.result.sessionRef, durationMs: t.proc.durationMs, exitCode: t.proc.exitCode,
      eventCounts: t.events.reduce<Record<string, number>>((m, e) => { m[e.kind] = (m[e.kind] ?? 0) + 1; return m; }, {}),
      usage: t.result.usage, eventsFile: t.rawPath.replace(REPO + '/', '') })),
    artifacts: run.artifacts, notes: run.notes, limitations, ...(fingerprint ? { fingerprint } : {}),
  };
}

export function writeRecord(dir: string, rec: EvidenceRecord): string {
  mkdirSync(dir, { recursive: true });
  const p = join(dir, `${rec.gate}.${rec.kind}.json`);
  writeFileSync(p, JSON.stringify(rec, null, 2) + '\n');
  return p;
}

/** Latest record per gate across evidence/poc/* (live beats sandbox beats offline for the gate status). */
export function collect(): Map<string, EvidenceRecord[]> {
  const root = join(REPO, 'evidence', 'poc');
  const out = new Map<string, EvidenceRecord[]>();
  if (!existsSync(root)) return out;
  for (const d of readdirSync(root, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    for (const f of readdirSync(join(root, d.name))) {
      if (!f.endsWith('.json') || !/^P\d\d\./.test(f)) continue;
      const rec = JSON.parse(readFileSync(join(root, d.name, f), 'utf8')) as EvidenceRecord;
      const arr = out.get(rec.gate) ?? []; arr.push(rec); out.set(rec.gate, arr);
    }
  }
  for (const arr of out.values()) arr.sort((a, b) => a.endedAt.localeCompare(b.endedAt));
  return out;
}

export function renderReport(): string {
  const all = collect();
  const lines: string[] = ['# Phase 0 PoC report (generated)', '',
    `Generated: ${new Date().toISOString()} by \`npm run poc -- report\`. Source of truth: JSON records under \`evidence/poc/\`.`, '',
    'Status semantics: **PASS** only from executed checks; offline/sandbox records never make a live gate PASS. A gate is PASS overall only with a live PASS (P13: owner-run deployment check).', '',
    '| Gate | Title | Live (real provider) | Offline / sandbox evidence | Last run |', '|---|---|---|---|---|'];
  for (const g of GATES) {
    const recs = all.get(g.id) ?? [];
    const live = recs.filter((r) => r.kind === 'live').at(-1);
    const off = recs.filter((r) => r.kind !== 'live');
    const offTxt = off.length ? [...new Set(off.map((r) => `${r.kind}:${r.status}`))].join(', ') : '—';
    lines.push(`| ${g.id} | ${g.title} | ${live ? live.status : 'NOT_RUN'} | ${offTxt} | ${(live ?? off.at(-1))?.endedAt ?? '—'} |`);
  }
  lines.push('', '## Details', '');
  for (const g of GATES) {
    lines.push(`### ${g.id} — ${g.title}`, '', `**Goal:** ${g.goal}`, '', `**Prerequisites:** ${g.prerequisites.join('; ')}`, '', `**Expected:** ${g.expected}`, '', `**Security risk / limitation:** ${g.risks}`, '', `**Real provider turns needed:** ${g.liveCalls}`, '');
    for (const r of all.get(g.id) ?? []) {
      lines.push(`- ${r.kind} run \`${r.runId}\` @ \`${r.commit.slice(0, 12)}${r.dirty ? '+dirty' : ''}\` on ${r.host.os} ${r.host.arch}, CLIs ${JSON.stringify(r.cliVersions)} → **${r.status}**`);
      for (const c of r.checks) lines.push(`  - ${c.status} — ${c.name} (expected: ${c.expected}; actual: ${c.actual.replace(/\n/g, ' ').slice(0, 240)})`);
      for (const l of r.limitations) lines.push(`  - limitation: ${l}`);
    }
    lines.push('');
  }
  return lines.join('\n') + '\n';
}
