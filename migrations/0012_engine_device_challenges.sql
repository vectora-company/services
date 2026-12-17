CREATE TABLE IF NOT EXISTS engine_device_challenges (
  account_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  nonce TEXT NOT NULL,
  expires_ms INTEGER NOT NULL,
  consumed_ms INTEGER,
  PRIMARY KEY (account_id, device_id, nonce)
);
CREATE INDEX IF NOT EXISTS engine_device_challenges_expiry
  ON engine_device_challenges(expires_ms);
