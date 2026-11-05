import { z } from "zod";
import { IdSchema, TimestampSchema } from "./version";

/**
 * Pareamento de um dispositivo com um host. A prova de identidade é a chave
 * pública registrada; o pareamento tem validade e pode ser revogado.
 */
export const DevicePairingSchema = z
  .object({
    schemaVersion: z.literal(1),
    deviceId: IdSchema,
    accountId: IdSchema,
    hostId: IdSchema,
    publicKey: z
      .string()
      .min(32)
      .max(512)
      .regex(/^[A-Za-z0-9+/_-]+={0,2}$/),
    createdAt: TimestampSchema,
    expiresAt: TimestampSchema,
    revokedAt: TimestampSchema.nullable(),
  })
  .strict();

export type DevicePairing = z.infer<typeof DevicePairingSchema>;

export type PairingState = "active" | "expired" | "revoked";

/** A revogação vence a expiração: um pareamento revogado nunca volta a valer. */
export function pairingState(pairing: DevicePairing, now: Date): PairingState {
  if (pairing.revokedAt !== null) return "revoked";
  if (now.getTime() >= Date.parse(pairing.expiresAt)) return "expired";
  return "active";
}
