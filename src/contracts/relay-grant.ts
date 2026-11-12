import { z } from "zod";
import { IdSchema, TimestampSchema } from "./version";

/**
 * Direito versionado de uma conta ou organização ao relay remoto. O servidor
 * decide a partir deste registro; nenhuma flag enviada pelo cliente concede
 * acesso.
 */
export const RelayGrantSchema = z
  .object({
    schemaVersion: z.literal(1),
    accountId: IdSchema,
    organizationId: IdSchema.nullable(),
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

export type RelayGrant = z.infer<typeof RelayGrantSchema>;

export type RelayGrantDecision =
  | { allowed: true }
  | {
      allowed: false;
      reason:
        | "missing"
        | "invalid_clock"
        | "revoked"
        | "suspended"
        | "expired"
        | "not_yet_valid";
    };

/**
 * Decide se o direito de uso do relay vale em `now`. O fim da validade é
 * exclusivo: no instante `validUntil` o acesso já está expirado.
 */
export function evaluateRelayGrant(
  grant: RelayGrant | null,
  now: Date,
): RelayGrantDecision {
  const instant = now.getTime();
  if (Number.isNaN(instant)) return { allowed: false, reason: "invalid_clock" };
  if (grant === null) return { allowed: false, reason: "missing" };
  if (grant.status === "revoked") {
    return { allowed: false, reason: "revoked" };
  }
  if (grant.status === "suspended") {
    return { allowed: false, reason: "suspended" };
  }
  if (grant.status === "expired") {
    return { allowed: false, reason: "expired" };
  }
  if (instant < Date.parse(grant.validFrom)) {
    return { allowed: false, reason: "not_yet_valid" };
  }
  if (instant >= Date.parse(grant.validUntil)) {
    return { allowed: false, reason: "expired" };
  }
  return { allowed: true };
}
