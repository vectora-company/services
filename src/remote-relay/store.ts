import { recordAudit, type AuditAction } from "../audit/store";
import {
  RelayGrantSchema,
  evaluateRelayGrant,
  type RelayGrant,
  type RelayGrantDecision,
} from "../contracts";
import { revokeRelaySessions, type RevokeReason } from "./sessions";

interface RelayGrantRow {
  account_id: string;
  organization_id: string | null;
  status: RelayGrant["status"];
  valid_from: string;
  valid_until: string;
  revision: number;
  max_concurrent_sessions: number | null;
  max_devices: number | null;
}

export interface GrantInput {
  accountId: string;
  organizationId: string | null;
  status?: RelayGrant["status"];
  validFrom: string;
  validUntil: string;
  limits: RelayGrant["limits"];
  /** Quem concedeu; fica na trilha de auditoria. */
  actorId?: string | null;
  /** Origem do registro; a concessão por administrador é `manual`. */
  source?: "manual" | "subscription";
}

function toRelayGrant(row: RelayGrantRow): RelayGrant {
  const limits: RelayGrant["limits"] = {};
  if (row.max_concurrent_sessions !== null) {
    limits.maxConcurrentSessions = row.max_concurrent_sessions;
  }
  if (row.max_devices !== null) limits.maxDevices = row.max_devices;
  return RelayGrantSchema.parse({
    schemaVersion: 1,
    accountId: row.account_id,
    organizationId: row.organization_id,
    status: row.status,
    validFrom: row.valid_from,
    validUntil: row.valid_until,
    revision: row.revision,
    limits,
  });
}

/** RelayGrant da conta (ou da organização) para um recurso, ou `null`. */
export async function getRelayGrant(
  db: D1Database,
  accountId: string,
  organizationId: string | null,
): Promise<RelayGrant | null> {
  const row = await db
    .prepare(
      `SELECT account_id, organization_id, status, valid_from,
              valid_until, revision, max_concurrent_sessions, max_devices
         FROM relay_grants
        WHERE account_id = ? AND COALESCE(organization_id, '') = ?`,
    )
    .bind(accountId, organizationId ?? "")
    .first<RelayGrantRow>();
  return row ? toRelayGrant(row) : null;
}

/**
 * Concede ou substitui o grant de um recurso. Cada concessão sobe a
 * revisão em um; a primeira começa em 1. Valida os dados pelo contrato antes
 * de gravar.
 */
