import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { listAudit } from "../../src/audit/store";
import { createSession } from "../../src/auth/session";
import { entitlements } from "../../src/entitlements/routes";
import {
  expireDueEntitlements,
  grantEntitlement,
} from "../../src/entitlements/store";
import { organizations } from "../../src/organizations/routes";

const DAY = 24 * 60 * 60 * 1000;
const iso = (offsetDays: number) =>
  new Date(Date.now() + offsetDays * DAY).toISOString();

interface Actor {
  userId: string;
  token: string;
}

async function makeUser(role: "user" | "admin" = "user"): Promise<Actor> {
  const userId = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO users (id, email, password_hash, role) VALUES (?, ?, ?, ?)",
  )
    .bind(userId, `${userId}@example.com`, "pbkdf2$1$AA==$AA==", role)
    .run();
  return { userId, token: (await createSession(env.DB, userId)).token };
}

function request(
  app: typeof entitlements | typeof organizations,
  actor: Actor | null,
  method: string,
  path: string,
  body?: unknown,
) {
  return app.request(
    path,
    {
      method,
      headers: {
        ...(actor ? { Authorization: `Bearer ${actor.token}` } : {}),
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    env,
  );
}

const ent = (accountId: string, extra: Record<string, unknown> = {}) => ({
  accountId,
  organizationId: null,
  feature: "remote_relay" as const,
  validFrom: iso(-1),
  validUntil: iso(30),
  limits: { maxConcurrentSessions: 2 },
  ...extra,
});

async function openSession(actor: Actor, organizationId?: string) {
  const res = await request(
    entitlements,
    actor,
    "POST",
    "/remote_relay/sessions",
    organizationId ? { organizationId } : undefined,
  );
  return {
    status: res.status,
    body: (await res.json()) as {
      token: string;
      expiresAt: string;
      error?: string;
      reason?: string;
    },
  };
}

const check = (token: string) =>
  request(entitlements, null, "POST", "/sessions/check", { token });

describe("sessões de recurso", () => {
  it("abre com entitlement ativo e confere; a validade respeita o fim do entitlement", async () => {
    const user = await makeUser();
    await grantEntitlement(
      env.DB,
      ent(user.userId, {
        validUntil: new Date(Date.now() + 60_000).toISOString(),
      }),
    );

    const opened = await openSession(user);
    expect(opened.status).toBe(201);
    expect(
      Date.parse(opened.body.expiresAt.replace(" ", "T") + "Z"),
    ).toBeLessThan(Date.now() + 120_000);

    const res = await check(opened.body.token);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      allowed: true,
      feature: "remote_relay",
      entitlementRevision: 1,
    });
  });

  it("nega sem entitlement, sem sessão web e com recurso inválido", async () => {
    const user = await makeUser();
    const denied = await openSession(user);
    expect(denied.status).toBe(403);
    expect(denied.body).toEqual({
      error: "entitlement_denied",
      reason: "missing",
    });

    expect(
      (await request(entitlements, null, "POST", "/remote_relay/sessions"))
        .status,
    ).toBe(401);
    expect(
      (await request(entitlements, user, "POST", "/ouro/sessions")).status,
    ).toBe(400);
    expect(
      (
        await request(entitlements, user, "POST", "/remote_relay/sessions", {
          extra: 1,
        })
      ).status,
    ).toBe(400);
  });

  it("recusa token desconhecido, corpo inválido e sessão expirada", async () => {
    const user = await makeUser();
    await grantEntitlement(env.DB, ent(user.userId));
    const { body } = await openSession(user);

    expect((await check("00")).status).toBe(401);
    expect(
      (await request(entitlements, null, "POST", "/sessions/check", {})).status,
    ).toBe(400);

    await env.DB.prepare(
      "UPDATE feature_sessions SET expires_at = datetime('now', '-1 minute')",
    ).run();
    const expired = await check(body.token);
    expect(expired.status).toBe(401);
    expect(await expired.json()).toEqual({ error: "session_expired" });
  });

  it("respeita o limite de sessões simultâneas, inclusive em pedidos concorrentes", async () => {
    const user = await makeUser();
    await grantEntitlement(env.DB, ent(user.userId));

    const results = await Promise.all(
      Array.from({ length: 5 }, () => openSession(user)),
    );
    expect(results.filter((r) => r.status === 201)).toHaveLength(2);
    expect(
      results.filter((r) => r.status === 409).map((r) => r.body.error),
    ).toEqual([
      "session_limit_reached",
      "session_limit_reached",
      "session_limit_reached",
    ]);
  });
});

