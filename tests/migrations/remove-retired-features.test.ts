import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
// @ts-expect-error — Vite `?raw` import, resolvido em build/test time (esbuild).
import migrationSql from "../../migrations/0006_remove_issues_api_keys_telemetry.sql?raw";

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

async function tableExists(name: string): Promise<boolean> {
  const row = await env.DB.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
  )
    .bind(name)
    .first();
  return row !== null;
}

describe("migration 0006 — remoção de issues, API keys e telemetria", () => {
  it("remove só as tabelas retiradas e preserva os dados do restante", async () => {
    const userId = crypto.randomUUID();
    await env.DB.prepare(
      "INSERT INTO users (id, email, password_hash) VALUES (?, ?, ?)",
    )
      .bind(userId, `${userId}@example.com`, "hash")
      .run();
    await env.DB.prepare("INSERT INTO waitlist (id, email) VALUES (?, ?)")
      .bind(crypto.randomUUID(), "fila@example.com")
      .run();
    for (const table of [
      "issues",
      "issue_comments",
      "issue_promotion_effects",
      "github_webhook_deliveries",
      "api_keys",
      "telemetry_events",
    ]) {
      await env.DB.prepare(
        `CREATE TABLE IF NOT EXISTS ${table} (id TEXT PRIMARY KEY)`,
      ).run();
    }

    await applyMigration(migrationSql as string);
    await applyMigration(migrationSql as string);

    for (const table of [
      "issues",
      "issue_comments",
      "issue_promotion_effects",
      "github_webhook_deliveries",
      "api_keys",
      "telemetry_events",
    ]) {
      expect(await tableExists(table), table).toBe(false);
    }
    const user = await env.DB.prepare("SELECT id FROM users WHERE id = ?")
      .bind(userId)
      .first();
    const queued = await env.DB.prepare(
      "SELECT email FROM waitlist WHERE email = ?",
    )
      .bind("fila@example.com")
      .first();
    expect(user).not.toBeNull();
    expect(queued).not.toBeNull();
  });
});
