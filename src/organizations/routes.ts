/**
 * organizations/ — organização (tenant) com membros, papéis e assentos.
 *
 * Toda rota é autenticada por sessão web. Quem não é membro recebe 404 (a
 * existência da organização não vaza); membro suspenso ou organização
 * suspensa recebem 403. A concessão de grants, os assentos e a
 * suspensão da organização são do administrador da plataforma.
 */
import type { Context } from "hono";
import { Hono } from "hono";
import { z } from "zod";
import { clampLimit, listAudit, recordAudit } from "../audit/store";
import { requireAdmin } from "../auth/roles";
import { requireUserId } from "../auth/routes";
import { hasProSubscription } from "../billing/access";
import { GrantBody } from "../remote-relay/routes";
import {
  decideOrganizationRelayGrant,
  saveRelayGrant,
} from "../remote-relay/store";
import type { Env } from "../gateway/types";
import { revokeRelaySessions } from "../remote-relay/sessions";
import { organizationInviteHtml } from "../lib/email";
import { enqueueEmail } from "../lib/queue";
import {
  acceptInvite,
  createInvite,
  emailIsMember,
  findInviteByToken,
  getInvite,
  hasPendingInvite,
  listPendingInvites,
  reissueInvite,
  revokeInvite,
  type InviteView,
} from "./invites";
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

const InviteBody = z
  .object({
    email: z.string().trim().toLowerCase().max(254).pipe(z.email()),
    role: z.enum(["admin", "member"]).default("member"),
  })
  .strict();

const AcceptBody = z.object({ token: z.string().min(1).max(256) }).strict();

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

/**
 * A organização é um recurso do plano Pro do dono: membros a usam com login
 * enquanto o dono tiver Pro.
 */
async function ownerHasPro(
  db: D1Database,
  organizationId: string,
): Promise<boolean> {
  const owner = await currentOwner(db, organizationId);
  return owner !== null && (await hasProSubscription(db, owner));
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
  if (!(await ownerHasPro(c.env.DB, organizationId))) {
    return c.json({ error: "owner_pro_required" }, 403);
  }
  return { userId, organization, membership };
}

function isResponse(value: Access | Response): value is Response {
  return value instanceof Response;
}

organizations.post("/", async (c) => {
  const userId = await requireUserId(c);
  if (!userId) return c.json({ error: "unauthorized" }, 401);
  if (!(await hasProSubscription(c.env.DB, userId))) {
    return c.json({ error: "pro_required" }, 403);
  }

  const body = CreateBody.safeParse(
    await c.req.json<unknown>().catch(() => null),
  );
  if (!body.success) return c.json({ error: "invalid_body" }, 400);

  const organization = await createOrganization(
    c.env.DB,
    userId,
    body.data.name,
  );
  await recordAudit(c.env.DB, {
    action: "organization.created",
    actorId: userId,
    organizationId: organization.id,
  });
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
  await recordAudit(c.env.DB, {
    action: "organization.updated",
    actorId: adminId,
    organizationId: organization.id,
    detail: body.data,
  });
  if (body.data.status === "suspended") {
    await revokeRelaySessions(
      c.env.DB,
      { kind: "organization_all", organizationId: organization.id },
      "organization_suspended",
    );
  }
  return c.json(await getOrganization(c.env.DB, organization.id));
});

organizations.put("/admin/:id/remote-relay", async (c) => {
  const adminId = await requireAdmin(c);
  if (!adminId) return c.json({ error: "forbidden" }, 403);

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

  const granted = await saveRelayGrant(c.env.DB, {
    accountId: owner,
    organizationId,
    actorId: adminId,
    ...body.data,
  });
  return c.json(granted);
});

/** Convites exigem owner ou admin; o admin só mexe em convites de membro. */
function canManageInvite(actor: Membership, role: InviteView["role"]): boolean {
  if (actor.role === "owner") return true;
  return actor.role === "admin" && role === "member";
}

async function sendInviteEmail(
  c: Ctx,
  organizationName: string,
  invite: InviteView,
  token: string,
): Promise<void> {
  await enqueueEmail(c.env, {
    to: invite.email,
    subject: `Convite para ${organizationName} — Vectora`,
    html: organizationInviteHtml(
      organizationName,
      invite.role,
      `${c.env.APP_URL}/organizations/invites?token=${token}`,
    ),
  });
}

