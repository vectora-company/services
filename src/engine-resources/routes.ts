// Versioned opaque Engine resources. Clients encrypt credential backups before upload.
import { Hono, type Context } from "hono";
import { z } from "zod";
import { requireUserId } from "../auth/routes";
import type { Env } from "../gateway/types";
import { getMembership, getOrganization } from "../organizations/store";

export const engineResources = new Hono<{ Bindings: Env }>();
const MAX_BYTES = 8 * 1024 * 1024;
const kindSchema = z.enum(["skills", "mcp", "memory-buckets", "credentials"]);
const idSchema = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
const revisionSchema = z
  .string()
  .regex(/^(0|[1-9][0-9]{0,14})$/)
  .transform(Number);

interface Revision {
  kind: string;
  resource_id: string;
  revision: number;
  digest: string | null;
  size_bytes: number;
  deleted: number;
  created_ms: number;
}

async function scopeFor(env: Env, user: string, scope: string, write: boolean) {
  if (scope === "account") return `account:${user}`;
  if (!idSchema.safeParse(scope).success) return null;
  const member = await getMembership(env.DB, scope, user);
  const org = member && (await getOrganization(env.DB, scope));
  if (
    !member ||
    member.status !== "active" ||
    !org ||
    org.status !== "active" ||
    (write && member.role === "member")
  )
    return null;
  return `organization:${scope}`;
}

async function digest(bytes: ArrayBuffer): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

async function boundedBody(request: Request): Promise<ArrayBuffer | null> {
  const length = request.headers.get("content-length");
  if (length && (!/^\d+$/.test(length) || Number(length) > MAX_BYTES))
    return null;
  const reader = request.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      total += part.value.byteLength;
      if (total > MAX_BYTES) {
        await reader.cancel();
        return null;
      }
      chunks.push(part.value);
    }
  } finally {
    reader.releaseLock();
  }
  if (!total) return null;
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes.buffer;
}

engineResources.get("/:scope", async (c) => {
  const user = await requireUserId(c);
  if (!user) return c.json({ error: "unauthorized" }, 401);
  const scope = await scopeFor(c.env, user, c.req.param("scope"), false);
  if (!scope) return c.json({ error: "forbidden" }, 403);
  const { results } = await c.env.DB.prepare(
    `SELECT r.* FROM engine_resource_revisions r
     WHERE scope = ? AND revision = (SELECT MAX(x.revision) FROM engine_resource_revisions x
       WHERE x.scope=r.scope AND x.kind=r.kind AND x.resource_id=r.resource_id)
     ORDER BY kind, resource_id`,
  )
    .bind(scope)
    .all<Revision>();
  return c.json({ resources: results });
});

engineResources.get("/:scope/:kind/:id", async (c) => {
  const user = await requireUserId(c);
  if (!user) return c.json({ error: "unauthorized" }, 401);
  const scope = await scopeFor(c.env, user, c.req.param("scope"), false);
  if (!scope) return c.json({ error: "forbidden" }, 403);
  const kind = kindSchema.safeParse(c.req.param("kind"));
  const id = idSchema.safeParse(c.req.param("id"));
  const revision = c.req.query("revision");
  const parsed =
    revision === undefined ? null : revisionSchema.safeParse(revision);
  if (!kind.success || !id.success || (parsed && !parsed.success))
    return c.json({ error: "invalid_request" }, 400);
  const row = await c.env.DB.prepare(
    `SELECT * FROM engine_resource_revisions WHERE scope=? AND kind=? AND resource_id=?
     AND (? IS NULL OR revision=?) ORDER BY revision DESC LIMIT 1`,
  )
    .bind(
      scope,
      kind.data,
      id.data,
      parsed?.success ? parsed.data : null,
      parsed?.success ? parsed.data : null,
    )
    .first<Revision>();
  if (!row || row.deleted || !row.digest)
    return c.json({ error: "not_found" }, 404);
  const object = await c.env.R2.get(`engine-resources/${row.digest}`);
  if (!object) return c.json({ error: "storage_unavailable" }, 503);
  return new Response(object.body, {
    headers: {
      "content-type": "application/octet-stream",
      "cache-control": "no-store",
      "x-resource-revision": String(row.revision),
      "x-content-sha256": row.digest,
    },
  });
});

async function write(c: Context<{ Bindings: Env }>, deleted: boolean) {
  const user = await requireUserId(c);
  if (!user) return c.json({ error: "unauthorized" }, 401);
  const scope = await scopeFor(c.env, user, c.req.param("scope") ?? "", true);
  if (!scope) return c.json({ error: "forbidden" }, 403);
  const kind = kindSchema.safeParse(c.req.param("kind"));
  const id = idSchema.safeParse(c.req.param("id"));
  const expected = revisionSchema.safeParse(
    c.req.header("x-expected-revision"),
  );
  if (
    !kind.success ||
    !id.success ||
    !expected.success ||
    (deleted && expected.data === 0)
  )
    return c.json({ error: "invalid_request" }, 400);
  if (
    kind.data === "credentials" &&
    c.req.header("x-credential-consent") !== "true"
  )
    return c.json({ error: "credential_consent_required" }, 403);
  let hash: string | null = null;
  let size = 0;
  if (!deleted) {
    const bytes = await boundedBody(c.req.raw);
    if (!bytes) return c.json({ error: "invalid_body" }, 400);
    hash = await digest(bytes);
    if (c.req.header("x-content-sha256") !== hash)
      return c.json({ error: "checksum_mismatch" }, 400);
    size = bytes.byteLength;
    await c.env.R2.put(`engine-resources/${hash}`, bytes);
  }
  const result = await c.env.DB.prepare(
    `INSERT INTO engine_resource_revisions
       (scope,kind,resource_id,revision,digest,size_bytes,deleted,created_ms)
     SELECT ?,?,?,?+1,?,?,?,?
     WHERE COALESCE((SELECT MAX(revision) FROM engine_resource_revisions
       WHERE scope=? AND kind=? AND resource_id=?),0)=?
     ON CONFLICT DO NOTHING`,
  )
    .bind(
      scope,
      kind.data,
      id.data,
      expected.data,
      hash,
      size,
      deleted ? 1 : 0,
      Date.now(),
      scope,
      kind.data,
      id.data,
      expected.data,
    )
    .run();
  if (!result.meta.changes) return c.json({ error: "revision_conflict" }, 409);
  return c.json({ revision: expected.data + 1, digest: hash, deleted }, 201);
}

engineResources.put("/:scope/:kind/:id", (c) => write(c, false));
engineResources.delete("/:scope/:kind/:id", (c) => write(c, true));
