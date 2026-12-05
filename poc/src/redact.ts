// Redaction for logs, evidence and exports (SECURITY.md). Conservative: better to over-redact.

const PATTERNS: Array<[RegExp, string]> = [
  [/sk-ant-[A-Za-z0-9_\-]{8,}/g, '[REDACTED:anthropic-key]'],
  [/sk-(?:proj-)?[A-Za-z0-9_\-]{16,}/g, '[REDACTED:openai-key]'],
  [/\beyJ[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{5,}/g, '[REDACTED:jwt]'],
  [/(authorization\s*[:=]\s*)(bearer\s+)?[^\s"',}]+/gi, '$1[REDACTED]'],
  [/\bbearer\s+[A-Za-z0-9._~+\/=-]{8,}/gi, 'Bearer [REDACTED]'],
  [/(x-api-key\s*[:=]\s*)[^\s"',}]+/gi, '$1[REDACTED]'],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/g, '[REDACTED:github-token]'],
  [/\b((?:access|refresh|id|session|oauth)_token|api_key|client_secret)(\s*[:=]\s*)(['"]?)[^\s'",}]+\3/gi, '$1$2"[REDACTED]"'],
  [/("?(?:access_token|refresh_token|id_token|api_key|apiKey|oauth_token|accessToken|refreshToken|session_token|client_secret)"?\s*[:=]\s*)"[^"]*"/gi, '$1"[REDACTED]"'],
  [/((?:ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN|CLAUDE_CODE_OAUTH_TOKEN|OPENAI_API_KEY|CODEX_API_KEY|CODEX_ACCESS_TOKEN)\s*=\s*)\S+/g, '$1[REDACTED]'],
];

export function redact(text: string): string {
  let out = text;
  for (const [re, rep] of PATTERNS) out = out.replace(re, rep);
  return out;
}

/** Redact and bound a string; marks truncation explicitly. */
export function sanitize(text: string, maxBytes = 16_384): string {
  const r = redact(text);
  const buf = Buffer.from(r, 'utf8');
  if (buf.byteLength <= maxBytes) return r;
  return buf.subarray(0, maxBytes).toString('utf8') + `\n[TRUNCATED ${buf.byteLength - maxBytes} bytes]`;
}

/** Deep-sanitize a JSON-like value (strings redacted, size bounded). */
export function sanitizeValue(v: unknown, maxString = 8_192, depth = 0): unknown {
  if (depth > 12) return '[DEPTH_LIMIT]';
  if (typeof v === 'string') return sanitize(v, maxString);
  if (Array.isArray(v)) return v.slice(0, 500).map((x) => sanitizeValue(x, maxString, depth + 1));
  if (v && typeof v === 'object') {
    const o: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v)) {
      if (/^(access_token|refresh_token|id_token|api_key|apiKey|authorization|accessToken|refreshToken|client_secret)$/i.test(k)) o[k] = '[REDACTED]';
      else o[k] = sanitizeValue(val, maxString, depth + 1);
    }
    return o;
  }
  return v;
}
