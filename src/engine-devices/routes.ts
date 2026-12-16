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
  const reader = c.req.raw.body?.getReader();
  if (!reader) return c.json({ error: "invalid_request" }, 400);
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > 4096) {
        await reader.cancel();
        return c.json({ error: "invalid_request" }, 413);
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
  let input: unknown;
  try {
    input = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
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
