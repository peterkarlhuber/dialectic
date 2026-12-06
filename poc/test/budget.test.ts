import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mayStartDebateTurn, debateTurnDeadlineMs, finalNotebookDeadlineMs, validateBudget, plannedFinalTurns, mayFinalize } from '../src/budget.ts';

const b = { maxActiveMs: 15 * 60_000, finalReserveMs: 5 * 60_000, maxRounds: 3 };

test('P12: no new debate turn once remaining time <= final reserve', () => {
  assert.deepEqual(mayStartDebateTurn(b, { activeMs: 9 * 60_000, completedRounds: 1 }), { ok: true });
  assert.deepEqual(mayStartDebateTurn(b, { activeMs: 10 * 60_000, completedRounds: 1 }), { ok: false, reason: 'reserve_reached' });
  assert.deepEqual(mayStartDebateTurn(b, { activeMs: 0, completedRounds: 3 }), { ok: false, reason: 'round_cap' });
});

test('P12: debate turn deadline never eats into the final reserve', () => {
  assert.equal(debateTurnDeadlineMs(b, { activeMs: 8 * 60_000, completedRounds: 1 }, 10 * 60_000), 2 * 60_000);
  assert.equal(debateTurnDeadlineMs(b, { activeMs: 11 * 60_000, completedRounds: 1 }, 10 * 60_000), 0);
});

test('P12: budget validation and planned final turns', () => {
  assert.deepEqual(validateBudget(b), []);
  assert.ok(validateBudget({ ...b, finalReserveMs: b.maxActiveMs }).length > 0);
  assert.equal(plannedFinalTurns(true), 4);
  assert.equal(plannedFinalTurns(false), 1);
  assert.equal(mayFinalize(b, { activeMs: b.maxActiveMs, completedRounds: 2 }), false);
});

test('final notebook reconciliation may use the reserve but leaves 1 min per planned report turn', () => {
  const b = { maxActiveMs: 25 * 60_000, finalReserveMs: 10 * 60_000, maxRounds: 3 };
  const u = { activeMs: 16 * 60_000, completedRounds: 3 }; // debate ran into the reserve
  assert.equal(debateTurnDeadlineMs(b, u, 20 * 60_000), 0);
  assert.equal(finalNotebookDeadlineMs(b, u, 20 * 60_000, true), 5 * 60_000); // 9 min left − 4 report turns
  assert.equal(finalNotebookDeadlineMs(b, u, 2 * 60_000, true), 2 * 60_000); // per-turn cap
  assert.equal(finalNotebookDeadlineMs(b, { ...u, activeMs: 22 * 60_000 }, 20 * 60_000, true), 0); // report turns first
  assert.equal(finalNotebookDeadlineMs(b, { ...u, activeMs: 22 * 60_000 }, 20 * 60_000, false), 2 * 60_000);
});