export async function saveRelayGrant(
  db: D1Database,
  input: GrantInput,
): Promise<RelayGrant> {
  const candidate = RelayGrantSchema.parse({
    schemaVersion: 1,
    accountId: input.accountId,
    organizationId: input.organizationId,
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

  const existing = await getRelayGrant(
    db,
    candidate.accountId,
    candidate.organizationId,
  );
  const revision = (existing?.revision ?? 0) + 1;

  await db
    .prepare(
      `INSERT INTO relay_grants
         (id, account_id, organization_id, status, valid_from,
          valid_until, revision, max_concurrent_sessions, max_devices, source)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (account_id, COALESCE(organization_id, ''))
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
      candidate.status,
      candidate.validFrom,
      candidate.validUntil,
      revision,
      candidate.limits.maxConcurrentSessions ?? null,
      candidate.limits.maxDevices ?? null,
      input.source ?? "manual",
    )
    .run();

  const stored = await getRelayGrant(
    db,
    candidate.accountId,
    candidate.organizationId,
  );
  if (!stored) throw new Error("falha ao gravar o grant");
  await afterChange(db, existing, stored, input.actorId ?? null, new Date());
  return stored;
}

function isReduction(before: RelayGrant, after: RelayGrant): boolean {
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
 * grant anterior quando o novo não libera mais o recurso ou libera menos.
 */
async function afterChange(
  db: D1Database,
  before: RelayGrant | null,
  after: RelayGrant,
  actorId: string | null,
  now: Date,
): Promise<void> {
  const decision = evaluateRelayGrant(after, now);
  let action: AuditAction;
  let reason: RevokeReason | null = null;
  if (!decision.allowed) {
    switch (decision.reason) {
      case "revoked":
        action = "relay_grant.revoked";
        reason = "grant_revoked";
        break;
      case "suspended":
        action = "relay_grant.suspended";
        reason = "grant_suspended";
        break;
      case "expired":
        action = "relay_grant.expired";
        reason = "grant_expired";
        break;
      default:
        action = "relay_grant.changed";
        reason = "grant_revoked";
    }
  } else if (before && evaluateRelayGrant(before, now).allowed) {
    if (isReduction(before, after)) {
      action = "relay_grant.changed";
      reason = "grant_downgraded";
    } else {
      action = "relay_grant.renewed";
    }
  } else {
    action = "relay_grant.granted";
  }

  await recordAudit(db, {
    action,
    actorId,
    accountId: after.accountId,
    organizationId: after.organizationId,
    detail: {
      revision: after.revision,
      status: after.status,
      validUntil: after.validUntil,
    },
  });
  if (reason) await revokeForRelayGrant(db, after, reason);
}

async function revokeForRelayGrant(
  db: D1Database,
  grant: RelayGrant,
  reason: RevokeReason,
): Promise<number> {
  return revokeRelaySessions(
    db,
    grant.organizationId
      ? {
          kind: "organization",
          organizationId: grant.organizationId,
        }
      : {
          kind: "account",
          accountId: grant.accountId,
        },
    reason,
  );
}

/**
 * Marca como expirados os grants ativos cuja validade terminou,
 * registrando a expiração e derrubando as sessões dependentes. Devolve quantos
 * mudaram. Pensado para o cron.
 */
export async function expireDueRelayGrants(
  db: D1Database,
  now: Date = new Date(),
): Promise<number> {
  const { results } = await db
    .prepare(
      `SELECT account_id, organization_id FROM relay_grants
        WHERE status = 'active' AND valid_until <= ?`,
    )
    .bind(now.toISOString())
    .all<{
      account_id: string;
      organization_id: string | null;
    }>();
  let changed = 0;
  for (const row of results) {
    const claimed = await db
      .prepare(
        `UPDATE relay_grants
            SET status = 'expired', revision = revision + 1, updated_at = datetime('now')
          WHERE account_id = ? AND COALESCE(organization_id, '') = ?
            AND status = 'active' AND valid_until <= ?`,
      )
      .bind(row.account_id, row.organization_id ?? "", now.toISOString())
      .run();
    if (claimed.meta.changes !== 1) continue;
    const grant = await getRelayGrant(db, row.account_id, row.organization_id);
    if (!grant) continue;
    await recordAudit(db, {
      action: "relay_grant.expired",
      accountId: grant.accountId,
      organizationId: grant.organizationId,
      detail: {
        revision: grant.revision,
        validUntil: grant.validUntil,
      },
    });
    await revokeForRelayGrant(db, grant, "grant_expired");
    changed += 1;
  }
  return changed;
}

export interface RelayGrantOutcome {
  decision: RelayGrantDecision;
  grant: RelayGrant | null;
}

/** Decisão do servidor para a conta, com o registro que a sustenta. */
export async function decideRelayGrant(
  db: D1Database,
  accountId: string,
  now: Date,
): Promise<RelayGrantOutcome> {
  const grant = await getRelayGrant(db, accountId, null);
  return {
    decision: evaluateRelayGrant(grant, now),
    grant,
  };
}

/** RelayGrant de uma organização para um recurso, ou `null`. */
export async function getOrganizationRelayGrant(
  db: D1Database,
  organizationId: string,
): Promise<RelayGrant | null> {
  const row = await db
    .prepare(
      `SELECT account_id, organization_id, status, valid_from,
              valid_until, revision, max_concurrent_sessions, max_devices
         FROM relay_grants
        WHERE organization_id = ?`,
    )
    .bind(organizationId)
    .first<RelayGrantRow>();
  return row ? toRelayGrant(row) : null;
}

/** Decisão do servidor para uma organização, com o registro que a sustenta. */
export async function decideOrganizationRelayGrant(
  db: D1Database,
  organizationId: string,
  now: Date,
): Promise<RelayGrantOutcome> {
  const grant = await getOrganizationRelayGrant(db, organizationId);
  return {
    decision: evaluateRelayGrant(grant, now),
    grant,
  };
}
