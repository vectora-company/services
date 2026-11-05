import { z } from "zod";
import { IdSchema, TimestampSchema } from "./version";

export const JobStateSchema = z.enum([
  "pending",
  "running",
  "succeeded",
  "failed",
  "cancelled",
  "expired",
]);
export type JobState = z.infer<typeof JobStateSchema>;

const TRANSITIONS: Record<JobState, readonly JobState[]> = {
  pending: ["running", "cancelled", "expired"],
  running: ["succeeded", "failed", "cancelled", "expired"],
  succeeded: [],
  failed: [],
  cancelled: [],
  expired: [],
};

/** Estados finais não mudam e um job nunca volta a um estado anterior. */
export function canTransition(from: JobState, to: JobState): boolean {
  return TRANSITIONS[from].includes(to);
}

const REPOSITORY = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/**
 * Job hospedado ou self-hosted sob o mesmo modelo: isolado por conta,
 * organização e repositório, idempotente e com validade.
 */
export const JobSchema = z
  .object({
    schemaVersion: z.literal(1),
    id: IdSchema,
    kind: z.enum(["review"]),
    accountId: IdSchema,
    organizationId: IdSchema.nullable(),
    repository: z.string().regex(REPOSITORY),
    idempotencyKey: z.string().min(1).max(200),
    state: JobStateSchema,
    attempts: z.number().int().min(0),
    maxAttempts: z.number().int().min(1),
    createdAt: TimestampSchema,
    expiresAt: TimestampSchema,
  })
  .strict()
  .refine((job) => job.attempts <= job.maxAttempts, {
    path: ["attempts"],
    message: "attempts não pode passar de maxAttempts",
  });

export type Job = z.infer<typeof JobSchema>;

export interface ReviewKeyInput {
  repository: string;
  pullRequest: number;
  commitSha: string;
}

/** Chave de idempotência de um review: repositório, PR e commit. */
export function jobIdempotencyKey(input: ReviewKeyInput): string {
  if (!REPOSITORY.test(input.repository)) {
    throw new Error("repositório inválido");
  }
  if (!Number.isInteger(input.pullRequest) || input.pullRequest < 1) {
    throw new Error("número do PR inválido");
  }
  if (!/^[0-9a-fA-F]{7,64}$/.test(input.commitSha)) {
    throw new Error("commit inválido");
  }
  return `review:${input.repository.toLowerCase()}:${input.pullRequest}:${input.commitSha.toLowerCase()}`;
}