describe("mudança de entitlement derruba as sessões", () => {
  async function scenario() {
    const admin = await makeUser("admin");
    const user = await makeUser();
    await grantEntitlement(env.DB, ent(user.userId));
    const { body } = await openSession(user);
    const put = (payload: Record<string, unknown>) =>
      request(
        entitlements,
        admin,
        "PUT",
        `/admin/${user.userId}/remote_relay`,
        payload,
      );
    return { admin, user, token: body.token, put };
  }

  it.each([
    ["revoked", "entitlement_revoked"],
    ["suspended", "entitlement_suspended"],
  ])("status %s", async (status, reason) => {
    const { token, put } = await scenario();
    await put({ status, validFrom: iso(-1), validUntil: iso(30), limits: {} });

    const res = await check(token);
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "session_revoked", reason });
  });

  it("downgrade de limite derruba; renovação mantém", async () => {
    const { token, put } = await scenario();

    await put({
      validFrom: iso(-1),
      validUntil: iso(60),
      limits: { maxConcurrentSessions: 2 },
    });
    expect((await check(token)).status).toBe(200);

    await put({
      validFrom: iso(-1),
      validUntil: iso(60),
      limits: { maxConcurrentSessions: 1 },
    });
    const res = await check(token);
    expect(res.status).toBe(401);
    expect(((await res.json()) as { reason: string }).reason).toBe(
      "entitlement_downgraded",
    );
  });

  it("expiração no meio da sessão nega na próxima conferência", async () => {
    const user = await makeUser();
    await grantEntitlement(env.DB, ent(user.userId));
    const { body } = await openSession(user);
    await env.DB.prepare(
      "UPDATE entitlements SET valid_until = ? WHERE account_id = ?",
    )
      .bind(new Date(Date.now() - 1000).toISOString(), user.userId)
      .run();

    const res = await check(body.token);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      error: "entitlement_denied",
      reason: "entitlement_expired",
    });
    expect((await check(body.token)).status).toBe(401);
  });

  it("o cron marca como expirado, audita e derruba as sessões", async () => {
    const user = await makeUser();
    await grantEntitlement(env.DB, ent(user.userId));
    const { body } = await openSession(user);
    await env.DB.prepare(
      "UPDATE entitlements SET valid_until = ? WHERE account_id = ?",
    )
      .bind(new Date(Date.now() - 1000).toISOString(), user.userId)
      .run();

    expect(await expireDueEntitlements(env.DB)).toBeGreaterThanOrEqual(1);
    expect(await expireDueEntitlements(env.DB)).toBe(0);

    const res = await check(body.token);
    expect(res.status).toBe(401);
    expect(((await res.json()) as { reason: string }).reason).toBe(
      "entitlement_expired",
    );
    const events = await listAudit(env.DB, { accountId: user.userId }, 10);
    expect(events.map((e) => e.action)).toContain("entitlement.expired");
  });
});

describe("sessões de organização", () => {
  async function orgScenario() {
    const admin = await makeUser("admin");
    const owner = await makeUser();
    const member = await makeUser();
    const outsider = await makeUser();
    const orgId = (
      (await (
        await request(organizations, owner, "POST", "/", { name: "Acme" })
      ).json()) as { id: string }
    ).id;
    await env.DB.prepare("UPDATE organizations SET seat_limit = 5 WHERE id = ?")
      .bind(orgId)
      .run();
    await env.DB.prepare(
      "INSERT INTO organization_members (organization_id, user_id, role) VALUES (?, ?, 'member')",
    )
      .bind(orgId, member.userId)
      .run();
    await request(
      organizations,
      admin,
      "PUT",
      `/admin/${orgId}/entitlements/remote_relay`,
      {
        validFrom: iso(-1),
        validUntil: iso(30),
        limits: { maxConcurrentSessions: 3 },
      },
    );
    return { admin, owner, member, outsider, orgId };
  }

  it("só membros usam o entitlement da organização; quem não participa recebe 404", async () => {
    const { member, outsider, orgId } = await orgScenario();
    expect((await openSession(member, orgId)).status).toBe(201);
    expect((await openSession(outsider, orgId)).status).toBe(404);
  });

  it("remover ou suspender o membro e suspender a organização derrubam as sessões", async () => {
    const { admin, owner, member, orgId } = await orgScenario();

    const first = await openSession(member, orgId);
    await request(
      organizations,
      owner,
      "PATCH",
      `/${orgId}/members/${member.userId}`,
      {
        status: "suspended",
      },
    );
    const suspended = await check(first.body.token);
    expect(suspended.status).toBe(401);
    expect(((await suspended.json()) as { reason: string }).reason).toBe(
      "member_suspended",
    );

    await request(
      organizations,
      owner,
      "PATCH",
      `/${orgId}/members/${member.userId}`,
      {
        status: "active",
      },
    );
    const second = await openSession(member, orgId);
    expect(second.status).toBe(201);
    await request(
      organizations,
      owner,
      "DELETE",
      `/${orgId}/members/${member.userId}`,
    );
    expect(
      ((await (await check(second.body.token)).json()) as { reason: string })
        .reason,
    ).toBe("member_removed");

    await env.DB.prepare(
      "INSERT INTO organization_members (organization_id, user_id, role) VALUES (?, ?, 'member')",
    )
      .bind(orgId, member.userId)
      .run();
    const third = await openSession(member, orgId);
    expect(third.status).toBe(201);
    await request(organizations, admin, "PUT", `/admin/${orgId}`, {
      status: "suspended",
    });
    expect(
      ((await (await check(third.body.token)).json()) as { reason: string })
        .reason,
    ).toBe("organization_suspended");
  });

  it("revogar o entitlement da organização derruba as sessões dos membros", async () => {
    const { admin, member, orgId } = await orgScenario();
    const { body } = await openSession(member, orgId);

    await request(
      organizations,
      admin,
      "PUT",
      `/admin/${orgId}/entitlements/remote_relay`,
      {
        status: "revoked",
        validFrom: iso(-1),
        validUntil: iso(30),
        limits: {},
      },
    );
    expect((await check(body.token)).status).toBe(401);
  });
});

