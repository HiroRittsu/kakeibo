CREATE TABLE mcp_oauth_attempts (
  id TEXT PRIMARY KEY,
  query TEXT NOT NULL,
  csrf TEXT,
  session_digest TEXT,
  expires_at INTEGER NOT NULL
);
CREATE INDEX idx_mcp_oauth_expiry ON mcp_oauth_attempts (expires_at);
