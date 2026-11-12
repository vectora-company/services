import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
// @ts-expect-error — Vite `?raw` import, resolvido em build/test time (esbuild).
import migrationSql from "../../migrations/0009_remove_catalog_tables.sql?raw";

const CATALOGS = ["mcp_catalog", "skills_catalog", "rag_packages"];

async function tableExists(name: string): Promise<boolean> {
  const row = await env.DB.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
  )
    .bind(name)
    .first();
  return row !== null;
}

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

describe("migration 0009 — remoção dos catálogos antigos", () => {
  it("o banco de teste já passou pela migration: só a Library resta", async () => {
    for (const table of CATALOGS) {
      expect(await tableExists(table), table).toBe(false);
    }
    for (const table of [
      "library_entries",
      "library_versions",
      "registry_sync_state",
    ]) {
      expect(await tableExists(table), table).toBe(true);
    }
  });

  it("apaga os três catálogos e preserva a Library, e é idempotente", async () => {
    for (const table of CATALOGS) {
      await env.DB.prepare(
        `CREATE TABLE IF NOT EXISTS ${table} (id TEXT PRIMARY KEY)`,
      ).run();
    }
    await env.DB.prepare(
      "INSERT OR IGNORE INTO library_entries (id, kind, slug, name) VALUES ('keep-0009', 'skills', 'keep/0009', 'Keep')",
    ).run();

    await applyMigration(migrationSql as string);
    await applyMigration(migrationSql as string);

    for (const table of CATALOGS) {
      expect(await tableExists(table), table).toBe(false);
    }
    const kept = await env.DB.prepare(
      "SELECT slug FROM library_entries WHERE id = 'keep-0009'",
    ).first();
    expect(kept).not.toBeNull();
  });
});
