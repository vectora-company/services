import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
// @ts-expect-error — Vite `?raw` import, resolvido em build/test time (esbuild).
import migrationSql from "../../migrations/0008_library.sql?raw";

async function applyMigration(sql: string): Promise<void> {
  const statements = sql
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n")
    .split(";")
    .map((statement) => statement.trim())
    .filter(Boolean);
  for (const statement of statements) await env.DB.prepare(statement).run();
}

async function createLegacyCatalogs(): Promise<void> {
  // A migration 0009 remove estas tabelas do banco de teste; recria o formato
  // antigo para exercitar a cópia em um banco existente.
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS mcp_catalog (
       id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL,
       install_cmd TEXT NOT NULL, env_vars TEXT NOT NULL DEFAULT '[]',
       homepage TEXT, category TEXT NOT NULL, icon_url TEXT, publisher TEXT,
       publisher_url TEXT, stars_count INTEGER NOT NULL DEFAULT 0,
       runtime_hint TEXT, package_identifier TEXT,
       transport TEXT NOT NULL DEFAULT 'stdio', server_url TEXT,
       catalog_source TEXT NOT NULL DEFAULT 'curated',
       vectora_verified INTEGER NOT NULL DEFAULT 0,
       downloads_count INTEGER NOT NULL DEFAULT 0, snapshot_id TEXT,
       last_seen_at TEXT, catalog_status TEXT NOT NULL DEFAULT 'active',
       updated_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  ).run();
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS skills_catalog (
       id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL,
       source TEXT NOT NULL, package_name TEXT,
       version TEXT NOT NULL DEFAULT '0.0.1', tags TEXT NOT NULL DEFAULT '[]',
       category TEXT, catalog_source TEXT NOT NULL DEFAULT 'curated',
       vectora_verified INTEGER NOT NULL DEFAULT 0, publisher_id TEXT,
       verified INTEGER NOT NULL DEFAULT 0,
       downloads_count INTEGER NOT NULL DEFAULT 0,
       updated_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  ).run();
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS rag_packages (
       id TEXT PRIMARY KEY, name TEXT NOT NULL, source_lib TEXT NOT NULL,
       source_version TEXT NOT NULL, package_name TEXT,
       version TEXT NOT NULL DEFAULT '0.0.1', size_bytes INTEGER NOT NULL,
       checksum TEXT NOT NULL, storage_url TEXT NOT NULL,
       status TEXT NOT NULL DEFAULT 'ready', status_reason TEXT,
       embed_model TEXT, publisher_id TEXT,
       verified INTEGER NOT NULL DEFAULT 0,
       downloads_count INTEGER NOT NULL DEFAULT 0, license TEXT,
       description TEXT, updated_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  ).run();
}

describe("migration 0008 — Library", () => {
  it("copia MCP, Skills e Memory Buckets dos catálogos antigos, agrupa versões e é idempotente", async () => {
    await createLegacyCatalogs();
    await env.DB.prepare(
      `INSERT INTO mcp_catalog (id, name, description, install_cmd, env_vars, category, catalog_source, stars_count, catalog_status)
       VALUES ('mig/mcp', 'Mig MCP', 'd', 'npx mig', '["TOKEN"]', 'dev', 'official', 7, 'active')`,
    ).run();
    await env.DB.prepare(
      `INSERT INTO skills_catalog (id, name, description, source, package_name, version, tags, catalog_source, updated_at)
       VALUES ('mig/skill-1', 'Mig Skill', 'd', 'https://github.com/mig/skill', 'mig-skill', '0.9.0', '["a"]', 'github', '2026-01-01 00:00:00'),
              ('mig/skill-2', 'Mig Skill', 'd', 'https://github.com/mig/skill', 'mig-skill', '0.10.0', '["a"]', 'github', '2026-02-01 00:00:00'),
              ('vectora/legado', 'Legado', 'd', 'https://github.com/x/y', NULL, '0.0.1', '[]', 'curated', '2026-01-01 00:00:00')`,
    ).run();
    await env.DB.prepare(
      `INSERT INTO rag_packages (id, name, source_lib, source_version, package_name, version, size_bytes, checksum, storage_url, embed_model, description)
       VALUES ('rag-1', 'Docs', 'lib', '1', 'docs', '1.0.0', 10, 'c1', 'https://services.vectora.company/memory-buckets/files/memory-buckets/rag-1/a.bin', 'm', 'desc'),
              ('rag-2', 'Docs', 'lib', '1', 'docs', '1.1.0', 12, 'c2', 'https://cdn.example.com/docs-1.1.0.tar.gz', 'm', 'desc')`,
    ).run();

    await applyMigration(migrationSql as string);
    await applyMigration(migrationSql as string);

    const mcp = await env.DB.prepare(
      "SELECT origin, rank, status, json_extract(detail, '$.install_cmd') AS install_cmd, json_extract(detail, '$.env_vars[0]') AS env_var FROM library_entries WHERE kind = 'mcp' AND slug = 'mig/mcp'",
    ).first();
    expect(mcp).toEqual({
      origin: "official",
      rank: 7,
      status: "active",
      install_cmd: "npx mig",
      env_var: "TOKEN",
    });

    const skills = await env.DB.prepare(
      "SELECT slug, latest_version FROM library_entries WHERE kind = 'skills' AND slug IN ('mig-skill', 'vectora/legado', 'mig/skill-1', 'mig/skill-2')",
    ).all();
    expect(skills.results).toEqual([
      { slug: "mig-skill", latest_version: "0.10.0" },
    ]);

    const buckets = await env.DB.prepare(
      "SELECT slug FROM library_entries WHERE kind = 'memory-buckets' AND slug = 'docs'",
    ).all();
    expect(buckets.results).toHaveLength(1);
    const versions = await env.DB.prepare(
      `SELECT v.version, v.storage_key, v.source_url FROM library_versions v
         JOIN library_entries e ON e.id = v.entry_id
        WHERE e.kind = 'memory-buckets' AND e.slug = 'docs' ORDER BY v.version`,
    ).all();
    expect(versions.results).toEqual([
      {
        version: "1.0.0",
        storage_key: "memory-buckets/rag-1/a.bin",
        source_url: null,
      },
      {
        version: "1.1.0",
        storage_key: null,
        source_url: "https://cdn.example.com/docs-1.1.0.tar.gz",
      },
    ]);

    const indexed = await env.DB.prepare(
      "SELECT COUNT(*) AS total FROM library_search WHERE library_search MATCH 'docs*'",
    ).first<{ total: number }>();
    expect(indexed?.total).toBe(1);
  });
});
