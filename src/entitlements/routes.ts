/**
 * entitlements/ — decisão de acesso a recursos feita no servidor. Toda rota é
 * autenticada por sessão web; a concessão é restrita a administradores. Uma
 * conta só enxerga o próprio entitlement.
 */
import { Hono } from "hono";
import { z } from "zod";
import { requireAdmin } from "../auth/roles";
import { requireUserId } from "../auth/routes";
import { EntitlementFeatureSchema, TimestampSchema } from "../contracts";
import type { Env } from "../gateway/types";
import { decideEntitlement, grantEntitlement } from "./store";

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
