import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { createSession } from "../../src/auth/session";
import { entitlements } from "../../src/entitlements/routes";
import {
  decideEntitlement,
  getEntitlement,
  grantEntitlement,
} from "../../src/entitlements/store";

const DAY = 24 * 60 * 60 * 1000;
const iso = (offsetDays: number) =>
  new Date(Date.now() + offsetDays * DAY).toISOString();

async function makeUser(role: "user" | "admin" = "user") {
  const userId = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO users (id, email, password_hash, role) VALUES (?, ?, ?, ?)",
  )
    .bind(userId, `${userId}@example.com`, "pbkdf2$1$AA==$AA==", role)
    .run();
  const session = await createSession(env.DB, userId);
  return { userId, token: session.token };
}

function auth(token: string, json = false): HeadersInit {
  return {
    Authorization: `Bearer ${token}`,
    ...(json ? { "Content-Type": "application/json" } : {}),
  };
}

const active = () => ({
  accountId: "",
  organizationId: null,
  feature: "remote_relay" as const,
  validFrom: iso(-1),
  validUntil: iso(30),
  limits: { maxConcurrentSessions: 2, maxDevices: 5 },
});

describe("store de entitlements", () => {
  it("concede, lê e incrementa a revisão a cada concessão", async () => {
    const { userId } = await makeUser();

    const first = await grantEntitlement(env.DB, {
      ...active(),
      accountId: userId,
    });
    expect(first.revision).toBe(1);
    expect(first.status).toBe("active");

    const second = await grantEntitlement(env.DB, {
      ...active(),
      accountId: userId,
      limits: { maxDevices: 9 },
    });
    expect(second.revision).toBe(2);
    expect(second.limits).toEqual({ maxDevices: 9 });

    expect(await getEntitlement(env.DB, userId, null, "remote_relay")).toEqual(
      second,
    );
    expect(await getEntitlement(env.DB, userId, null, "gha_bot")).toBeNull();
  });

  it("recusa conta inexistente, datas invertidas e limite inválido", async () => {
    const { userId } = await makeUser();

    await expect(
      grantEntitlement(env.DB, { ...active(), accountId: "nao-existe" }),
    ).rejects.toThrow(/conta/);
    await expect(
      grantEntitlement(env.DB, {
        ...active(),
        accountId: userId,
        validFrom: iso(5),
        validUntil: iso(1),
      }),
    ).rejects.toThrow(/validade/);
    await expect(
      grantEntitlement(env.DB, {
        ...active(),
        accountId: userId,
        limits: { maxDevices: 0 },
      }),
    ).rejects.toThrow();
  });

  it("decide com o motivo certo para cada situação", async () => {
    const { userId } = await makeUser();
    const now = new Date();

    expect(
      (await decideEntitlement(env.DB, userId, "remote_relay", now)).decision,
    ).toEqual({
      allowed: false,
      reason: "missing",
    });

    await grantEntitlement(env.DB, { ...active(), accountId: userId });
    expect(
      (await decideEntitlement(env.DB, userId, "remote_relay", now)).decision,
    ).toEqual({
      allowed: true,
    });

    await grantEntitlement(env.DB, {
      ...active(),
      accountId: userId,
      status: "suspended",
    });
    expect(
      (await decideEntitlement(env.DB, userId, "remote_relay", now)).decision,
    ).toEqual({
      allowed: false,
      reason: "suspended",
    });

    await grantEntitlement(env.DB, {
      ...active(),
      accountId: userId,
      status: "revoked",
    });
    expect(
      (await decideEntitlement(env.DB, userId, "remote_relay", now)).decision,
    ).toEqual({
      allowed: false,
      reason: "revoked",
    });

    await grantEntitlement(env.DB, {
      ...active(),
      accountId: userId,
      validFrom: iso(-10),
      validUntil: iso(-1),
    });
    expect(
      (await decideEntitlement(env.DB, userId, "remote_relay", now)).decision,
    ).toEqual({
      allowed: false,
      reason: "expired",
    });

    await grantEntitlement(env.DB, {
      ...active(),
      accountId: userId,
      validFrom: iso(2),
      validUntil: iso(10),
    });
    expect(
      (await decideEntitlement(env.DB, userId, "remote_relay", now)).decision,
    ).toEqual({
      allowed: false,
      reason: "not_yet_valid",
    });
  });

  it("não mistura entitlements de contas diferentes", async () => {
    const a = await makeUser();
    const b = await makeUser();
    await grantEntitlement(env.DB, { ...active(), accountId: a.userId });

    expect(
      (await decideEntitlement(env.DB, b.userId, "remote_relay", new Date()))
        .decision,
    ).toEqual({ allowed: false, reason: "missing" });
  });
});

