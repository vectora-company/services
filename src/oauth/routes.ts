/**
 * oauth/ — porta company/src/server/fns/oauth.ts (authorizeDevice). O gateway
 * (ex-relay) roda no mesmo Worker (ver src/gateway/), mas continua exposto só
 * via HTTP em gateway.vectora.chat — chamamos por fetch normal, não por
 * acesso direto ao módulo, pra não acoplar o dispatch por hostname a uma
 * chamada interna.
 */
import { Hono } from "hono";
import type { Env } from "../gateway/types";
import { requireUserId } from "../auth/routes";
import { z } from "zod";
import {
  additionalConfigFor,
  integrationProviders,
  authorizationParameters,
  tokenRequest,
  tokenPayload,
} from "./providers";

const OAUTH_TTL_SECONDS = 300;
const OAUTH_STATE_PATTERN = /^[A-Za-z0-9_-]{32,128}$/;

type Provider = "github" | "gitlab" | "google";
type OAuthConfig = {
  clientId: string;
  clientSecret: string;
  authorizeUrl: string;
  tokenUrl: string;
  refreshUrl?: string;
  scopes: string;
  callbackPath: string;
  pkce?: boolean;
  tokenAuth?: "form" | "json" | "basic" | "basic-json";
  scopeParameter?: "scope" | "user_scope";
  tokenLocation?: "authed_user";
  authorizeParameters?: Record<string, string>;
  refresh?: boolean;
  clientIdParameter?: "client_id" | "client_key";
};

export function configFor(provider: string, env: Env): OAuthConfig | null {
  if (
    provider === "github" &&
    env.GITHUB_OAUTH_CLIENT_ID &&
    env.GITHUB_OAUTH_CLIENT_SECRET
  ) {
    return {
      clientId: env.GITHUB_OAUTH_CLIENT_ID,
      clientSecret: env.GITHUB_OAUTH_CLIENT_SECRET,
      authorizeUrl: "https://github.com/login/oauth/authorize",
      tokenUrl: "https://github.com/login/oauth/access_token",
      scopes: "repo user:email read:org offline_access",
      callbackPath: "/oauth/integrations/github/callback",
      refresh: true,
    };
  }
  if (
    provider === "gitlab" &&
    env.GITLAB_OAUTH_CLIENT_ID &&
    env.GITLAB_OAUTH_CLIENT_SECRET
  ) {
    const base = env.GITLAB_BASE_URL ?? "https://gitlab.com";
    return {
      clientId: env.GITLAB_OAUTH_CLIENT_ID,
      clientSecret: env.GITLAB_OAUTH_CLIENT_SECRET,
      authorizeUrl: `${base}/oauth/authorize`,
      tokenUrl: `${base}/oauth/token`,
      scopes: "api read_repository write_repository read_user",
      callbackPath: "/oauth/integrations/gitlab/callback",
      refresh: true,
    };
  }
  if (
    provider === "google" &&
    env.GOOGLE_OAUTH_CLIENT_ID &&
    env.GOOGLE_OAUTH_CLIENT_SECRET
  ) {
    return {
      clientId: env.GOOGLE_OAUTH_CLIENT_ID,
      clientSecret: env.GOOGLE_OAUTH_CLIENT_SECRET,
      authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
      tokenUrl: "https://oauth2.googleapis.com/token",
      scopes:
        "openid email profile https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/gmail.readonly",
      callbackPath: "/oauth/integrations/google/callback",
      refresh: true,
    };
  }
  return additionalConfigFor(provider, env);
}

function stateKey(kind: "pending" | "result", state: string): string {
  return `oauth:integration:${kind}:${state}`;
}

async function storeOAuthResult(
  env: Env,
  state: string,
  value: string,
): Promise<void> {
  const id = env.OAUTH_RESULT.idFromName(state);
  await env.OAUTH_RESULT.get(id).fetch(
    `https://oauth-result/?key=${encodeURIComponent(stateKey("result", state))}`,
    {
      method: "POST",
      body: JSON.stringify({ value, expirationTtl: OAUTH_TTL_SECONDS }),
    },
  );
}

async function storeOAuthState(
  env: Env,
  state: string,
  value: string,
): Promise<void> {
  const id = env.OAUTH_RESULT.idFromName(state);
  await env.OAUTH_RESULT.get(id).fetch(
    `https://oauth-result/?key=${encodeURIComponent(stateKey("pending", state))}`,
    {
      method: "POST",
      body: JSON.stringify({ value, expirationTtl: OAUTH_TTL_SECONDS }),
    },
  );
}

const claimSchema = z
  .object({
    verifier: z.string().regex(/^[A-Za-z0-9_-]{43,128}$/),
  })
  .strict();
