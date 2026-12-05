import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mayStartDebateTurn, debateTurnDeadlineMs, validateBudget, plannedFinalTurns, mayFinalize } from '../src/budget.ts';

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
