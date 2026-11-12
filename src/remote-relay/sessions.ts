/**
 * Sessões de uso de um recurso (`feature_sessions`). Cada sessão nasce de uma
 * decisão positiva do servidor e é derrubada quando o entitlement, a
 * participação do usuário ou a organização deixam de permitir. O token só
 * existe para quem o recebeu; o banco guarda o SHA-256.
 */
import { randomToken, sha256Hex } from "../auth/session";
import type { EntitlementFeature } from "../contracts";

export const FEATURE_SESSION_TTL_MS = 60 * 60 * 1000;

export type RevokeReason =
  | "entitlement_revoked"
  | "entitlement_suspended"
  | "entitlement_expired"
  | "entitlement_downgraded"
  | "member_removed"
  | "member_suspended"
  | "organization_suspended";

export interface FeatureSession {
  id: string;
  accountId: string;
  organizationId: string | null;
  feature: EntitlementFeature;
  entitlementRevision: number;
  expiresAt: string;
  revokedAt: string | null;
  revokedReason: string | null;
  expired: boolean;
}

interface SessionRow {
  id: string;
  account_id: string;
  organization_id: string | null;
  feature: EntitlementFeature;
  entitlement_revision: number;
  expires_at: string;
  revoked_at: string | null;
  revoked_reason: string | null;
  expired: number;
}

const sqlTime = (date: Date) =>
  date.toISOString().replace("T", " ").slice(0, 19);

/**
 * Cria a sessão se ainda houver vaga no limite de sessões simultâneas; a
 * contagem e a inserção são um único comando, então pedidos concorrentes não
 * passam do limite. A validade nunca passa do fim do entitlement. Devolve
 * `null` quando o limite já foi atingido.
 */
export async function createFeatureSession(
  db: D1Database,
  input: {
    accountId: string;
    organizationId: string | null;
    feature: EntitlementFeature;
    entitlementRevision: number;
    entitlementValidUntil: string;
    maxConcurrentSessions?: number;
  },
): Promise<{ token: string; id: string; expiresAt: string } | null> {
  const token = randomToken();
  const id = crypto.randomUUID();
  const expiresAt = sqlTime(
    new Date(
      Math.min(
        Date.now() + FEATURE_SESSION_TTL_MS,
        Date.parse(input.entitlementValidUntil),
      ),
    ),
  );
  const scope =
    input.organizationId === null
      ? {
          where: "account_id = ? AND organization_id IS NULL AND feature = ?",
          params: [input.accountId, input.feature],
        }
      : {
          where: "organization_id = ? AND feature = ?",
          params: [input.organizationId, input.feature],
        };
  const result = await db
    .prepare(
      `INSERT INTO feature_sessions
         (id, account_id, organization_id, feature, entitlement_revision, token_hash, expires_at)
       SELECT ?, ?, ?, ?, ?, ?, ?
        WHERE (SELECT COUNT(*) FROM feature_sessions
                WHERE ${scope.where} AND revoked_at IS NULL
                  AND expires_at > datetime('now')) < ?`,
    )
    .bind(
      id,
      input.accountId,
      input.organizationId,
      input.feature,
      input.entitlementRevision,
      await sha256Hex(token),
      expiresAt,
      ...scope.params,
      input.maxConcurrentSessions ?? Number.MAX_SAFE_INTEGER,
    )
    .run();
  return result.meta.changes === 1 ? { token, id, expiresAt } : null;
}

export async function findFeatureSession(
  db: D1Database,
  token: string,
): Promise<FeatureSession | null> {
  const row = await db
    .prepare(
      `SELECT id, account_id, organization_id, feature, entitlement_revision,
              expires_at, revoked_at, revoked_reason,
              expires_at <= datetime('now') AS expired
         FROM feature_sessions WHERE token_hash = ?`,
    )
    .bind(await sha256Hex(token))
    .first<SessionRow>();
  if (!row) return null;
  return {
    id: row.id,
    accountId: row.account_id,
    organizationId: row.organization_id,
    feature: row.feature,
    entitlementRevision: row.entitlement_revision,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
    revokedReason: row.revoked_reason,
    expired: row.expired === 1,
  };
}

/** Motivo de revogação correspondente à negativa de uma decisão. */
export function revokeReasonFor(denial: string): RevokeReason {
  switch (denial) {
    case "suspended":
      return "entitlement_suspended";
    case "expired":
      return "entitlement_expired";
    default:
      return "entitlement_revoked";
  }
}

type Target =
  | { kind: "account"; accountId: string; feature: EntitlementFeature }
  | {
      kind: "organization";
      organizationId: string;
      feature: EntitlementFeature;
    }
  | { kind: "member"; organizationId: string; accountId: string }
  | { kind: "organization_all"; organizationId: string }
  | { kind: "session"; id: string };

/** Derruba as sessões abertas do alvo e devolve quantas caíram. */
export async function revokeFeatureSessions(
  db: D1Database,
  target: Target,
  reason: RevokeReason,
): Promise<number> {
  const open = "revoked_at IS NULL";
  let where: string;
  let params: string[];
  switch (target.kind) {
    case "account":
      where = `account_id = ? AND organization_id IS NULL AND feature = ? AND ${open}`;
      params = [target.accountId, target.feature];
      break;
    case "organization":
      where = `organization_id = ? AND feature = ? AND ${open}`;
      params = [target.organizationId, target.feature];
      break;
    case "member":
      where = `organization_id = ? AND account_id = ? AND ${open}`;
      params = [target.organizationId, target.accountId];
      break;
    case "organization_all":
      where = `organization_id = ? AND ${open}`;
      params = [target.organizationId];
      break;
    case "session":
      where = `id = ? AND ${open}`;
      params = [target.id];
      break;
  }
  const result = await db
    .prepare(
      `UPDATE feature_sessions SET revoked_at = datetime('now'), revoked_reason = ? WHERE ${where}`,
    )
    .bind(reason, ...params)
    .run();
  return result.meta.changes;
}