const startSchema = z
  .object({
    claimHash: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();

function randomValue(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

function completionPage(success: boolean): Response {
  return new Response(
    `<!doctype html><html lang="pt-BR"><meta charset="utf-8"><title>Vectora</title><body><h1>${success ? "Conexão concluída" : "Conexão não concluída"}</h1><p>Volte ao Vectora para continuar.</p></body></html>`,
    {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
      },
    },
  );
}

export const oauth = new Hono<{ Bindings: Env }>();

oauth.get("/integrations/providers", (c) => {
  const providers = [
    "github",
    "gitlab",
    "google",
    ...integrationProviders.map((p) => p.id),
  ].filter((provider) => configFor(provider, c.env) !== null);
  return c.json({ providers });
});

oauth.post("/integrations/:provider/start", async (c) => {
  const limiter = await c.env.AUTH_LOGIN_LIMITER.limit({
    key: "oauth:" + (c.req.header("cf-connecting-ip") ?? "unknown"),
  });
  if (!limiter.success) return c.json({ error: "rate_limited" }, 429);
  const provider = c.req.param("provider");
  const config = configFor(provider, c.env);
  if (!config) return c.json({ error: "provider_not_configured" }, 503);
  const input = startSchema.safeParse(await c.req.json().catch(() => null));
  if (!input.success) return c.json({ error: "invalid_request" }, 400);
  const state = randomValue();
  const verifier = randomValue();
  const challengeBytes = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)),
  );
  const challenge = btoa(
    Array.from(challengeBytes, (b) => String.fromCharCode(b)).join(""),
  )
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  await storeOAuthState(
    c.env,
    state,
    JSON.stringify({
      provider,
      claimHash: input.data.claimHash,
      verifier,
    }),
  );
  const callback = new URL(
    config.callbackPath,
    c.env.OAUTH_PUBLIC_URL ?? c.env.APP_URL,
  ).toString();
  const authorize = new URL(config.authorizeUrl);
  authorize.searchParams.set(
    config.clientIdParameter ?? "client_id",
    config.clientId,
  );
  authorize.searchParams.set("redirect_uri", callback);
  authorize.searchParams.set("response_type", "code");
  authorize.searchParams.set("state", state);
  authorizationParameters(config, authorize, challenge);
  if (provider === "google") {
    authorize.searchParams.set("access_type", "offline");
    authorize.searchParams.set("prompt", "consent");
  }
  return c.json({ state, authorizationUrl: authorize.toString() }, 200, {
    "Cache-Control": "no-store",
  });
});

