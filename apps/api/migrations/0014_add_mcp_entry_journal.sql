CREATE TABLE mcp_write_requests (
  family_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  PRIMARY KEY (family_id, actor_id, request_id)
);

CREATE TABLE mcp_write_results (
  family_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  item_index INTEGER NOT NULL,
  status INTEGER NOT NULL,
  body TEXT NOT NULL,
  balance_start_ym TEXT,
  PRIMARY KEY (family_id, actor_id, request_id, item_index)
);

CREATE TABLE mcp_entry_history (
  sequence INTEGER PRIMARY KEY,
  family_id TEXT NOT NULL,
  entry_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  changed_at TEXT NOT NULL,
  before_json TEXT,
  after_json TEXT NOT NULL
);

CREATE INDEX mcp_entry_history_by_entry ON mcp_entry_history(family_id, entry_id, sequence DESC);
