import {
  EntitlementSchema,
  evaluateEntitlement,
  type Entitlement,
  type EntitlementDecision,
  type EntitlementFeature,
} from "../contracts";

interface EntitlementRow {
  account_id: string;
  organization_id: string | null;
  feature: EntitlementFeature;
  status: Entitlement["status"];
  valid_from: string;
  valid_until: string;
  revision: number;
  max_concurrent_sessions: number | null;
  max_devices: number | null;
}

export interface GrantInput {
  accountId: string;
  organizationId: string | null;
  feature: EntitlementFeature;
  status?: Entitlement["status"];
  validFrom: string;
  validUntil: string;
  limits: Entitlement["limits"];
}

function toEntitlement(row: EntitlementRow): Entitlement {
  const limits: Entitlement["limits"] = {};
  if (row.max_concurrent_sessions !== null) {
    limits.maxConcurrentSessions = row.max_concurrent_sessions;
  }
  if (row.max_devices !== null) limits.maxDevices = row.max_devices;
  return EntitlementSchema.parse({
    schemaVersion: 1,
    accountId: row.account_id,
    organizationId: row.organization_id,
    feature: row.feature,
    status: row.status,
    validFrom: row.valid_from,
    validUntil: row.valid_until,
    revision: row.revision,
    limits,
  });
}

/** Entitlement da conta (ou da organização) para um recurso, ou `null`. */
export async function getEntitlement(
  db: D1Database,
  accountId: string,
  organizationId: string | null,
  feature: EntitlementFeature,
): Promise<Entitlement | null> {
  const row = await db
    .prepare(
      `SELECT account_id, organization_id, feature, status, valid_from,
              valid_until, revision, max_concurrent_sessions, max_devices
         FROM entitlements
        WHERE account_id = ? AND COALESCE(organization_id, '') = ? AND feature = ?`,
    )
    .bind(accountId, organizationId ?? "", feature)
    .first<EntitlementRow>();
  return row ? toEntitlement(row) : null;
}

/**
 * Concede ou substitui o entitlement de um recurso. Cada concessão sobe a
 * revisão em um; a primeira começa em 1. Valida os dados pelo contrato antes
 * de gravar.
 */
export async function grantEntitlement(
  db: D1Database,
  input: GrantInput,
): Promise<Entitlement> {
  const candidate = EntitlementSchema.parse({
    schemaVersion: 1,
    accountId: input.accountId,
    organizationId: input.organizationId,
    feature: input.feature,
    status: input.status ?? "active",
    validFrom: input.validFrom,
    validUntil: input.validUntil,
    revision: 1,
    limits: input.limits,
  });
  if (Date.parse(candidate.validUntil) <= Date.parse(candidate.validFrom)) {
    throw new Error(
      "validade inválida: validUntil deve ser depois de validFrom",
    );
  }

  const account = await db
    .prepare("SELECT id FROM users WHERE id = ?")
    .bind(candidate.accountId)
    .first();
  if (!account) throw new Error("conta inexistente");

  const existing = await getEntitlement(
    db,
    candidate.accountId,
    candidate.organizationId,
    candidate.feature,
  );
  const revision = (existing?.revision ?? 0) + 1;

  await db
    .prepare(
      `INSERT INTO entitlements
         (id, account_id, organization_id, feature, status, valid_from,
          valid_until, revision, max_concurrent_sessions, max_devices)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (account_id, COALESCE(organization_id, ''), feature)
       DO UPDATE SET status = excluded.status,
                     valid_from = excluded.valid_from,
                     valid_until = excluded.valid_until,
                     revision = excluded.revision,
                     max_concurrent_sessions = excluded.max_concurrent_sessions,
                     max_devices = excluded.max_devices,
                     updated_at = datetime('now')`,
    )
    .bind(
      crypto.randomUUID(),
      candidate.accountId,
      candidate.organizationId,
      candidate.feature,
      candidate.status,
      candidate.validFrom,
      candidate.validUntil,
      revision,
      candidate.limits.maxConcurrentSessions ?? null,
      candidate.limits.maxDevices ?? null,
    )
    .run();

  const stored = await getEntitlement(
    db,
    candidate.accountId,
    candidate.organizationId,
    candidate.feature,
  );
  if (!stored) throw new Error("falha ao gravar o entitlement");
  return stored;
}

export interface EntitlementOutcome {
  decision: EntitlementDecision;
  entitlement: Entitlement | null;
}

/** Decisão do servidor para a conta, com o registro que a sustenta. */
export async function decideEntitlement(
  db: D1Database,
  accountId: string,
  feature: EntitlementFeature,
  now: Date,
): Promise<EntitlementOutcome> {
  const entitlement = await getEntitlement(db, accountId, null, feature);
  return {
    decision: evaluateEntitlement(entitlement, feature, now),
    entitlement,
  };
}

/** Entitlement de uma organização para um recurso, ou `null`. */
export async function getOrganizationEntitlement(
  db: D1Database,
  organizationId: string,
  feature: EntitlementFeature,
): Promise<Entitlement | null> {
  const row = await db
    .prepare(
      `SELECT account_id, organization_id, feature, status, valid_from,
              valid_until, revision, max_concurrent_sessions, max_devices
         FROM entitlements
        WHERE organization_id = ? AND feature = ?`,
    )
    .bind(organizationId, feature)
    .first<EntitlementRow>();
  return row ? toEntitlement(row) : null;
}

/** Decisão do servidor para uma organização, com o registro que a sustenta. */
export async function decideOrganizationEntitlement(
  db: D1Database,
  organizationId: string,
  feature: EntitlementFeature,
  now: Date,
): Promise<EntitlementOutcome> {
  const entitlement = await getOrganizationEntitlement(
    db,
    organizationId,
    feature,
  );
  return {
    decision: evaluateEntitlement(entitlement, feature, now),
    entitlement,
  };
}
