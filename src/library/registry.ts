/**
 * registry — motor único da Library. Gerencia o índice (`library_entries`,
 * `library_versions`) e a busca (`library_search`, FTS5) de todos os tipos;
 * o que é específico de cada tipo vem de `kinds/`.
 */
import { compareVersions } from "../lib/versioning";
import type { LibraryKindName, LibraryOrigin } from "./kinds";

interface EntryRow {
  id: string;
  kind: LibraryKindName;
  slug: string;
  name: string;
  description: string;
  category: string | null;
  tags: string;
  origin: LibraryOrigin;
  publisher_id: string | null;
  publisher_name: string | null;
  verified: number;
  vectora_verified: number;
  downloads_count: number;
  rank: number;
  latest_version: string | null;
  detail: string;
  updated_at: string;
}

export interface LibraryEntry {
  id: string;
  kind: LibraryKindName;
  slug: string;
  name: string;
  description: string;
  category: string | null;
  tags: string[];
  origin: LibraryOrigin;
  publisher_id: string | null;
  publisher: string | null;
  verified: boolean;
  vectora_verified: boolean;
  downloads_count: number;
  rank: number;
  version: string | null;
  updated_at: string;
  [detail: string]: unknown;
}

export interface LibraryVersion {
  id: string;
  version: string;
  size_bytes: number | null;
  checksum: string | null;
  storage_key: string | null;
  source_url: string | null;
  status: "ready" | "pending" | "failed";
  created_at: string;
}

const ENTRY_COLUMNS = `e.id, e.kind, e.slug, e.name, e.description, e.category, e.tags, e.origin,
  e.publisher_id, (SELECT NULLIF(TRIM(full_name), '') FROM users WHERE users.id = e.publisher_id) AS publisher_name,
  e.verified, e.vectora_verified, e.downloads_count, e.rank, e.latest_version, e.detail, e.updated_at`;

function parseJson<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function toEntry(row: EntryRow): LibraryEntry {
  const detail = parseJson<Record<string, unknown>>(row.detail, {});
  return {
    ...detail,
    id: row.id,
    kind: row.kind,
    slug: row.slug,
    name: row.name,
    description: row.description,
    category: row.category,
    tags: parseJson<string[]>(row.tags, []),
    origin: row.origin,
    publisher_id: row.publisher_id,
    publisher: row.publisher_name,
    verified: row.verified === 1,
    vectora_verified: row.vectora_verified === 1,
    downloads_count: row.downloads_count,
    rank: row.rank,
    version: row.latest_version,
    updated_at: row.updated_at,
  };
}

/** Consulta FTS5 segura: cada termo vira um prefixo entre aspas. */
export function buildSearchQuery(q: string): string | null {
  const terms = q
    .split(/[^\p{L}\p{N}]+/u)
    .filter((term) => term.length > 0)
    .map((term) => `"${term}"*`);
  return terms.length > 0 ? terms.join(" ") : null;
}

export interface ListFilters {
  q?: string;
  category?: string;
  tag?: string;
}

export async function listEntries(
  db: D1Database,
  kind: LibraryKindName,
  publicOrigins: readonly LibraryOrigin[],
  filters: ListFilters,
): Promise<LibraryEntry[]> {
  const where = ["e.kind = ?", "e.status = 'active'"];
  const params: unknown[] = [kind];
  where.push(`e.origin IN (${publicOrigins.map(() => "?").join(", ")})`);
  params.push(...publicOrigins);
  if (filters.q !== undefined && filters.q.trim() !== "") {
    const query = buildSearchQuery(filters.q);
    if (query === null) return [];
    where.push(
      "e.id IN (SELECT entry_id FROM library_search WHERE library_search MATCH ?)",
    );
    params.push(query);
  }
  if (filters.category) {
    where.push("e.category = ?");
    params.push(filters.category);
  }
  if (filters.tag) {
    // `tags` é um array JSON; o termo entre aspas evita casar prefixos.
    where.push("e.tags LIKE ? COLLATE NOCASE");
    params.push(`%"${filters.tag}"%`);
  }
  const { results } = await db
    .prepare(
      `SELECT ${ENTRY_COLUMNS} FROM library_entries e WHERE ${where.join(" AND ")}
        ORDER BY e.rank DESC, e.downloads_count DESC, e.name COLLATE NOCASE`,
    )
    .bind(...params)
    .all<EntryRow>();
  return (results ?? []).map(toEntry);
}

export async function getEntry(
  db: D1Database,
  kind: LibraryKindName,
  slug: string,
): Promise<LibraryEntry | null> {
  const row = await db
    .prepare(
      `SELECT ${ENTRY_COLUMNS} FROM library_entries e WHERE e.kind = ? AND e.slug = ?`,
    )
    .bind(kind, slug)
    .first<EntryRow>();
  return row ? toEntry(row) : null;
}

