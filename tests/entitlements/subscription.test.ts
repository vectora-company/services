import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { createSession } from "../../src/auth/session";
import { entitlements } from "../../src/entitlements/routes";
import { grantEntitlement } from "../../src/entitlements/store";
import {
  OPEN_ENDED,
  deriveFromSubscription,
  reconcileSubscriptionEntitlements,
  syncSubscriptionEntitlements,
} from "../../src/entitlements/subscription";

const DAY = 24 * 60 * 60 * 1000;
const iso = (offsetDays: number) =>
  new Date(Date.now() + offsetDays * DAY).toISOString();

interface Actor {
  userId: string;
  token: string;
}

async function makeUser(sub?: {
  tier: string;
  status: string;
  trialEndsAt?: string;
}): Promise<Actor> {
  const userId = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO users (id, email, password_hash) VALUES (?, ?, ?)",
  )
    .bind(userId, `${userId}@example.com`, "pbkdf2$1$AA==$AA==")
    .run();
  if (sub) {
    await env.DB.prepare(
      `INSERT INTO subscriptions (id, user_id, tier, status, trial_ends_at, started_at)
       VALUES (?, ?, ?, ?, ?, datetime('now', '-10 days'))`,
    )
      .bind(
        crypto.randomUUID(),
        userId,
        sub.tier,
        sub.status,
        sub.trialEndsAt ?? null,
      )
      .run();
  }
  return { userId, token: (await createSession(env.DB, userId)).token };
}

const get = async (actor: Actor, feature = "remote_relay") => {
  const res = await entitlements.request(
    `/${feature}`,
    { headers: { Authorization: `Bearer ${actor.token}` } },
    env,
  );
  return (await res.json()) as {
    decision: { allowed: boolean; reason?: string };
    entitlement: { revision: number; status: string } | null;
  };
};

const setSub = (userId: string, sql: string) =>
  env.DB.prepare(`UPDATE subscriptions SET ${sql} WHERE user_id = ?`)
    .bind(userId)
    .run();

describe("deriveFromSubscription", () => {
  const now = new Date("2026-06-01T00:00:00.000Z");
  const base = {
    tier: "pro",
    status: "active",
    started_at: "2026-01-01 00:00:00",
    trial_ends_at: null,
  };

  it("ativa e em atraso liberam; trial vale até o fim do trial", () => {
    expect(deriveFromSubscription(base, now, null)).toEqual({
      status: "active",
      validFrom: "2026-01-01T00:00:00.000Z",
      validUntil: OPEN_ENDED,
    });
    expect(
      deriveFromSubscription({ ...base, status: "past_due" }, now, null)
        ?.status,
    ).toBe("active");
    expect(
      deriveFromSubscription(
        {
          ...base,
          status: "trialing",
          trial_ends_at: "2026-06-10T00:00:00.000Z",
        },
        now,
        null,
      )?.validUntil,
    ).toBe("2026-06-10T00:00:00.000Z");
  });

  it("sem plano pago e sem registro anterior não deriva nada; com registro anterior encerra", () => {
    expect(
      deriveFromSubscription({ ...base, tier: "free" }, now, null),
    ).toBeNull();
    expect(deriveFromSubscription(null, now, null)).toBeNull();
    const previous = {
      validFrom: "2026-01-01T00:00:00.000Z",
      validUntil: OPEN_ENDED,
    };
    expect(
      deriveFromSubscription(
        { ...base, tier: "free", status: "canceled" },
        now,
        previous,
      )?.status,
    ).toBe("revoked");
    expect(
      deriveFromSubscription(
        { ...base, tier: "free", status: "expired" },
        now,
        previous,
      )?.status,
    ).toBe("expired");
    expect(
      deriveFromSubscription(
        { ...base, status: "trialing", trial_ends_at: null },
        now,
        null,
      ),
    ).toBeNull();
  });
});

