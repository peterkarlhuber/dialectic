import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseClaudeLine, claudeResult, claudeArgs, classifyClaude, claudeJsonSchema } from '../src/adapters/claude.ts';
import { parseCodexLine, codexResult, codexArgs, classifyCodexText } from '../src/adapters/codex.ts';
import type { NormalizedEvent } from '../src/events.ts';

const fx = (p: string) => readFileSync(join(import.meta.dirname, '..', 'fixtures', p), 'utf8').split('\n').filter(Boolean);
const parseAll = (lines: string[], f: (l: string) => NormalizedEvent[]) => lines.flatMap(f);

test('P07: real Claude Code 2.1.337 stream (no credential) parses; session_ref first; terminal result', () => {
  const ev = parseAll(fx('real/claude-2.1.337-print-no-credential.jsonl'), parseClaudeLine);
  assert.equal(ev[0]!.kind, 'session_ref');
  assert.ok(ev.some((e) => e.kind === 'init'));
  assert.ok(ev.some((e) => e.kind === 'result' && e.terminal));
  assert.equal(ev.filter((e) => e.kind === 'unknown').length, 0);
});

test('P11: Claude no-credential is classified auth even though result.subtype is "success"', () => {
  const lines = fx('real/claude-2.1.337-print-no-credential.jsonl');
  assert.match(lines.at(-1)!, /"subtype":"success"/);
  const r = claudeResult(parseAll(lines, parseClaudeLine), { exitCode: 1, timedOut: false, cancelled: false });
  assert.equal(r.status, 'failed');
  assert.equal(r.reason, 'auth');
});

test('P07: real Codex 0.174.0 stream (no network) parses; reconnect errors are non-terminal; turn.failed terminal', () => {
  const ev = parseAll(fx('real/codex-0.174.0-exec-no-network.jsonl'), parseCodexLine);
  assert.equal(ev[0]!.kind, 'session_ref');
  const errs = ev.filter((e) => e.kind === 'error');
  assert.ok(errs.length >= 5);
  assert.equal(errs.filter((e) => e.terminal).length, 1);
  assert.equal(errs.at(-1)!.terminal, true);
});

test('P11: Codex network failure classified network (not auth, not complete)', () => {
  const r = codexResult(parseAll(fx('real/codex-0.174.0-exec-no-network.jsonl'), parseCodexLine), { exitCode: 1, timedOut: false, cancelled: false });
  assert.equal(r.status, 'failed');
  assert.equal(r.reason, 'network');
});

test('P07: synthetic documented Codex success stream → complete with usage, tool + source events', () => {
  const ev = parseAll(fx('synthetic/codex-exec-success.doc-derived.jsonl'), parseCodexLine);
  const r = codexResult(ev, { exitCode: 0, timedOut: false, cancelled: false });
  assert.equal(r.status, 'complete');
  assert.equal(r.finalText, 'The sum is 5.');
  assert.ok(r.usage);
  assert.ok(ev.some((e) => e.kind === 'tool_end'));
  assert.ok(ev.some((e) => e.kind === 'source'));
});

test('P07: unknown provider events are preserved as sanitized "unknown", never dropped', () => {
  const ev = parseCodexLine(JSON.stringify({ type: 'future.event', payload: { access_token: 'abc', x: 1 } }));
  assert.equal(ev[0]!.kind, 'unknown');
  assert.equal((ev[0]!.data as { payload: { access_token: string } }).payload.access_token, '[REDACTED]');
  const ev2 = parseClaudeLine(JSON.stringify({ type: 'brand_new', z: 1 }));
  assert.equal(ev2[0]!.kind, 'unknown');
  assert.equal(parseClaudeLine('not json')[0]!.kind, 'stderr_text');
});

test('P07: process ending without a terminal record is UNKNOWN (never complete)', () => {
  const ev = parseAll(fx('synthetic/codex-exec-success.doc-derived.jsonl').slice(0, 3), parseCodexLine);
  const r = codexResult(ev, { exitCode: 0, timedOut: false, cancelled: false });
  assert.equal(r.status, 'unknown');
});

test('P10: timeout with partial text is PARTIAL, not complete', () => {
  const ev = parseAll(fx('synthetic/codex-exec-success.doc-derived.jsonl').slice(0, 5), parseCodexLine);
  const r = codexResult(ev, { exitCode: null, timedOut: true, cancelled: false });
  assert.equal(r.reason, 'timeout');
  assert.notEqual(r.status, 'complete');
});

test('P11: quota / auth / model texts are classified (fixture-based, not live)', () => {
  assert.equal(classifyCodexText("You've hit your usage limit. Try again later."), 'quota');
  assert.equal(classifyCodexText('429 Too Many Requests'), 'quota');
  assert.equal(classifyCodexText('401 Unauthorized: refresh token expired'), 'auth');
  assert.equal(classifyCodexText("The model 'x' does not exist"), 'unsupported_model');
  assert.equal(classifyClaude('rate_limit', ''), 'quota');
  assert.equal(classifyClaude(undefined, 'Claude usage limit reached. Your limit will reset at 5pm'), 'quota');
  assert.equal(classifyClaude('authentication_failed', ''), 'auth');
});

