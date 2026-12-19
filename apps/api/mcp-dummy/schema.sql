-- Apply ONLY to a separate MCP_DUMMY_DB database, never to the ledger DB.
CREATE TABLE IF NOT EXISTS mcp_dummy_oauth_attempts (
  id TEXT PRIMARY KEY,
  query TEXT NOT NULL,
  csrf TEXT,
  session_digest TEXT,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS mcp_dummy_oauth_expiry ON mcp_dummy_oauth_attempts (expires_at);

CREATE TABLE IF NOT EXISTS mcp_dummy_entries (
  id TEXT PRIMARY KEY,
  amount INTEGER NOT NULL CHECK (amount BETWEEN 1 AND 999999),
  category TEXT NOT NULL CHECK (category IN ('test-food', 'test-transport', 'test-other'))
);
