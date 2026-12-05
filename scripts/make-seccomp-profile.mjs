// Derive the runner seccomp profile from Docker's default profile (moby/profiles default.json)
// by additionally allowing ONLY the syscalls bubblewrap needs to build an unprivileged user
// namespace sandbox. Usage: node scripts/make-seccomp-profile.mjs <moby-default.json> <out.json>
import { readFileSync, writeFileSync } from 'node:fs';
const [, , inPath, outPath] = process.argv;
if (!inPath || !outPath) { console.error('usage: make-seccomp-profile.mjs <in> <out>'); process.exit(2); }
const profile = JSON.parse(readFileSync(inPath, 'utf8'));
profile.syscalls.push({
  names: ['unshare', 'clone', 'clone3', 'setns', 'mount', 'umount2', 'pivot_root'],
  action: 'SCMP_ACT_ALLOW',
  comment: 'Levuvo Dialectic: allow bubblewrap user-namespace sandbox for native CLI command isolation (no added capabilities)'
});
writeFileSync(outPath, JSON.stringify(profile, null, 1) + '\n');
console.log(`wrote ${outPath}`);
