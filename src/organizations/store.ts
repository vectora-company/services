export type OrganizationRole = "owner" | "admin" | "member";
export type MemberStatus = "active" | "suspended";
export type OrganizationStatus = "active" | "suspended";

export interface Membership {
  role: OrganizationRole;
  status: MemberStatus;
}

export interface OrganizationView {
  id: string;
  name: string;
  status: OrganizationStatus;
  seatLimit: number;
  seatsUsed: number;
}

export interface MemberView {
  userId: string;
  role: OrganizationRole;
  status: MemberStatus;
}

interface OrganizationRow {
  id: string;
  name: string;
  status: OrganizationStatus;
  seat_limit: number;
  seats_used: number;
}

const VIEW_SQL = `SELECT o.id, o.name, o.status, o.seat_limit,
       (SELECT COUNT(*) FROM organization_members m
         WHERE m.organization_id = o.id AND m.status = 'active') AS seats_used
  FROM organizations o`;

function toView(row: OrganizationRow): OrganizationView {
  return {
    id: row.id,
    name: row.name,
    status: row.status,
    seatLimit: row.seat_limit,
    seatsUsed: row.seats_used,
  };
}

/** Cria a organização com `ownerId` como único owner, numa só operação. */
export async function createOrganization(
  db: D1Database,
  ownerId: string,
  name: string,
): Promise<OrganizationView> {
  const id = crypto.randomUUID();
  await db.batch([
    db
      .prepare("INSERT INTO organizations (id, name) VALUES (?, ?)")
      .bind(id, name),
    db
      .prepare(
        "INSERT INTO organization_members (organization_id, user_id, role) VALUES (?, ?, 'owner')",
      )
      .bind(id, ownerId),
  ]);
  const view = await getOrganization(db, id);
  if (!view) throw new Error("falha ao criar a organização");
  return view;
}

export async function getOrganization(
  db: D1Database,
  organizationId: string,
): Promise<OrganizationView | null> {
  const row = await db
    .prepare(`${VIEW_SQL} WHERE o.id = ?`)
    .bind(organizationId)
    .first<OrganizationRow>();
  return row ? toView(row) : null;
}

export async function listOrganizationsOf(
  db: D1Database,
  userId: string,
): Promise<
  (OrganizationView & { role: OrganizationRole; memberStatus: MemberStatus })[]
> {
  const { results } = await db
    .prepare(
      `SELECT o.id, o.name, o.status, o.seat_limit,
              (SELECT COUNT(*) FROM organization_members c
                WHERE c.organization_id = o.id AND c.status = 'active') AS seats_used,
              m.role AS role, m.status AS member_status
         FROM organization_members m
         JOIN organizations o ON o.id = m.organization_id
        WHERE m.user_id = ?
        ORDER BY o.created_at, o.id`,
    )
    .bind(userId)
    .all<
      OrganizationRow & { role: OrganizationRole; member_status: MemberStatus }
    >();
  return results.map((row) => ({
    ...toView(row),
    role: row.role,
    memberStatus: row.member_status,
  }));
}

export async function getMembership(
  db: D1Database,
  organizationId: string,
  userId: string,
): Promise<Membership | null> {
  return db
    .prepare(
      "SELECT role, status FROM organization_members WHERE organization_id = ? AND user_id = ?",
    )
    .bind(organizationId, userId)
    .first<Membership>();
}

export async function listMembers(
  db: D1Database,
  organizationId: string,
): Promise<MemberView[]> {
  const { results } = await db
    .prepare(
      `SELECT user_id, role, status FROM organization_members
        WHERE organization_id = ? ORDER BY created_at, user_id`,
    )
    .bind(organizationId)
    .all<{ user_id: string; role: OrganizationRole; status: MemberStatus }>();
  return results.map((row) => ({
    userId: row.user_id,
    role: row.role,
    status: row.status,
  }));
}

export async function updateMember(
  db: D1Database,
  organizationId: string,
  userId: string,
  changes: { role?: "admin" | "member"; status?: MemberStatus },
): Promise<void> {
  await db
    .prepare(
      `UPDATE organization_members
          SET role = COALESCE(?, role), status = COALESCE(?, status),
              updated_at = datetime('now')
        WHERE organization_id = ? AND user_id = ?`,
    )
    .bind(changes.role ?? null, changes.status ?? null, organizationId, userId)
    .run();
}

export async function removeMember(
  db: D1Database,
  organizationId: string,
  userId: string,
): Promise<void> {
  await db
    .prepare(
      "DELETE FROM organization_members WHERE organization_id = ? AND user_id = ?",
    )
    .bind(organizationId, userId)
    .run();
}

/**
 * Passa a propriedade de `fromUserId` para `toUserId` e leva junto o dono dos
 * entitlements da organização, tudo numa só operação.
 */
export async function transferOwnership(
  db: D1Database,
  organizationId: string,
  fromUserId: string,
  toUserId: string,
): Promise<void> {
  await db.batch([
    db
      .prepare(
        `UPDATE organization_members SET role = 'admin', updated_at = datetime('now')
          WHERE organization_id = ? AND user_id = ?`,
      )
      .bind(organizationId, fromUserId),
    db
      .prepare(
        `UPDATE organization_members SET role = 'owner', updated_at = datetime('now')
          WHERE organization_id = ? AND user_id = ?`,
      )
      .bind(organizationId, toUserId),
    db
      .prepare(
        `UPDATE entitlements SET account_id = ?, updated_at = datetime('now')
          WHERE organization_id = ?`,
      )
      .bind(toUserId, organizationId),
  ]);
}

export async function currentOwner(
  db: D1Database,
  organizationId: string,
): Promise<string | null> {
  const row = await db
    .prepare(
      "SELECT user_id FROM organization_members WHERE organization_id = ? AND role = 'owner'",
    )
    .bind(organizationId)
    .first<{ user_id: string }>();
  return row?.user_id ?? null;
}

export async function updateOrganization(
  db: D1Database,
  organizationId: string,
  changes: { seatLimit?: number; status?: OrganizationStatus },
): Promise<void> {
  await db
    .prepare(
      `UPDATE organizations
          SET seat_limit = COALESCE(?, seat_limit), status = COALESCE(?, status),
              updated_at = datetime('now')
        WHERE id = ?`,
    )
    .bind(changes.seatLimit ?? null, changes.status ?? null, organizationId)
    .run();
}
