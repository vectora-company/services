/**
 * organizations/ — organização (tenant) com membros, papéis e assentos.
 *
 * Toda rota é autenticada por sessão web. Quem não é membro recebe 404 (a
 * existência da organização não vaza); membro suspenso ou organização
 * suspensa recebem 403. A concessão de entitlements, os assentos e a
 * suspensão da organização são do administrador da plataforma.
 */
import type { Context } from "hono";
import { Hono } from "hono";
import { z } from "zod";
import { requireAdmin } from "../auth/roles";
import { requireUserId } from "../auth/routes";
import { EntitlementFeatureSchema } from "../contracts";
import { GrantBody } from "../entitlements/routes";
import {
  decideOrganizationEntitlement,
  grantEntitlement,
} from "../entitlements/store";
import type { Env } from "../gateway/types";
import {
  createOrganization,
  currentOwner,
  getMembership,
  getOrganization,
  listMembers,
  listOrganizationsOf,
  removeMember,
  transferOwnership,
  updateMember,
  updateOrganization,
  type Membership,
  type OrganizationView,
} from "./store";

export const organizations = new Hono<{ Bindings: Env }>();

type Ctx = Context<{ Bindings: Env }>;

const CreateBody = z
  .object({ name: z.string().trim().min(2).max(120) })
  .strict();

const MemberPatch = z
  .object({
    role: z.enum(["admin", "member"]).optional(),
    status: z.enum(["active", "suspended"]).optional(),
  })
  .strict()
  .refine((body) => body.role !== undefined || body.status !== undefined);

const TransferBody = z.object({ userId: z.string().min(1).max(128) }).strict();

const AdminPatch = z
  .object({
    seatLimit: z.number().int().min(1).optional(),
    status: z.enum(["active", "suspended"]).optional(),
  })
  .strict()
  .refine((body) => body.seatLimit !== undefined || body.status !== undefined);

interface Access {
  userId: string;
  organization: OrganizationView;
  membership: Membership;
}

/** Autentica, localiza a organização e confere a participação do usuário. */
async function access(
  c: Ctx,
  organizationId: string,
): Promise<Access | Response> {
  const userId = await requireUserId(c);
  if (!userId) return c.json({ error: "unauthorized" }, 401);

  const membership = await getMembership(c.env.DB, organizationId, userId);
  const organization = membership
    ? await getOrganization(c.env.DB, organizationId)
    : null;
  if (!membership || !organization) return c.json({ error: "not_found" }, 404);
  if (organization.status === "suspended") {
    return c.json({ error: "organization_suspended" }, 403);
  }
  if (membership.status === "suspended") {
    return c.json({ error: "member_suspended" }, 403);
  }
  return { userId, organization, membership };
}

function isResponse(value: Access | Response): value is Response {
  return value instanceof Response;
}

organizations.post("/", async (c) => {
  const userId = await requireUserId(c);
  if (!userId) return c.json({ error: "unauthorized" }, 401);

  const body = CreateBody.safeParse(
    await c.req.json<unknown>().catch(() => null),
  );
  if (!body.success) return c.json({ error: "invalid_body" }, 400);

  const organization = await createOrganization(
    c.env.DB,
    userId,
    body.data.name,
  );
  return c.json({ ...organization, role: "owner" }, 201);
});

organizations.get("/", async (c) => {
  const userId = await requireUserId(c);
  if (!userId) return c.json({ error: "unauthorized" }, 401);
  return c.json({ organizations: await listOrganizationsOf(c.env.DB, userId) });
});

organizations.put("/admin/:id", async (c) => {
  const adminId = await requireAdmin(c);
  if (!adminId) return c.json({ error: "forbidden" }, 403);

  const body = AdminPatch.safeParse(
    await c.req.json<unknown>().catch(() => null),
  );
  if (!body.success) return c.json({ error: "invalid_body" }, 400);

  const organization = await getOrganization(c.env.DB, c.req.param("id"));
  if (!organization) return c.json({ error: "not_found" }, 404);
  if (
    body.data.seatLimit !== undefined &&
    body.data.seatLimit < organization.seatsUsed
  ) {
    return c.json({ error: "seat_limit_below_usage" }, 409);
  }

  await updateOrganization(c.env.DB, organization.id, body.data);
  return c.json(await getOrganization(c.env.DB, organization.id));
});

