-- Remove storage and entitlement data for the retired GitHub review integration.
DROP TABLE IF EXISTS gha_bot_review_jobs;
DROP TABLE IF EXISTS gha_bot_config;
DROP TABLE IF EXISTS gha_bot_tokens;

-- Rebuild the allowlisted feature constraint while preserving relay grants.
CREATE TABLE entitlements_without_legacy_review (
  id                      TEXT PRIMARY KEY,
  account_id              TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  organization_id         TEXT,
  feature                 TEXT NOT NULL CHECK (feature IN ('remote_relay')),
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

INSERT INTO entitlements_without_legacy_review (
  id, account_id, organization_id, feature, status, valid_from, valid_until,
  revision, max_concurrent_sessions, max_devices, source, created_at, updated_at
)
SELECT
  id, account_id, organization_id, feature, status, valid_from, valid_until,
  revision, max_concurrent_sessions, max_devices, source, created_at, updated_at
FROM entitlements
WHERE feature = 'remote_relay';

DROP TABLE entitlements;
ALTER TABLE entitlements_without_legacy_review RENAME TO entitlements;

CREATE UNIQUE INDEX entitlements_scope_idx
  ON entitlements(account_id, COALESCE(organization_id, ''), feature);
CREATE UNIQUE INDEX entitlements_organization_idx
  ON entitlements(organization_id, feature) WHERE organization_id IS NOT NULL;
