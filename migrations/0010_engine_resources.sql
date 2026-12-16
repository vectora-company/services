CREATE TABLE IF NOT EXISTS engine_resource_revisions (
  scope TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('skills', 'mcp', 'memory-buckets', 'credentials')),
  resource_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision > 0),
  digest TEXT,
  size_bytes INTEGER NOT NULL CHECK (size_bytes >= 0),
  deleted INTEGER NOT NULL CHECK (deleted IN (0, 1)),
  created_ms INTEGER NOT NULL,
  PRIMARY KEY (scope, kind, resource_id, revision)
);
