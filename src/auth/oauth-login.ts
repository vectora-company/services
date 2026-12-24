/**
 * Login com GitHub e Google: um botão só, sem distinguir entrar de criar
 * conta. Identidade conhecida entra direto; identidade nova cria a conta
 * vinculada; identidade nova com e-mail verificado igual ao de uma conta
 * existente e verificada vincula nela. Contrato completo em
 * docs/oauth-login.md.
 *
 * A sessão nunca viaja em URL de retorno: o cliente gera um verificador,
 * manda só o hash dele no início e resgata o resultado uma única vez com
 * o verificador, como no broker de integrações (src/oauth/routes.ts).
 */
import { Hono } from "hono";
import { z } from "zod";
import type { Env } from "../gateway/types";
import { createAccount, ensureVectoraToken } from "./accounts";
import { createSession, randomToken } from "./session";

export const oauthLogin = new Hono<{ Bindings: Env }>();

const TRANSACTION_TTL_SECONDS = 300;
const STATE_PATTERN = /^[a-f0-9]{64}$/;

type ProviderId = "github" | "google";

interface LoginConfig {
  clientId: string;
  clientSecret: string;
  authorizeUrl: string;
  tokenUrl: string;
  scopes: string;
  callbackPath: string;
}

/**
 * Credenciais próprias de login, separadas das de integração: o escopo de
 * login é só identidade (nada de repo, Drive ou Gmail) e o callback é
 * outro, então o cadastro no provedor também é outro.
 */
function configFor(provider: string, env: Env): LoginConfig | null {
  if (
    provider === "github" &&
    env.GITHUB_LOGIN_OAUTH_CLIENT_ID &&
    env.GITHUB_LOGIN_OAUTH_CLIENT_SECRET
  ) {
    return {
      clientId: env.GITHUB_LOGIN_OAUTH_CLIENT_ID,
      clientSecret: env.GITHUB_LOGIN_OAUTH_CLIENT_SECRET,
      authorizeUrl: "https://github.com/login/oauth/authorize",
      tokenUrl: "https://github.com/login/oauth/access_token",
      scopes: "read:user user:email",
      callbackPath: "/auth/oauth/github/callback",
    };
  }
  if (
    provider === "google" &&
    env.GOOGLE_LOGIN_OAUTH_CLIENT_ID &&
    env.GOOGLE_LOGIN_OAUTH_CLIENT_SECRET
  ) {
    return {
      clientId: env.GOOGLE_LOGIN_OAUTH_CLIENT_ID,
      clientSecret: env.GOOGLE_LOGIN_OAUTH_CLIENT_SECRET,
      authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
      tokenUrl: "https://oauth2.googleapis.com/token",
      scopes: "openid email profile",
      callbackPath: "/auth/oauth/google/callback",
    };
  }
  return null;
}

function isProvider(value: string): value is ProviderId {
  return value === "github" || value === "google";
}

/**
 * Allowlist estrita do retorno ao cliente depois do callback. O retorno
 * carrega só `state` e `status`, nunca sessão, mas uma URL arbitrária
 * transformaria o login em redirecionador aberto. Formas aceitas:
 *
 * - `https://vectora.company/auth/callback` (site)
 * - `http://127.0.0.1:<porta>/auth/callback` e o mesmo em `localhost`
 *   (desktop e painel local do Bot, em qualquer porta)
 * - `vectora://auth/callback` e `vectora-bot://auth/callback` (deep link)
 *
 * Sem query, fragmento ou credencial embutida em nenhuma delas.
 */
export function validateReturnTo(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.username || url.password || url.search || url.hash) return null;
  if (url.protocol === "vectora:" || url.protocol === "vectora-bot:") {
    return url.hostname === "auth" && url.pathname === "/callback" && !url.port
      ? url.toString()
      : null;
  }
  if (url.pathname !== "/auth/callback") return null;
  if (
    url.protocol === "https:" &&
    url.hostname === "vectora.company" &&
    (!url.port || url.port === "443")
  ) {
    return url.toString();
  }
  if (
    url.protocol === "http:" &&
    (url.hostname === "127.0.0.1" || url.hostname === "localhost")
  ) {
    return url.toString();
  }
  return null;
}

interface Pending {
  provider: ProviderId;
  claimHash: string;
  verifier: string;
  nonce: string;
  returnTo: string | null;
  country: "BR" | "INTL";
}

function transactionKey(kind: "pending" | "result", state: string): string {
  return `oauth:login:${kind}:${state}`;
}