describe("GET /entitlements/:feature", () => {
  it("devolve a decisão e o registro da própria conta", async () => {
    const { userId, token } = await makeUser();
    await grantEntitlement(env.DB, { ...active(), accountId: userId });

    const res = await entitlements.request(
      "/remote_relay",
      { headers: auth(token) },
      env,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      feature: string;
      decision: { allowed: boolean };
      entitlement: { revision: number; accountId: string };
    };
    expect(body.feature).toBe("remote_relay");
    expect(body.decision).toEqual({ allowed: true });
    expect(body.entitlement.accountId).toBe(userId);
    expect(body.entitlement.revision).toBe(1);
  });

  it("nega com motivo quando não há entitlement, sem vazar de outra conta", async () => {
    const a = await makeUser();
    const b = await makeUser();
    await grantEntitlement(env.DB, { ...active(), accountId: a.userId });

    const res = await entitlements.request(
      "/remote_relay",
      { headers: auth(b.token) },
      env,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      feature: "remote_relay",
      decision: { allowed: false, reason: "missing" },
      entitlement: null,
    });
  });

  it("recusa sem sessão, com sessão inválida e com recurso desconhecido", async () => {
    const { token } = await makeUser();

    expect((await entitlements.request("/remote_relay", {}, env)).status).toBe(
      401,
    );
    expect(
      (
        await entitlements.request(
          "/remote_relay",
          { headers: auth("lixo") },
          env,
        )
      ).status,
    ).toBe(401);
    expect(
      (await entitlements.request("/ouro", { headers: auth(token) }, env))
        .status,
    ).toBe(400);
  });
});

describe("PUT /entitlements/admin/:accountId/:feature", () => {
  const body = () =>
    JSON.stringify({
      validFrom: iso(-1),
      validUntil: iso(30),
      limits: { maxDevices: 3 },
    });

  it("o administrador concede e revoga, e a conta passa a ver o efeito", async () => {
    const admin = await makeUser("admin");
    const user = await makeUser();

    const granted = await entitlements.request(
      `/admin/${user.userId}/remote_relay`,
      { method: "PUT", headers: auth(admin.token, true), body: body() },
      env,
    );
    expect(granted.status).toBe(200);
    expect(((await granted.json()) as { revision: number }).revision).toBe(1);

    const seen = await entitlements.request(
      "/remote_relay",
      { headers: auth(user.token) },
      env,
    );
    expect(((await seen.json()) as { decision: unknown }).decision).toEqual({
      allowed: true,
    });

    const revoked = await entitlements.request(
      `/admin/${user.userId}/remote_relay`,
      {
        method: "PUT",
        headers: auth(admin.token, true),
        body: JSON.stringify({
          status: "revoked",
          validFrom: iso(-1),
          validUntil: iso(30),
          limits: {},
        }),
      },
      env,
    );
    expect(((await revoked.json()) as { revision: number }).revision).toBe(2);

    const after = await entitlements.request(
      "/remote_relay",
      { headers: auth(user.token) },
      env,
    );
    expect(((await after.json()) as { decision: unknown }).decision).toEqual({
      allowed: false,
      reason: "revoked",
    });
  });

  it("recusa quem não é administrador e quem não tem sessão", async () => {
    const user = await makeUser();
    const other = await makeUser();

    const forbidden = await entitlements.request(
      `/admin/${other.userId}/remote_relay`,
      { method: "PUT", headers: auth(user.token, true), body: body() },
      env,
    );
    expect(forbidden.status).toBe(403);

    const anonymous = await entitlements.request(
      `/admin/${other.userId}/remote_relay`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: body(),
      },
      env,
    );
    expect(anonymous.status).toBe(403);
    expect(
      await getEntitlement(env.DB, other.userId, null, "remote_relay"),
    ).toBeNull();
  });

  it("valida corpo, datas, recurso e conta", async () => {
    const admin = await makeUser("admin");
    const user = await makeUser();
    const put = (path: string, payload: unknown) =>
      entitlements.request(
        path,
        {
          method: "PUT",
          headers: auth(admin.token, true),
          body: typeof payload === "string" ? payload : JSON.stringify(payload),
        },
        env,
      );

    expect((await put(`/admin/${user.userId}/remote_relay`, "{")).status).toBe(
      400,
    );
    expect(
      (
        await put(`/admin/${user.userId}/remote_relay`, {
          validFrom: "ontem",
          validUntil: iso(1),
          limits: {},
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await put(`/admin/${user.userId}/remote_relay`, {
          validFrom: iso(5),
          validUntil: iso(1),
          limits: {},
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await put(`/admin/${user.userId}/remote_relay`, {
          validFrom: iso(-1),
          validUntil: iso(1),
          limits: {},
          extra: true,
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await put(`/admin/${user.userId}/ouro`, {
          validFrom: iso(-1),
          validUntil: iso(1),
          limits: {},
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await put("/admin/nao-existe/remote_relay", {
          validFrom: iso(-1),
          validUntil: iso(1),
          limits: {},
        })
      ).status,
    ).toBe(404);
  });
});