describe("auditoria", () => {
  it("registra concessão, renovação, revogação e acessos da conta, só para o administrador", async () => {
    const admin = await makeUser("admin");
    const user = await makeUser();
    const put = (payload: Record<string, unknown>) =>
      request(
        entitlements,
        admin,
        "PUT",
        `/admin/${user.userId}/remote_relay`,
        payload,
      );
    const base = { validFrom: iso(-1), validUntil: iso(30), limits: {} };

    await put(base);
    await put({ ...base, validUntil: iso(60) });
    await openSession(user);
    await put({ ...base, status: "revoked" });
    await openSession(user);

    const res = await request(
      entitlements,
      admin,
      "GET",
      `/admin/${user.userId}/audit`,
    );
    expect(res.status).toBe(200);
    const { events } = (await res.json()) as {
      events: { action: string; actorId: string | null }[];
    };
    expect(events.map((e) => e.action)).toEqual([
      "access.denied",
      "entitlement.revoked",
      "access.granted",
      "entitlement.renewed",
      "entitlement.granted",
    ]);
    expect(events.at(-1)?.actorId).toBe(admin.userId);

    expect(
      (await request(entitlements, user, "GET", `/admin/${user.userId}/audit`))
        .status,
    ).toBe(403);
  });

  it("registra a vida da organização e só owner/admin leem; o conteúdo não vaza entre organizações", async () => {
    const owner = await makeUser();
    const member = await makeUser();
    const other = await makeUser();
    const create = async (actor: Actor) =>
      (
        (await (
          await request(organizations, actor, "POST", "/", { name: "Org" })
        ).json()) as { id: string }
      ).id;
    const orgId = await create(owner);
    const otherOrg = await create(other);
    await env.DB.prepare("UPDATE organizations SET seat_limit = 5").run();
    await env.DB.prepare(
      "INSERT INTO organization_members (organization_id, user_id, role) VALUES (?, ?, 'member')",
    )
      .bind(orgId, member.userId)
      .run();

    await request(
      organizations,
      owner,
      "PATCH",
      `/${orgId}/members/${member.userId}`,
      {
        role: "admin",
      },
    );
    await request(organizations, owner, "POST", `/${orgId}/invites`, {
      email: "novo@example.com",
    });
    await request(
      organizations,
      owner,
      "DELETE",
      `/${orgId}/members/${member.userId}`,
    );

    const res = await request(
      organizations,
      owner,
      "GET",
      `/${orgId}/audit?limit=10`,
    );
    expect(res.status).toBe(200);
    const { events } = (await res.json()) as {
      events: { action: string; organizationId: string }[];
    };
    expect(events.map((e) => e.action)).toEqual([
      "member.removed",
      "invite.created",
      "member.role_changed",
      "organization.created",
    ]);
    expect(events.every((e) => e.organizationId === orgId)).toBe(true);

    expect(
      (await request(organizations, member, "GET", `/${orgId}/audit`)).status,
    ).toBe(404);
    expect(
      (await request(organizations, other, "GET", `/${orgId}/audit`)).status,
    ).toBe(404);
    expect(
      (await request(organizations, other, "GET", `/${otherOrg}/audit`)).status,
    ).toBe(200);
  });
});
