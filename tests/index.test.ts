import {
  createExecutionContext,
  createScheduledController,
  env,
  waitOnExecutionContext,
} from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import { createSession, sha256Hex } from "../src/auth/session";
import worker from "../src/index";

// Testes que tocam o Durable Object de verdade (SQLite no disco) — mesma
// limitação de gateway/gateway-session.test.ts: workerd não libera o lock
// do arquivo no Windows antes do cleanup do isolated storage. Passa em CI
// (Linux/Ubuntu).
const itDO = env.TEST_IS_WINDOWS === "1" ? it.skip : it;

async function createSubscription(tier: "free" | "pro"): Promise<string> {
  const userId = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO users (id, email, password_hash) VALUES (?, ?, ?)",
  )
    .bind(userId, `${userId}@example.com`, "pbkdf2$1$AA==$AA==")
    .run();
  await env.DB.prepare(
    "INSERT INTO subscriptions (id, user_id, tier, status, currency) VALUES (?, ?, ?, 'active', 'BRL')",
  )
    .bind(crypto.randomUUID(), userId, tier)
    .run();
  return (await createSession(env.DB, userId)).token;
}

async function createVectoraToken(tier: "free" | "pro"): Promise<string> {
  const userId = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO users (id, email, password_hash) VALUES (?, ?, ?)",
  )
    .bind(userId, `${userId}@example.com`, "pbkdf2$1$AA==$AA==")
    .run();
  await env.DB.prepare(
    "INSERT INTO subscriptions (id, user_id, tier, status, currency) VALUES (?, ?, ?, 'active', 'BRL')",
  )
    .bind(crypto.randomUUID(), userId, tier)
    .run();
  const token = `vectora-${crypto.randomUUID()}`;
  await env.DB.prepare(
    "INSERT INTO tokens (id, user_id, token, token_hash) VALUES (?, ?, ?, ?)",
  )
    .bind(crypto.randomUUID(), userId, token, await sha256Hex(token))
    .run();
  return token;
}

describe("fetch dispatch by hostname", () => {
  it("routes gateway.vectora.chat to the gateway handler (DO-free /oauth/token endpoint)", async () => {
    const ctx = createExecutionContext();
    const req = new Request("https://gateway.vectora.chat/oauth/token", {
      method: "POST",
      headers: {
        Authorization: "Bearer test-oauth-secret",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ state: "s1", token: "tok" }),
    });
    const res = await worker.fetch(req, env, ctx);
    await waitOnExecutionContext(ctx);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  // A consulta da sessão usa um token de Connect e exige a conta Pro associada.
  // {token}.vectora.chat/health/{token} (path testado antes) cai na branch
  // de subdomínio de sessão, cujo dispatcher só reconhece paths de controle
  // reservados (/_health, /_revoke, /_set-secret) COM header interno — sem
  // ele (como aqui, um GET externo comum) trata como request tunelado
  // qualquer e enfileira (202), nunca bate no fast-path de health.
  itDO(
    "blocks the gateway session health endpoint for an unowned token",
    async () => {
      const ctx = createExecutionContext();
      const req = new Request("https://gateway.vectora.chat/health/abc123", {
        method: "GET",
      });
      const res = await worker.fetch(req, env, ctx);
      await waitOnExecutionContext(ctx);
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: "pro_required" });
    },
  );

  it("routes an unrecognized host to the services app", async () => {
    const ctx = createExecutionContext();
    const req = new Request("https://services.vectora.company/health");
    const res = await worker.fetch(req, env, ctx);
    await waitOnExecutionContext(ctx);
    expect(res.status).toBe(200);
    const body = await res.json<{ server: string }>();
    expect(body.server).toBe("vectora-services");
  });

  it("routes /download to the merged updates app on the default host", async () => {
    const ctx = createExecutionContext();
    // Corpo "unknown channel" só vem do updates app — prova que a rota
    // chegou lá, sem precisar simular um download completo.
    const req = new Request(
      "https://services.vectora.company/download/latest/win-x64.exe",
    );
    const res = await worker.fetch(req, env, ctx);
    await waitOnExecutionContext(ctx);
    expect(res.status).toBe(404);
    expect(await res.text()).toBe("unknown channel");
  });

  it("requires Pro for customer APIs while leaving health and updates public", async () => {
    const anonymous = await worker.fetch(
      new Request("https://services.vectora.company/registry/mcp"),
      env,
      createExecutionContext(),
    );
    expect(anonymous.status).toBe(401);
    expect(await anonymous.json()).toEqual({ error: "unauthorized" });

    const freeToken = await createSubscription("free");
    const free = await worker.fetch(
      new Request("https://services.vectora.company/registry/mcp", {
        headers: { Authorization: `Bearer ${freeToken}` },
      }),
      env,
      createExecutionContext(),
    );
    expect(free.status).toBe(403);
    expect(await free.json()).toEqual({ error: "pro_required" });

    const proToken = await createSubscription("pro");
    const pro = await worker.fetch(
      new Request("https://services.vectora.company/registry/mcp", {
        headers: { Authorization: `Bearer ${proToken}` },
      }),
      env,
      createExecutionContext(),
    );
    expect(pro.status).toBe(200);

    const health = await worker.fetch(
      new Request("https://services.vectora.company/health"),
      env,
      createExecutionContext(),
    );
    expect(health.status).toBe(200);
    const update = await worker.fetch(
      new Request(
        "https://services.vectora.company/download/latest/win-x64.exe",
      ),
      env,
      createExecutionContext(),
    );
    expect(update.status).toBe(404);
    expect(await update.text()).toBe("unknown channel");
  });

  it("authorizes Vectora tokens on Pro customer APIs", async () => {
    const freeToken = await createVectoraToken("free");
    const free = await worker.fetch(
      new Request("https://services.vectora.company/registry/mcp", {
        headers: { "X-Vectora-Token": freeToken },
      }),
      env,
      createExecutionContext(),
    );
    expect(free.status).toBe(403);
    expect(await free.json()).toEqual({ error: "pro_required" });

    const freeTelemetry = await worker.fetch(
      new Request("https://services.vectora.company/telemetry/ingest", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${freeToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          source: "vectora-app",
          eventType: "startup",
        }),
      }),
      env,
      createExecutionContext(),
    );
    expect(freeTelemetry.status).toBe(403);
    expect(await freeTelemetry.json()).toEqual({ error: "pro_required" });

    const proToken = await createVectoraToken("pro");
    const pro = await worker.fetch(
      new Request("https://services.vectora.company/registry/mcp", {
        headers: { Authorization: `Bearer ${proToken}` },
      }),
      env,
      createExecutionContext(),
    );
    expect(pro.status).toBe(200);
  });

  it("requires Pro for issue operations while keeping intake assets and waitlist public", async () => {
    const anonymous = await worker.fetch(
      new Request("https://services.vectora.company/issues"),
      env,
      createExecutionContext(),
    );
    expect(anonymous.status).toBe(401);

    const freeToken = await createSubscription("free");
    const free = await worker.fetch(
      new Request("https://services.vectora.company/issues", {
        headers: { Authorization: `Bearer ${freeToken}` },
      }),
      env,
      createExecutionContext(),
    );
    expect(free.status).toBe(403);
    expect(await free.json()).toEqual({ error: "pro_required" });

    const proToken = await createSubscription("pro");
    const pro = await worker.fetch(
      new Request("https://services.vectora.company/issues", {
        headers: { Authorization: `Bearer ${proToken}` },
      }),
      env,
      createExecutionContext(),
    );
    expect(pro.status).toBe(200);
    expect(Array.isArray(await pro.json())).toBe(true);

    const waitlist = await worker.fetch(
      new Request("https://services.vectora.company/issues/waitlist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "person@example.com" }),
      }),
      env,
      createExecutionContext(),
    );
    expect(waitlist.status).not.toBe(401);
    expect(waitlist.status).not.toBe(403);

    const asset = await worker.fetch(
      new Request(
        "https://services.vectora.company/issues/files/issues/missing/file.png",
      ),
      env,
      createExecutionContext(),
    );
    expect(asset.status).toBe(404);
  });

  it("routes any other host to the services app", async () => {
    const ctx = createExecutionContext();
    const req = new Request("https://services.vectora.company/health");
    const res = await worker.fetch(req, env, ctx);
    await waitOnExecutionContext(ctx);
    expect(res.status).toBe(200);
    const body = await res.json<{ server: string }>();
    expect(body.server).toBe("vectora-services");
  });
});

