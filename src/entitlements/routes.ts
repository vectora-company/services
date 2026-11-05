/**
 * entitlements/ — decisão de acesso a recursos feita no servidor. Toda rota é
 * autenticada por sessão web; a concessão é restrita a administradores. Uma
 * conta só enxerga o próprio entitlement.
 */
import { Hono } from "hono";
import { z } from "zod";
import { requireAdmin } from "../auth/roles";
import { requireUserId } from "../auth/routes";
import { clampLimit, listAudit, recordAudit } from "../audit/store";
import {
  EntitlementFeatureSchema,
  TimestampSchema,
  evaluateEntitlement,
} from "../contracts";
import type { Env } from "../gateway/types";
import { getMembership, getOrganization } from "../organizations/store";
import {
  createFeatureSession,
  findFeatureSession,
  revokeFeatureSessions,
  revokeReasonFor,
  type RevokeReason,
} from "./sessions";
import {
  decideEntitlement,
  getEntitlement,
  getOrganizationEntitlement,
  grantEntitlement,
} from "./store";
import { syncSubscriptionEntitlements } from "./subscription";

export const entitlements = new Hono<{ Bindings: Env }>();

export const GrantBody = z
  .object({
    status: z.enum(["active", "expired", "revoked", "suspended"]).optional(),
    validFrom: TimestampSchema,
    validUntil: TimestampSchema,
    limits: z
      .object({
        maxConcurrentSessions: z.number().int().min(1).optional(),
        maxDevices: z.number().int().min(1).optional(),
      })
      .strict(),
  })
  .strict();

entitlements.get("/:feature", async (c) => {
  const userId = await requireUserId(c);
  if (!userId) return c.json({ error: "unauthorized" }, 401);

  const feature = EntitlementFeatureSchema.safeParse(c.req.param("feature"));
  if (!feature.success) return c.json({ error: "invalid_feature" }, 400);

  await syncSubscriptionEntitlements(c.env.DB, userId);
  const { decision, entitlement } = await decideEntitlement(
    c.env.DB,
    userId,
    feature.data,
    new Date(),
  );
  return c.json({ feature: feature.data, decision, entitlement });
});

entitlements.put("/admin/:accountId/:feature", async (c) => {
  const adminId = await requireAdmin(c);
  if (!adminId) return c.json({ error: "forbidden" }, 403);

  const feature = EntitlementFeatureSchema.safeParse(c.req.param("feature"));
  if (!feature.success) return c.json({ error: "invalid_feature" }, 400);

  const raw = await c.req.json<unknown>().catch(() => null);
  const body = GrantBody.safeParse(raw);
  if (!body.success) return c.json({ error: "invalid_body" }, 400);
  if (Date.parse(body.data.validUntil) <= Date.parse(body.data.validFrom)) {
    return c.json({ error: "invalid_validity" }, 400);
  }

  try {
    const granted = await grantEntitlement(c.env.DB, {
      accountId: c.req.param("accountId"),
      organizationId: null,
      feature: feature.data,
      actorId: adminId,
      ...body.data,
    });
    return c.json(granted);
  } catch (error) {
    if (error instanceof Error && error.message === "conta inexistente") {
      return c.json({ error: "account_not_found" }, 404);
    }
    console.error("entitlements: falha ao conceder", { feature: feature.data });
    return c.json({ error: "internal_error" }, 500);
  }
});

const SessionBody = z
  .object({ organizationId: z.string().min(1).max(128).optional() })
  .strict();
const CheckBody = z.object({ token: z.string().min(1).max(256) }).strict();