/** Remove o membro, derruba as sessões dele na organização e audita. */
async function dropMember(c: Ctx, found: Access, targetId: string) {
  await removeMember(c.env.DB, found.organization.id, targetId);
  await revokeRelaySessions(
    c.env.DB,
    {
      kind: "member",
      organizationId: found.organization.id,
      accountId: targetId,
    },
    "member_removed",
  );
  await recordAudit(c.env.DB, {
    action: "member.removed",
    actorId: found.userId,
    accountId: targetId,
    organizationId: found.organization.id,
  });
}

organizations.post("/invites/accept", async (c) => {
  const userId = await requireUserId(c);
  if (!userId) return c.json({ error: "unauthorized" }, 401);

  const body = AcceptBody.safeParse(
    await c.req.json<unknown>().catch(() => null),
  );
  if (!body.success) return c.json({ error: "invalid_body" }, 400);

  const invite = await findInviteByToken(c.env.DB, body.data.token);
  if (!invite) return c.json({ error: "not_found" }, 404);

  const user = await c.env.DB.prepare("SELECT email FROM users WHERE id = ?")
    .bind(userId)
    .first<{ email: string }>();
  if (!user || user.email.toLowerCase() !== invite.email) {
    return c.json({ error: "forbidden" }, 403);
  }
  if (invite.status !== "pending" || invite.expired) {
    return c.json({ error: "invite_unusable" }, 410);
  }
  if (invite.organizationStatus === "suspended") {
    return c.json({ error: "organization_suspended" }, 403);
  }
  if (!(await ownerHasPro(c.env.DB, invite.organizationId))) {
    return c.json({ error: "owner_pro_required" }, 403);
  }
  if (await getMembership(c.env.DB, invite.organizationId, userId)) {
    return c.json({ error: "already_member" }, 409);
  }
  const organization = await getOrganization(c.env.DB, invite.organizationId);
  if (!organization || organization.seatsUsed >= organization.seatLimit) {
    return c.json({ error: "seat_limit_reached" }, 409);
  }

  const outcome = await acceptInvite(c.env.DB, invite, userId);
  if (outcome === "no_seat")
    return c.json({ error: "seat_limit_reached" }, 409);
  if (outcome === "unusable") return c.json({ error: "invite_unusable" }, 410);
  await recordAudit(c.env.DB, {
    action: "invite.accepted",
    actorId: userId,
    accountId: userId,
    organizationId: invite.organizationId,
    detail: { inviteId: invite.id, role: invite.role },
  });
  return c.json({ organizationId: invite.organizationId, role: invite.role });
});

organizations.post("/:id/invites", async (c) => {
  const found = await access(c, c.req.param("id"));
  if (isResponse(found)) return found;
  if (found.membership.role === "member") {
    return c.json({ error: "forbidden" }, 403);
  }

  const body = InviteBody.safeParse(
    await c.req.json<unknown>().catch(() => null),
  );
  if (!body.success) return c.json({ error: "invalid_body" }, 400);
  if (!canManageInvite(found.membership, body.data.role)) {
    return c.json({ error: "forbidden" }, 403);
  }

  const { id } = found.organization;
  if (
    (await emailIsMember(c.env.DB, id, body.data.email)) ||
    (await hasPendingInvite(c.env.DB, id, body.data.email))
  ) {
    return c.json({ error: "already_invited" }, 409);
  }
  const created = await createInvite(c.env.DB, {
    organizationId: id,
    email: body.data.email,
    role: body.data.role,
    invitedBy: found.userId,
  });
  if (!created) return c.json({ error: "seat_limit_reached" }, 409);
  const { invite, token } = created;
  await sendInviteEmail(c, found.organization.name, invite, token);
  await recordAudit(c.env.DB, {
    action: "invite.created",
    actorId: found.userId,
    organizationId: id,
    detail: { inviteId: invite.id, role: invite.role },
  });
  return c.json(invite, 201);
});

organizations.get("/:id/invites", async (c) => {
  const found = await access(c, c.req.param("id"));
  if (isResponse(found)) return found;
  if (found.membership.role === "member") {
    return c.json({ error: "forbidden" }, 403);
  }
  return c.json({
    invites: await listPendingInvites(c.env.DB, found.organization.id),
  });
});

