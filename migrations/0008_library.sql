-- Library: um índice único para MCP, Skills e Memory Buckets. O D1 guarda o
-- índice e a busca (FTS5); os arquivos ficam no R2, sob um prefixo por tipo.
-- Migration aditiva: copia os catálogos antigos, que continuam existindo até
-- uma migration posterior. Em catálogos antigos com várias linhas por pacote, a
-- versão mais recente é a da linha atualizada por último.
CREATE TABLE IF NOT EXISTS library_entries (
  id               TEXT PRIMARY KEY,
  kind             TEXT NOT NULL CHECK (kind IN ('mcp', 'skills', 'memory-buckets')),
  slug             TEXT NOT NULL,
  name             TEXT NOT NULL,
  description      TEXT NOT NULL DEFAULT '',
  category         TEXT,
  tags             TEXT NOT NULL DEFAULT '[]',
  origin           TEXT NOT NULL DEFAULT 'curated' CHECK (origin IN ('curated', 'official', 'github', 'community')),
  publisher_id     TEXT REFERENCES users(id) ON DELETE SET NULL,
  verified         INTEGER NOT NULL DEFAULT 0,
  vectora_verified INTEGER NOT NULL DEFAULT 0,
  downloads_count  INTEGER NOT NULL DEFAULT 0,
  rank             INTEGER NOT NULL DEFAULT 0,
  status           TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'missing')),
  snapshot_id      TEXT,
  latest_version   TEXT,
  detail           TEXT NOT NULL DEFAULT '{}',
  created_at       TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at       TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (kind, slug)
);

CREATE INDEX IF NOT EXISTS library_entries_rank_idx
  ON library_entries (kind, status, rank DESC, downloads_count DESC);

CREATE TABLE IF NOT EXISTS library_versions (
  id          TEXT PRIMARY KEY,
  entry_id    TEXT NOT NULL REFERENCES library_entries(id) ON DELETE CASCADE,
  version     TEXT NOT NULL DEFAULT '0.0.1',
  size_bytes  INTEGER,
  checksum    TEXT,
  storage_key TEXT,
  source_url  TEXT,
  status      TEXT NOT NULL DEFAULT 'ready' CHECK (status IN ('ready', 'pending', 'failed')),
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (entry_id, version)
);

CREATE VIRTUAL TABLE IF NOT EXISTS library_search USING fts5(
  name, description, tags, entry_id UNINDEXED
);

INSERT OR IGNORE INTO library_entries (
  id, kind, slug, name, description, category, tags, origin, verified,
  vectora_verified, downloads_count, rank, status, snapshot_id, latest_version, detail, updated_at
)
SELECT
  id, 'mcp', id, name, description, category, '[]', catalog_source, 0,
  vectora_verified, downloads_count, stars_count,
  CASE catalog_status WHEN 'active' THEN 'active' ELSE 'missing' END,
  snapshot_id, '0.0.1',
  json_object(
    'install_cmd', install_cmd, 'env_vars', json(env_vars), 'homepage', homepage,
    'icon_url', icon_url, 'publisher', publisher, 'publisher_url', publisher_url,
    'runtime_hint', runtime_hint, 'package_identifier', package_identifier,
    'transport', transport, 'server_url', server_url
  ),
  updated_at
FROM mcp_catalog;

INSERT OR IGNORE INTO library_versions (id, entry_id, version, status, created_at)
SELECT id, id, '0.0.1', 'ready', updated_at FROM mcp_catalog;

INSERT OR IGNORE INTO library_entries (
  id, kind, slug, name, description, category, tags, origin, publisher_id,
  verified, vectora_verified, downloads_count, latest_version, detail, updated_at
)
SELECT
  s.id, 'skills', COALESCE(NULLIF(s.package_name, ''), s.id), s.name, s.description,
  s.category, s.tags, s.catalog_source, s.publisher_id, s.verified,
  s.vectora_verified, s.downloads_count, s.version,
  json_object('source', s.source, 'package_name', s.package_name),
  s.updated_at
FROM skills_catalog s
WHERE COALESCE(s.package_name, '') NOT LIKE '@vectora/%'
  AND COALESCE(s.package_name, '') NOT LIKE '@vectora-ai/%'
  AND s.id NOT LIKE 'vectora/%'
  AND s.id NOT LIKE 'vectora-%'
  AND s.id = (
    SELECT s2.id FROM skills_catalog s2
     WHERE COALESCE(NULLIF(s2.package_name, ''), s2.id) = COALESCE(NULLIF(s.package_name, ''), s.id)
     ORDER BY s2.updated_at DESC, s2.id LIMIT 1
  );

INSERT OR IGNORE INTO library_versions (id, entry_id, version, source_url, status, created_at)
SELECT
  s.id,
  (SELECT e.id FROM library_entries e
    WHERE e.kind = 'skills' AND e.slug = COALESCE(NULLIF(s.package_name, ''), s.id)),
  s.version, s.source, 'ready', s.updated_at
FROM skills_catalog s
WHERE COALESCE(s.package_name, '') NOT LIKE '@vectora/%'
  AND COALESCE(s.package_name, '') NOT LIKE '@vectora-ai/%'
  AND s.id NOT LIKE 'vectora/%'
  AND s.id NOT LIKE 'vectora-%';

INSERT OR IGNORE INTO library_entries (
  id, kind, slug, name, description, origin, publisher_id, verified,
  downloads_count, latest_version, detail, updated_at
)
SELECT
  p.id, 'memory-buckets', COALESCE(NULLIF(p.package_name, ''), p.id), p.name,
  COALESCE(p.description, ''),
  CASE WHEN p.publisher_id IS NULL THEN 'curated' ELSE 'community' END,
  p.publisher_id, p.verified, p.downloads_count, p.version,
  json_object(
    'embed_model', p.embed_model, 'license', p.license,
    'source_lib', p.source_lib, 'source_version', p.source_version
  ),
  p.updated_at
FROM rag_packages p
WHERE p.id = (
  SELECT p2.id FROM rag_packages p2
   WHERE COALESCE(NULLIF(p2.package_name, ''), p2.id) = COALESCE(NULLIF(p.package_name, ''), p.id)
   ORDER BY p2.updated_at DESC, p2.id LIMIT 1
);

INSERT OR IGNORE INTO library_versions (
  id, entry_id, version, size_bytes, checksum, storage_key, source_url, status, created_at
)
SELECT
  p.id,
  (SELECT e.id FROM library_entries e
    WHERE e.kind = 'memory-buckets' AND e.slug = COALESCE(NULLIF(p.package_name, ''), p.id)),
  p.version, p.size_bytes, p.checksum,
  CASE WHEN substr(p.storage_url, 1, 54) = 'https://services.vectora.company/memory-buckets/files/'
       THEN substr(p.storage_url, 55)
  END,
  CASE WHEN substr(p.storage_url, 1, 54) = 'https://services.vectora.company/memory-buckets/files/'
       THEN NULL ELSE p.storage_url END,
  p.status, p.updated_at
FROM rag_packages p;

DELETE FROM library_search;
INSERT INTO library_search (name, description, tags, entry_id)
SELECT name, description, tags, id FROM library_entries WHERE status = 'active';
