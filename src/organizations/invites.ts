/**
 * Convites de organização. O token (32 bytes aleatórios) só existe no email;
 * o banco guarda o SHA-256. Um convite pendente e não expirado ocupa um
 * assento; aceitar é uso único.
 */
import { randomToken, sha256Hex } from "../auth/session";
import type { OrganizationStatus } from "./store";

export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export type InviteRole = "admin" | "member";
export type InviteStatus = "pending" | "accepted" | "revoked";

export interface InviteView {
  id: string;
  email: string;
  role: InviteRole;
  status: InviteStatus;
  expiresAt: string;
}

interface InviteRow {
  id: string;
  email: string;
  role: InviteRole;
  status: InviteStatus;
  expires_at: string;
}

const COLUMNS = "id, email, role, status, expires_at";

function toView(row: InviteRow): InviteView {
  return {
    id: row.id,
    email: row.email,
    role: row.role,
    status: row.status,
    expiresAt: row.expires_at,
  };
}

const expiry = () =>
  new Date(Date.now() + INVITE_TTL_MS)
    .toISOString()
    .replace("T", " ")
    .slice(0, 19);

export async function emailIsMember(
  db: D1Database,
  organizationId: string,
  email: string,
): Promise<boolean> {
  const row = await db
    .prepare(
      `SELECT 1 AS found FROM organization_members m
         JOIN users u ON u.id = m.user_id
        WHERE m.organization_id = ? AND lower(u.email) = ?`,
    )
    .bind(organizationId, email)
    .first();
  return row !== null;
}

export async function hasPendingInvite(
  db: D1Database,
  organizationId: string,
  email: string,
): Promise<boolean> {
  const row = await db
    .prepare(
      `SELECT 1 AS found FROM organization_invites
        WHERE organization_id = ? AND email = ? AND status = 'pending'
          AND expires_at > datetime('now')`,
    )
    .bind(organizationId, email)
    .first();
  return row !== null;
}

/**
 * Cria o convite e devolve a visão pública mais o token em claro (para o
 * email). A checagem de assentos e a inserção são um único comando, então
 * pedidos concorrentes não passam do limite; devolve `null` sem assento livre.
 */
export async function createInvite(
  db: D1Database,
  input: {
    organizationId: string;
    email: string;
    role: InviteRole;
    invitedBy: string;
  },
): Promise<{ invite: InviteView; token: string } | null> {
  const id = crypto.randomUUID();
  const token = randomToken();
  const expiresAt = expiry();
  const result = await db
    .prepare(
      `INSERT INTO organization_invites
         (id, organization_id, email, role, token_hash, invited_by, expires_at)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7
        WHERE (SELECT COUNT(*) FROM organization_members
                WHERE organization_id = ?2 AND status = 'active')
            + (SELECT COUNT(*) FROM organization_invites
                WHERE organization_id = ?2 AND status = 'pending'
                  AND expires_at > datetime('now'))
            < (SELECT seat_limit FROM organizations WHERE id = ?2)`,
    )
    .bind(
      id,
      input.organizationId,
      input.email,
      input.role,
      await sha256Hex(token),
      input.invitedBy,
      expiresAt,
    )
    .run();
  if (result.meta.changes !== 1) return null;
  return {
    invite: {
      id,
      email: input.email,
      role: input.role,
      status: "pending",
      expiresAt,
    },
    token,
  };
}

export async function getInvite(
  db: D1Database,
  organizationId: string,
  inviteId: string,
): Promise<InviteView | null> {
  const row = await db
    .prepare(
      `SELECT ${COLUMNS} FROM organization_invites WHERE organization_id = ? AND id = ?`,
    )
    .bind(organizationId, inviteId)
    .first<InviteRow>();
  return row ? toView(row) : null;
}

export async function listPendingInvites(
  db: D1Database,
  organizationId: string,
): Promise<InviteView[]> {
  const { results } = await db
    .prepare(
      `SELECT ${COLUMNS} FROM organization_invites
        WHERE organization_id = ? AND status = 'pending'
          AND expires_at > datetime('now')
        ORDER BY created_at, id`,
    )
    .bind(organizationId)
    .all<InviteRow>();
  return results.map(toView);
}

