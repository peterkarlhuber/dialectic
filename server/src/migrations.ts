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
  /* v3 — W2/W3: files, attachments, prompt versions, capability table, agent sessions, turns */
  `
  CREATE TABLE file_blob (
    hash TEXT PRIMARY KEY,
    bytes INTEGER NOT NULL,
    mime TEXT NOT NULL,
    created_at TEXT NOT NULL
  ) STRICT;
  CREATE TABLE attachment (
    id TEXT PRIMARY KEY,
    discussion_id TEXT NOT NULL REFERENCES discussion(id) ON DELETE CASCADE,
    brief_version INTEGER NOT NULL,
    blob_hash TEXT NOT NULL REFERENCES file_blob(hash),
    name TEXT NOT NULL,
    mime TEXT NOT NULL,
    bytes INTEGER NOT NULL,
    extraction TEXT NOT NULL CHECK (extraction IN ('text','native','unsupported')),
    created_at TEXT NOT NULL
  ) STRICT;
  CREATE INDEX attachment_by_discussion ON attachment(discussion_id, brief_version);
  CREATE TABLE prompt_version (
    role TEXT NOT NULL CHECK (role IN ('analyst','explorer','observer')),
    version INTEGER NOT NULL,
    text TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    actor TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (role, version)
  ) STRICT;
  CREATE TABLE capability (
    provider TEXT NOT NULL CHECK (provider IN ('openai','anthropic')),
    model TEXT NOT NULL,
    effort TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('verified','unsupported','unknown')),
    cli_version TEXT,
    checked_at TEXT NOT NULL,
    detail TEXT,
    PRIMARY KEY (provider, model, effort)
  ) STRICT;
  CREATE TABLE agent_session (
    id TEXT PRIMARY KEY,
    discussion_id TEXT NOT NULL REFERENCES discussion(id) ON DELETE CASCADE,
    epoch INTEGER NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('analyst','explorer','observer')),
    provider TEXT NOT NULL,
    native_ref TEXT,
    workspace_id TEXT NOT NULL,
    capability_snapshot TEXT NOT NULL,
    continuity TEXT NOT NULL DEFAULT 'native',
    created_at TEXT NOT NULL,
    UNIQUE (discussion_id, epoch, role)
  ) STRICT;
  CREATE TABLE turn (
    id TEXT PRIMARY KEY,
    discussion_id TEXT NOT NULL REFERENCES discussion(id) ON DELETE CASCADE,
    epoch INTEGER NOT NULL,
    round INTEGER NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('analyst','explorer','observer')),
    kind TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('running','complete','partial','failed','unknown','cancelled')),
    session_id TEXT REFERENCES agent_session(id),
    started_at TEXT NOT NULL,
    ended_at TEXT,
    output TEXT,
    metadata_json TEXT,
    context_hash TEXT,
    error TEXT,
    active_ms INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  CREATE UNIQUE INDEX turn_terminal_once ON turn(discussion_id, epoch, round, role, kind) WHERE status = 'complete' AND role != 'observer';
  CREATE INDEX turn_by_discussion ON turn(discussion_id, epoch, round);
  `,
  /* v4 — W3 controller: manual-mode authorizations, block reason */
  `
  ALTER TABLE discussion ADD COLUMN manual_next INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE discussion ADD COLUMN block_reason TEXT;
  `,
  /* v5 — W4: notebook versions, knowledge items/revisions, reports, exports */
  `
  CREATE TABLE notebook_version (
    id TEXT PRIMARY KEY,
    discussion_id TEXT NOT NULL REFERENCES discussion(id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    through_seq INTEGER NOT NULL,
    json TEXT NOT NULL,
    observer_turn_id TEXT REFERENCES turn(id),
    created_at TEXT NOT NULL,
    UNIQUE (discussion_id, version)
  ) STRICT;
  CREATE TABLE knowledge_item (
    id TEXT NOT NULL,
    discussion_id TEXT NOT NULL REFERENCES discussion(id) ON DELETE CASCADE,
    type TEXT NOT NULL,
    created_seq INTEGER NOT NULL,
    created_version INTEGER NOT NULL,
    PRIMARY KEY (discussion_id, id)
  ) STRICT;
  CREATE TABLE knowledge_revision (
    discussion_id TEXT NOT NULL,
    item_id TEXT NOT NULL,
    revision INTEGER NOT NULL,
    notebook_version INTEGER NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    evidence_status TEXT NOT NULL,
    lifecycle TEXT NOT NULL,
    positions_json TEXT NOT NULL,
    refs_json TEXT NOT NULL,
    reason TEXT NOT NULL,
    PRIMARY KEY (discussion_id, item_id, revision),
    FOREIGN KEY (discussion_id, item_id) REFERENCES knowledge_item(discussion_id, id) ON DELETE CASCADE
  ) STRICT;
  CREATE TABLE report (
    id TEXT PRIMARY KEY,
    discussion_id TEXT NOT NULL REFERENCES discussion(id) ON DELETE CASCADE,
    epoch INTEGER NOT NULL,
    version INTEGER NOT NULL,
    status TEXT NOT NULL,
    watermark INTEGER NOT NULL,
    draft_hash TEXT NOT NULL,
    markdown TEXT NOT NULL,
    summary TEXT NOT NULL,
    meta_json TEXT NOT NULL,
    turn_id TEXT REFERENCES turn(id),
    reason TEXT,
    created_at TEXT NOT NULL,
    UNIQUE (discussion_id, version)
  ) STRICT;
  CREATE TABLE source (
    id TEXT NOT NULL,
    discussion_id TEXT NOT NULL REFERENCES discussion(id) ON DELETE CASCADE,
    url TEXT NOT NULL,
    title TEXT,
    author TEXT,
    access_state TEXT NOT NULL DEFAULT 'mentioned',
    claim_check_state TEXT NOT NULL DEFAULT 'not_checked',
    retrieval_event_seq INTEGER,
    turn_id TEXT,
    role TEXT,
    metadata_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    PRIMARY KEY (discussion_id, id),
    UNIQUE (discussion_id, url)
  ) STRICT;
  CREATE TABLE artifact (
    id TEXT NOT NULL,
    discussion_id TEXT NOT NULL REFERENCES discussion(id) ON DELETE CASCADE,
    turn_id TEXT,
    role TEXT NOT NULL,
    name TEXT NOT NULL,
    version INTEGER NOT NULL,
    parent_version INTEGER,
    blob_hash TEXT NOT NULL REFERENCES file_blob(hash),
    visibility TEXT NOT NULL DEFAULT 'published',
    kind TEXT NOT NULL DEFAULT 'file',
    created_at TEXT NOT NULL,
    PRIMARY KEY (discussion_id, id),
    UNIQUE (discussion_id, role, name, version)
  ) STRICT;
  CREATE TABLE export_job (
    id TEXT PRIMARY KEY,
    discussion_id TEXT NOT NULL REFERENCES discussion(id) ON DELETE CASCADE,
    report_id TEXT REFERENCES report(id),
    format TEXT NOT NULL,
    status TEXT NOT NULL,
    blob_hash TEXT REFERENCES file_blob(hash),
    filename TEXT,
    error TEXT,
    created_at TEXT NOT NULL
  ) STRICT;
  `,
  /* v6 — W6 Living Knowledge: pins, staged mid-run files are brief versions (no table), artifact/source indexes */
  `
  CREATE TABLE pin (
    discussion_id TEXT NOT NULL REFERENCES discussion(id) ON DELETE CASCADE,
    item_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (discussion_id, item_id),
    FOREIGN KEY (discussion_id, item_id) REFERENCES knowledge_item(discussion_id, id) ON DELETE CASCADE
  ) STRICT;
  CREATE INDEX artifact_turn ON artifact(discussion_id, turn_id);
  CREATE INDEX source_turn ON source(discussion_id, turn_id);
  CREATE INDEX intervention_revises ON intervention(revises_id);
  `,
  /* v7 — W7 reviewed synthesis: structured review findings, job payloads (owner report revisions) */
  `
  CREATE TABLE review_finding (
    id TEXT NOT NULL,
    discussion_id TEXT NOT NULL REFERENCES discussion(id) ON DELETE CASCADE,
    report_id TEXT NOT NULL REFERENCES report(id) ON DELETE CASCADE,
    turn_id TEXT NOT NULL,
    reviewer TEXT NOT NULL CHECK (reviewer IN ('analyst','explorer')),
    draft_hash TEXT NOT NULL,
    code TEXT NOT NULL,
    severity TEXT NOT NULL CHECK (severity IN ('critical','high','medium','low','note')),
    description TEXT NOT NULL,
    recommendation TEXT NOT NULL,
    refs_json TEXT NOT NULL,
    disposition TEXT,
    disposition_reason TEXT,
    disposition_report_id TEXT REFERENCES report(id),
    created_at TEXT NOT NULL,
    PRIMARY KEY (discussion_id, id)
  ) STRICT;
  CREATE INDEX review_finding_report ON review_finding(report_id);
  ALTER TABLE job ADD COLUMN payload_json TEXT;
  `,
  /* v8 — W8 Connected Discovery: FTS5 search index, favorites, tags, branches, immutable context manifests */
  `
  CREATE VIRTUAL TABLE search_index USING fts5(discussion_id UNINDEXED, kind UNINDEXED, ref UNINDEXED, title, body, tokenize = 'unicode61 remove_diacritics 2');
  ALTER TABLE discussion ADD COLUMN favorite INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE tag (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE) STRICT;
  CREATE TABLE discussion_tag (
    discussion_id TEXT NOT NULL REFERENCES discussion(id) ON DELETE CASCADE,
    tag_id INTEGER NOT NULL REFERENCES tag(id) ON DELETE CASCADE,
    PRIMARY KEY (discussion_id, tag_id)
  ) STRICT;
  CREATE TABLE manifest (
    id TEXT PRIMARY KEY,
    discussion_id TEXT NOT NULL REFERENCES discussion(id) ON DELETE CASCADE,
    json TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    created_at TEXT NOT NULL
  ) STRICT;
  CREATE TABLE branch (
    child_id TEXT PRIMARY KEY REFERENCES discussion(id) ON DELETE CASCADE,
    parent_id TEXT REFERENCES discussion(id) ON DELETE SET NULL,
    parent_original_id TEXT NOT NULL,
    parent_title TEXT NOT NULL,
    origin_type TEXT NOT NULL,
    origin_id TEXT,
    origin_revision INTEGER,
    context_preset TEXT NOT NULL,
    snapshot_hash TEXT NOT NULL,
    manifest_id TEXT NOT NULL REFERENCES manifest(id),
    created_at TEXT NOT NULL
  ) STRICT;
  CREATE INDEX branch_parent ON branch(parent_id);
  `,
  /* v9 — 1.0.0-rc.1: persistent security clearance log (audit A01). The capability table is dropped: model and effort
     are passed unchanged to the official CLIs, which decide support (owner decision 2026-12-05). */
  `
  CREATE TABLE security_clearance (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    action TEXT NOT NULL CHECK (action IN ('grant','revoke')),
    json TEXT NOT NULL,
    created_at TEXT NOT NULL
  ) STRICT;
  DROP TABLE capability;
  `,
  /* v10 — 1.0.0-rc.2: an instruction that no agent claimed before the run ended is "not_delivered" (was left "queued"). */
  `
  CREATE TABLE delivery_v10 (
    intervention_id TEXT NOT NULL REFERENCES intervention(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('analyst','explorer','observer')),
    state TEXT NOT NULL CHECK (state IN ('queued','claimed','delivered','unknown','withdrawn','not_delivered')),
    turn_id TEXT,
    claimed_at TEXT,
    delivered_at TEXT,
    PRIMARY KEY (intervention_id, role)
  ) STRICT;
  INSERT INTO delivery_v10 SELECT intervention_id, role, state, turn_id, claimed_at, delivered_at FROM delivery;
  DROP TABLE delivery;
  ALTER TABLE delivery_v10 RENAME TO delivery;
  CREATE INDEX delivery_by_role ON delivery(role, state);
  `,
  /* v11 — 1.0.0-rc.3 Usage & Costs (F-093..F-100): one immutable usage record per provider call (turn attempt). The turn id is the
     primary key, so streaming events, resume, reconnect and restart can never record a call twice. Unknown values stay NULL
     (never 0). Costs are computed once at record time with the price list version stored next to them. Turns from before
     this migration have no record ("not recorded"); nothing is reconstructed retroactively. */
  `
  CREATE TABLE usage_record (
    turn_id TEXT PRIMARY KEY REFERENCES turn(id) ON DELETE CASCADE,
    discussion_id TEXT NOT NULL REFERENCES discussion(id) ON DELETE CASCADE,
    epoch INTEGER NOT NULL,
    round INTEGER NOT NULL,
    phase TEXT NOT NULL,
    role TEXT NOT NULL,
    provider TEXT NOT NULL,
    auth TEXT NOT NULL CHECK (auth IN ('subscription','api')),
    model TEXT,
    models_reported TEXT,
    effort TEXT,
    started_at TEXT NOT NULL,
    ended_at TEXT NOT NULL,
    duration_ms INTEGER,
    status TEXT NOT NULL,
    reason TEXT,
    submitted INTEGER NOT NULL,
    native_ref TEXT,
    usage_basis TEXT NOT NULL CHECK (usage_basis IN ('call','delta','unavailable')),
    usage_note TEXT,
    input_tokens INTEGER,
    cache_read_tokens INTEGER,
    cache_write_tokens INTEGER,
    output_tokens INTEGER,
    reasoning_tokens INTEGER,
    web_search_requests INTEGER,
    cumulative_json TEXT,
    cost_kind TEXT NOT NULL CHECK (cost_kind IN ('reported','estimated','unavailable','subscription')),
    cost_usd REAL,
    cost_complete INTEGER,
    cost_note TEXT,
    price_version TEXT,
    recorded_at TEXT NOT NULL
  ) STRICT;
  CREATE INDEX usage_by_time ON usage_record(ended_at);
  CREATE INDEX usage_by_discussion ON usage_record(discussion_id, ended_at);
  CREATE INDEX usage_by_native ON usage_record(provider, native_ref, ended_at);
  `,
  /* v12 — 1.0.0-rc.4 usage correctness: when earlier calls of the same native session reported no usage, the cumulative
     difference that a later call reveals covers several calls. It is kept on the later call's record as span_json (calls,
     turn ids, tokens, cost) and never attributed to that single call (its own tokens stay NULL). No other schema change. */
  `
  ALTER TABLE usage_record ADD COLUMN span_json TEXT;
  `,
  /* v13 — 1.0.0-rc.5: an incomplete estimate is not always a lower bound (e.g. cached input priced as uncached may
     overstate). cost_bound = exact | lower | approx; NULL for unavailable/subscription. Earlier incomplete records cannot
     tell the direction and become 'approx' (conservative); spans without cost_bound are read the same way. */
  `
  ALTER TABLE usage_record ADD COLUMN cost_bound TEXT CHECK (cost_bound IN ('exact','lower','approx'));
  UPDATE usage_record SET cost_bound = CASE cost_complete WHEN 1 THEN 'exact' WHEN 0 THEN 'approx' END WHERE cost_complete IS NOT NULL;
  `,
  /* v14 — usage survives deletion (Peter, 2026-12-06): deleting a discussion removes its content, but its usage records
     (provider, model, role, tokens, costs, times; no prompts, outputs or titles) stay so totals do not shrink. The records
     keep their turn/discussion ids without foreign keys; the Usage page shows them as "Deleted discussion". Rebuilt table,
     same columns in the same order. Records already removed by earlier deletions cannot be restored. */
  `
  CREATE TABLE usage_record_v14 (
    turn_id TEXT PRIMARY KEY,
    discussion_id TEXT NOT NULL,
    epoch INTEGER NOT NULL,
    round INTEGER NOT NULL,
    phase TEXT NOT NULL,
    role TEXT NOT NULL,
    provider TEXT NOT NULL,
    auth TEXT NOT NULL CHECK (auth IN ('subscription','api')),
    model TEXT,
    models_reported TEXT,
    effort TEXT,
    started_at TEXT NOT NULL,
    ended_at TEXT NOT NULL,
    duration_ms INTEGER,
    status TEXT NOT NULL,
    reason TEXT,
    submitted INTEGER NOT NULL,
    native_ref TEXT,
    usage_basis TEXT NOT NULL CHECK (usage_basis IN ('call','delta','unavailable')),
    usage_note TEXT,
    input_tokens INTEGER,
    cache_read_tokens INTEGER,
    cache_write_tokens INTEGER,
    output_tokens INTEGER,
    reasoning_tokens INTEGER,
    web_search_requests INTEGER,
    cumulative_json TEXT,
    cost_kind TEXT NOT NULL CHECK (cost_kind IN ('reported','estimated','unavailable','subscription')),
    cost_usd REAL,
    cost_complete INTEGER,
    cost_note TEXT,
    price_version TEXT,
    recorded_at TEXT NOT NULL,
    span_json TEXT,
    cost_bound TEXT CHECK (cost_bound IN ('exact','lower','approx'))
  ) STRICT;
  INSERT INTO usage_record_v14 SELECT * FROM usage_record;
  DROP TABLE usage_record;
  ALTER TABLE usage_record_v14 RENAME TO usage_record;
  CREATE INDEX usage_by_time ON usage_record(ended_at);
  CREATE INDEX usage_by_discussion ON usage_record(discussion_id, ended_at);
  CREATE INDEX usage_by_native ON usage_record(provider, native_ref, ended_at);
  `,
];
