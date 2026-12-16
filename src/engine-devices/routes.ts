import { Hono } from "hono";
import { z } from "zod";
import { requireUserId } from "../auth/routes";
import type { Env } from "../gateway/types";

export const engineDevices = new Hono<{ Bindings: Env }>();
const deviceId = z.string().uuid();
const publicKey = z
  .object({
    kty: z.literal("EC"),
    crv: z.literal("P-256"),
    x: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    y: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  })
  .strict();
const enrollment = z
  .object({
    id: deviceId,
    name: z.string().trim().min(1).max(100),
    publicKey,
  })
  .strict();

interface DeviceRow {
  device_id: string;
  name: string;
  public_key: string;
  created_ms: number;
  revoked_ms: number | null;
}

async function readJson(request: Request, limit: number): Promise<unknown> {
  const reader = request.body?.getReader();
  if (!reader) throw new Error("missing_body");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new Error("body_too_large");
      }
      chunks.push(part.value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
}

engineDevices.get("/", async (c) => {
  const user = await requireUserId(c);
  if (!user) return c.json({ error: "unauthorized" }, 401);
  const { results } = await c.env.DB.prepare(
    "SELECT device_id, name, public_key, created_ms, revoked_ms FROM engine_devices WHERE account_id=? ORDER BY created_ms, device_id",
  )
    .bind(user)
    .all<DeviceRow>();
  return c.json({
    devices: results.map(({ public_key, ...row }) => ({
      ...row,
      publicKey: JSON.parse(public_key) as unknown,
    })),
  });
});

engineDevices.post("/", async (c) => {
  const user = await requireUserId(c);
  if (!user) return c.json({ error: "unauthorized" }, 401);
  let input: unknown;
  try {
    input = await readJson(c.req.raw, 4096);
  } catch {
    return c.json({ error: "invalid_request" }, 400);
  }
  const parsed = enrollment.safeParse(input);
  if (!parsed.success) return c.json({ error: "invalid_request" }, 400);
  try {
    await crypto.subtle.importKey(
      "jwk",
      parsed.data.publicKey,
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"],
    );
  } catch {
    return c.json({ error: "invalid_key" }, 400);
  }
  const { id, name, publicKey: key } = parsed.data;
  const now = Date.now();
  const result = await c.env.DB.prepare(
    "INSERT OR IGNORE INTO engine_devices (account_id,device_id,name,public_key,created_ms) VALUES (?,?,?,?,?)",
  )
    .bind(user, id, name, JSON.stringify(key), now)
    .run();
  if (result.meta.changes !== 1) return c.json({ error: "device_exists" }, 409);
  return c.json(
    { device_id: id, name, publicKey: key, created_ms: now, revoked_ms: null },
    201,
  );
});

engineDevices.delete("/:id", async (c) => {
  const user = await requireUserId(c);
  if (!user) return c.json({ error: "unauthorized" }, 401);
  const id = deviceId.safeParse(c.req.param("id"));
  if (!id.success) return c.json({ error: "invalid_request" }, 400);
  const result = await c.env.DB.prepare(
    "UPDATE engine_devices SET revoked_ms=COALESCE(revoked_ms,?) WHERE account_id=? AND device_id=?",
  )
    .bind(Date.now(), user, id.data)
    .run();
  if (!result.meta.changes) return c.json({ error: "not_found" }, 404);
  return c.json({ ok: true });
});

// The signed message is UTF-8 "vectora-engine-device-v1\n<account>\n<device>\n<nonce>".
// A challenge is consumed only after a valid signature and cannot be replayed.
engineDevices.post("/:id/challenge", async (c) => {
  const user = await requireUserId(c);
  if (!user) return c.json({ error: "unauthorized" }, 401);
  const id = deviceId.safeParse(c.req.param("id"));
  if (!id.success) return c.json({ error: "invalid_request" }, 400);
  const device = await c.env.DB.prepare(
    "SELECT device_id FROM engine_devices WHERE account_id=? AND device_id=? AND revoked_ms IS NULL",
  )
    .bind(user, id.data)
    .first();
  if (!device) return c.json({ error: "not_found" }, 404);
  const nonce = crypto.randomUUID();
  const expires = Date.now() + 120_000;
  await c.env.DB.prepare(
    "DELETE FROM engine_device_challenges WHERE expires_ms <= ?",
  )
    .bind(Date.now())
    .run();
  await c.env.DB.prepare(
    "INSERT INTO engine_device_challenges (account_id,device_id,nonce,expires_ms) VALUES (?,?,?,?)",
  )
    .bind(user, id.data, nonce, expires)
    .run();
  return c.json({
    nonce,
    expires_ms: expires,
    message: `vectora-engine-device-v1\n${user}\n${id.data}\n${nonce}`,
  });
});

const proof = z
  .object({
    nonce: z.string().uuid(),
    signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/),
  })
  .strict();

engineDevices.post("/:id/verify", async (c) => {
  const user = await requireUserId(c);
  if (!user) return c.json({ error: "unauthorized" }, 401);
  const id = deviceId.safeParse(c.req.param("id"));
  if (!id.success) return c.json({ error: "invalid_request" }, 400);
  let input: unknown;
  try {
    input = await readJson(c.req.raw, 1024);
  } catch {
    return c.json({ error: "invalid_request" }, 400);
  }
  const parsed = proof.safeParse(input);
  if (!parsed.success) return c.json({ error: "invalid_request" }, 400);
  const { nonce, signature } = parsed.data;
  const row = await c.env.DB.prepare(
    `SELECT d.public_key FROM engine_devices d JOIN engine_device_challenges c
       ON d.account_id=c.account_id AND d.device_id=c.device_id
       WHERE d.account_id=? AND d.device_id=? AND c.nonce=? AND d.revoked_ms IS NULL
       AND c.consumed_ms IS NULL AND c.expires_ms>?`,
  )
    .bind(user, id.data, nonce, Date.now())
    .first<{ public_key: string }>();
  if (!row) return c.json({ error: "invalid_challenge" }, 409);
  try {
    const key = await crypto.subtle.importKey(
      "jwk",
      JSON.parse(row.public_key) as JsonWebKey,
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"],
    );
    const binary = atob(signature.replace(/-/g, "+").replace(/_/g, "/") + "==");
    const bytes = Uint8Array.from(binary, (v) => v.charCodeAt(0));
    const message = new TextEncoder().encode(
      `vectora-engine-device-v1\n${user}\n${id.data}\n${nonce}`,
    );
    if (
      !(await crypto.subtle.verify(
        { name: "ECDSA", hash: "SHA-256" },
        key,
        bytes,
        message,
      ))
    )
      return c.json({ error: "invalid_signature" }, 403);
  } catch {
    return c.json({ error: "invalid_signature" }, 403);
  }
  const now = Date.now();
  const consumed = await c.env.DB.prepare(
    `UPDATE engine_device_challenges SET consumed_ms=? WHERE account_id=? AND device_id=? AND nonce=?
       AND consumed_ms IS NULL AND expires_ms>? AND EXISTS
       (SELECT 1 FROM engine_devices WHERE account_id=? AND device_id=? AND revoked_ms IS NULL)`,
  )
    .bind(now, user, id.data, nonce, now, user, id.data)
    .run();
  if (consumed.meta.changes !== 1)
    return c.json({ error: "invalid_challenge" }, 409);
  return c.json({ verified: true });
});
