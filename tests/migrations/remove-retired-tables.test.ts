import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
// @ts-expect-error — Vite `?raw` import, resolvido em build/test time (esbuild).
import migrationSql from "../../migrations/0007_remove_retired_tables.sql?raw";

const RETIRED = [
  "issues",
  "issue_comments",
  "issue_promotion_effects",
  "github_webhook_deliveries",
  "api_keys",
  "telemetry_events",
  "feature_sessions",
  "entitlements",
];

async function tableExists(name: string): Promise<boolean> {
  const row = await env.DB.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
  )
    .bind(name)
    .first();
  return row !== null;
}

describe("migration 0007 — remoção das tabelas retiradas", () => {
  it("o banco de teste já passou pela migration: nada retirado resta e o resto fica", async () => {
    for (const table of RETIRED) {
      expect(await tableExists(table), table).toBe(false);
    }
    for (const table of [
      "users",
      "waitlist",
      "relay_grants",
      "relay_sessions",
    ]) {
      expect(await tableExists(table), table).toBe(true);
    }
    const columns = await env.DB.prepare(
      "PRAGMA table_info(audit_events)",
    ).all<{
      name: string;
    }>();
    expect(columns.results.map((column) => column.name)).not.toContain(
      "feature",
    );
    expect(migrationSql).toContain("DROP TABLE IF EXISTS entitlements");
  });

  it("apaga só as tabelas retiradas e preserva usuários e lista de espera", async () => {
    // Recria as tabelas antigas para exercitar a migration em um banco existente.
    for (const table of RETIRED) {
      await env.DB.prepare(
        `CREATE TABLE IF NOT EXISTS ${table} (id TEXT PRIMARY KEY)`,
      ).run();
    }
    await env.DB.prepare(
      "ALTER TABLE audit_events ADD COLUMN feature TEXT",
    ).run();
    await env.DB.prepare("INSERT INTO waitlist (id, email) VALUES (?, ?)")
      .bind(crypto.randomUUID(), "fila-0007@example.com")
      .run();

    const statements = (migrationSql as string)
      .split("\n")
      .filter((line) => !line.trim().startsWith("--"))
      .join("\n")
      .split(";")
      .map((statement) => statement.trim())
      .filter(Boolean);
    for (const statement of statements) await env.DB.prepare(statement).run();

    for (const table of RETIRED) {
      expect(await tableExists(table), table).toBe(false);
    }
    const kept = await env.DB.prepare(
      "SELECT email FROM waitlist WHERE email = ?",
    )
      .bind("fila-0007@example.com")
      .first();
    expect(kept).not.toBeNull();
  });
});
