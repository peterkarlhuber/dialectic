// Owner authentication (SECURITY.md): single owner, passphrase (scrypt) → session cookie (HttpOnly,
// SameSite=Strict, Secure by default) + per-session CSRF token; optional Tailscale identity binding.
// Tokens are stored only as SHA-256 hashes. No provider credentials ever pass through here.
import { randomBytes, scryptSync, timingSafeEqual, createHash } from 'node:crypto';
import { type Db, tx, now, AppError } from './db.ts';

const IDLE_MS = 12 * 3600_000;
const ABSOLUTE_MS = 7 * 24 * 3600_000;
const MIN_PASSWORD = 12;

export function setOwnerPassword(db: Db, password: string): void {
  if (password.length < MIN_PASSWORD) throw new AppError(400, 'weak_password', `password must have at least ${MIN_PASSWORD} characters`);
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, 64, { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  tx(db, () => {
    db.prepare("INSERT INTO preferences (key, json) VALUES ('owner_auth', ?) ON CONFLICT(key) DO UPDATE SET json = excluded.json")
      .run(JSON.stringify({ alg: 'scrypt', N: 1 << 15, r: 8, p: 1, salt: salt.toString('base64'), hash: hash.toString('base64') }));
    db.exec('DELETE FROM auth_session'); // password change revokes all sessions
  });
}

export function ownerConfigured(db: Db): boolean {
  return !!db.prepare("SELECT 1 FROM preferences WHERE key = 'owner_auth'").get();
}

export function verifyPassword(db: Db, password: string): boolean {
  const row = db.prepare("SELECT json FROM preferences WHERE key = 'owner_auth'").get() as { json: string } | undefined;
  if (!row) return false;
  const c = JSON.parse(row.json) as { N: number; r: number; p: number; salt: string; hash: string };
  const expected = Buffer.from(c.hash, 'base64');
  const got = scryptSync(password, Buffer.from(c.salt, 'base64'), expected.length, { N: c.N, r: c.r, p: c.p, maxmem: 64 * 1024 * 1024 });
  return timingSafeEqual(expected, got);
}

const h = (t: string) => createHash('sha256').update(t).digest('hex');

export function createSession(db: Db): { token: string; csrf: string; expiresAt: string } {
  const token = randomBytes(32).toString('base64url');
  const csrf = randomBytes(24).toString('base64url');
  const t = Date.now();
  const expiresAt = new Date(t + ABSOLUTE_MS).toISOString();
  tx(db, () => {
    db.prepare('DELETE FROM auth_session WHERE expires_at < ?').run(new Date(t).toISOString());
    db.prepare('INSERT INTO auth_session (token_hash, csrf, created_at, last_seen_at, expires_at) VALUES (?, ?, ?, ?, ?)').run(h(token), csrf, now(), now(), expiresAt);
  });
  return { token, csrf, expiresAt };
}

/** Returns the session's CSRF token if the session is valid (idle + absolute expiry), else undefined. */
export function checkSession(db: Db, token: string | undefined): { csrf: string } | undefined {
  if (!token || token.length > 200) return undefined;
  const r = db.prepare('SELECT csrf, last_seen_at, expires_at FROM auth_session WHERE token_hash = ?').get(h(token)) as { csrf: string; last_seen_at: string; expires_at: string } | undefined;
  if (!r) return undefined;
  const t = Date.now();
  if (Date.parse(r.expires_at) < t || Date.parse(r.last_seen_at) + IDLE_MS < t) { db.prepare('DELETE FROM auth_session WHERE token_hash = ?').run(h(token)); return undefined; }
  db.prepare('UPDATE auth_session SET last_seen_at = ? WHERE token_hash = ?').run(now(), h(token));
  return { csrf: r.csrf };
}

/** Read-only validity check (does not extend the idle timeout): used by long-lived streams. */
export function sessionStillValid(db: Db, token: string | undefined): boolean {
  if (!token || token.length > 200) return false;
  const r = db.prepare('SELECT last_seen_at, expires_at FROM auth_session WHERE token_hash = ?').get(h(token)) as { last_seen_at: string; expires_at: string } | undefined;
  const t = Date.now();
  return !!r && Date.parse(r.expires_at) >= t && Date.parse(r.last_seen_at) + IDLE_MS >= t;
}

export function deleteSession(db: Db, token: string | undefined): void {
  if (token) db.prepare('DELETE FROM auth_session WHERE token_hash = ?').run(h(token));
}

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Tiny fixed-window limiter for login attempts (single process, single owner). */
export class LoginLimiter {
  private hits = new Map<string, { n: number; reset: number }>();
  private max: number; private windowMs: number;
  constructor(max = 5, windowMs = 60_000) { this.max = max; this.windowMs = windowMs; }
  allow(key: string): boolean {
    const t = Date.now(); const e = this.hits.get(key);
    if (!e || e.reset < t) { this.hits.set(key, { n: 1, reset: t + this.windowMs }); return true; }
    e.n++; return e.n <= this.max;
  }
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('='); if (i < 0) continue;
    const k = part.slice(0, i).trim(); const v = part.slice(i + 1).trim();
    if (k && !(k in out)) out[k] = decodeURIComponent(v);
  }
  return out;
}
