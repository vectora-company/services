// @ts-expect-error Vite resolves raw SQL imports.
import engineOAuthMigration from "../migrations/0013_engine_oauth.sql?raw";
// @ts-expect-error Vite resolves raw SQL imports.
import deviceChallengesMigration from "../migrations/0012_engine_device_challenges.sql?raw";
// @ts-expect-error Vite resolves raw SQL imports.
import engineDevicesMigration from "../migrations/0011_engine_devices.sql?raw";
// @ts-expect-error Vite resolves raw SQL imports.
import engineResourcesMigration from "../migrations/0010_engine_resources.sql?raw";
import { env } from "cloudflare:test";
import { beforeAll } from "vitest";
// @ts-expect-error — Vite `?raw` import, resolvido em build/test time (esbuild).
import schemaSql from "../migrations/0001_schema.sql?raw";
// @ts-expect-error — Vite `?raw` import, resolvido em build/test time (esbuild).
import registrySyncStateSql from "../migrations/0002_registry_sync_state.sql?raw";
// @ts-expect-error — Vite `?raw` import, resolvido em build/test time (esbuild).
import registrySyncSeedSql from "../migrations/0003_seed_registry_sync_state.sql?raw";
// @ts-expect-error — Vite `?raw` import, resolvido em build/test time (esbuild).
import registrySyncRunsSql from "../migrations/0004_registry_sync_runs.sql?raw";
// @ts-expect-error — Vite `?raw` import, resolvido em build/test time (esbuild).
import removeLegacyReviewSql from "../migrations/0005_remove_legacy_review.sql?raw";
// @ts-expect-error — Vite `?raw` import, resolvido em build/test time (esbuild).
import relayGrantsSql from "../migrations/0006_relay_grants.sql?raw";
// @ts-expect-error — Vite `?raw` import, resolvido em build/test time (esbuild).
import removeCatalogTablesSql from "../migrations/0009_remove_catalog_tables.sql?raw";
// @ts-expect-error — Vite `?raw` import, resolvido em build/test time (esbuild).
import libraryMigrationSql from "../migrations/0008_library.sql?raw";
// @ts-expect-error — Vite `?raw` import, resolvido em build/test time (esbuild).
import removeRetiredTablesSql from "../migrations/0007_remove_retired_tables.sql?raw";
// @ts-expect-error Vite resolves raw SQL imports.
import oauthIdentitiesMigration from "../migrations/0014_oauth_identities.sql?raw";

// Guarda de rede hermética. O `queueConsumers: ["vectora-email"]` do
// vitest.config faz o miniflare ENTREGAR de verdade os emails enfileirados
// (signup, gift, reset de senha…) ao `handleQueue`, que chama `sendEmail` →
// `fetch` real pra api.resend.com com a key fake (`test-resend-key`) → 401
// "API key is invalid" barulhento no stderr, chamada de rede real e teste
// não-hermético. Intercepta só o host do Resend com um 200 benigno; todo o
// resto passa direto. Testes que precisam controlar a resposta do Resend
// (queue-consumer.test.ts) sobrescrevem via `vi.stubGlobal("fetch", …)` e o
// `unstubAllGlobals` do afterEach restaura para esta guarda.
//
// registry.modelcontextprotocol.io também entra aqui: `scheduled()`
// (src/index.ts) dispara `runDiscovery` via `ctx.waitUntil`, e
// `waitOnExecutionContext` nos testes de index.test.ts espera essa promise
// terminar — sem essa guarda, os testes existentes de scheduled() fariam
// uma chamada de rede real a cada run. Resposta vazia (`servers: []`) é
// benigna: `discoverMcp` já trata lista vazia como "nada a inserir".
const _realFetch: typeof fetch = globalThis.fetch;
globalThis.fetch = function guardedFetch(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const url =
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.href
        : input.url;
  if (url.startsWith("https://api.resend.com")) {
    return Promise.resolve(new Response(null, { status: 200 }));
  }
  if (url.startsWith("https://registry.modelcontextprotocol.io")) {
    return Promise.resolve(
      new Response(JSON.stringify({ servers: [], metadata: {} }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
  }
  return _realFetch(input, init);
} as typeof fetch;

async function applyMigration(sql: string): Promise<void> {
  const withoutComments = sql
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n");
  const statements = withoutComments
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);
  for (const statement of statements) {
    await env.DB.prepare(statement).run();
  }
}

beforeAll(async () => {
  await applyMigration(schemaSql as string);
  await applyMigration(registrySyncStateSql as string);
  await applyMigration(registrySyncSeedSql as string);
  await applyMigration(registrySyncRunsSql as string);
  await applyMigration(removeLegacyReviewSql as string);
  await applyMigration(relayGrantsSql as string);
  await applyMigration(removeRetiredTablesSql as string);
  await applyMigration(libraryMigrationSql as string);
  await applyMigration(engineResourcesMigration as string);
  await applyMigration(engineDevicesMigration as string);
  await applyMigration(deviceChallengesMigration as string);
  await applyMigration(engineOAuthMigration as string);
  await applyMigration(removeCatalogTablesSql as string);
  await applyMigration(oauthIdentitiesMigration as string);
});