async function storeTransaction(
  env: Env,
  kind: "pending" | "result",
  state: string,
  value: Record<string, unknown>,
): Promise<void> {
  const id = env.OAUTH_RESULT.idFromName(state);
  await env.OAUTH_RESULT.get(id).fetch(
    `https://oauth-result/?key=${encodeURIComponent(transactionKey(kind, state))}`,
    {
      method: "POST",
      body: JSON.stringify({
        value: JSON.stringify(value),
        expirationTtl: TRANSACTION_TTL_SECONDS,
      }),
    },
  );
}

async function claimTransaction(
  env: Env,
  kind: "pending" | "result",
  state: string,
  provider: string,
  claimHash?: string,
): Promise<Response> {
  const params = new URLSearchParams({
    key: transactionKey(kind, state),
    provider,
    action: "claim",
  });
  if (claimHash) params.set("claim_hash", claimHash);
  return env.OAUTH_RESULT.get(env.OAUTH_RESULT.idFromName(state)).fetch(
    `https://oauth-result/?${params.toString()}`,
    { method: "POST", body: "{}" },
  );
}

function base64Url(bytes: Uint8Array): string {
  return btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(""))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

async function pkceChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(verifier),
  );
  return base64Url(new Uint8Array(digest));
}

function callbackUrl(env: Env, config: LoginConfig): string {
  return new URL(
    config.callbackPath,
    env.OAUTH_PUBLIC_URL ?? env.APP_URL,
  ).toString();
}

const startSchema = z
  .object({
    claimHash: z.string().regex(/^[a-f0-9]{64}$/),
    returnTo: z.string().max(512).optional(),
    country: z.enum(["BR", "INTL"]).optional(),
  })
  .strict();

oauthLogin.get("/providers", (c) => {
  const providers = (["github", "google"] as const).filter(
    (provider) => configFor(provider, c.env) !== null,
  );
  return c.json({ providers }, 200, { "Cache-Control": "no-store" });
});

oauthLogin.post("/:provider/start", async (c) => {
  const limiter = await c.env.AUTH_LOGIN_LIMITER.limit({
    key: "oauth-login:" + (c.req.header("cf-connecting-ip") ?? "unknown"),
  });
  if (!limiter.success) return c.json({ error: "rate_limited" }, 429);
  const provider = c.req.param("provider");
  if (!isProvider(provider)) {
    return c.json({ error: "provider_not_supported" }, 404);
  }
  const config = configFor(provider, c.env);
  if (!config) return c.json({ error: "provider_not_configured" }, 503);
  const input = startSchema.safeParse(await c.req.json().catch(() => null));
  if (!input.success) return c.json({ error: "invalid_request" }, 400);
  const returnTo = input.data.returnTo
    ? validateReturnTo(input.data.returnTo)
    : null;
  if (input.data.returnTo && !returnTo) {
    return c.json({ error: "invalid_return_to" }, 400);
  }

  const state = randomToken();
  const nonce = randomToken();
  const verifier = base64Url(crypto.getRandomValues(new Uint8Array(32)));
  const pending: Pending = {
    provider,
    claimHash: input.data.claimHash,
    verifier,
    nonce,
    returnTo,
    country: input.data.country ?? "INTL",
  };
  await storeTransaction(c.env, "pending", state, { ...pending });

  const authorize = new URL(config.authorizeUrl);
  authorize.searchParams.set("client_id", config.clientId);
  authorize.searchParams.set("redirect_uri", callbackUrl(c.env, config));
  authorize.searchParams.set("response_type", "code");
  authorize.searchParams.set("scope", config.scopes);
  authorize.searchParams.set("state", state);
  // PKCE S256 nos dois provedores; o Google também recebe nonce, conferido
  // no id_token. O state é de uso único e expira com a transação.
  authorize.searchParams.set("code_challenge", await pkceChallenge(verifier));
  authorize.searchParams.set("code_challenge_method", "S256");
  if (provider === "google") {
    authorize.searchParams.set("nonce", nonce);
    authorize.searchParams.set("prompt", "select_account");
  }
  return c.json(
    {
      state,
      authorizationUrl: authorize.toString(),
      expiresIn: TRANSACTION_TTL_SECONDS,
    },
    200,
    { "Cache-Control": "no-store" },
  );
});

interface ProviderProfile {
  subject: string;
  email: string | null;
  emailVerified: boolean;
  name: string;
  avatarUrl: string | null;
}

class LoginError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