organizations.put("/admin/:id/entitlements/:feature", async (c) => {
  const adminId = await requireAdmin(c);
  if (!adminId) return c.json({ error: "forbidden" }, 403);

  const feature = EntitlementFeatureSchema.safeParse(c.req.param("feature"));
  if (!feature.success) return c.json({ error: "invalid_feature" }, 400);

  const body = GrantBody.safeParse(
    await c.req.json<unknown>().catch(() => null),
  );
  if (!body.success) return c.json({ error: "invalid_body" }, 400);
  if (Date.parse(body.data.validUntil) <= Date.parse(body.data.validFrom)) {
    return c.json({ error: "invalid_validity" }, 400);
  }

  const organizationId = c.req.param("id");
  const organization = await getOrganization(c.env.DB, organizationId);
  const owner = organization
    ? await currentOwner(c.env.DB, organizationId)
    : null;
  if (!organization || !owner) return c.json({ error: "not_found" }, 404);

  const granted = await grantEntitlement(c.env.DB, {
    accountId: owner,
    organizationId,
    feature: feature.data,
    ...body.data,
  });
  return c.json(granted);
});

organizations.get("/:id", async (c) => {
  const found = await access(c, c.req.param("id"));
  if (isResponse(found)) return found;
  return c.json({ ...found.organization, role: found.membership.role });
});

organizations.get("/:id/members", async (c) => {
  const found = await access(c, c.req.param("id"));
  if (isResponse(found)) return found;
  return c.json({
    members: await listMembers(c.env.DB, found.organization.id),
  });
});

organizations.get("/:id/entitlements/:feature", async (c) => {
  const found = await access(c, c.req.param("id"));
  if (isResponse(found)) return found;

  const feature = EntitlementFeatureSchema.safeParse(c.req.param("feature"));
  if (!feature.success) return c.json({ error: "invalid_feature" }, 400);

  const { decision, entitlement } = await decideOrganizationEntitlement(
    c.env.DB,
    found.organization.id,
    feature.data,
    new Date(),
  );
  return c.json({ feature: feature.data, decision, entitlement });
});

organizations.patch("/:id/members/:userId", async (c) => {
  const found = await access(c, c.req.param("id"));
  if (isResponse(found)) return found;
  if (found.membership.role === "member")
    return c.json({ error: "forbidden" }, 403);

  const body = MemberPatch.safeParse(
    await c.req.json<unknown>().catch(() => null),
  );
  if (!body.success) return c.json({ error: "invalid_body" }, 400);

  const targetId = c.req.param("userId");
  const target = await getMembership(c.env.DB, found.organization.id, targetId);
  if (!target) return c.json({ error: "not_found" }, 404);

  if (target.role === "owner") {
    // O owner só muda pela transferência; ninguém mais mexe nele.
    return found.membership.role === "owner" && targetId === found.userId
      ? c.json({ error: "use_transfer" }, 409)
      : c.json({ error: "forbidden" }, 403);
  }
  const actorIsOwner = found.membership.role === "owner";
  if (
    !actorIsOwner &&
    (target.role !== "member" || body.data.role !== undefined)
  ) {
    return c.json({ error: "forbidden" }, 403);
  }

  await updateMember(c.env.DB, found.organization.id, targetId, body.data);
  return c.json({
    userId: targetId,
    role: body.data.role ?? target.role,
    status: body.data.status ?? target.status,
  });
});

organizations.delete("/:id/members/:userId", async (c) => {
  const found = await access(c, c.req.param("id"));
  if (isResponse(found)) return found;

  const targetId = c.req.param("userId");
  if (targetId === found.userId) {
    if (found.membership.role === "owner")
      return c.json({ error: "use_transfer" }, 409);
    await removeMember(c.env.DB, found.organization.id, targetId);
    return c.body(null, 204);
  }

  if (found.membership.role === "member")
    return c.json({ error: "forbidden" }, 403);
  const target = await getMembership(c.env.DB, found.organization.id, targetId);
  if (!target) return c.json({ error: "not_found" }, 404);
  if (target.role === "owner") return c.json({ error: "forbidden" }, 403);
  if (found.membership.role === "admin" && target.role !== "member") {
    return c.json({ error: "forbidden" }, 403);
  }

  await removeMember(c.env.DB, found.organization.id, targetId);
  return c.body(null, 204);
});

organizations.post("/:id/transfer", async (c) => {
  const found = await access(c, c.req.param("id"));
  if (isResponse(found)) return found;
  if (found.membership.role !== "owner")
    return c.json({ error: "forbidden" }, 403);

  const body = TransferBody.safeParse(
    await c.req.json<unknown>().catch(() => null),
  );
  if (!body.success) return c.json({ error: "invalid_body" }, 400);
  if (body.data.userId === found.userId)
    return c.json({ error: "already_owner" }, 409);

  const target = await getMembership(
    c.env.DB,
    found.organization.id,
    body.data.userId,
  );
  if (!target) return c.json({ error: "not_found" }, 404);
  if (target.status !== "active")
    return c.json({ error: "member_suspended" }, 409);

  await transferOwnership(
    c.env.DB,
    found.organization.id,
    found.userId,
    body.data.userId,
  );
  return c.json({
    organizationId: found.organization.id,
    owner: body.data.userId,
  });
});
