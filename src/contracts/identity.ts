import { z } from "zod";
import { IdSchema } from "./version";

/**
 * Quem faz uma chamada. A conta, a organização, o host e o dispositivo são
 * identidades distintas: conhecer a URL ou o id de instalação não prova
 * nenhuma delas.
 */
export const PrincipalSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("account"), accountId: IdSchema }).strict(),
  z
    .object({ kind: z.literal("organization"), organizationId: IdSchema })
    .strict(),
  z
    .object({ kind: z.literal("host"), hostId: IdSchema, accountId: IdSchema })
    .strict(),
  z
    .object({
      kind: z.literal("device"),
      deviceId: IdSchema,
      accountId: IdSchema,
      hostId: IdSchema,
    })
    .strict(),
]);

export type Principal = z.infer<typeof PrincipalSchema>;
