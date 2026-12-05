// Secret scan over every file tracked by Git (and staged), plus forbidden artifacts (databases, auth files, .env).
// Usage: node scripts/secret-scan.mjs   → exit 1 on any finding. Test fixtures with deliberately fake secrets must
// carry the marker "secret-scan: allow-fake" on the same line.
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';

const PATTERNS = [
  ['Anthropic key', /sk-ant-[A-Za-z0-9_-]{20,}/],
  ['OpenAI key', /\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}/],
  ['GitHub token', /\b(?:ghp|gho|ghs|ghu|github_pat)_[A-Za-z0-9_]{30,}/],
  ['AWS access key', /\bAKIA[0-9A-Z]{16}\b/],
  ['Slack token', /\bxox[abpr]-[A-Za-z0-9-]{10,}/],
  ['Private key', /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/],
  ['Bearer token', /Bearer\s+[A-Za-z0-9._~+/-]{40,}=*/],
  ['JWT', /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/],
  ['Tailscale auth key', /\btskey-[a-z]+-[A-Za-z0-9-]{20,}/],
];
const FORBIDDEN_FILES = [/\.sqlite3?$/, /\.db$/, /(^|\/)\.env(\..*)?$/, /(^|\/)auth\.json$/, /\.credentials\.json$/, /(^|\/)id_(rsa|ed25519)$/, /\.pem$/, /\.key$/];
const ALLOW_FILE = [/^package-lock\.json$/];

const files = [...new Set(execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8' }).split('\0').filter(Boolean))];
const findings = [];
for (const f of files) {
  if (FORBIDDEN_FILES.some((r) => r.test(f)) && !/\.env\.example$/.test(f)) findings.push(`${f}: forbidden file type in repository`);
  if (ALLOW_FILE.some((r) => r.test(f))) continue;
  let st; try { st = statSync(f); } catch { continue; }
  if (!st.isFile() || st.size > 5 * 1024 * 1024) continue;
  const buf = readFileSync(f); if (buf.includes(0)) continue; // binary
  const lines = buf.toString('utf8').split('\n');
  lines.forEach((line, i) => {
    if (line.includes('secret-scan: allow-fake')) return;
    for (const [name, re] of PATTERNS) if (re.test(line)) findings.push(`${f}:${i + 1}: ${name}`);
  });
}
if (findings.length) { console.error(`secret scan: ${findings.length} finding(s)\n${findings.join('\n')}`); process.exit(1); }
console.log(`secret scan: ${files.length} files, no findings`);
