/**
 * library/ — rota única de MCP, Skills e Memory Buckets. Todos passam pelo
 * mesmo registry (`registry.ts`); cada tipo declara em `kinds/` o manifesto, o
 * verificador e as regras de armazenamento. A leitura exige login (Free) e a
 * curadoria exige administrador; o nível de cada caminho está em
 * `src/access/policy.ts`.
 */
import { Hono } from "hono";
import { z } from "zod";
import { requireAdmin } from "../auth/roles";
import { requireUserId } from "../auth/routes";
import type { Env } from "../gateway/types";
import { getKind } from "./kinds";
import {
  getEntry,
  listEntries,
  listVersions,
  markVerified,
  rebuildSearch,
  recordDownload,
  upsertEntryStatement,
  upsertVersion,
} from "./registry";

/** SHA-256 dos bytes do arquivo publicado, em hexadecimal. */
async function sha256Bytes(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export const library = new Hono<{ Bindings: Env }>();

/** Estado da última sincronização automática de um tipo (`mcp` ou `skills`). */
library.get("/status/:kind", async (c) => {
  const kind = c.req.param("kind");
  if (kind !== "mcp" && kind !== "skills") {
    return c.json({ error: "invalid_kind" }, 400);
  }
  try {
    const state = await c.env.DB.prepare(
      "SELECT status, last_synced_at, last_error FROM registry_sync_state WHERE source = ?",
    )
      .bind(kind)
      .first<{
        status: string;
        last_synced_at: string | null;
        last_error: string | null;
      }>();
    return c.json({
      source: kind,
      status: state?.status ?? "never",
      last_synced_at: state?.last_synced_at ?? null,
      error: state?.last_error?.split(":", 1)[0] ?? null,
    });
  } catch (error) {
    console.error("library status query failed", { kind, error });
    return c.json(
      {
        source: kind,
        status: "unavailable",
        last_synced_at: null,
        error: "status unavailable",
      },
      503,
    );
  }
});

const VerifyBody = z
  .object({ kind: z.string().min(1), slug: z.string().min(1) })
  .strict();

/** Curadoria: marca como verificada. Só administrador. */
library.patch("/admin/verify", async (c) => {
  const adminId = await requireAdmin(c);
  if (!adminId) return c.json({ error: "forbidden" }, 403);

  const body = VerifyBody.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid_body" }, 400);
  const kind = getKind(body.data.kind);
  if (!kind) return c.json({ error: "invalid_kind" }, 400);

  const entry = await getEntry(c.env.DB, kind.name, body.data.slug);
  if (!entry) return c.json({ error: "not_found" }, 404);
  await markVerified(c.env.DB, entry.id);
  return c.json({ ok: true, id: entry.id, verified: true });
});

library.get("/:kind", async (c) => {
  const kind = getKind(c.req.param("kind"));
  if (!kind) return c.json({ error: "invalid_kind" }, 400);
  try {
    const entries = await listEntries(c.env.DB, kind.name, kind.publicOrigins, {
      q: c.req.query("q"),
      category: c.req.query("category"),
      tag: c.req.query("tags"),
    });
    return c.json({ entries });
  } catch (error) {
    console.error("library list failed", { kind: kind.name, error });
    return c.json({ error: "library unavailable" }, 503);
  }
});

/** Uma entrada e todas as suas versões; o `slug` vai na query por poder conter `/`. */
library.get("/:kind/item", async (c) => {
  const kind = getKind(c.req.param("kind"));
  if (!kind) return c.json({ error: "invalid_kind" }, 400);
  const slug = c.req.query("slug");
  if (!slug) return c.json({ error: "slug_required" }, 400);

  const entry = await getEntry(c.env.DB, kind.name, slug);
  if (!entry || !kind.publicOrigins.includes(entry.origin)) {
    return c.json({ error: "not_found" }, 404);
  }
  const versions = await listVersions(c.env.DB, entry.id);
  return c.json({ entry, versions });
});

/** Serve um arquivo do R2 sob o prefixo do tipo. */
library.get("/:kind/files/*", async (c) => {
  const kind = getKind(c.req.param("kind"));
  if (!kind?.storage) return c.json({ error: "not_found" }, 404);
  const key = c.req.path.replace(/^.*?\/files\//, "");
  if (!kind.storage.prefixes.some((prefix) => key.startsWith(prefix))) {
    return c.json({ error: "not_found" }, 404);
  }
  const object = await c.env.R2.get(key);
  if (!object) return c.json({ error: "not_found" }, 404);
  return new Response(object.body, {
    headers: {
      "Content-Type":
        object.httpMetadata?.contentType ?? "application/octet-stream",
      "Cache-Control": "private, max-age=3600",
      ETag: object.httpEtag,
    },
  });
});

library.get("/:kind/download", async (c) => {
  const kind = getKind(c.req.param("kind"));
  if (!kind) return c.json({ error: "invalid_kind" }, 400);
  const slug = c.req.query("slug");
  if (!slug) return c.json({ error: "slug_required" }, 400);

  const entry = await getEntry(c.env.DB, kind.name, slug);
  if (!entry || !kind.publicOrigins.includes(entry.origin)) {
    return c.json({ error: "not_found" }, 404);
  }
  const versions = await listVersions(c.env.DB, entry.id);
  const wanted = c.req.query("version");
  const version = wanted
    ? versions.find((candidate) => candidate.version === wanted)
    : versions[0];
  if (!version || version.status !== "ready") {
    return c.json({ error: "not_found" }, 404);
  }

  await recordDownload(c.env.DB, entry.id);
  if (version.storage_key && kind.storage) {
    if (
      !kind.storage.prefixes.some((p) => version.storage_key?.startsWith(p))
    ) {
      return c.json({ error: "not_found" }, 404);
    }
    const object = await c.env.R2.get(version.storage_key);
    if (!object) return c.json({ error: "not_found" }, 404);
    return new Response(object.body, {
      headers: {
        "Content-Type":
          object.httpMetadata?.contentType ?? "application/octet-stream",
        ETag: object.httpEtag,
      },
    });
  }
  if (version.source_url) return c.redirect(version.source_url, 302);
  return c.json({ error: "not_found" }, 404);
});

/** Publica uma entrada nos tipos que aceitam publicação (multipart). Exige login. */
library.post("/:kind", async (c) => {
  const kind = getKind(c.req.param("kind"));
  if (!kind) return c.json({ error: "invalid_kind" }, 400);
  if (!kind.manifest || !kind.storage) {
    return c.json({ error: "publish_not_supported" }, 405);
  }
  const userId = await requireUserId(c);
  if (!userId) return c.json({ error: "unauthorized" }, 401);

  if (!(c.req.header("Content-Type") ?? "").includes("multipart/form-data")) {
    return c.json({ error: "invalid_content_type" }, 400);
  }
  const form = await c.req.parseBody();
  const file = form.file instanceof File ? form.file : null;
  if (!file) return c.json({ error: "file_required" }, 400);
  if (file.size > kind.storage.maxBytes) {
    return c.json({ error: "file_too_large" }, 413);
  }

  const { file: _file, ...fields } = form;
  const parsed = kind.manifest.safeParse(
    Object.fromEntries(
      Object.entries(fields).filter(([, value]) => typeof value === "string"),
    ),
  );
  if (!parsed.success) {
    return c.json(
      {
        error: "invalid_manifest",
        fields: parsed.error.issues.map((i) => i.path.join(".")),
      },
      400,
    );
  }
  const manifest = parsed.data as {
    name: string;
    description: string;
    embed_model: string;
    license: string;
    version: string;
    package_name?: string;
  };
  const slug = manifest.package_name || manifest.name;
  // O app instala o bucket pelo slug e o usa em nome de diretório.
  if (!/^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,119}$/u.test(slug)) {
    return c.json({ error: "invalid_slug" }, 400);
  }

  const existing = await getEntry(c.env.DB, kind.name, slug);
  if (
    existing &&
    existing.publisher_id !== userId &&
    !(await requireAdmin(c))
  ) {
    return c.json({ error: "forbidden" }, 403);
  }

  const buffer = await file.arrayBuffer();
  const checksum = await sha256Bytes(buffer);
  const detail = {
    embed_model: manifest.embed_model,
    license: manifest.license,
  };
  const reason = kind.verify({ slug, detail, version: { checksum } });
  if (reason) return c.json({ error: reason }, 400);

  const prefix = kind.storage.prefixes[0]!;
  const key = `${prefix}${crypto.randomUUID()}/${file.name.replace(/[^\w.-]/g, "_").slice(0, 80)}`;
  await c.env.R2.put(key, buffer, {
    httpMetadata: { contentType: file.type || "application/octet-stream" },
  });

  await upsertEntryStatement(c.env.DB, {
    kind: kind.name,
    slug,
    name: manifest.name,
    description: manifest.description,
    origin: "community",
    publisherId: userId,
    detail,
  }).run();
  const entryId = await upsertVersion(c.env.DB, kind.name, slug, {
    version: manifest.version,
    sizeBytes: file.size,
    checksum,
    storageKey: key,
  });
  await rebuildSearch(c.env.DB, kind.name);

  return c.json({
    ok: true,
    id: entryId,
    slug,
    version: manifest.version,
    verified: false,
  });
});
