import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
// @ts-expect-error — Vite `?raw` import, resolvido em build/test time (esbuild).
import migrationSql from "../../migrations/0005_remove_legacy_review.sql?raw";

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

describe("migration 0005 — remoção da integração antiga", () => {
  it("remove só tabelas e entitlements antigos, preservando o relay", async () => {
    const userId = crypto.randomUUID();
    await env.DB.prepare(
      "INSERT INTO users (id, email, password_hash) VALUES (?, ?, ?)",
    )
      .bind(userId, `${userId}@example.com`, "hash")
      .run();

    await env.DB.prepare("DROP TABLE IF EXISTS entitlements").run();
    await env.DB.prepare(
      `
      CREATE TABLE entitlements (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        organization_id TEXT,
        feature TEXT NOT NULL CHECK (feature IN ('remote_relay', 'gha_bot')),
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'expired', 'revoked', 'suspended')),
        valid_from TEXT NOT NULL,
        valid_until TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 0),
        max_concurrent_sessions INTEGER CHECK (max_concurrent_sessions IS NULL OR max_concurrent_sessions >= 1),
        max_devices INTEGER CHECK (max_devices IS NULL OR max_devices >= 1),
        source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'subscription')),
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      )
    `,
    ).run();
    await env.DB.prepare(
      "CREATE UNIQUE INDEX entitlements_scope_idx ON entitlements(account_id, COALESCE(organization_id, ''), feature)",
    ).run();
    await env.DB.prepare(
      "CREATE UNIQUE INDEX entitlements_organization_idx ON entitlements(organization_id, feature) WHERE organization_id IS NOT NULL",
    ).run();
    await env.DB.prepare(
      "INSERT INTO entitlements (id, account_id, feature, valid_from, valid_until) VALUES (?, ?, 'remote_relay', '2026-01-01', '2027-01-01'), (?, ?, 'gha_bot', '2026-01-01', '2027-01-01')",
    )
      .bind("relay", userId, "old-review", userId)
      .run();
    await env.DB.prepare(
      "CREATE TABLE gha_bot_tokens (id TEXT PRIMARY KEY)",
    ).run();
    await env.DB.prepare(
      "CREATE TABLE gha_bot_config (id TEXT PRIMARY KEY)",
    ).run();
    await env.DB.prepare(
      "CREATE TABLE gha_bot_review_jobs (id TEXT PRIMARY KEY)",
    ).run();

    await applyMigration(migrationSql as string);

    const remaining = await env.DB.prepare(
      "SELECT id, feature FROM entitlements ORDER BY id",
    ).all<{ id: string; feature: string }>();
    expect(remaining.results).toEqual([
      { id: "relay", feature: "remote_relay" },
    ]);
    for (const table of [
      "gha_bot_tokens",
      "gha_bot_config",
      "gha_bot_review_jobs",
    ]) {
      const row = await env.DB.prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
      )
        .bind(table)
        .first();
      expect(row).toBeNull();
    }
    await expect(
      env.DB.prepare(
        "INSERT INTO entitlements (id, account_id, feature, valid_from, valid_until) VALUES ('blocked', ?, 'gha_bot', '2026-01-01', '2027-01-01')",
      )
        .bind(userId)
        .run(),
    ).rejects.toThrow();
  });
});