describe("assinatura Pro vira entitlement", () => {
  it("assinante ativo continua com acesso aos recursos pagos, sem subir a revisão à toa", async () => {
    const user = await makeUser({ tier: "pro", status: "active" });

    const first = await get(user);
    expect(first.decision).toEqual({ allowed: true });
    expect(first.entitlement?.revision).toBe(1);
    expect((await get(user, "gha_bot")).decision).toEqual({ allowed: true });
    expect((await get(user)).entitlement?.revision).toBe(1);
  });

  it("conta free e conta sem assinatura continuam sem acesso", async () => {
    const free = await makeUser({ tier: "free", status: "active" });
    const none = await makeUser();
    for (const user of [free, none]) {
      expect((await get(user)).decision).toEqual({
        allowed: false,
        reason: "missing",
      });
    }
  });

  it("trial vigente libera e trial vencido nega com motivo", async () => {
    const trial = await makeUser({
      tier: "pro",
      status: "trialing",
      trialEndsAt: iso(5),
    });
    expect((await get(trial)).decision).toEqual({ allowed: true });

    await setSub(trial.userId, `trial_ends_at = '${iso(-1)}'`);
    // a ponta do trial já passou: a conta deixa de ter validade e vira expirada
    await syncSubscriptionEntitlements(env.DB, trial.userId);
    expect((await get(trial)).decision).toEqual({
      allowed: false,
      reason: "expired",
    });
  });

  it("cancelar a assinatura nega na próxima consulta e derruba as sessões abertas", async () => {
    const user = await makeUser({ tier: "pro", status: "active" });
    const opened = await entitlements.request(
      "/remote_relay/sessions",
      { method: "POST", headers: { Authorization: `Bearer ${user.token}` } },
      env,
    );
    expect(opened.status).toBe(201);
    const { token } = (await opened.json()) as { token: string };

    await setSub(user.userId, "status = 'canceled', tier = 'free'");

    const check = () =>
      entitlements.request(
        "/sessions/check",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token }),
        },
        env,
      );
    const first = await check();
    expect(first.status).toBe(403);
    expect(await first.json()).toEqual({
      error: "entitlement_denied",
      reason: "entitlement_revoked",
    });
    const second = await check();
    expect(second.status).toBe(401);
    expect(await second.json()).toMatchObject({ error: "session_revoked" });
    expect((await get(user)).decision).toEqual({
      allowed: false,
      reason: "revoked",
    });
  });

  it("voltar a assinar reativa o mesmo registro", async () => {
    const user = await makeUser({ tier: "pro", status: "active" });
    await get(user);
    await setSub(user.userId, "status = 'canceled', tier = 'free'");
    expect((await get(user)).decision.allowed).toBe(false);
    await setSub(user.userId, "status = 'active', tier = 'pro'");

    const again = await get(user);
    expect(again.decision).toEqual({ allowed: true });
    expect(again.entitlement?.revision).toBe(3);
  });

  it("concessão do administrador não é alterada pela assinatura", async () => {
    const user = await makeUser({ tier: "pro", status: "active" });
    await grantEntitlement(env.DB, {
      accountId: user.userId,
      organizationId: null,
      feature: "remote_relay",
      status: "suspended",
      validFrom: iso(-1),
      validUntil: iso(30),
      limits: {},
    });

    expect(await syncSubscriptionEntitlements(env.DB, user.userId)).toBe(1);
    expect((await get(user)).decision).toEqual({
      allowed: false,
      reason: "suspended",
    });
    // o outro recurso, sem concessão manual, segue a assinatura
    expect((await get(user, "gha_bot")).decision).toEqual({ allowed: true });
  });
});

describe("reconcileSubscriptionEntitlements", () => {
  it("migra todos os assinantes Pro, é idempotente e depois acompanha o cancelamento", async () => {
    const pros = await Promise.all(
      Array.from({ length: 4 }, () =>
        makeUser({ tier: "pro", status: "active" }),
      ),
    );
    const free = await makeUser({ tier: "free", status: "active" });

    const first = await reconcileSubscriptionEntitlements(env.DB);
    expect(first).toBeGreaterThanOrEqual(8);
    expect(await reconcileSubscriptionEntitlements(env.DB)).toBe(0);

    for (const user of pros) {
      expect((await get(user)).decision).toEqual({ allowed: true });
      expect((await get(user, "gha_bot")).decision).toEqual({ allowed: true });
    }
    expect((await get(free)).decision.allowed).toBe(false);

    const [canceled] = pros;
    await setSub(canceled!.userId, "status = 'canceled', tier = 'free'");
    expect(await reconcileSubscriptionEntitlements(env.DB)).toBe(2);
    expect((await get(canceled!)).decision.allowed).toBe(false);
    expect((await get(pros[1]!)).decision.allowed).toBe(true);
  });
});
