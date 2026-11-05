/**
 * Payloads v1 congelados. Uma mudança de contrato que quebre qualquer um deles
 * exige uma nova versão maior: consumidores já publicados continuam enviando
 * exatamente estes formatos.
 */
export const NOW = "2026-11-05T12:00:00.000Z";

export const accountPrincipal = {
  kind: "account",
  accountId: "acc_01",
} as const;

export const devicePrincipal = {
  kind: "device",
  deviceId: "dev_01",
  accountId: "acc_01",
  hostId: "host_01",
} as const;

export const entitlement = {
  schemaVersion: 1,
  accountId: "acc_01",
  organizationId: null,
  feature: "remote_relay",
  status: "active",
  validFrom: "2026-01-01T00:00:00.000Z",
  validUntil: "2027-01-01T00:00:00.000Z",
  revision: 7,
  limits: { maxConcurrentSessions: 2, maxDevices: 5 },
} as const;

export const pairing = {
  schemaVersion: 1,
  deviceId: "dev_01",
  accountId: "acc_01",
  hostId: "host_01",
  publicKey: "MCowBQYDK2VwAyEAabcdefghijklmnopqrstuvwxyz0123456789ABCDE=",
  createdAt: "2026-10-01T00:00:00.000Z",
  expiresAt: "2027-10-01T00:00:00.000Z",
  revokedAt: null,
} as const;

export const command = {
  schemaVersion: 1,
  commandId: "cmd_01",
  deviceId: "dev_01",
  workspaceId: "ws_01",
  threadId: "thr_01",
  runId: "run_01",
  operation: "hitl.decide",
  expectedRevision: 3,
  expiresAt: "2026-11-05T12:05:00.000Z",
} as const;

export const ack = {
  schemaVersion: 1,
  commandId: "cmd_01",
  state: "done",
  at: NOW,
} as const;

export const event = {
  schemaVersion: 1,
  streamId: "run_01",
  sequence: 42,
  runId: "run_01",
  interruptId: null,
  type: "run.message",
  at: NOW,
} as const;

export const job = {
  schemaVersion: 1,
  id: "job_01",
  kind: "review",
  accountId: "acc_01",
  organizationId: null,
  repository: "vectora-ltda/vectora",
  idempotencyKey: "review:vectora-ltda/vectora:12:abcdef0",
  state: "pending",
  attempts: 0,
  maxAttempts: 3,
  createdAt: NOW,
  expiresAt: "2026-11-05T13:00:00.000Z",
} as const;

export const callback = {
  schemaVersion: 1,
  jobId: "job_01",
  status: "succeeded",
  reviewText: "Sem achados.",
} as const;

export const session = {
  schemaVersion: 1,
  sessionId: "ses_01",
  role: "device",
  hostId: "host_01",
  deviceId: "dev_01",
  accountId: "acc_01",
  entitlementRevision: 7,
  createdAt: NOW,
  expiresAt: "2026-11-05T13:00:00.000Z",
} as const;
