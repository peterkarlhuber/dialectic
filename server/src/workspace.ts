// Per-discussion, per-role workspaces (SECURITY.md isolation): role dirs are rw for that role only,
// original inputs are copied once and mounted read-only, peer material is published as read-only copies
// only after the reveal barrier. Host paths must be identical inside the app container (DEPLOYMENT_GUIDE).
import { mkdirSync, writeFileSync, readdirSync, lstatSync, copyFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { CONTROL_FILES } from '../../poc/src/live.ts';
import type { Db } from './db.ts';
import type { BlobStore } from './files.ts';
import type { AgentRole } from './providers.ts';

export class Workspaces {
  root: string;
  constructor(root: string) { this.root = root; }
  base(id: string): string { if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error('bad id'); return join(this.root, id); }
  role(id: string, epoch: number, role: AgentRole): string { return join(this.base(id), `e${epoch}`, role); }
  inputs(id: string): string { return join(this.base(id), 'inputs'); }
  published(id: string, epoch: number): string { return join(this.base(id), `e${epoch}`, 'published'); }
  /** Agent-writable role directories (chowned to the runner UID). inputs/ and published/ stay app-owned and are mounted read-only. */
  roleDirs(id: string, epoch: number): string[] { return [this.role(id, epoch, 'analyst'), this.role(id, epoch, 'explorer'), this.role(id, epoch, 'observer')]; }
  appDirs(id: string, epoch: number): string[] { const d = [this.inputs(id), this.published(id, epoch)]; for (const x of d) mkdirSync(x, { recursive: true }); return d; }

  /** Copy every attachment of the brief (original bytes) into inputs/ with unique, normalized names. */
  materializeInputs(db: Db, store: BlobStore, id: string, briefVersion: number): Array<{ name: string; path: string; sha256: string; extraction: string }> {
    const dir = this.inputs(id); mkdirSync(dir, { recursive: true });
    const rows = db.prepare('SELECT name, blob_hash, extraction FROM attachment WHERE discussion_id = ? AND brief_version <= ? ORDER BY created_at, rowid').all(id, briefVersion) as Array<{ name: string; blob_hash: string; extraction: string }>;
    const used = new Set<string>(); const out = [];
    for (const r of rows) {
      let name = r.name; let i = 1;
      while (used.has(name.toLowerCase())) { const dot = r.name.lastIndexOf('.'); name = dot > 0 ? `${r.name.slice(0, dot)} (${++i})${r.name.slice(dot)}` : `${r.name} (${++i})`; }
      used.add(name.toLowerCase());
      const p = join(dir, name);
      if (!existsSync(p)) writeFileSync(p, store.get(r.blob_hash), { mode: 0o444 });
      out.push({ name, path: `/inputs/${name}`, sha256: r.blob_hash, extraction: r.extraction });
    }
    return out;
  }

  /** Every on-disk directory belonging to a discussion (for deletion). */
  discussionDirs(id: string): string[] { return [this.base(id)]; }

  /** Copy role workspaces from one epoch into the next (reopen keeps agent files; sessions start fresh). */
  copyEpoch(id: string, from: number, to: number): void {
    for (const role of ['analyst', 'explorer', 'observer'] as AgentRole[]) {
      const src = this.role(id, from, role); const dst = this.role(id, to, role);
      if (!existsSync(src) || existsSync(dst)) continue;
      mkdirSync(dst, { recursive: true });
      const walk = (s: string, d: string, depth: number) => {
        if (depth > 12) return;
        for (const name of readdirSync(s)) {
          if (CONTROL_FILES.includes(name)) continue;
          const sp = join(s, name), dp = join(d, name); const st = lstatSync(sp);
          if (st.isSymbolicLink()) continue;
          if (st.isDirectory()) { mkdirSync(dp, { recursive: true }); walk(sp, dp, depth + 1); continue; }
          if (st.isFile()) { try { copyFileSync(sp, dp); } catch { /* unreadable agent file skipped */ } }
        }
      };
      walk(src, dst, 0);
    }
  }

  publishedRole(id: string, epoch: number, role: AgentRole): string { return join(this.published(id, epoch), role); }

  /** Publish a role's workspace as a read-only snapshot for the peer (after reveal). Symlinks and CLI control files are skipped. */
  publish(id: string, epoch: number, role: AgentRole, limits = { maxBytes: 200 * 1024 * 1024, maxFiles: 2000 }): { files: number; bytes: number; truncated: boolean } {
    const src = this.role(id, epoch, role); const dst = join(this.published(id, epoch), role);
    rmSync(dst, { recursive: true, force: true }); mkdirSync(dst, { recursive: true });
    let files = 0, bytes = 0, truncated = false;
    const walk = (s: string, d: string, depth: number) => {
      if (depth > 12 || !existsSync(s)) return;
      for (const name of readdirSync(s)) {
        if (CONTROL_FILES.includes(name) || name === '.dialectic') continue;
        const sp = join(s, name), dp = join(d, name); const st = lstatSync(sp);
        if (st.isSymbolicLink()) continue;
        if (st.isDirectory()) { mkdirSync(dp, { recursive: true }); walk(sp, dp, depth + 1); continue; }
        if (!st.isFile()) continue;
        if (files + 1 > limits.maxFiles || bytes + st.size > limits.maxBytes) { truncated = true; continue; }
        try { copyFileSync(sp, dp); files++; bytes += st.size; } catch { truncated = true; } // unreadable agent file: skipped, reported
      }
    };
    walk(src, dst, 0);
    return { files, bytes, truncated };
  }

  /** Context files for a turn (transcript of COMMITTED, already-public contributions). Written app-side under
   *  published/_context/<role>/ and visible read-only at /published/... (only mounted after reveal). */
  writeContext(id: string, epoch: number, role: AgentRole, name: string, content: string): string {
    const dir = join(this.published(id, epoch), '_context', role); mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, name), content);
    return `/published/_context/${role}/${name}`;
  }
}
