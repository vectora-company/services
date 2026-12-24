-- Identidades de login OAuth (GitHub e Google) vinculadas a uma conta.
-- A identidade é (provider, provider_subject): e-mail muda e pode ser
-- reutilizado, então ele é só o dado de vínculo inicial, nunca a chave.
ALTER TABLE users ADD COLUMN avatar_url TEXT;

CREATE TABLE IF NOT EXISTS oauth_identities (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider         TEXT NOT NULL CHECK (provider IN ('github', 'google')),
  provider_subject TEXT NOT NULL,
  email            TEXT,
  email_verified   INTEGER NOT NULL DEFAULT 0,
  display_name     TEXT,
  avatar_url       TEXT,
  created_at       TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at       TEXT NOT NULL DEFAULT (datetime('now')),
  last_login_at    TEXT,
  UNIQUE (provider, provider_subject)
);

CREATE INDEX IF NOT EXISTS oauth_identities_user_id_idx
  ON oauth_identities(user_id);
