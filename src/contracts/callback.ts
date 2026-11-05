import { z } from "zod";
import { IdSchema } from "./version";

/** Tamanho máximo do texto de um review (limite do comentário do GitHub). */
export const MAX_REVIEW_TEXT = 60_000;

/**
 * Resultado de um job devolvido pelo executor. O segredo do callback viaja no
 * cabeçalho de autorização, nunca neste payload.
 */
export const CallbackSchema = z.discriminatedUnion("status", [
  z
    .object({
      schemaVersion: z.literal(1),
      jobId: IdSchema,
      status: z.literal("succeeded"),
      reviewText: z.string().min(1).max(MAX_REVIEW_TEXT),
    })
    .strict(),
  z
    .object({
      schemaVersion: z.literal(1),
      jobId: IdSchema,
      status: z.literal("failed"),
      error: z.string().min(1).max(2_000),
    })
    .strict(),
]);

export type Callback = z.infer<typeof CallbackSchema>;
