import { Hono } from "hono";
import { z } from "zod";
import { requireUserId } from "../auth/routes";
import { hasProSubscription } from "../billing/access";
import { configFor } from "../oauth/routes";
import type { Env } from "../gateway/types";

export const engineOAuth = new Hono<{ Bindings: Env }>();
const providerSchema = z.enum(["github", "gitlab", "google"]);
const startSchema = z
  .object({
    deviceId: z.string().uuid(),
    claimHash: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
const claimSchema = z
  .object({
    deviceId: z.string().uuid(),
    verifier: z.string().regex(/^[A-Za-z0-9_-]{43,128}$/),
  })
  .strict();
const statePattern = /^[a-f0-9]{64}$/;
const encoder = new TextEncoder();
async function jsonBody(
  request: Request | Response,
  limit: number,
): Promise<unknown> {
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
function random() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}
function b64(bytes: Uint8Array) {
  return btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(""))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}
function unb64(value: string) {
  return Uint8Array.from(
    atob(value.replace(/-/g, "+").replace(/_/g, "/")),
    (c) => c.charCodeAt(0),
  );
}
async function sha(value: string) {
  return Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", encoder.encode(value)),
    ),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
}
async function key(env: Env) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    encoder.encode("engine-oauth-v1:" + env.VECTORA_OAUTH_SECRET),
  );
  return crypto.subtle.importKey("raw", digest, "AES-GCM", false, [
    "encrypt",
    "decrypt",
  ]);
}
async function seal(env: Env, state: string, value: unknown) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const bytes = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: encoder.encode(state) },
    await key(env),
    encoder.encode(JSON.stringify(value)),
  );
  return b64(iv) + "." + b64(new Uint8Array(bytes));
}
async function open(env: Env, state: string, value: string): Promise<unknown> {
  const [iv, body] = value.split(".");
  if (!iv || !body) throw new Error("invalid_ciphertext");
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: unb64(iv), additionalData: encoder.encode(state) },
    await key(env),
    unb64(body),
  );
  return JSON.parse(new TextDecoder().decode(plain)) as unknown;
}
function callback(env: Env, provider: string) {
  return new URL(
    "/engine-oauth/" + provider + "/callback",
    env.OAUTH_PUBLIC_URL ?? env.APP_URL,
  ).toString();
}
async function active(env: Env, account: string, device: string) {
  return !!(await env.DB.prepare(
    "SELECT device_id FROM engine_devices WHERE account_id=? AND device_id=? AND revoked_ms IS NULL",
  )
    .bind(account, device)
    .first());
}

engineOAuth.post("/:provider/start", async (c) => {
  const account = await requireUserId(c);
  if (!account) return c.json({ error: "unauthorized" }, 401);
  if (!(await hasProSubscription(c.env.DB, account)))
    return c.json({ error: "pro_required" }, 403);
  const provider = providerSchema.safeParse(c.req.param("provider"));
  if (!provider.success) return c.json({ error: "invalid_provider" }, 400);
  const config = configFor(provider.data, c.env);
  if (!config) return c.json({ error: "provider_not_configured" }, 503);
  let input: unknown;
  try {
    input = await jsonBody(c.req.raw, 16384);
  } catch {
    return c.json({ error: "invalid_request" }, 400);
  }
  const body = startSchema.safeParse(input);
  if (!body.success) return c.json({ error: "invalid_request" }, 400);
  if (!(await active(c.env, account, body.data.deviceId)))
    return c.json({ error: "device_not_found" }, 403);
  const state = random(),
    verifier = random();
  const challenge = b64(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", encoder.encode(verifier)),
    ),
  );
  const encrypted = await seal(c.env, state, { verifier });
  const expires = Date.now() + 300_000;
  await c.env.DB.prepare(
    "DELETE FROM engine_oauth_transactions WHERE expires_ms<=?",
  )
    .bind(Date.now())
    .run();
  await c.env.DB.prepare(
    "INSERT INTO engine_oauth_transactions(state,account_id,device_id,provider,claim_hash,encrypted,status,expires_ms) VALUES(?,?,?,?,?,?,?,?)",
  )
    .bind(
      state,
      account,
      body.data.deviceId,
      provider.data,
      body.data.claimHash,
      encrypted,
      "pending",
      expires,
    )
    .run();
  const url = new URL(config.authorizeUrl);
  url.searchParams.set("client_id", config.clientId);
  url.searchParams.set("redirect_uri", callback(c.env, provider.data));
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", config.scopes);
  url.searchParams.set("state", state);
  url.searchParams.set("code_challenge", challenge);
  url.searchParams.set("code_challenge_method", "S256");
  if (provider.data === "google")
    url.searchParams.set("access_type", "offline");
  return c.json({
    state,
    authorizationUrl: url.toString(),
    expiresMs: expires,
  });
});

