import { z } from "zod";
import { IdSchema, TimestampSchema } from "./version";

export const REMOTE_RELAY_FEATURE = "remote_relay" as const;
export const EntitlementFeatureSchema = z.enum([REMOTE_RELAY_FEATURE]);
export type EntitlementFeature = z.infer<typeof EntitlementFeatureSchema>;

/**
 * Direito versionado de uma conta ou organização a um recurso. O servidor
 * decide a partir deste registro; nenhuma flag enviada pelo cliente concede
 * acesso.
 */
export const EntitlementSchema = z
  .object({
    schemaVersion: z.literal(1),
    accountId: IdSchema,
    organizationId: IdSchema.nullable(),
    feature: EntitlementFeatureSchema,
    status: z.enum(["active", "expired", "revoked", "suspended"]),
    validFrom: TimestampSchema,
    validUntil: TimestampSchema,
    revision: z.number().int().min(0),
    limits: z
      .object({
        maxConcurrentSessions: z.number().int().min(1).optional(),
        maxDevices: z.number().int().min(1).optional(),
      })
      .strict(),
  })
  .strict();

export type Entitlement = z.infer<typeof EntitlementSchema>;

export type EntitlementDecision =
  | { allowed: true }
  | {
      allowed: false;
      reason:
        | "missing"
        | "invalid_clock"
        | "wrong_feature"
        | "revoked"
        | "suspended"
        | "expired"
        | "not_yet_valid";
    };

/**
 * Decide se o entitlement libera `feature` em `now`. O fim da validade é
 * exclusivo: no instante `validUntil` o acesso já está expirado.
 */
export function evaluateEntitlement(
  entitlement: Entitlement | null,
  feature: EntitlementFeature,
  now: Date,
): EntitlementDecision {
  const instant = now.getTime();
  if (Number.isNaN(instant)) return { allowed: false, reason: "invalid_clock" };
  if (entitlement === null) return { allowed: false, reason: "missing" };
  if (entitlement.feature !== feature) {
    return { allowed: false, reason: "wrong_feature" };
  }
  if (entitlement.status === "revoked") {
    return { allowed: false, reason: "revoked" };
  }
  if (entitlement.status === "suspended") {
    return { allowed: false, reason: "suspended" };
  }
  if (entitlement.status === "expired") {
    return { allowed: false, reason: "expired" };
  }
  if (instant < Date.parse(entitlement.validFrom)) {
    return { allowed: false, reason: "not_yet_valid" };
  }
  if (instant >= Date.parse(entitlement.validUntil)) {
    return { allowed: false, reason: "expired" };
  }
  return { allowed: true };
}