/** Revoga um convite pendente; `false` se não havia nenhum. */
export async function revokeInvite(
  db: D1Database,
  organizationId: string,
  inviteId: string,
): Promise<boolean> {
  const result = await db
    .prepare(
      `UPDATE organization_invites SET status = 'revoked', updated_at = datetime('now')
        WHERE organization_id = ? AND id = ? AND status = 'pending'`,
    )
    .bind(organizationId, inviteId)
    .run();
  return result.meta.changes === 1;
}

/** Troca o token e renova a validade de um convite pendente; `null` se não houver. */
export async function reissueInvite(
  db: D1Database,
  organizationId: string,
  inviteId: string,
): Promise<{ invite: InviteView; token: string } | null> {
  const token = randomToken();
  const expiresAt = expiry();
  const result = await db
    .prepare(
      `UPDATE organization_invites
          SET token_hash = ?, expires_at = ?, updated_at = datetime('now')
        WHERE organization_id = ? AND id = ? AND status = 'pending'`,
    )
    .bind(await sha256Hex(token), expiresAt, organizationId, inviteId)
    .run();
  if (result.meta.changes !== 1) return null;
  const invite = await getInvite(db, organizationId, inviteId);
  return invite ? { invite, token } : null;
}

export interface InviteLookup {
  id: string;
  organizationId: string;
  email: string;
  role: InviteRole;
  status: InviteStatus;
  expired: boolean;
  organizationStatus: OrganizationStatus;
  seatLimit: number;
}

export async function findInviteByToken(
  db: D1Database,
  token: string,
): Promise<InviteLookup | null> {
  const row = await db
    .prepare(
      `SELECT i.id, i.organization_id, i.email, i.role, i.status,
              i.expires_at <= datetime('now') AS expired,
              o.status AS organization_status, o.seat_limit
         FROM organization_invites i
         JOIN organizations o ON o.id = i.organization_id
        WHERE i.token_hash = ?`,
    )
    .bind(await sha256Hex(token))
    .first<{
      id: string;
      organization_id: string;
      email: string;
      role: InviteRole;
      status: InviteStatus;
      expired: number;
      organization_status: OrganizationStatus;
      seat_limit: number;
    }>();
  if (!row) return null;
  return {
    id: row.id,
    organizationId: row.organization_id,
    email: row.email,
    role: row.role,
    status: row.status,
    expired: row.expired === 1,
    organizationStatus: row.organization_status,
    seatLimit: row.seat_limit,
  };
}

/**
 * Consome o convite e cria o membro. O convite só muda de `pending` uma vez, o
 * que torna o uso único mesmo com aceites concorrentes; se criar o membro
 * falhar, o convite volta a pendente.
 */
export async function acceptInvite(
  db: D1Database,
  invite: InviteLookup,
  userId: string,
): Promise<"accepted" | "unusable" | "no_seat"> {
  const claimed = await db
    .prepare(
      `UPDATE organization_invites SET status = 'accepted', updated_at = datetime('now')
        WHERE id = ? AND status = 'pending'`,
    )
    .bind(invite.id)
    .run();
  if (claimed.meta.changes !== 1) return "unusable";
  try {
    const inserted = await db
      .prepare(
        `INSERT INTO organization_members (organization_id, user_id, role)
         SELECT ?1, ?2, ?3
          WHERE (SELECT COUNT(*) FROM organization_members
                  WHERE organization_id = ?1 AND status = 'active')
              < (SELECT seat_limit FROM organizations WHERE id = ?1)`,
      )
      .bind(invite.organizationId, userId, invite.role)
      .run();
    if (inserted.meta.changes !== 1) {
      await db
        .prepare(
          "UPDATE organization_invites SET status = 'pending' WHERE id = ?",
        )
        .bind(invite.id)
        .run();
      return "no_seat";
    }
  } catch (error) {
    await db
      .prepare(
        "UPDATE organization_invites SET status = 'pending' WHERE id = ?",
      )
      .bind(invite.id)
      .run();
    throw error;
  }
  return "accepted";
}