engineOAuth.get("/:provider/callback", async (c) => {
  const provider = providerSchema.safeParse(c.req.param("provider"));
  const state = c.req.query("state") ?? "";
  if (!provider.success || !statePattern.test(state))
    return c.text("Invalid state", 400);
  const config = configFor(provider.data, c.env);
  if (!config) return c.text("Provider unavailable", 503);
  const row = await c.env.DB.prepare(
    "SELECT encrypted,account_id,device_id FROM engine_oauth_transactions WHERE state=? AND provider=? AND status='pending' AND expires_ms>?",
  )
    .bind(state, provider.data, Date.now())
    .first<{ encrypted: string; account_id: string; device_id: string }>();
  if (!row?.encrypted) return c.text("Expired or consumed state", 400);
  if (
    !(await active(c.env, row.account_id, row.device_id)) ||
    !(await hasProSubscription(c.env.DB, row.account_id))
  )
    return c.text("Authorization unavailable", 403);
  const claim = await c.env.DB.prepare(
    "UPDATE engine_oauth_transactions SET status='exchanging' WHERE state=? AND status='pending' AND expires_ms>?",
  )
    .bind(state, Date.now())
    .run();
  if (claim.meta.changes !== 1) return c.text("Expired or consumed state", 400);
  const fail = async () => {
    await c.env.DB.prepare(
      "UPDATE engine_oauth_transactions SET status='failed',encrypted=NULL WHERE state=?",
    )
      .bind(state)
      .run();
    return c.text("Authorization failed. Return to the application.", 400);
  };
  const code = c.req.query("code");
  if (!code) return fail();
  try {
    const pending = (await open(c.env, state, row.encrypted)) as {
      verifier: string;
    };
    const response = await fetch(config.tokenUrl, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        client_id: config.clientId,
        client_secret: config.clientSecret,
        code,
        redirect_uri: callback(c.env, provider.data),
        grant_type: "authorization_code",
        code_verifier: pending.verifier,
      }),
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) return fail();
    const payload = (await jsonBody(response, 32768)) as Record<
      string,
      unknown
    >;
    const accessToken =
      typeof payload.access_token === "string" ? payload.access_token : "";
    if (!accessToken) return fail();
    const encrypted = await seal(c.env, state, {
      accessToken,
      refreshToken:
        typeof payload.refresh_token === "string"
          ? payload.refresh_token
          : null,
      expiresIn:
        typeof payload.expires_in === "number" ? payload.expires_in : null,
    });
    await c.env.DB.prepare(
      "UPDATE engine_oauth_transactions SET status='ready',encrypted=? WHERE state=? AND status='exchanging'",
    )
      .bind(encrypted, state)
      .run();
    return c.text("Authorization complete. Return to the application.");
  } catch {
    return fail();
  }
});

