import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { createSession } from "../../src/auth/session";
import { getOrganizationRelayGrant } from "../../src/remote-relay/store";
import { organizations } from "../../src/organizations/routes";
import { givePro } from "../helpers/pro";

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
  const session = await createSession(env.DB, userId);
  return { userId, token: session.token };
}

function call(
  actor: Actor | null,
  method: string,
  path: string,
  body?: unknown,
) {
  const headers: Record<string, string> = {};
  if (actor) headers.Authorization = `Bearer ${actor.token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  return organizations.request(
    path,
    {
      method,
      headers,
      body:
        body === undefined
          ? undefined
          : typeof body === "string"
            ? body
            : JSON.stringify(body),
    },
    env,
  );
}

async function createOrg(owner: Actor, name = "Acme Ltda"): Promise<string> {
  await givePro(owner.userId);
  const res = await call(owner, "POST", "/", { name });
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

/** Entra na organização por inserção direta: os convites vêm em outra fatia. */
async function addMember(
  orgId: string,
  user: Actor,
  role: "admin" | "member" = "member",
  status: "active" | "suspended" = "active",
) {
  await env.DB.prepare(
    "INSERT INTO organization_members (organization_id, user_id, role, status) VALUES (?, ?, ?, ?)",
  )
    .bind(orgId, user.userId, role, status)
    .run();
}

async function setSeats(admin: Actor, orgId: string, seatLimit: number) {
  return call(admin, "PUT", `/admin/${orgId}`, { seatLimit });
}

describe("criar e consultar organizações", () => {
  it("quem cria vira owner e a organização aparece na lista", async () => {
    const owner = await makeUser();
    // Sem Pro não cria.
    const free = await call(owner, "POST", "/", { name: "Acme Ltda" });
    expect(free.status).toBe(403);
    expect(await free.json()).toEqual({ error: "pro_required" });
    await givePro(owner.userId);
    const res = await call(owner, "POST", "/", { name: "  Acme Ltda  " });
    expect(res.status).toBe(201);
    const org = (await res.json()) as {
      id: string;
      name: string;
      role: string;
      seatLimit: number;
      seatsUsed: number;
      status: string;
    };
    expect(org).toMatchObject({
      name: "Acme Ltda",
      role: "owner",
      seatLimit: 1,
      seatsUsed: 1,
      status: "active",
    });

    const list = (await (await call(owner, "GET", "/")).json()) as {
      organizations: { id: string }[];
    };
    expect(list.organizations.map((o) => o.id)).toEqual([org.id]);
  });

  it("recusa nome inválido, corpo malformado e quem não tem sessão", async () => {
    const user = await makeUser();
    await givePro(user.userId);
    for (const body of [
      { name: "A" },
      { name: "x".repeat(121) },
      {},
      { name: 5 },
      { name: "Ok Co", extra: 1 },
      "{",
    ]) {
      expect((await call(user, "POST", "/", body)).status).toBe(400);
    }
    expect((await call(null, "POST", "/", { name: "Acme" })).status).toBe(401);
    expect((await call(null, "GET", "/")).status).toBe(401);
  });

  it("quem não é membro recebe 404, sem revelar que a organização existe", async () => {
    const owner = await makeUser();
    const stranger = await makeUser();
    const orgId = await createOrg(owner);

    expect((await call(stranger, "GET", `/${orgId}`)).status).toBe(404);
    expect((await call(stranger, "GET", `/${orgId}/members`)).status).toBe(404);
    expect((await call(stranger, "GET", "/nao-existe")).status).toBe(404);
    expect(
      (
        (await (await call(stranger, "GET", "/")).json()) as {
          organizations: unknown[];
        }
      ).organizations,
    ).toEqual([]);
  });

  it("lista os membros com papel e estado", async () => {
    const owner = await makeUser();
    const member = await makeUser();
    const orgId = await createOrg(owner);
    await addMember(orgId, member);

    const res = await call(member, "GET", `/${orgId}/members`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      members: { userId: string; role: string; status: string }[];
    };
    expect(
      body.members.map((m) => [m.userId, m.role, m.status]).sort(),
    ).toEqual(
      [
        [owner.userId, "owner", "active"],
        [member.userId, "member", "active"],
      ].sort(),
    );
  });
});

describe("papéis e estado dos membros", () => {
  it("o owner promove e rebaixa; o admin só mexe em quem é member", async () => {
    const owner = await makeUser();
    const admin = await makeUser();
    const member = await makeUser();
    const other = await makeUser();
    const orgId = await createOrg(owner);
    await addMember(orgId, admin, "admin");
    await addMember(orgId, member);
    await addMember(orgId, other);

    expect(
      (
        await call(owner, "PATCH", `/${orgId}/members/${member.userId}`, {
          role: "admin",
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await call(owner, "PATCH", `/${orgId}/members/${member.userId}`, {
          role: "member",
        })
      ).status,
    ).toBe(200);

    expect(
      (
        await call(admin, "PATCH", `/${orgId}/members/${member.userId}`, {
          role: "admin",
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await call(admin, "PATCH", `/${orgId}/members/${other.userId}`, {
          status: "suspended",
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await call(admin, "PATCH", `/${orgId}/members/${owner.userId}`, {
          status: "suspended",
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await call(member, "PATCH", `/${orgId}/members/${other.userId}`, {
          status: "active",
        })
      ).status,
    ).toBe(403);
  });

  it("não aceita papel owner por esta rota, papel inválido nem corpo vazio", async () => {
    const owner = await makeUser();
    const member = await makeUser();
    const orgId = await createOrg(owner);
    await addMember(orgId, member);

    for (const body of [
      { role: "owner" },
      { role: "root" },
      {},
      { role: "admin", extra: 1 },
    ]) {
      expect(
        (await call(owner, "PATCH", `/${orgId}/members/${member.userId}`, body))
          .status,
      ).toBe(400);
    }
    expect(
      (
        await call(owner, "PATCH", `/${orgId}/members/${owner.userId}`, {
          role: "member",
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await call(owner, "PATCH", `/${orgId}/members/${crypto.randomUUID()}`, {
          role: "admin",
        })
      ).status,
    ).toBe(404);
  });

  it("um membro suspenso perde o acesso e volta ao ser reativado", async () => {
    const owner = await makeUser();
    const member = await makeUser();
    const orgId = await createOrg(owner);
    await addMember(orgId, member);

    await call(owner, "PATCH", `/${orgId}/members/${member.userId}`, {
      status: "suspended",
    });
    expect((await call(member, "GET", `/${orgId}`)).status).toBe(403);
    expect((await call(member, "GET", `/${orgId}/members`)).status).toBe(403);

    await call(owner, "PATCH", `/${orgId}/members/${member.userId}`, {
      status: "active",
    });
    expect((await call(member, "GET", `/${orgId}`)).status).toBe(200);
  });
});

describe("remover, sair e transferir a propriedade", () => {
  it("o owner remove um membro; o admin não remove outro admin; o membro sai", async () => {
    const owner = await makeUser();
    const adminA = await makeUser();
    const adminB = await makeUser();
    const member = await makeUser();
    const leaving = await makeUser();
    const orgId = await createOrg(owner);
    await addMember(orgId, adminA, "admin");
    await addMember(orgId, adminB, "admin");
    await addMember(orgId, member);
    await addMember(orgId, leaving);

    expect(
      (await call(adminA, "DELETE", `/${orgId}/members/${adminB.userId}`))
        .status,
    ).toBe(403);
    expect(
      (await call(adminA, "DELETE", `/${orgId}/members/${member.userId}`))
        .status,
    ).toBe(204);
    expect(
      (await call(owner, "DELETE", `/${orgId}/members/${adminB.userId}`))
        .status,
    ).toBe(204);
    expect(
      (await call(leaving, "DELETE", `/${orgId}/members/${leaving.userId}`))
        .status,
    ).toBe(204);
    expect((await call(leaving, "GET", `/${orgId}`)).status).toBe(404);
  });

  it("nunca deixa a organização sem owner", async () => {
    const owner = await makeUser();
    const admin = await makeUser();
    const orgId = await createOrg(owner);
    await addMember(orgId, admin, "admin");

    expect(
      (await call(owner, "DELETE", `/${orgId}/members/${owner.userId}`)).status,
    ).toBe(409);
    expect(
      (await call(admin, "DELETE", `/${orgId}/members/${owner.userId}`)).status,
    ).toBe(403);
  });

  it("a transferência passa a propriedade e rebaixa o owner anterior para admin", async () => {
    const owner = await makeUser();
    const next = await makeUser();
    const suspended = await makeUser();
    const outsider = await makeUser();
    const orgId = await createOrg(owner);
    await addMember(orgId, next);
    await addMember(orgId, suspended, "member", "suspended");

    expect(
      (await call(next, "POST", `/${orgId}/transfer`, { userId: next.userId }))
        .status,
    ).toBe(403);
    expect(
      (
        await call(owner, "POST", `/${orgId}/transfer`, {
          userId: outsider.userId,
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await call(owner, "POST", `/${orgId}/transfer`, {
          userId: suspended.userId,
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await call(owner, "POST", `/${orgId}/transfer`, {
          userId: owner.userId,
        })
      ).status,
    ).toBe(409);
    expect((await call(owner, "POST", `/${orgId}/transfer`, {})).status).toBe(
      400,
    );

    // O novo dono precisa ter Pro.
    expect(
      (await call(owner, "POST", `/${orgId}/transfer`, { userId: next.userId }))
        .status,
    ).toBe(409);
    await givePro(next.userId);
    expect(
      (await call(owner, "POST", `/${orgId}/transfer`, { userId: next.userId }))
        .status,
    ).toBe(200);
    const roles = (
      (await (await call(next, "GET", `/${orgId}/members`)).json()) as {
        members: { userId: string; role: string }[];
      }
    ).members;
    expect(roles.find((m) => m.userId === next.userId)?.role).toBe("owner");
    expect(roles.find((m) => m.userId === owner.userId)?.role).toBe("admin");
  });
});

describe("assentos e suspensão da organização", () => {
  it("o administrador da plataforma define os assentos e não corta abaixo do uso", async () => {
    const platform = await makeUser("admin");
    const owner = await makeUser();
    const member = await makeUser();
    const orgId = await createOrg(owner);
    await addMember(orgId, member);

    expect((await setSeats(platform, orgId, 1)).status).toBe(409);
    expect((await setSeats(platform, orgId, 0)).status).toBe(400);
    expect((await setSeats(owner, orgId, 10)).status).toBe(403);
    expect((await setSeats(platform, orgId, 5)).status).toBe(200);

    const org = (await (await call(owner, "GET", `/${orgId}`)).json()) as {
      seatLimit: number;
      seatsUsed: number;
    };
    expect(org).toMatchObject({ seatLimit: 5, seatsUsed: 2 });
  });

  it("assento só é consumido por membro ativo", async () => {
    const platform = await makeUser("admin");
    const owner = await makeUser();
    const member = await makeUser();
    const orgId = await createOrg(owner);
    await addMember(orgId, member, "member", "suspended");
    await setSeats(platform, orgId, 3);

    const org = (await (await call(owner, "GET", `/${orgId}`)).json()) as {
      seatsUsed: number;
    };
    expect(org.seatsUsed).toBe(1);
  });

  it("organização suspensa bloqueia todos os membros, inclusive o owner", async () => {
    const platform = await makeUser("admin");
    const owner = await makeUser();
    const orgId = await createOrg(owner);

    expect(
      (await call(platform, "PUT", `/admin/${orgId}`, { status: "suspended" }))
        .status,
    ).toBe(200);
    expect((await call(owner, "GET", `/${orgId}`)).status).toBe(403);
    expect((await call(owner, "GET", `/${orgId}/members`)).status).toBe(403);

    expect(
      (await call(platform, "PUT", `/admin/${orgId}`, { status: "active" }))
        .status,
    ).toBe(200);
    expect((await call(owner, "GET", `/${orgId}`)).status).toBe(200);
  });

  it("valida o corpo e a organização da rota administrativa", async () => {
    const platform = await makeUser("admin");
    const user = await makeUser();
    const orgId = await createOrg(user);

    for (const body of [
      {},
      { status: "gone" },
      { seatLimit: 1.5 },
      { seatLimit: 2, extra: 1 },
      "{",
    ]) {
      expect(
        (await call(platform, "PUT", `/admin/${orgId}`, body)).status,
      ).toBe(400);
    }
    expect(
      (await call(platform, "PUT", "/admin/nao-existe", { seatLimit: 2 }))
        .status,
    ).toBe(404);
    expect(
      (await call(null, "PUT", `/admin/${orgId}`, { seatLimit: 2 })).status,
    ).toBe(403);
  });
});

describe("grant da organização", () => {
  const grant = (platform: Actor, orgId: string, body: unknown) =>
    call(platform, "PUT", `/admin/${orgId}/remote-relay`, body);

  it("o administrador concede à organização e os membros veem a decisão", async () => {
    const platform = await makeUser("admin");
    const owner = await makeUser();
    const member = await makeUser();
    const stranger = await makeUser();
    const orgId = await createOrg(owner);
    await addMember(orgId, member);

    const granted = await grant(platform, orgId, {
      validFrom: iso(-1),
      validUntil: iso(30),
      limits: { maxDevices: 5 },
    });
    expect(granted.status).toBe(200);
    expect(await getOrganizationRelayGrant(env.DB, orgId)).toMatchObject({
      organizationId: orgId,
      accountId: owner.userId,
      revision: 1,
    });

    const seen = await call(member, "GET", `/${orgId}/remote-relay`);
    expect(seen.status).toBe(200);
    expect(((await seen.json()) as { decision: unknown }).decision).toEqual({
      allowed: true,
    });

    expect((await call(stranger, "GET", `/${orgId}/remote-relay`)).status).toBe(
      404,
    );
  });

  it("a organização sem grant é negada com o motivo, e revogar nega de novo", async () => {
    const platform = await makeUser("admin");
    const owner = await makeUser();
    const orgId = await createOrg(owner);

    const none = await call(owner, "GET", `/${orgId}/remote-relay`);
    expect(((await none.json()) as { decision: unknown }).decision).toEqual({
      allowed: false,
      reason: "missing",
    });

    await grant(platform, orgId, {
      validFrom: iso(-1),
      validUntil: iso(30),
      limits: {},
    });
    await grant(platform, orgId, {
      status: "revoked",
      validFrom: iso(-1),
      validUntil: iso(30),
      limits: {},
    });
    const revoked = await call(owner, "GET", `/${orgId}/remote-relay`);
    expect(((await revoked.json()) as { decision: unknown }).decision).toEqual({
      allowed: false,
      reason: "revoked",
    });
  });

  it("a transferência de propriedade leva o grant para a nova conta", async () => {
    const platform = await makeUser("admin");
    const owner = await makeUser();
    const next = await makeUser();
    const orgId = await createOrg(owner);
    await addMember(orgId, next);
    await grant(platform, orgId, {
      validFrom: iso(-1),
      validUntil: iso(30),
      limits: {},
    });

    await givePro(next.userId);
    await call(owner, "POST", `/${orgId}/transfer`, { userId: next.userId });

    expect((await getOrganizationRelayGrant(env.DB, orgId))?.accountId).toBe(
      next.userId,
    );
  });

  it("valida recurso, corpo e organização na concessão", async () => {
    const platform = await makeUser("admin");
    const owner = await makeUser();
    const orgId = await createOrg(owner);

    expect(
      (
        await grant(platform, orgId, {
          validFrom: iso(5),
          validUntil: iso(1),
          limits: {},
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await grant(platform, orgId, {
          validFrom: iso(-1),
          validUntil: iso(1),
          limits: {},
          extra: 1,
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await grant(platform, "nao-existe", {
          validFrom: iso(-1),
          validUntil: iso(1),
          limits: {},
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await grant(owner, orgId, {
          validFrom: iso(-1),
          validUntil: iso(1),
          limits: {},
        })
      ).status,
    ).toBe(403);
  });
});

describe("Pro do dono", () => {
  it("membro Free usa a organização enquanto o dono tiver Pro", async () => {
    const owner = await makeUser();
    const member = await makeUser();
    const orgId = await createOrg(owner);
    await addMember(orgId, member);

    expect((await call(member, "GET", `/${orgId}`)).status).toBe(200);
    expect((await call(member, "GET", `/${orgId}/members`)).status).toBe(200);

    await env.DB.prepare(
      "UPDATE subscriptions SET tier = 'free' WHERE user_id = ?",
    )
      .bind(owner.userId)
      .run();
    const blocked = await call(member, "GET", `/${orgId}`);
    expect(blocked.status).toBe(403);
    expect(await blocked.json()).toEqual({ error: "owner_pro_required" });
    expect((await call(owner, "GET", `/${orgId}/members`)).status).toBe(403);
  });
});
