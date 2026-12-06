// Deterministic budget rules shared by PoC and controller (F-016, PROTOCOL.md "Budget includes final reserve").
export interface Budget { maxActiveMs: number; finalReserveMs: number; maxRounds: number }
export interface Usage { activeMs: number; completedRounds: number }

/** Planned final turns: draft + two reviews + revision with review, otherwise one direct synthesis. */
export const plannedFinalTurns = (review: boolean): number => (review ? 4 : 1);

export function validateBudget(b: Budget): string[] {
  const e: string[] = [];
  if (!(b.maxActiveMs >= 60_000)) e.push('max_active_ms must be >= 60000');
  if (!(b.finalReserveMs >= 0)) e.push('final_reserve_ms must be >= 0');
  if (b.finalReserveMs >= b.maxActiveMs) e.push('final reserve must be smaller than the total active budget');
  if (!(Number.isInteger(b.maxRounds) && b.maxRounds >= 1 && b.maxRounds <= 30)) e.push('max_rounds must be 1..30');
  return e;
}

/** A new debate turn may start only while the remaining active time exceeds the final reserve. */
export function mayStartDebateTurn(b: Budget, u: Usage): { ok: boolean; reason?: 'round_cap' | 'reserve_reached' } {
  if (u.completedRounds >= b.maxRounds) return { ok: false, reason: 'round_cap' };
  if (b.maxActiveMs - u.activeMs <= b.finalReserveMs) return { ok: false, reason: 'reserve_reached' };
  return { ok: true };
}

/** Deadline for one debate turn so that it can never eat into the final reserve. */
export function debateTurnDeadlineMs(b: Budget, u: Usage, perTurnCapMs: number): number {
  return Math.max(0, Math.min(perTurnCapMs, b.maxActiveMs - b.finalReserveMs - u.activeMs));
}

/** Deadline for the Observer's final notebook reconciliation (final phase): may use the reserve, but always leaves
 * at least one minute for each planned report turn (same minimum the config validation requires). */
export function finalNotebookDeadlineMs(b: Budget, u: Usage, perTurnCapMs: number, review: boolean): number {
  return Math.max(0, Math.min(perTurnCapMs, b.maxActiveMs - u.activeMs - plannedFinalTurns(review) * 60_000));
}

/** Final synthesis may start only if the remaining time covers it; otherwise BLOCKED with partial results. */
export function mayFinalize(b: Budget, u: Usage): boolean {
  return b.maxActiveMs - u.activeMs > 0;
}