/** Cria uma sessão de uso do recurso, da conta ou de uma organização da qual é membro. */
entitlements.post("/:feature/sessions", async (c) => {
  const userId = await requireUserId(c);
  if (!userId) return c.json({ error: "unauthorized" }, 401);

  const feature = EntitlementFeatureSchema.safeParse(c.req.param("feature"));
  if (!feature.success) return c.json({ error: "invalid_feature" }, 400);
  const body = SessionBody.safeParse(
    await c.req.json<unknown>().catch(() => ({})),
  );
  if (!body.success) return c.json({ error: "invalid_body" }, 400);

  const organizationId = body.data.organizationId ?? null;
  if (organizationId) {
    const membership = await getMembership(c.env.DB, organizationId, userId);
    const organization = membership
      ? await getOrganization(c.env.DB, organizationId)
      : null;
    if (!membership || !organization)
      return c.json({ error: "not_found" }, 404);
    if (organization.status === "suspended") {
      return c.json({ error: "organization_suspended" }, 403);
    }
    if (membership.status === "suspended") {
      return c.json({ error: "member_suspended" }, 403);
    }
  }

  if (!organizationId) await syncSubscriptionEntitlements(c.env.DB, userId);
  const entitlement = organizationId
    ? await getOrganizationEntitlement(c.env.DB, organizationId, feature.data)
    : await getEntitlement(c.env.DB, userId, null, feature.data);
  const decision = evaluateEntitlement(entitlement, feature.data, new Date());
  const audit = {
    actorId: userId,
    accountId: userId,
    organizationId,
    feature: feature.data,
  };
  if (!decision.allowed || !entitlement) {
    const reason = decision.allowed ? "missing" : decision.reason;
    await recordAudit(c.env.DB, {
      ...audit,
      action: "access.denied",
      detail: { reason },
    });
    return c.json({ error: "entitlement_denied", reason }, 403);
  }

  const session = await createFeatureSession(c.env.DB, {
    accountId: userId,
    organizationId,
    feature: feature.data,
    entitlementRevision: entitlement.revision,
    entitlementValidUntil: entitlement.validUntil,
    maxConcurrentSessions: entitlement.limits.maxConcurrentSessions,
  });
  if (!session) {
    await recordAudit(c.env.DB, {
      ...audit,
      action: "access.denied",
      detail: { reason: "session_limit_reached" },
    });
    return c.json({ error: "session_limit_reached" }, 409);
  }
  await recordAudit(c.env.DB, {
    ...audit,
    action: "access.granted",
    detail: { sessionId: session.id, revision: entitlement.revision },
  });
  return c.json(
    {
      token: session.token,
      expiresAt: session.expiresAt,
      entitlementRevision: entitlement.revision,
    },
    201,
  );
});

/**
 * Confere uma sessão de recurso. O token é a credencial; a decisão é refeita
 * a cada chamada, então a expiração no meio da sessão também derruba o acesso.
 */
entitlements.post("/sessions/check", async (c) => {
  const body = CheckBody.safeParse(
    await c.req.json<unknown>().catch(() => null),
  );
  if (!body.success) return c.json({ error: "invalid_body" }, 400);

  const session = await findFeatureSession(c.env.DB, body.data.token);
  if (!session) return c.json({ error: "invalid_session" }, 401);
  if (session.revokedAt) {
    return c.json(
      { error: "session_revoked", reason: session.revokedReason },
      401,
    );
  }
  if (session.expired) return c.json({ error: "session_expired" }, 401);

  const deny = async (reason: RevokeReason, status: 401 | 403) => {
    await revokeFeatureSessions(
      c.env.DB,
      { kind: "session", id: session.id },
      reason,
    );
    await recordAudit(c.env.DB, {
      action: "access.denied",
      actorId: session.accountId,
      accountId: session.accountId,
      organizationId: session.organizationId,
      feature: session.feature,
      detail: { reason, sessionId: session.id },
    });
    return c.json({ error: "entitlement_denied", reason }, status);
  };

  if (session.organizationId) {
    const [membership, organization] = await Promise.all([
      getMembership(c.env.DB, session.organizationId, session.accountId),
      getOrganization(c.env.DB, session.organizationId),
    ]);
    if (!membership) return deny("member_removed", 403);
    if (membership.status === "suspended") return deny("member_suspended", 403);
    if (!organization || organization.status === "suspended") {
      return deny("organization_suspended", 403);
    }
  }

  if (!session.organizationId) {
    await syncSubscriptionEntitlements(c.env.DB, session.accountId);
  }
  const entitlement = session.organizationId
    ? await getOrganizationEntitlement(
        c.env.DB,
        session.organizationId,
        session.feature,
      )
    : await getEntitlement(c.env.DB, session.accountId, null, session.feature);
  const decision = evaluateEntitlement(
    entitlement,
    session.feature,
    new Date(),
  );
  if (!decision.allowed || !entitlement) {
    return deny(
      revokeReasonFor(decision.allowed ? "missing" : decision.reason),
      403,
    );
  }
  return c.json({
    allowed: true,
    feature: session.feature,
    entitlementRevision: entitlement.revision,
    expiresAt: session.expiresAt,
  });
});

entitlements.get("/admin/:accountId/audit", async (c) => {
  const adminId = await requireAdmin(c);
  if (!adminId) return c.json({ error: "forbidden" }, 403);
  const events = await listAudit(
    c.env.DB,
    { accountId: c.req.param("accountId") },
    clampLimit(c.req.query("limit")),
  );
  return c.json({ events });
});
