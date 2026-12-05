// Ordered, append-only migrations. Never edit a shipped migration; add a new one.
export const MIGRATIONS: string[] = [
  /* v1 — W1 core: discussions, immutable brief/config revisions, event journal, jobs, interventions */
  `
  CREATE TABLE discussion (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL DEFAULT '',
    profile TEXT NOT NULL DEFAULT 'auto',
    state TEXT NOT NULL,
    resume_state TEXT,
    version INTEGER NOT NULL DEFAULT 1,
    epoch INTEGER NOT NULL DEFAULT 1,
    parent_id TEXT,
    archived_at TEXT,
    completed_rounds INTEGER NOT NULL DEFAULT 0,
    next_role TEXT,
    active_ms INTEGER NOT NULL DEFAULT 0,
    brief_version INTEGER NOT NULL DEFAULT 0,
    config_version INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  ) STRICT;
  CREATE TABLE brief (
    discussion_id TEXT NOT NULL REFERENCES discussion(id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    original_prompt TEXT NOT NULL,
    objective TEXT,
    language TEXT,
    constraints TEXT,
    author TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (discussion_id, version)
  ) STRICT;
  CREATE TABLE config (
    discussion_id TEXT NOT NULL REFERENCES discussion(id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    json TEXT NOT NULL,
    actor TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (discussion_id, version)
  ) STRICT;
  CREATE TABLE event (
    discussion_id TEXT NOT NULL REFERENCES discussion(id) ON DELETE CASCADE,
    seq INTEGER NOT NULL,
    turn_id TEXT,
    kind TEXT NOT NULL,
    actor TEXT NOT NULL,
    ts TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    redacted INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (discussion_id, seq)
  ) STRICT;
  CREATE TABLE job (
    id TEXT PRIMARY KEY,
    discussion_id TEXT NOT NULL REFERENCES discussion(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    state TEXT NOT NULL,
    claim_id TEXT,
    deadline TEXT,
    attempt INTEGER NOT NULL DEFAULT 0,
    watermark INTEGER,
    idempotency_key TEXT NOT NULL UNIQUE,
    error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  ) STRICT;
  CREATE TABLE intervention (
    id TEXT PRIMARY KEY,
    discussion_id TEXT NOT NULL REFERENCES discussion(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL DEFAULT 1,
    target TEXT NOT NULL CHECK (target IN ('both','analyst','explorer','observer')),
    kind TEXT NOT NULL DEFAULT 'message',
    text TEXT NOT NULL,
    ref_json TEXT,
    timing TEXT NOT NULL DEFAULT 'next' CHECK (timing IN ('next','pause_first')),
    status TEXT NOT NULL,
    idempotency_key TEXT NOT NULL,
    revises_id TEXT REFERENCES intervention(id),
    created_at TEXT NOT NULL,
    UNIQUE (discussion_id, idempotency_key)
  ) STRICT;
  CREATE TABLE delivery (
    intervention_id TEXT NOT NULL REFERENCES intervention(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('analyst','explorer','observer')),
    state TEXT NOT NULL CHECK (state IN ('queued','claimed','delivered','unknown','withdrawn')),
    turn_id TEXT,
    claimed_at TEXT,
    delivered_at TEXT,
    PRIMARY KEY (intervention_id, role)
  ) STRICT;
  CREATE TABLE preferences (key TEXT PRIMARY KEY, json TEXT NOT NULL) STRICT;
  CREATE INDEX event_by_turn ON event(discussion_id, turn_id);
  CREATE INDEX delivery_by_role ON delivery(role, state);
  `,
  /* v2 — owner authentication: hashed session tokens with CSRF token, idle + absolute expiry */
  `
  CREATE TABLE auth_session (
    token_hash TEXT PRIMARY KEY,
    csrf TEXT NOT NULL,
    created_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  ) STRICT;
  `,
];