engineOAuth.post("/:provider/result/:state", async (c) => {
  const account = await requireUserId(c);
  if (!account) return c.json({ error: "unauthorized" }, 401);
  if (!(await hasProSubscription(c.env.DB, account)))
    return c.json({ error: "pro_required" }, 403);
  const provider = providerSchema.safeParse(c.req.param("provider"));
  const state = c.req.param("state");
  if (!provider.success || !statePattern.test(state))
    return c.json({ error: "invalid_request" }, 400);
  let input: unknown;
  try {
    input = await jsonBody(c.req.raw, 16384);
  } catch {
    return c.json({ error: "invalid_request" }, 400);
  }
  const body = claimSchema.safeParse(input);
  if (!body.success) return c.json({ error: "invalid_request" }, 400);
  if (!(await active(c.env, account, body.data.deviceId)))
    return c.json({ error: "device_not_found" }, 403);
  const hash = await sha(body.data.verifier);
  const row = await c.env.DB.prepare(
    "SELECT status,encrypted FROM engine_oauth_transactions WHERE state=? AND account_id=? AND device_id=? AND provider=? AND claim_hash=? AND expires_ms>?",
  )
    .bind(state, account, body.data.deviceId, provider.data, hash, Date.now())
    .first<{ status: string; encrypted: string | null }>();
  if (!row) return c.json({ error: "invalid_transaction" }, 404);
  if (row.status === "pending" || row.status === "exchanging")
    return c.body(null, 202);
  if (row.status !== "ready" || !row.encrypted)
    return c.json({ error: "transaction_finished" }, 409);
  const consumed = await c.env.DB.prepare(
    "UPDATE engine_oauth_transactions SET status='consumed',encrypted=NULL WHERE state=? AND status='ready' AND expires_ms>?",
  )
    .bind(state, Date.now())
    .run();
  if (consumed.meta.changes !== 1)
    return c.json({ error: "transaction_finished" }, 409);
  return c.json(await open(c.env, state, row.encrypted), 200, {
    "Cache-Control": "no-store",
  });
});

const refreshSchema = z
  .object({
    deviceId: z.string().uuid(),
    refreshToken: z.string().min(1).max(8192),
  })
  .strict();

engineOAuth.post("/:provider/refresh", async (c) => {
  const account = await requireUserId(c);
  if (!account) return c.json({ error: "unauthorized" }, 401);
  if (!(await hasProSubscription(c.env.DB, account)))
    return c.json({ error: "pro_required" }, 403);
  const provider = providerSchema.safeParse(c.req.param("provider"));
  if (!provider.success) return c.json({ error: "invalid_provider" }, 400);
  const config = configFor(provider.data, c.env);
  if (!config) return c.json({ error: "provider_not_configured" }, 503);
  let input: unknown;
  try {
    input = await jsonBody(c.req.raw, 16384);
  } catch {
    return c.json({ error: "invalid_request" }, 400);
  }
  const body = refreshSchema.safeParse(input);
  if (!body.success) return c.json({ error: "invalid_request" }, 400);
  if (!(await active(c.env, account, body.data.deviceId)))
    return c.json({ error: "device_not_found" }, 403);
  try {
    const response = await fetch(config.tokenUrl, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
      headers: {
        Accept: "application/json",
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        client_id: config.clientId,
        client_secret: config.clientSecret,
        refresh_token: body.data.refreshToken,
      }),
    });
    if (!response.ok) return c.json({ error: "refresh_failed" }, 502);
    const payload = (await jsonBody(response, 32768)) as Record<
      string,
      unknown
    >;
    if (typeof payload.access_token !== "string" || !payload.access_token)
      return c.json({ error: "refresh_failed" }, 502);
    return c.json(
      {
        accessToken: payload.access_token,
        refreshToken:
          typeof payload.refresh_token === "string"
            ? payload.refresh_token
            : body.data.refreshToken,
        expiresIn:
          typeof payload.expires_in === "number" ? payload.expires_in : null,
      },
      200,
      { "Cache-Control": "no-store" },
    );
  } catch {
    return c.json({ error: "refresh_failed" }, 502);
  }
});