/** Versões publicadas de uma entrada, da mais recente para a mais antiga. */
export async function listVersions(
  db: D1Database,
  entryId: string,
): Promise<LibraryVersion[]> {
  const { results } = await db
    .prepare(
      `SELECT id, version, size_bytes, checksum, storage_key, source_url, status, created_at
         FROM library_versions WHERE entry_id = ?`,
    )
    .bind(entryId)
    .all<LibraryVersion>();
  return [...(results ?? [])].sort((a, b) =>
    compareVersions(b.version, a.version),
  );
}

export interface UpsertEntryInput {
  kind: LibraryKindName;
  slug: string;
  name: string;
  description: string;
  category?: string | null;
  tags?: string[];
  origin: LibraryOrigin;
  publisherId?: string | null;
  rank?: number;
  downloadsCount?: number;
  snapshotId?: string | null;
  detail: Record<string, unknown>;
}

/**
 * Cria ou atualiza a entrada de `(kind, slug)`. Uma entrada `curated` nunca é
 * sobrescrita por uma descoberta automática. Devolve o id e se algo mudou.
 */
export function upsertEntryStatement(
  db: D1Database,
  input: UpsertEntryInput,
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO library_entries
         (id, kind, slug, name, description, category, tags, origin, publisher_id,
          rank, downloads_count, snapshot_id, status, detail)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)
       ON CONFLICT (kind, slug) DO UPDATE SET
         name = excluded.name,
         description = excluded.description,
         category = excluded.category,
         tags = excluded.tags,
         rank = excluded.rank,
         downloads_count = excluded.downloads_count,
         snapshot_id = excluded.snapshot_id,
         status = 'active',
         detail = excluded.detail,
         updated_at = datetime('now')
       WHERE library_entries.origin != 'curated'`,
    )
    .bind(
      crypto.randomUUID(),
      input.kind,
      input.slug,
      input.name,
      input.description,
      input.category ?? null,
      JSON.stringify(input.tags ?? []),
      input.origin,
      input.publisherId ?? null,
      input.rank ?? 0,
      input.downloadsCount ?? 0,
      input.snapshotId ?? null,
      JSON.stringify(input.detail),
    );
}

export interface VersionInput {
  version: string;
  sizeBytes?: number | null;
  checksum?: string | null;
  storageKey?: string | null;
  sourceUrl?: string | null;
  status?: "ready" | "pending" | "failed";
}

/** Grava a versão e sobe `latest_version` quando ela é a mais recente. */
export async function upsertVersion(
  db: D1Database,
  kind: LibraryKindName,
  slug: string,
  input: VersionInput,
): Promise<string | null> {
  const entry = await db
    .prepare(
      "SELECT id, latest_version FROM library_entries WHERE kind = ? AND slug = ?",
    )
    .bind(kind, slug)
    .first<{ id: string; latest_version: string | null }>();
  if (!entry) return null;
  await db
    .prepare(
      `INSERT INTO library_versions
         (id, entry_id, version, size_bytes, checksum, storage_key, source_url, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (entry_id, version) DO UPDATE SET
         size_bytes = excluded.size_bytes, checksum = excluded.checksum,
         storage_key = excluded.storage_key, source_url = excluded.source_url,
         status = excluded.status`,
    )
    .bind(
      crypto.randomUUID(),
      entry.id,
      input.version,
      input.sizeBytes ?? null,
      input.checksum ?? null,
      input.storageKey ?? null,
      input.sourceUrl ?? null,
      input.status ?? "ready",
    )
    .run();
  if (
    entry.latest_version === null ||
    compareVersions(input.version, entry.latest_version) > 0
  ) {
    await db
      .prepare("UPDATE library_entries SET latest_version = ? WHERE id = ?")
      .bind(input.version, entry.id)
      .run();
  }
  return entry.id;
}

/** Reconstrói o índice de busca de um tipo a partir de `library_entries`. */
export function rebuildSearchStatements(
  db: D1Database,
  kind: LibraryKindName,
): D1PreparedStatement[] {
  return [
    db
      .prepare(
        "DELETE FROM library_search WHERE entry_id IN (SELECT id FROM library_entries WHERE kind = ?)",
      )
      .bind(kind),
    db
      .prepare(
        `INSERT INTO library_search (name, description, tags, entry_id)
         SELECT name, description, tags, id FROM library_entries
          WHERE kind = ? AND status = 'active'`,
      )
      .bind(kind),
  ];
}

export async function rebuildSearch(
  db: D1Database,
  kind: LibraryKindName,
): Promise<void> {
  await db.batch(rebuildSearchStatements(db, kind));
}

/** Curadoria: marca a entrada como verificada. Devolve `false` se não existe. */
export async function markVerified(
  db: D1Database,
  id: string,
): Promise<boolean> {
  const result = await db
    .prepare("UPDATE library_entries SET verified = 1 WHERE id = ?")
    .bind(id)
    .run();
  return result.meta.changes === 1;
}

export async function recordDownload(
  db: D1Database,
  id: string,
): Promise<void> {
  await db
    .prepare(
      "UPDATE library_entries SET downloads_count = downloads_count + 1 WHERE id = ?",
    )
    .bind(id)
    .run();
}