describe("scheduled()", () => {
  it("enqueues a gdpr_delete_user job via waitUntil for each expired user", async () => {
    const userId = crypto.randomUUID();
    await env.DB.prepare(
      "INSERT INTO users (id, email, password_hash, soft_delete_at) VALUES (?, ?, ?, ?)",
    )
      .bind(
        userId,
        `${userId}@example.com`,
        "pbkdf2$1$AA==$AA==",
        new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString(),
      )
      .run();

    const sendSpy = vi.spyOn(env.JOBS_QUEUE, "send");
    const ctx = createExecutionContext();
    await worker.scheduled!(createScheduledController(), env, ctx);
    await waitOnExecutionContext(ctx);

    expect(sendSpy).toHaveBeenCalledWith({
      type: "gdpr_delete_user",
      userId,
    });

    // scheduled() só enfileira — o usuário continua no D1 até o consumer
    // da fila chamar hardDeleteOneUser.
    const stillThere = await env.DB.prepare("SELECT id FROM users WHERE id = ?")
      .bind(userId)
      .first();
    expect(stillThere).not.toBeNull();
  });

  it("expires gift subscriptions whose current_period_end has passed, leaving lifetime gifts untouched", async () => {
    const expiredUserId = crypto.randomUUID();
    const lifetimeUserId = crypto.randomUUID();
    for (const id of [expiredUserId, lifetimeUserId]) {
      await env.DB.prepare(
        "INSERT INTO users (id, email, password_hash) VALUES (?, ?, ?)",
      )
        .bind(id, `${id}@example.com`, "pbkdf2$1$AA==$AA==")
        .run();
    }
    await env.DB.prepare(
      "INSERT INTO subscriptions (id, user_id, tier, status, provider, current_period_end) VALUES (?, ?, 'pro', 'active', 'gift', ?)",
    )
      .bind(
        crypto.randomUUID(),
        expiredUserId,
        new Date(Date.now() - 1000).toISOString(),
      )
      .run();
    await env.DB.prepare(
      "INSERT INTO subscriptions (id, user_id, tier, status, provider, current_period_end) VALUES (?, ?, 'pro', 'active', 'gift', NULL)",
    )
      .bind(crypto.randomUUID(), lifetimeUserId)
      .run();

    const ctx = createExecutionContext();
    await worker.scheduled!(createScheduledController(), env, ctx);
    await waitOnExecutionContext(ctx);

    const expired = await env.DB.prepare(
      "SELECT status, tier FROM subscriptions WHERE user_id = ?",
    )
      .bind(expiredUserId)
      .first<{ status: string; tier: string }>();
    expect(expired).toEqual({ status: "expired", tier: "free" });

    const lifetime = await env.DB.prepare(
      "SELECT status, tier FROM subscriptions WHERE user_id = ?",
    )
      .bind(lifetimeUserId)
      .first<{ status: string; tier: string }>();
    expect(lifetime).toEqual({ status: "active", tier: "pro" });
  });
});
