import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { createSession, sha256Hex } from "../../src/auth/session";
import type { EmailMessage } from "../../src/lib/queue-types";
import { organizations } from "../../src/organizations/routes";
import { givePro } from "../helpers/pro";

interface Actor {
  userId: string;
  email: string;
  token: string;
}

async function makeUser(): Promise<Actor> {
  const userId = crypto.randomUUID();
  const email = `${userId}@example.com`;
  await env.DB.prepare(
    "INSERT INTO users (id, email, password_hash) VALUES (?, ?, ?)",
  )
    .bind(userId, email, "pbkdf2$1$AA==$AA==")
    .run();
  const session = await createSession(env.DB, userId);
  return { userId, email, token: session.token };
}

function harness() {
  const sent: EmailMessage[] = [];
  const testEnv = {
    ...env,
    EMAIL_QUEUE: {
      send: async (message: EmailMessage) => {
        sent.push(message);
      },
    },
  } as unknown as typeof env;

  const call = (
    actor: Actor | null,
    method: string,
    path: string,
    body?: unknown,
  ) =>
    organizations.request(
      path,
      {
        method,
        headers: {
          ...(actor ? { Authorization: `Bearer ${actor.token}` } : {}),
          ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      },
      testEnv,
    );

  /** Token do convite mais recente, lido do link do email enfileirado. */
  const lastToken = () => {
    const html = sent.at(-1)?.html ?? "";
    const match = /token=([0-9a-f]+)/.exec(html);
    if (!match?.[1]) throw new Error("email sem link de convite");
    return match[1];
  };
  return { sent, call, lastToken };
}

async function createOrg(
  h: ReturnType<typeof harness>,
  owner: Actor,
  seats = 3,
) {
  await givePro(owner.userId);
  const res = await h.call(owner, "POST", "/", { name: "Acme" });
  const org = (await res.json()) as { id: string };
  await env.DB.prepare("UPDATE organizations SET seat_limit = ? WHERE id = ?")
    .bind(seats, org.id)
    .run();
  return org.id;
}

async function addMember(orgId: string, user: Actor, role: string) {
  await env.DB.prepare(
    "INSERT INTO organization_members (organization_id, user_id, role) VALUES (?, ?, ?)",
  )
    .bind(orgId, user.userId, role)
    .run();
}

describe("POST /:id/invites", () => {
  it("o owner convida, o email vai para a fila e o token não aparece na resposta", async () => {
    const h = harness();
    const owner = await makeUser();
    const orgId = await createOrg(h, owner);

    const res = await h.call(owner, "POST", `/${orgId}/invites`, {
      email: "Nova.Pessoa@Example.com",
      role: "admin",
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      email: "nova.pessoa@example.com",
      role: "admin",
      status: "pending",
    });
    expect(JSON.stringify(body)).not.toContain(h.lastToken());
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]?.to).toBe("nova.pessoa@example.com");
  });

  it("o admin só convida membros comuns; o membro não convida", async () => {
    const h = harness();
    const owner = await makeUser();
    const admin = await makeUser();
    const member = await makeUser();
    const orgId = await createOrg(h, owner, 5);
    await addMember(orgId, admin, "admin");
    await addMember(orgId, member, "member");

    expect(
      (
        await h.call(admin, "POST", `/${orgId}/invites`, {
          email: "a@example.com",
          role: "admin",
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await h.call(admin, "POST", `/${orgId}/invites`, {
          email: "b@example.com",
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await h.call(member, "POST", `/${orgId}/invites`, {
          email: "c@example.com",
        })
      ).status,
    ).toBe(403);
  });

  it("valida corpo, recusa duplicado, quem já é membro e quem não participa", async () => {
    const h = harness();
    const owner = await makeUser();
    const outsider = await makeUser();
    const orgId = await createOrg(h, owner, 5);
    const post = (payload: unknown, actor: Actor | null = owner) =>
      h.call(actor, "POST", `/${orgId}/invites`, payload);

    expect((await post({ email: "nao-e-email" })).status).toBe(400);
    expect((await post({ email: "a@example.com", role: "owner" })).status).toBe(
      400,
    );
    expect((await post({ email: "a@example.com", extra: 1 })).status).toBe(400);
    expect((await post({ email: "a@example.com" }, null)).status).toBe(401);
    expect((await post({ email: "a@example.com" }, outsider)).status).toBe(404);

    expect((await post({ email: "a@example.com" })).status).toBe(201);
    expect((await post({ email: "A@example.com" })).status).toBe(409);
    expect((await post({ email: owner.email })).status).toBe(409);
  });

  it("conta convites pendentes nos assentos e libera ao revogar", async () => {
    const h = harness();
    const owner = await makeUser();
    const orgId = await createOrg(h, owner, 2);

    const first = await h.call(owner, "POST", `/${orgId}/invites`, {
      email: "a@example.com",
    });
    expect(first.status).toBe(201);
    const second = await h.call(owner, "POST", `/${orgId}/invites`, {
      email: "b@example.com",
    });
    expect(second.status).toBe(409);
    expect(await second.json()).toEqual({ error: "seat_limit_reached" });

    const { id } = (await first.json()) as { id: string };
    expect(
      (await h.call(owner, "DELETE", `/${orgId}/invites/${id}`)).status,
    ).toBe(204);
    expect(
      (
        await h.call(owner, "POST", `/${orgId}/invites`, {
          email: "b@example.com",
        })
      ).status,
    ).toBe(201);
  });

  it("convite expirado libera o assento e o email", async () => {
    const h = harness();
    const owner = await makeUser();
    const orgId = await createOrg(h, owner, 2);
    await h.call(owner, "POST", `/${orgId}/invites`, {
      email: "a@example.com",
    });
    await env.DB.prepare(
      "UPDATE organization_invites SET expires_at = datetime('now', '-1 day') WHERE organization_id = ?",
    )
      .bind(orgId)
      .run();

    // o assento volta e o mesmo email pode ser convidado de novo
    expect(
      (
        await h.call(owner, "POST", `/${orgId}/invites`, {
          email: "a@example.com",
        })
      ).status,
    ).toBe(201);
  });
});

describe("GET /:id/invites e DELETE", () => {
  it("lista só pendentes para owner/admin e 404 para quem não participa", async () => {
    const h = harness();
    const owner = await makeUser();
    const member = await makeUser();
    const outsider = await makeUser();
    const orgId = await createOrg(h, owner, 5);
    await addMember(orgId, member, "member");
    await h.call(owner, "POST", `/${orgId}/invites`, {
      email: "a@example.com",
    });
    const revoked = (await (
      await h.call(owner, "POST", `/${orgId}/invites`, {
        email: "b@example.com",
      })
    ).json()) as { id: string };
    await h.call(owner, "DELETE", `/${orgId}/invites/${revoked.id}`);

    const list = await h.call(owner, "GET", `/${orgId}/invites`);
    expect(list.status).toBe(200);
    const body = (await list.json()) as { invites: { email: string }[] };
    expect(body.invites.map((i) => i.email)).toEqual(["a@example.com"]);

    expect((await h.call(member, "GET", `/${orgId}/invites`)).status).toBe(403);
    expect((await h.call(outsider, "GET", `/${orgId}/invites`)).status).toBe(
      404,
    );
  });

  it("revogar convite inexistente ou já revogado dá 404; o admin não revoga convite de admin", async () => {
    const h = harness();
    const owner = await makeUser();
    const admin = await makeUser();
    const orgId = await createOrg(h, owner, 5);
    await addMember(orgId, admin, "admin");

    const adminInvite = (await (
      await h.call(owner, "POST", `/${orgId}/invites`, {
        email: "a@example.com",
        role: "admin",
      })
    ).json()) as { id: string };

    expect(
      (await h.call(admin, "DELETE", `/${orgId}/invites/${adminInvite.id}`))
        .status,
    ).toBe(403);
    expect(
      (await h.call(owner, "DELETE", `/${orgId}/invites/${adminInvite.id}`))
        .status,
    ).toBe(204);
    expect(
      (await h.call(owner, "DELETE", `/${orgId}/invites/${adminInvite.id}`))
        .status,
    ).toBe(404);
    expect(
      (await h.call(owner, "DELETE", `/${orgId}/invites/nao`)).status,
    ).toBe(404);
  });
});

describe("POST /:id/invites/:inviteId/resend", () => {
  it("gera novo token, invalida o anterior e reenvia o email", async () => {
    const h = harness();
    const owner = await makeUser();
    const guest = await makeUser();
    const orgId = await createOrg(h, owner);
    const created = (await (
      await h.call(owner, "POST", `/${orgId}/invites`, { email: guest.email })
    ).json()) as { id: string };
    const oldToken = h.lastToken();

    const res = await h.call(
      owner,
      "POST",
      `/${orgId}/invites/${created.id}/resend`,
    );
    expect(res.status).toBe(200);
    expect(h.sent).toHaveLength(2);
    const newToken = h.lastToken();
    expect(newToken).not.toBe(oldToken);

    expect(
      (await h.call(guest, "POST", "/invites/accept", { token: oldToken }))
        .status,
    ).toBe(404);
    expect(
      (await h.call(guest, "POST", "/invites/accept", { token: newToken }))
        .status,
    ).toBe(200);
  });

  it("não reenvia convite revogado ou aceito", async () => {
    const h = harness();
    const owner = await makeUser();
    const orgId = await createOrg(h, owner);
    const created = (await (
      await h.call(owner, "POST", `/${orgId}/invites`, {
        email: "a@example.com",
      })
    ).json()) as { id: string };
    await h.call(owner, "DELETE", `/${orgId}/invites/${created.id}`);

    expect(
      (await h.call(owner, "POST", `/${orgId}/invites/${created.id}/resend`))
        .status,
    ).toBe(404);
  });
});

describe("POST /invites/accept", () => {
  it("o convidado entra com o papel do convite e o convite não vale duas vezes", async () => {
    const h = harness();
    const owner = await makeUser();
    const guest = await makeUser();
    const other = await makeUser();
    const orgId = await createOrg(h, owner);
    await h.call(owner, "POST", `/${orgId}/invites`, {
      email: guest.email,
      role: "admin",
    });
    const token = h.lastToken();

    const res = await h.call(guest, "POST", "/invites/accept", { token });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      organizationId: orgId,
      role: "admin",
    });

    const members = (await (
      await h.call(owner, "GET", `/${orgId}/members`)
    ).json()) as { members: { userId: string; role: string }[] };
    expect(members.members).toContainEqual({
      userId: guest.userId,
      role: "admin",
      status: "active",
    });

    expect(
      (await h.call(guest, "POST", "/invites/accept", { token })).status,
    ).toBe(410);
    expect(
      (await h.call(other, "POST", "/invites/accept", { token })).status,
    ).toBe(403);
  });

  it("recusa token desconhecido, sem sessão, corpo inválido e email de outra conta", async () => {
    const h = harness();
    const owner = await makeUser();
    const guest = await makeUser();
    const stranger = await makeUser();
    const orgId = await createOrg(h, owner);
    await h.call(owner, "POST", `/${orgId}/invites`, { email: guest.email });
    const token = h.lastToken();

    expect(
      (await h.call(null, "POST", "/invites/accept", { token })).status,
    ).toBe(401);
    expect((await h.call(guest, "POST", "/invites/accept", {})).status).toBe(
      400,
    );
    expect(
      (await h.call(guest, "POST", "/invites/accept", { token: "00" })).status,
    ).toBe(404);
    expect(
      (await h.call(stranger, "POST", "/invites/accept", { token })).status,
    ).toBe(403);

    // o convite continua válido para quem foi convidado
    expect(
      (await h.call(guest, "POST", "/invites/accept", { token })).status,
    ).toBe(200);
  });

  it("recusa convite expirado, revogado, de organização suspensa e sem assento", async () => {
    const h = harness();
    const owner = await makeUser();
    const guest = await makeUser();
    const orgId = await createOrg(h, owner, 2);

    await h.call(owner, "POST", `/${orgId}/invites`, { email: guest.email });
    const token = h.lastToken();
    const hash = await sha256Hex(token);

    await env.DB.prepare(
      "UPDATE organization_invites SET expires_at = datetime('now', '-1 minute') WHERE token_hash = ?",
    )
      .bind(hash)
      .run();
    expect(
      (await h.call(guest, "POST", "/invites/accept", { token })).status,
    ).toBe(410);

    await env.DB.prepare(
      "UPDATE organization_invites SET expires_at = datetime('now', '+1 day'), status = 'revoked' WHERE token_hash = ?",
    )
      .bind(hash)
      .run();
    expect(
      (await h.call(guest, "POST", "/invites/accept", { token })).status,
    ).toBe(410);

    await env.DB.prepare(
      "UPDATE organization_invites SET status = 'pending' WHERE token_hash = ?",
    )
      .bind(hash)
      .run();
    await env.DB.prepare(
      "UPDATE organizations SET status = 'suspended' WHERE id = ?",
    )
      .bind(orgId)
      .run();
    expect(
      (await h.call(guest, "POST", "/invites/accept", { token })).status,
    ).toBe(403);

    await env.DB.prepare(
      "UPDATE organizations SET status = 'active', seat_limit = 1 WHERE id = ?",
    )
      .bind(orgId)
      .run();
    const full = await h.call(guest, "POST", "/invites/accept", { token });
    expect(full.status).toBe(409);
    expect(await full.json()).toEqual({ error: "seat_limit_reached" });
  });

  it("quem já é membro não aceita de novo", async () => {
    const h = harness();
    const owner = await makeUser();
    const orgId = await createOrg(h, owner, 5);
    await h.call(owner, "POST", `/${orgId}/invites`, {
      email: "x@example.com",
    });
    const token = h.lastToken();
    await env.DB.prepare(
      "UPDATE organization_invites SET email = ? WHERE token_hash = ?",
    )
      .bind(owner.email, await sha256Hex(token))
      .run();

    expect(
      (await h.call(owner, "POST", "/invites/accept", { token })).status,
    ).toBe(409);
  });
});

describe("concorrência no limite de assentos", () => {
  it("convites simultâneos não passam do limite", async () => {
    const h = harness();
    const owner = await makeUser();
    const orgId = await createOrg(h, owner, 3);

    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        h.call(owner, "POST", `/${orgId}/invites`, {
          email: `guest${i}@example.com`,
        }),
      ),
    );
    expect(results.filter((r) => r.status === 201)).toHaveLength(2);
    expect(results.filter((r) => r.status === 409)).toHaveLength(4);
  });

  it("aceites simultâneos não passam do limite", async () => {
    const h = harness();
    const owner = await makeUser();
    const guests = await Promise.all([makeUser(), makeUser(), makeUser()]);
    const orgId = await createOrg(h, owner, 4);
    const tokens: string[] = [];
    for (const guest of guests) {
      await h.call(owner, "POST", `/${orgId}/invites`, { email: guest.email });
      tokens.push(h.lastToken());
    }
    await env.DB.prepare("UPDATE organizations SET seat_limit = 2 WHERE id = ?")
      .bind(orgId)
      .run();

    const results = await Promise.all(
      guests.map((guest, i) =>
        h.call(guest, "POST", "/invites/accept", { token: tokens[i] }),
      ),
    );
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(2);
  });
});