organizations.delete("/:id/invites/:inviteId", async (c) => {
  const found = await access(c, c.req.param("id"));
  if (isResponse(found)) return found;
  if (found.membership.role === "member") {
    return c.json({ error: "forbidden" }, 403);
  }

  const invite = await getInvite(
    c.env.DB,
    found.organization.id,
    c.req.param("inviteId"),
  );
  if (!invite || invite.status !== "pending") {
    return c.json({ error: "not_found" }, 404);
  }
  if (!canManageInvite(found.membership, invite.role)) {
    return c.json({ error: "forbidden" }, 403);
  }

  await revokeInvite(c.env.DB, found.organization.id, invite.id);
  await recordAudit(c.env.DB, {
    action: "invite.revoked",
    actorId: found.userId,
    organizationId: found.organization.id,
    detail: { inviteId: invite.id },
  });
  return c.body(null, 204);
});

organizations.post("/:id/invites/:inviteId/resend", async (c) => {
  const found = await access(c, c.req.param("id"));
  if (isResponse(found)) return found;
  if (found.membership.role === "member") {
    return c.json({ error: "forbidden" }, 403);
  }

  const current = await getInvite(
    c.env.DB,
    found.organization.id,
    c.req.param("inviteId"),
  );
  if (!current || current.status !== "pending") {
    return c.json({ error: "not_found" }, 404);
  }
  if (!canManageInvite(found.membership, current.role)) {
    return c.json({ error: "forbidden" }, 403);
  }

  const reissued = await reissueInvite(
    c.env.DB,
    found.organization.id,
    current.id,
  );
  if (!reissued) return c.json({ error: "not_found" }, 404);
  await sendInviteEmail(
    c,
    found.organization.name,
    reissued.invite,
    reissued.token,
  );
  await recordAudit(c.env.DB, {
    action: "invite.resent",
    actorId: found.userId,
    organizationId: found.organization.id,
    detail: { inviteId: current.id },
  });
  return c.json(reissued.invite);
});

organizations.get("/:id/audit", async (c) => {
  const found = await access(c, c.req.param("id"));
  if (isResponse(found)) return found;
  if (found.membership.role === "member") {
    return c.json({ error: "forbidden" }, 403);
  }
  const events = await listAudit(
    c.env.DB,
    { organizationId: found.organization.id },
    clampLimit(c.req.query("limit")),
  );
  return c.json({ events });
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

organizations.get("/:id/remote-relay", async (c) => {
  const found = await access(c, c.req.param("id"));
  if (isResponse(found)) return found;

  const { decision, grant } = await decideOrganizationRelayGrant(
    c.env.DB,
    found.organization.id,
    new Date(),
  );
  return c.json({ decision, grant });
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
  const memberAudit = {
    actorId: found.userId,
    accountId: targetId,
    organizationId: found.organization.id,
  };
  if (body.data.role !== undefined) {
    await recordAudit(c.env.DB, {
      ...memberAudit,
      action: "member.role_changed",
      detail: { from: target.role, to: body.data.role },
    });
  }
  if (body.data.status !== undefined) {
    await recordAudit(c.env.DB, {
      ...memberAudit,
      action: "member.status_changed",
      detail: { from: target.status, to: body.data.status },
    });
    if (body.data.status === "suspended") {
      await revokeRelaySessions(
        c.env.DB,
        {
          kind: "member",
          organizationId: found.organization.id,
          accountId: targetId,
        },
        "member_suspended",
      );
    }
  }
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
    await dropMember(c, found, targetId);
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

  await dropMember(c, found, targetId);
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
  // O novo dono passa a sustentar a organização, então precisa de Pro.
  if (!(await hasProSubscription(c.env.DB, body.data.userId))) {
    return c.json({ error: "target_pro_required" }, 409);
  }

  await transferOwnership(
    c.env.DB,
    found.organization.id,
    found.userId,
    body.data.userId,
  );
  await recordAudit(c.env.DB, {
    action: "organization.transferred",
    actorId: found.userId,
    organizationId: found.organization.id,
    detail: { from: found.userId, to: body.data.userId },
  });
  return c.json({
    organizationId: found.organization.id,
    owner: body.data.userId,
  });
});
