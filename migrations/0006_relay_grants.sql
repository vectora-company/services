-- Direito de uso do relay remoto e suas sessões, sem a dimensão genérica de
-- recurso. Migration aditiva: copia os dados das tabelas `entitlements` e
-- `feature_sessions`, que continuam existindo até uma migration posterior.
CREATE TABLE IF NOT EXISTS relay_grants (
  id                      TEXT PRIMARY KEY,
  account_id              TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  organization_id         TEXT,
  status                  TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'expired', 'revoked', 'suspended')),
  valid_from              TEXT NOT NULL,
  valid_until             TEXT NOT NULL,
  revision                INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 0),
  max_concurrent_sessions INTEGER CHECK (max_concurrent_sessions IS NULL OR max_concurrent_sessions >= 1),
  max_devices             INTEGER CHECK (max_devices IS NULL OR max_devices >= 1),
  source                  TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'subscription')),
  created_at              TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at              TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS relay_grants_scope_idx
  ON relay_grants(account_id, COALESCE(organization_id, ''));
CREATE UNIQUE INDEX IF NOT EXISTS relay_grants_organization_idx
  ON relay_grants(organization_id) WHERE organization_id IS NOT NULL;

INSERT OR IGNORE INTO relay_grants (
  id, account_id, organization_id, status, valid_from, valid_until, revision,
  max_concurrent_sessions, max_devices, source, created_at, updated_at
)
SELECT
  id, account_id, organization_id, status, valid_from, valid_until, revision,
  max_concurrent_sessions, max_devices, source, created_at, updated_at
FROM entitlements
WHERE feature = 'remote_relay';

CREATE TABLE IF NOT EXISTS relay_sessions (
  id              TEXT PRIMARY KEY,
  account_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  organization_id TEXT,
  grant_revision  INTEGER NOT NULL,
  token_hash      TEXT NOT NULL UNIQUE,
  expires_at      TEXT NOT NULL,
  revoked_at      TEXT,
  revoked_reason  TEXT,
  created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS relay_sessions_account_idx
  ON relay_sessions(account_id);
CREATE INDEX IF NOT EXISTS relay_sessions_org_idx
  ON relay_sessions(organization_id) WHERE organization_id IS NOT NULL;

INSERT OR IGNORE INTO relay_sessions (
  id, account_id, organization_id, grant_revision, token_hash, expires_at,
  revoked_at, revoked_reason, created_at
)
SELECT
  id, account_id, organization_id, entitlement_revision, token_hash, expires_at,
  revoked_at, REPLACE(revoked_reason, 'entitlement_', 'grant_'), created_at
FROM feature_sessions
WHERE feature = 'remote_relay';
