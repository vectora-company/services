/**
 * Sessões de uso do relay remoto (`relay_sessions`). Cada sessão nasce de uma
 * decisão positiva do servidor e é derrubada quando o grant, a
 * participação do usuário ou a organização deixam de permitir. O token só
 * existe para quem o recebeu; o banco guarda o SHA-256.
 */
import { randomToken, sha256Hex } from "../auth/session";

export const RELAY_SESSION_TTL_MS = 60 * 60 * 1000;

export type RevokeReason =
  | "grant_revoked"
  | "grant_suspended"
  | "grant_expired"
  | "grant_downgraded"
  | "member_removed"
  | "member_suspended"
  | "organization_suspended";

export interface RelaySession {
  id: string;
  accountId: string;
  organizationId: string | null;
  grantRevision: number;
  expiresAt: string;
  revokedAt: string | null;
  revokedReason: string | null;
  expired: boolean;
}

interface SessionRow {
  id: string;
  account_id: string;
  organization_id: string | null;
  grant_revision: number;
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
 * passam do limite. A validade nunca passa do fim do grant. Devolve
 * `null` quando o limite já foi atingido.
 */
export async function createRelaySession(
  db: D1Database,
  input: {
    accountId: string;
    organizationId: string | null;
    grantRevision: number;
    grantValidUntil: string;
    maxConcurrentSessions?: number;
  },
): Promise<{ token: string; id: string; expiresAt: string } | null> {
  const token = randomToken();
  const id = crypto.randomUUID();
  const expiresAt = sqlTime(
    new Date(
      Math.min(
        Date.now() + RELAY_SESSION_TTL_MS,
        Date.parse(input.grantValidUntil),
      ),
    ),
  );
  const scope =
    input.organizationId === null
      ? {
          where: "account_id = ? AND organization_id IS NULL",
          params: [input.accountId],
        }
      : {
          where: "organization_id = ?",
          params: [input.organizationId],
        };
  const result = await db
    .prepare(
      `INSERT INTO relay_sessions
         (id, account_id, organization_id, grant_revision, token_hash, expires_at)
       SELECT ?, ?, ?, ?, ?, ?
        WHERE (SELECT COUNT(*) FROM relay_sessions
                WHERE ${scope.where} AND revoked_at IS NULL
                  AND expires_at > datetime('now')) < ?`,
    )
    .bind(
      id,
      input.accountId,
      input.organizationId,
      input.grantRevision,
      await sha256Hex(token),
      expiresAt,
      ...scope.params,
      input.maxConcurrentSessions ?? Number.MAX_SAFE_INTEGER,
    )
    .run();
  return result.meta.changes === 1 ? { token, id, expiresAt } : null;
}

export async function findRelaySession(
  db: D1Database,
  token: string,
): Promise<RelaySession | null> {
  const row = await db
    .prepare(
      `SELECT id, account_id, organization_id, grant_revision,
              expires_at, revoked_at, revoked_reason,
              expires_at <= datetime('now') AS expired
         FROM relay_sessions WHERE token_hash = ?`,
    )
    .bind(await sha256Hex(token))
    .first<SessionRow>();
  if (!row) return null;
  return {
    id: row.id,
    accountId: row.account_id,
    organizationId: row.organization_id,
    grantRevision: row.grant_revision,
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
      return "grant_suspended";
    case "expired":
      return "grant_expired";
    default:
      return "grant_revoked";
  }
}

type Target =
  | { kind: "account"; accountId: string }
  | { kind: "organization"; organizationId: string }
  | { kind: "member"; organizationId: string; accountId: string }
  | { kind: "organization_all"; organizationId: string }
  | { kind: "session"; id: string };

/** Derruba as sessões abertas do alvo e devolve quantas caíram. */
export async function revokeRelaySessions(
  db: D1Database,
  target: Target,
  reason: RevokeReason,
): Promise<number> {
  const open = "revoked_at IS NULL";
  let where: string;
  let params: string[];
  switch (target.kind) {
    case "account":
      where = `account_id = ? AND organization_id IS NULL AND ${open}`;
      params = [target.accountId];
      break;
    case "organization":
      where = `organization_id = ? AND ${open}`;
      params = [target.organizationId];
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
      `UPDATE relay_sessions SET revoked_at = datetime('now'), revoked_reason = ? WHERE ${where}`,
    )
    .bind(reason, ...params)
    .run();
  return result.meta.changes;
}