async function exchangeCode(
  env: Env,
  config: LoginConfig,
  code: string,
  verifier: string,
): Promise<Record<string, unknown>> {
  let response: Response;
  try {
    response = await fetch(config.tokenUrl, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        client_id: config.clientId,
        client_secret: config.clientSecret,
        code,
        redirect_uri: callbackUrl(env, config),
        grant_type: "authorization_code",
        code_verifier: verifier,
      }),
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new LoginError("provider_unavailable");
  }
  const payload = (await response.json().catch(() => null)) as Record<
    string,
    unknown
  > | null;
  // O GitHub pode devolver erro OAuth num HTTP 200.
  if (!response.ok || !payload || payload.error) {
    throw new LoginError("token_exchange_failed");
  }
  return payload;
}

async function githubProfile(accessToken: string): Promise<ProviderProfile> {
  const headers = {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${accessToken}`,
    "User-Agent": "vectora-services",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  const [userResponse, emailsResponse] = await Promise.all([
    fetch("https://api.github.com/user", {
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
    }),
    fetch("https://api.github.com/user/emails", {
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
    }),
  ]).catch(() => {
    throw new LoginError("provider_unavailable");
  });
  if (!userResponse.ok || !emailsResponse.ok) {
    throw new LoginError("provider_profile_failed");
  }
  const user = (await userResponse.json()) as {
    id?: number;
    login?: string;
    name?: string | null;
    avatar_url?: string | null;
  };
  const emails = (await emailsResponse.json()) as Array<{
    email?: string;
    primary?: boolean;
    verified?: boolean;
  }>;
  if (typeof user.id !== "number") {
    throw new LoginError("provider_profile_failed");
  }
  // O e-mail público do perfil pode faltar ou não ser o primário; a lista
  // autenticada diz qual é o primário e se o GitHub o verificou.
  const primary =
    emails.find((entry) => entry.primary && entry.verified) ??
    emails.find((entry) => entry.verified) ??
    emails.find((entry) => entry.primary) ??
    emails[0];
  return {
    subject: String(user.id),
    email: primary?.email?.toLowerCase() ?? null,
    emailVerified: primary?.verified === true,
    name: user.name?.trim() || user.login || "Vectora",
    avatarUrl: user.avatar_url ?? null,
  };
}

function decodeJwtPart(part: string): Record<string, unknown> {
  const padded = part.replace(/-/g, "+").replace(/_/g, "/");
  const json = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
  return JSON.parse(json) as Record<string, unknown>;
}

/** Valida assinatura (JWKS do Google), emissor, audiência, expiração e nonce. */
async function googleProfile(
  idToken: string,
  clientId: string,
  nonce: string,
): Promise<ProviderProfile> {
  const parts = idToken.split(".");
  if (parts.length !== 3) throw new LoginError("invalid_id_token");
  let header: Record<string, unknown>;
  let claims: Record<string, unknown>;
  try {
    header = decodeJwtPart(parts[0]!);
    claims = decodeJwtPart(parts[1]!);
  } catch {
    throw new LoginError("invalid_id_token");
  }
  if (header.alg !== "RS256" || typeof header.kid !== "string") {
    throw new LoginError("invalid_id_token");
  }
  let jwksResponse: Response;
  try {
    jwksResponse = await fetch("https://www.googleapis.com/oauth2/v3/certs", {
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new LoginError("provider_unavailable");
  }
  if (!jwksResponse.ok) throw new LoginError("provider_unavailable");
  const jwks = (await jwksResponse.json()) as { keys?: JsonWebKey[] };
  const jwk = jwks.keys?.find(
    (key) => (key as { kid?: string }).kid === header.kid,
  );
  if (!jwk) throw new LoginError("invalid_id_token");
  const key = await crypto.subtle.importKey(
    "jwk",
    jwk,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const signature = Uint8Array.from(
    atob(parts[2]!.replace(/-/g, "+").replace(/_/g, "/")),
    (char) => char.charCodeAt(0),
  );
  const valid = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    key,
    signature as BufferSource,
    new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
  );
  const issuer = claims.iss;
  if (
    !valid ||
    (issuer !== "https://accounts.google.com" &&
      issuer !== "accounts.google.com") ||
    claims.aud !== clientId ||
    claims.nonce !== nonce ||
    typeof claims.exp !== "number" ||
    claims.exp * 1000 <= Date.now() ||
    typeof claims.sub !== "string" ||
    !claims.sub
  ) {
    throw new LoginError("invalid_id_token");
  }
  return {
    subject: claims.sub,
    email: typeof claims.email === "string" ? claims.email.toLowerCase() : null,
    emailVerified:
      claims.email_verified === true || claims.email_verified === "true",
    name:
      typeof claims.name === "string" && claims.name ? claims.name : "Vectora",
    avatarUrl: typeof claims.picture === "string" ? claims.picture : null,
  };
}

interface Resolution {
  userId: string;
  created: boolean;
  linked: boolean;
}

async function insertIdentity(
  db: D1Database,
  userId: string,
  provider: ProviderId,
  profile: ProviderProfile,
): Promise<void> {
  await db
    .prepare(
      "INSERT INTO oauth_identities (id, user_id, provider, provider_subject, email, email_verified, display_name, avatar_url, last_login_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(
      crypto.randomUUID(),
      userId,
      provider,
      profile.subject,
      profile.email,
      profile.emailVerified ? 1 : 0,
      profile.name,
      profile.avatarUrl,
      new Date().toISOString(),
    )
    .run();
}

/**
 * A decisão de vínculo, num lugar só:
 *
 * - identidade conhecida entra na conta dela, mesmo que o e-mail do
 *   provedor tenha mudado ou deixado de ser verificado;
 * - identidade nova só cria ou vincula com e-mail verificado pelo
 *   provedor — e-mail não verificado não cria conta (não ocupa o endereço
 *   de outra pessoa) nem vincula (não toma a conta de outra pessoa);
 * - vincular por e-mail exige também a conta existente verificada: uma
 *   conta pré-cadastrada com o e-mail da vítima e senha do atacante não
 *   pode virar a conta dela quando ela entrar pelo provedor.
 */
async function resolveIdentity(
  db: D1Database,
  provider: ProviderId,
  profile: ProviderProfile,
  country: "BR" | "INTL",
): Promise<Resolution> {
  const known = await db
    .prepare(
      "SELECT user_id FROM oauth_identities WHERE provider = ? AND provider_subject = ?",
    )
    .bind(provider, profile.subject)
    .first<{ user_id: string }>();
  if (known) {
    await db
      .prepare(
        "UPDATE oauth_identities SET email = ?, email_verified = ?, display_name = ?, avatar_url = ?, last_login_at = ?, updated_at = ? WHERE provider = ? AND provider_subject = ?",
      )
      .bind(
        profile.email,
        profile.emailVerified ? 1 : 0,
        profile.name,
        profile.avatarUrl,
        new Date().toISOString(),
        new Date().toISOString(),
        provider,
        profile.subject,
      )
      .run();
    await db
      .prepare(
        "UPDATE users SET avatar_url = COALESCE(?, avatar_url), full_name = CASE WHEN full_name = '' THEN ? ELSE full_name END, updated_at = ? WHERE id = ?",
      )
      .bind(
        profile.avatarUrl,
        profile.name,
        new Date().toISOString(),
        known.user_id,
      )
      .run();
    return { userId: known.user_id, created: false, linked: false };
  }

  if (!profile.email) throw new LoginError("email_unavailable");
  if (!profile.emailVerified) throw new LoginError("email_not_verified");

  const existing = await db
    .prepare("SELECT id, email_verified FROM users WHERE email = ?")
    .bind(profile.email)
    .first<{ id: string; email_verified: number }>();
  if (existing) {
    if (!existing.email_verified) {
      throw new LoginError("account_link_requires_verification");
    }
    await insertIdentity(db, existing.id, provider, profile);
    await db
      .prepare(
        "UPDATE users SET avatar_url = COALESCE(?, avatar_url), updated_at = ? WHERE id = ?",
      )
      .bind(profile.avatarUrl, new Date().toISOString(), existing.id)
      .run();
    return { userId: existing.id, created: false, linked: true };
  }

  const userId = await createAccount(db, {
    email: profile.email,
    name: profile.name,
    country,
    // Sem senha: o formato não é PBKDF2, então verifyPassword recusa
    // qualquer tentativa; a conta entra pelo provedor ou por magic link.
    passwordHash: `oauth-only:${randomToken()}`,
    emailVerified: true,
    avatarUrl: profile.avatarUrl,
  });
  await insertIdentity(db, userId, provider, profile);
  return { userId, created: true, linked: false };
}

function completionPage(success: boolean, error?: string): Response {
  return new Response(
    `<!doctype html><html lang="pt-BR"><meta charset="utf-8"><title>Vectora</title><body><h1>${success ? "Login concluído" : "Login não concluído"}</h1><p>${success ? "Volte ao Vectora para continuar." : "Volte ao Vectora e tente de novo."}</p>${error ? `<p data-error="${error}"></p>` : ""}</body></html>`,
    {
      status: success ? 200 : 400,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
      },
    },
  );
}

function finish(
  pending: Pending,
  state: string,
  outcome: { ok: true } | { ok: false; error: string },
): Response {
  if (!pending.returnTo) {
    return outcome.ok
      ? completionPage(true)
      : completionPage(false, outcome.error);
  }
  const url = new URL(pending.returnTo);
  url.searchParams.set("state", state);
  url.searchParams.set("status", outcome.ok ? "ok" : "error");
  if (!outcome.ok) url.searchParams.set("error", outcome.error);
  return new Response(null, {
    status: 302,
    headers: { Location: url.toString(), "Cache-Control": "no-store" },
  });
}

oauthLogin.get("/:provider/callback", async (c) => {
  const provider = c.req.param("provider");
  const state = c.req.query("state") ?? "";
  if (!isProvider(provider))
    return completionPage(false, "provider_not_supported");
  if (!STATE_PATTERN.test(state)) return completionPage(false, "invalid_state");
  const config = configFor(provider, c.env);
  if (!config) return completionPage(false, "provider_not_configured");

  const pendingResponse = await claimTransaction(
    c.env,
    "pending",
    state,
    provider,
  );
  if (pendingResponse.status !== 200) {
    return completionPage(false, "invalid_state");
  }
  const pending = (await pendingResponse.json()) as Pending;

  const fail = async (error: string) => {
    console.error("oauth_login_failed", { provider, error });
    await storeTransaction(c.env, "result", state, {
      provider,
      claimHash: pending.claimHash,
      error,
    });
    return finish(pending, state, { ok: false, error });
  };

  const code = c.req.query("code") ?? "";
  if (c.req.query("error") || !code) return fail("authorization_denied");

  try {
    const token = await exchangeCode(c.env, config, code, pending.verifier);
    let profile: ProviderProfile;
    if (provider === "github") {
      if (typeof token.access_token !== "string" || !token.access_token) {
        throw new LoginError("token_exchange_failed");
      }
      profile = await githubProfile(token.access_token);
    } else {
      if (typeof token.id_token !== "string" || !token.id_token) {
        throw new LoginError("invalid_id_token");
      }
      profile = await googleProfile(
        token.id_token,
        config.clientId,
        pending.nonce,
      );
    }
    // O token do provedor morre aqui: nada dele é guardado ou devolvido.
    const resolution = await resolveIdentity(
      c.env.DB,
      provider,
      profile,
      pending.country,
    );
    const session = await createSession(c.env.DB, resolution.userId);
    const user = await c.env.DB.prepare(
      "SELECT id, email, full_name, avatar_url, country, language, email_verified, role FROM users WHERE id = ?",
    )
      .bind(resolution.userId)
      .first<{
        id: string;
        email: string;
        full_name: string;
        avatar_url: string | null;
        country: string;
        language: string;
        email_verified: number;
        role: string;
      }>();
    if (!user) throw new LoginError("account_unavailable");
    await storeTransaction(c.env, "result", state, {
      provider,
      claimHash: pending.claimHash,
      session_token: session.token,
      expires_at: session.expiresAt,
      vectora_token: await ensureVectoraToken(c.env.DB, resolution.userId),
      created: resolution.created,
      linked: resolution.linked,
      user: {
        id: user.id,
        email: user.email,
        full_name: user.full_name,
        avatar_url: user.avatar_url,
        country: user.country,
        language: user.language,
        email_verified: Boolean(user.email_verified),
        role: user.role,
      },
    });
    return finish(pending, state, { ok: true });
  } catch (error) {
    return fail(error instanceof LoginError ? error.code : "login_failed");
  }
});

const resultSchema = z
  .object({ verifier: z.string().regex(/^[A-Za-z0-9_-]{43,128}$/) })
  .strict();

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

oauthLogin.post("/:provider/result/:state", async (c) => {
  const provider = c.req.param("provider");
  const state = c.req.param("state");
  const input = resultSchema.safeParse(await c.req.json().catch(() => null));
  if (!isProvider(provider) || !STATE_PATTERN.test(state) || !input.success) {
    return c.json({ error: "invalid_request" }, 400);
  }
  const response = await claimTransaction(
    c.env,
    "result",
    state,
    provider,
    await sha256Hex(input.data.verifier),
  );
  if (response.status === 202) return c.body(null, 202);
  if (response.status === 403) {
    return c.json({ error: "invalid_claim" }, 403, {
      "Cache-Control": "no-store",
    });
  }
  if (!response.ok) {
    return c.json({ error: "invalid_transaction" }, 404, {
      "Cache-Control": "no-store",
    });
  }
  const { claimHash: _claimHash, ...result } =
    (await response.json()) as Record<string, unknown>;
  if (typeof result.error === "string") {
    return c.json({ error: result.error }, 400, {
      "Cache-Control": "no-store",
    });
  }
  return c.json(result, 200, { "Cache-Control": "no-store" });
});
