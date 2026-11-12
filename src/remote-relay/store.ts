import { recordAudit, type AuditAction } from "../audit/store";
import {
  EntitlementSchema,
  evaluateEntitlement,
  type Entitlement,
  type EntitlementDecision,
  type EntitlementFeature,
} from "../contracts";
import { revokeFeatureSessions, type RevokeReason } from "./sessions";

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
  /** Quem concedeu; fica na trilha de auditoria. */
  actorId?: string | null;
  /** Origem do registro; a concessão por administrador é `manual`. */
  source?: "manual" | "subscription";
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
          valid_until, revision, max_concurrent_sessions, max_devices, source)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (account_id, COALESCE(organization_id, ''), feature)
       DO UPDATE SET status = excluded.status,
                     valid_from = excluded.valid_from,
                     valid_until = excluded.valid_until,
                     revision = excluded.revision,
                     max_concurrent_sessions = excluded.max_concurrent_sessions,
                     max_devices = excluded.max_devices,
                     source = excluded.source,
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
      input.source ?? "manual",
    )
    .run();

  const stored = await getEntitlement(
    db,
    candidate.accountId,
    candidate.organizationId,
    candidate.feature,
  );
  if (!stored) throw new Error("falha ao gravar o entitlement");
  await afterChange(db, existing, stored, input.actorId ?? null, new Date());
  return stored;
}

function isReduction(before: Entitlement, after: Entitlement): boolean {
  const tighter = (a?: number, b?: number) =>
    b !== undefined && (a === undefined || b < a);
  return (
    Date.parse(after.validUntil) < Date.parse(before.validUntil) ||
    tighter(
      before.limits.maxConcurrentSessions,
      after.limits.maxConcurrentSessions,
    ) ||
    tighter(before.limits.maxDevices, after.limits.maxDevices)
  );
}

/**
 * Registra a mudança na auditoria e derruba as sessões que dependiam do
 * entitlement anterior quando o novo não libera mais o recurso ou libera menos.
 */
async function afterChange(
  db: D1Database,
  before: Entitlement | null,
  after: Entitlement,
  actorId: string | null,
  now: Date,
): Promise<void> {
  const decision = evaluateEntitlement(after, after.feature, now);
  let action: AuditAction;
  let reason: RevokeReason | null = null;
  if (!decision.allowed) {
    switch (decision.reason) {
      case "revoked":
        action = "entitlement.revoked";
        reason = "entitlement_revoked";
        break;
      case "suspended":
        action = "entitlement.suspended";
        reason = "entitlement_suspended";
        break;
      case "expired":
        action = "entitlement.expired";
        reason = "entitlement_expired";
        break;
      default:
        action = "entitlement.changed";
        reason = "entitlement_revoked";
    }
  } else if (
    before &&
    evaluateEntitlement(before, before.feature, now).allowed
  ) {
    if (isReduction(before, after)) {
      action = "entitlement.changed";
      reason = "entitlement_downgraded";
    } else {
      action = "entitlement.renewed";
    }
  } else {
    action = "entitlement.granted";
  }

  await recordAudit(db, {
    action,
    actorId,
    accountId: after.accountId,
    organizationId: after.organizationId,
    feature: after.feature,
    detail: {
      revision: after.revision,
      status: after.status,
      validUntil: after.validUntil,
    },
  });
  if (reason) await revokeForEntitlement(db, after, reason);
}

async function revokeForEntitlement(
  db: D1Database,
  entitlement: Entitlement,
  reason: RevokeReason,
): Promise<number> {
  return revokeFeatureSessions(
    db,
    entitlement.organizationId
      ? {
          kind: "organization",
          organizationId: entitlement.organizationId,
          feature: entitlement.feature,
        }
      : {
          kind: "account",
          accountId: entitlement.accountId,
          feature: entitlement.feature,
        },
    reason,
  );
}

/**
 * Marca como expirados os entitlements ativos cuja validade terminou,
 * registrando a expiração e derrubando as sessões dependentes. Devolve quantos
 * mudaram. Pensado para o cron.
 */
export async function expireDueEntitlements(
  db: D1Database,
  now: Date = new Date(),
): Promise<number> {
  const { results } = await db
    .prepare(
      `SELECT account_id, organization_id, feature FROM entitlements
        WHERE status = 'active' AND valid_until <= ?`,
    )
    .bind(now.toISOString())
    .all<{
      account_id: string;
      organization_id: string | null;
      feature: EntitlementFeature;
    }>();
  let changed = 0;
  for (const row of results) {
    const claimed = await db
      .prepare(
        `UPDATE entitlements
            SET status = 'expired', revision = revision + 1, updated_at = datetime('now')
          WHERE account_id = ? AND COALESCE(organization_id, '') = ? AND feature = ?
            AND status = 'active' AND valid_until <= ?`,
      )
      .bind(
        row.account_id,
        row.organization_id ?? "",
        row.feature,
        now.toISOString(),
      )
      .run();
    if (claimed.meta.changes !== 1) continue;
    const entitlement = await getEntitlement(
      db,
      row.account_id,
      row.organization_id,
      row.feature,
    );
    if (!entitlement) continue;
    await recordAudit(db, {
      action: "entitlement.expired",
      accountId: entitlement.accountId,
      organizationId: entitlement.organizationId,
      feature: entitlement.feature,
      detail: {
        revision: entitlement.revision,
        validUntil: entitlement.validUntil,
      },
    });
    await revokeForEntitlement(db, entitlement, "entitlement_expired");
    changed += 1;
  }
  return changed;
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
