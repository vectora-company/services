import { z } from "zod";
import { IdSchema, TimestampSchema } from "./version";

/**
 * Sessão remota autenticada. Host e dispositivos têm papéis distintos e
 * coexistem: abrir a sessão de um dispositivo nunca substitui a do host.
 */
export const RemoteSessionSchema = z
  .object({
    schemaVersion: z.literal(1),
    sessionId: IdSchema,
    role: z.enum(["host", "device"]),
    hostId: IdSchema,
    deviceId: IdSchema.nullable(),
    accountId: IdSchema,
    entitlementRevision: z.number().int().min(0),
    createdAt: TimestampSchema,
    expiresAt: TimestampSchema,
  })
  .strict()
  .superRefine((session, ctx) => {
    if (session.role === "device" && session.deviceId === null) {
      ctx.addIssue({
        code: "custom",
        path: ["deviceId"],
        message: "sessão de dispositivo exige deviceId",
      });
    }
    if (session.role === "host" && session.deviceId !== null) {
      ctx.addIssue({
        code: "custom",
        path: ["deviceId"],
        message: "sessão de host não tem deviceId",
      });
    }
  });

export type RemoteSession = z.infer<typeof RemoteSessionSchema>;
