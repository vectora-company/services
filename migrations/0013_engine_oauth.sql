CREATE TABLE IF NOT EXISTS engine_oauth_transactions (
  state TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  claim_hash TEXT NOT NULL,
  encrypted TEXT,
  status TEXT NOT NULL,
  expires_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS engine_oauth_expiry ON engine_oauth_transactions(expires_ms);
