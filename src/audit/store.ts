/**
 * Trilha de auditoria. Só acrescenta registros; o `detail` carrega fatos
 * pequenos e nunca segredos (tokens, senhas, emails de terceiros em claro
 * além do convidado).
 */
export type AuditAction =
  | "entitlement.granted"
  | "entitlement.renewed"
  | "entitlement.expired"
  | "entitlement.revoked"
  | "entitlement.suspended"
  | "entitlement.changed"
  | "access.granted"
  | "access.denied"
  | "invite.created"
  | "invite.resent"
  | "invite.revoked"
  | "invite.accepted"
  | "member.role_changed"
  | "member.status_changed"
  | "member.removed"
  | "organization.created"
  | "organization.updated"
  | "organization.transferred";

export interface AuditInput {
  action: AuditAction;
  actorId?: string | null;
  accountId?: string | null;
  organizationId?: string | null;
  feature?: string | null;
  detail?: Record<string, unknown>;
}

export interface AuditEvent {
  id: string;
  occurredAt: string;
  actorId: string | null;
  action: string;
  accountId: string | null;
  organizationId: string | null;
  feature: string | null;
  detail: Record<string, unknown>;
}

interface AuditRow {
  id: string;
  occurred_at: string;
  actor_id: string | null;
  action: string;
  account_id: string | null;
  organization_id: string | null;
  feature: string | null;
  detail: string | null;
}

export function auditStatement(db: D1Database, input: AuditInput) {
  return db
    .prepare(
      `INSERT INTO audit_events
         (id, actor_id, action, account_id, organization_id, feature, detail)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      crypto.randomUUID(),
      input.actorId ?? null,
      input.action,
      input.accountId ?? null,
      input.organizationId ?? null,
      input.feature ?? null,
      input.detail ? JSON.stringify(input.detail) : null,
    );
}

export async function recordAudit(
  db: D1Database,
  input: AuditInput,
): Promise<void> {
  await auditStatement(db, input).run();
}

export const AUDIT_PAGE_MAX = 100;

export function clampLimit(raw: string | undefined): number {
  const parsed = Number.parseInt(raw ?? "", 10);
  if (!Number.isFinite(parsed) || parsed < 1) return 50;
  return Math.min(parsed, AUDIT_PAGE_MAX);
}

function toEvent(row: AuditRow): AuditEvent {
  return {
    id: row.id,
    occurredAt: row.occurred_at,
    actorId: row.actor_id,
    action: row.action,
    accountId: row.account_id,
    organizationId: row.organization_id,
    feature: row.feature,
    detail: row.detail
      ? (JSON.parse(row.detail) as Record<string, unknown>)
      : {},
  };
}

/** Eventos mais recentes primeiro, de uma organização ou de uma conta. */
export async function listAudit(
  db: D1Database,
  scope: { organizationId: string } | { accountId: string },
  limit: number,
): Promise<AuditEvent[]> {
  const [column, value] =
    "organizationId" in scope
      ? ["organization_id", scope.organizationId]
      : ["account_id", scope.accountId];
  const { results } = await db
    .prepare(
      `SELECT id, occurred_at, actor_id, action, account_id, organization_id, feature, detail
         FROM audit_events WHERE ${column} = ?
        ORDER BY occurred_at DESC, rowid DESC LIMIT ?`,
    )
    .bind(value, limit)
    .all<AuditRow>();
  return results.map(toEvent);
}
