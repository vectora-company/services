import { z } from "zod";
import { IdSchema, TimestampSchema } from "./version";

/**
 * Lista positiva das operações que um dispositivo pode pedir ao host. Qualquer
 * outra é recusada na borda: o gateway não é um proxy genérico.
 */
export const REMOTE_OPERATIONS = [
  "hitl.decide",
  "command.status",
  "events.since",
  "run.snapshot",
] as const;

export const RemoteOperationSchema = z.enum(REMOTE_OPERATIONS);
export type RemoteOperation = z.infer<typeof RemoteOperationSchema>;

/** Comando enviado por um dispositivo pareado, com validade e revisão esperada. */
export const CommandEnvelopeSchema = z
  .object({
    schemaVersion: z.literal(1),
    commandId: IdSchema,
    deviceId: IdSchema,
    workspaceId: IdSchema,
    threadId: IdSchema.nullable(),
    runId: IdSchema.nullable(),
    operation: RemoteOperationSchema,
    expectedRevision: z.number().int().min(0),
    expiresAt: TimestampSchema,
  })
  .strict();

export type CommandEnvelope = z.infer<typeof CommandEnvelopeSchema>;

/**
 * Estado de um comando. `uncertain` significa que o efeito pode ter ocorrido e
 * não foi confirmado: o cliente consulta por `commandId` em vez de reenviar.
 */
export const CommandAckSchema = z
  .object({
    schemaVersion: z.literal(1),
    commandId: IdSchema,
    state: z.enum(["received", "executing", "done", "failed", "uncertain"]),
    at: TimestampSchema,
  })
  .strict();

export type CommandAck = z.infer<typeof CommandAckSchema>;

/** Evento incremental de um stream, ordenado por `sequence`. */
export const EventEnvelopeSchema = z
  .object({
    schemaVersion: z.literal(1),
    streamId: IdSchema,
    sequence: z.number().int().min(0),
    runId: IdSchema.nullable(),
    interruptId: IdSchema.nullable(),
    type: z.string().regex(/^[a-z][a-z0-9_.]{0,63}$/),
    at: TimestampSchema,
  })
  .strict();

export type EventEnvelope = z.infer<typeof EventEnvelopeSchema>;

export interface CursorWindow {
  /** Última sequência já aplicada pelo cliente. */
  cursor: number;
  /** Menor sequência ainda guardada pelo servidor. */
  firstAvailable: number;
  /** Maior sequência já emitida. */
  latest: number;
}

/**
 * O que fazer com um cursor de retomada: `resume` quando o próximo evento
 * ainda existe, `snapshot` quando ele já saiu da janela, `invalid` quando o
 * cursor não faz sentido (negativo, fracionário ou do futuro).
 */
export function cursorAction(
  window: CursorWindow,
): "resume" | "snapshot" | "invalid" {
  const { cursor, firstAvailable, latest } = window;
  if (![cursor, firstAvailable, latest].every(Number.isInteger))
    return "invalid";
  if (cursor < 0 || cursor > latest) return "invalid";
  return cursor + 1 < firstAvailable ? "snapshot" : "resume";
}
