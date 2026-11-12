import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
// @ts-expect-error — Vite `?raw` import, resolvido em build/test time (esbuild).
import migrationSql from "../../migrations/0006_relay_grants.sql?raw";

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

describe("migration 0006 — direito de uso do relay", () => {
  it("copia direitos e sessões das tabelas antigas e é idempotente", async () => {
    const userId = crypto.randomUUID();
    await env.DB.prepare(
      "INSERT INTO users (id, email, password_hash) VALUES (?, ?, ?)",
    )
      .bind(userId, `${userId}@example.com`, "hash")
      .run();
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS entitlements (
         id TEXT PRIMARY KEY, account_id TEXT NOT NULL, organization_id TEXT,
         feature TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active',
         valid_from TEXT NOT NULL, valid_until TEXT NOT NULL,
         revision INTEGER NOT NULL DEFAULT 1, max_concurrent_sessions INTEGER,
         max_devices INTEGER, source TEXT NOT NULL DEFAULT 'manual',
         created_at TEXT NOT NULL DEFAULT (datetime('now')),
         updated_at TEXT NOT NULL DEFAULT (datetime('now')))`,
    ).run();
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS feature_sessions (
         id TEXT PRIMARY KEY, account_id TEXT NOT NULL, organization_id TEXT,
         feature TEXT NOT NULL, entitlement_revision INTEGER NOT NULL,
         token_hash TEXT NOT NULL UNIQUE, expires_at TEXT NOT NULL,
         revoked_at TEXT, revoked_reason TEXT,
         created_at TEXT NOT NULL DEFAULT (datetime('now')))`,
    ).run();
    await env.DB.prepare(
      `INSERT INTO entitlements
         (id, account_id, feature, status, valid_from, valid_until, revision, source)
       VALUES (?, ?, 'remote_relay', 'active', '2026-01-01', '2027-01-01', 3, 'subscription')`,
    )
      .bind("grant-old", userId)
      .run();
    await env.DB.prepare(
      `INSERT INTO feature_sessions
         (id, account_id, feature, entitlement_revision, token_hash, expires_at, revoked_at, revoked_reason)
       VALUES (?, ?, 'remote_relay', 3, 'hash-1', '2026-02-01', '2026-01-15', 'entitlement_revoked')`,
    )
      .bind("session-old", userId)
      .run();

    await applyMigration(migrationSql as string);
    await applyMigration(migrationSql as string);

    const grant = await env.DB.prepare(
      "SELECT id, revision, source FROM relay_grants WHERE account_id = ?",
    )
      .bind(userId)
      .all();
    expect(grant.results).toEqual([
      { id: "grant-old", revision: 3, source: "subscription" },
    ]);
    const session = await env.DB.prepare(
      "SELECT id, grant_revision, revoked_reason FROM relay_sessions WHERE account_id = ?",
    )
      .bind(userId)
      .all();
    expect(session.results).toEqual([
      { id: "session-old", grant_revision: 3, revoked_reason: "grant_revoked" },
    ]);
  });
});