// O refresh token só é enviado ao endpoint fixo do provedor habilitado.
oauth.post("/integrations/:provider/refresh", async (c) => {
  const limiter = await c.env.AUTH_LOGIN_LIMITER.limit({
    key: "oauth:" + (c.req.header("cf-connecting-ip") ?? "unknown"),
  });
  if (!limiter.success) return c.json({ error: "rate_limited" }, 429);
  const config = configFor(c.req.param("provider"), c.env);
  if (!config) return c.json({ error: "provider_not_configured" }, 503);
  if (config.refresh !== true)
    return c.json({ error: "refresh_unsupported" }, 400);
  const input = z
    .object({ refreshToken: z.string().min(1).max(4096) })
    .strict()
    .safeParse(await c.req.json().catch(() => null));
  if (!input.success) return c.json({ error: "invalid_request" }, 400);
  try {
    const response = await fetch(
      config.refreshUrl ?? config.tokenUrl,
      tokenRequest(config, {
        ...(config.refreshUrl ? {} : { grant_type: "refresh_token" }),
        refresh_token: input.data.refreshToken,
      }),
    );
    const data = (await response.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    // GitHub can return an OAuth error in a successful HTTP response.
    if (
      data?.error === "invalid_grant" ||
      data?.error === "bad_refresh_token" ||
      data?.error === "invalid_refresh_token"
    )
      return c.json({ error: "refresh_revoked" }, 401);
    if (!response.ok || !data || data.error)
      return c.json(
        { error: "refresh_unavailable" },
        response.status >= 500 || response.status === 429 ? 503 : 502,
      );
    if (typeof data.access_token !== "string" || !data.access_token)
      return c.json({ error: "refresh_failed" }, 502);
    return c.json(
      {
        accessToken: data.access_token,
        expiresIn: typeof data.expires_in === "number" ? data.expires_in : null,
        ...(typeof data.refresh_token === "string"
          ? { refreshToken: data.refresh_token }
          : {}),
      },
      200,
      { "Cache-Control": "no-store" },
    );
  } catch {
    return c.json({ error: "refresh_unavailable" }, 503);
  }
});

oauth.get("/integrations/:provider/callback", async (c) => {
  const provider = c.req.param("provider");
  const state = c.req.query("state") ?? "";
  const code = c.req.query("code") ?? "";
  if (!/^[a-f0-9]{64}$/.test(state)) return c.text("Invalid state", 400);
  const config = configFor(provider, c.env);
  if (!config) return c.text("Provider unavailable", 503);
  const pendingResponse = await c.env.OAUTH_RESULT.get(
    c.env.OAUTH_RESULT.idFromName(state),
  ).fetch(
    `https://oauth-result/?key=${encodeURIComponent(stateKey("pending", state))}&provider=${encodeURIComponent(provider)}&action=claim`,
    { method: "POST", body: "{}" },
  );
  if (pendingResponse.status !== 200)
    return c.text("OAuth state expired or invalid", 400);
  const pending = (await pendingResponse.json()) as {
    provider: string;
    claimHash: string;
    verifier: string;
  };
  if (pending.provider !== provider) return c.text("Invalid provider", 400);
  const fail = async (error: string) => {
    await storeOAuthResult(
      c.env,
      state,
      JSON.stringify({ provider, claimHash: pending.claimHash, error }),
    );
    return completionPage(false);
  };
  if (!code) return fail("authorization_denied");
  const parameters: Record<string, string> = {
    code,
    redirect_uri: new URL(
      config.callbackPath,
      c.env.OAUTH_PUBLIC_URL ?? c.env.APP_URL,
    ).toString(),
    grant_type: "authorization_code",
  };
  if (config.pkce !== false) parameters.code_verifier = pending.verifier;
  let response: Response;
  let payload: Record<string, unknown>;
  try {
    response = await fetch(config.tokenUrl, tokenRequest(config, parameters));
    if (!response.ok) {
      console.error("oauth_exchange_failed", {
        provider,
        status: response.status,
      });
      return fail("token_exchange_failed");
    }
    payload = (await response.json()) as Record<string, unknown>;
  } catch (error) {
    console.error("oauth_exchange_transport_failed", {
      provider,
      error: error instanceof Error ? error.message : String(error),
    });
    return fail("token_exchange_failed");
  }
  const token = config.tokenLocation
    ? tokenPayload(config, payload)
    : (tokenPayload({}, payload) ??
      tokenPayload({ tokenLocation: "authed_user" }, payload));
  if (!token) return fail("token_missing");
  const accessToken = token.access_token as string;
  await storeOAuthResult(
    c.env,
    state,
    JSON.stringify({
      provider,
      claimHash: pending.claimHash,
      accessToken,
      ...(typeof token.expires_in === "number"
        ? { expiresIn: token.expires_in }
        : {}),
      refreshToken: token.refresh_token ?? null,
    }),
  );
  return completionPage(true);
});

oauth.post("/integrations/:provider/result/:state", async (c) => {
  const provider = c.req.param("provider");
  const state = c.req.param("state");
  const input = claimSchema.safeParse(await c.req.json().catch(() => null));
  if (!/^[a-f0-9]{64}$/.test(state) || !input.success)
    return c.json({ error: "invalid_request" }, 400);
  const hash = await sha256(input.data.verifier);
  const response = await c.env.OAUTH_RESULT.get(
    c.env.OAUTH_RESULT.idFromName(state),
  ).fetch(
    `https://oauth-result/?key=${encodeURIComponent(stateKey("result", state))}&provider=${encodeURIComponent(provider)}&claim_hash=${hash}&action=claim`,
    { method: "POST", body: "{}" },
  );
  if (response.status === 202) return c.body(null, 202);
  if (!response.ok) return c.json({ error: "invalid_transaction" }, 404);
  const { claimHash: _claimHash, ...result } =
    (await response.json()) as Record<string, unknown>;
  return c.json(result, 200, { "Cache-Control": "no-store" });
});

oauth.post("/device", async (c) => {
  const userId = await requireUserId(c);
  if (!userId) return c.json({ error: "unauthorized" }, 401);

  const body = await c.req.json<{ state?: string }>();
  if (!body.state) return c.json({ error: "state_required" }, 400);

  const row = await c.env.DB.prepare(
    "SELECT token FROM tokens WHERE user_id = ?",
  )
    .bind(userId)
    .first<{ token: string | null }>();
  if (!row?.token) return c.json({ error: "no_token" }, 409);

  const resp = await fetch(`${c.env.GATEWAY_URL}/oauth/token`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${c.env.VECTORA_OAUTH_SECRET}`,
    },
    body: JSON.stringify({ state: body.state, token: row.token }),
  });
  if (!resp.ok) return c.json({ error: "gateway_error" }, 502);

  return c.json({ ok: true });
});