test('P02: argv builders never emit dangerous flags and validate inputs', () => {
  const c = codexArgs({ workspace: '/work', prompt: 'x', model: 'm', effort: 'high' });
  for (const bad of ['--dangerously-bypass-approvals-and-sandbox', 'danger-full-access', '--full-auto']) assert.ok(!c.includes(bad));
  assert.ok(c.includes('--strict-config'));
  assert.equal(c.at(-1), '-');
  assert.throws(() => codexArgs({ workspace: '/w', prompt: 'x', resumeSessionId: '../../etc' }), /invalid/);
  const a = claudeArgs({ prompt: 'x', settingsPath: '/s.json', effort: 'high' });
  for (const bad of ['--dangerously-skip-permissions', '--fallback-model', '--bare', 'bypassPermissions']) assert.ok(!a.includes(bad));
  assert.ok(a.includes('--restricted') && a.includes('dontAsk') && a.includes('--strict-mcp-config'));
  assert.throws(() => claudeArgs({ prompt: 'x', settingsPath: '/s', effort: 'ultra' }), /unsupported/);
  assert.throws(() => claudeArgs({ prompt: 'x', settingsPath: '/s', sessionId: 'abc' }), /invalid/);
});

test('P02: prompt is never part of argv (stdin only)', () => {
  const secretPrompt = 'PROMPT-$(rm -rf /)-`id`';
  assert.ok(!codexArgs({ workspace: '/w', prompt: secretPrompt }).some((x) => x.includes('PROMPT-')));
  assert.ok(!claudeArgs({ prompt: secretPrompt, settingsPath: '/s' }).some((x) => x.includes('PROMPT-')));
});

test('P11: Codex exiting before thread start is FAILED (nothing submitted), classified from stderr', () => {
  const ev = [...parseCodexLine('Error: thread/start failed: bwrap: Permission denied')];
  const r = codexResult(ev, { exitCode: 1, timedOut: false, cancelled: false });
  assert.equal(r.status, 'failed');
  assert.equal(r.reason, 'process');
  const ev2 = parseCodexLine('Error: Not logged in. Run codex login');
  assert.equal(codexResult(ev2, { exitCode: 1, timedOut: false, cancelled: false }).reason, 'auth');
});

test('P07: Claude result is not complete on non-zero exit, truncation or missing requested structured output', () => {
  const init = JSON.stringify({ type: 'system', subtype: 'init', session_id: 's1', apiKeySource: 'none' });
  const ok = JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'fine', session_id: 's1' });
  const ev = [init, ok].flatMap(parseClaudeLine);
  assert.equal(claudeResult(ev, { exitCode: 0, timedOut: false, cancelled: false }).status, 'complete');
  assert.notEqual(claudeResult(ev, { exitCode: 2, timedOut: false, cancelled: false }).status, 'complete');
  assert.notEqual(claudeResult(ev, { exitCode: 0, timedOut: false, cancelled: false, truncated: true }).status, 'complete');
  assert.equal(claudeResult(ev, { exitCode: 0, timedOut: false, cancelled: false }, true).reason, 'invalid_output');
  const maxTurns = [init, JSON.stringify({ type: 'result', subtype: 'error_max_turns', is_error: false, result: '' })].flatMap(parseClaudeLine);
  assert.notEqual(claudeResult(maxTurns, { exitCode: 0, timedOut: false, cancelled: false }).status, 'complete');
});

test('P08: Claude --json-schema gets the spec schema without the draft-2020-12 $schema declaration (live 2.1.337 rejects it)', async () => {
  const { schemaText } = await import('../src/schema.ts');
  const args = claudeArgs({ prompt: 'x', settingsPath: '/s.json', jsonSchema: schemaText('turn') } as Parameters<typeof claudeArgs>[0]);
  const sent = JSON.parse(args[args.indexOf('--json-schema') + 1]!);
  assert.equal(sent.$schema, undefined);
  assert.deepEqual({ ...JSON.parse(schemaText('turn')), $schema: undefined }, { ...sent, $schema: undefined });
  assert.equal(JSON.parse(claudeJsonSchema('{"$schema":"x","type":"object"}')).type, 'object');
});

test('no silent model substitution: Claude runner settings disable the safeguard model switch (switchModelsOnFlag=false)', () => {
  for (const f of ['claude.settings.json', 'claude.api.settings.json']) {
    const s = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'config', f), 'utf8'));
    assert.equal(s.switchModelsOnFlag, false, f);
  }
});
