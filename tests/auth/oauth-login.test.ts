import { env } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { auth } from "../../src/auth/routes";
import { oauthLogin, validateReturnTo } from "../../src/auth/oauth-login";

afterEach(() => {
  vi.unstubAllGlobals();
});

const verifier = "v".repeat(43);

async function sha256Hex(value: string): Promise<string> {
  return Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)),
    ),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
}

function runtime() {
  const values = new Map<string, string>();
  const binding = {
    idFromName: (name: string) => name,
    get: (id: string) => ({
      fetch: async (input: string, init?: RequestInit) => {
        const url = new URL(input);
        const key = `${id}:${url.searchParams.get("key")}`;
        if (url.searchParams.get("action") === "claim") {
          const value = values.get(key);
          if (!value) return new Response(null, { status: 202 });
          const parsed = JSON.parse(value) as {
            provider: string;
            claimHash?: string;
          };
          if (parsed.provider !== url.searchParams.get("provider")) {
            return Response.json(
              { error: "provider_mismatch" },
              { status: 409 },
            );
          }
          if (
            url.searchParams.has("claim_hash") &&
            parsed.claimHash !== url.searchParams.get("claim_hash")
          ) {
            return Response.json({ error: "invalid_claim" }, { status: 403 });
          }
          values.delete(key);
          return Response.json(parsed);
        }
        if (init?.method === "POST") {
          values.set(
            key,
            (JSON.parse(String(init.body)) as { value: string }).value,
          );
          return Response.json({ ok: true });
        }
        return new Response(null, { status: 202 });
      },
    }),
  };
  return {
    ...env,
    OAUTH_RESULT: binding,
    OAUTH_PUBLIC_URL: "https://services.vectora.company",
    AUTH_LOGIN_LIMITER: { limit: async () => ({ success: true }) },
    GITHUB_LOGIN_OAUTH_CLIENT_ID: "github-login-client",
    GITHUB_LOGIN_OAUTH_CLIENT_SECRET: "github-login-secret",
    GOOGLE_LOGIN_OAUTH_CLIENT_ID: "google-login-client",
    GOOGLE_LOGIN_OAUTH_CLIENT_SECRET: "google-login-secret",
  } as unknown as typeof env;
}

async function start(
  bindings: typeof env,
  provider: string,
  body: Record<string, unknown> = {},
) {
  const response = await oauthLogin.request(
    `/${provider}/start`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ claimHash: await sha256Hex(verifier), ...body }),
    },
    bindings,
  );
  return response;
}

async function startOk(
  bindings: typeof env,
  provider: string,
  body: Record<string, unknown> = {},
) {
  const response = await start(bindings, provider, body);
  expect(response.status).toBe(200);
  return (await response.json()) as {
    state: string;
    authorizationUrl: string;
    expiresIn: number;
  };
}

async function callback(
  bindings: typeof env,
  provider: string,
  state: string,
  code = "provider-code",
) {
  return oauthLogin.request(
    `/${provider}/callback?code=${code}&state=${state}`,
    {},
    bindings,
  );
}

async function result(
  bindings: typeof env,
  provider: string,
  state: string,
  proof = verifier,
) {
  return oauthLogin.request(
    `/${provider}/result/${state}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ verifier: proof }),
    },
    bindings,
  );
}

interface GithubIdentity {
  id: number;
  email: string;
  verified: boolean;
  name?: string;
}

function mockGithub(identity: GithubIdentity) {
  const tokenBodies: URLSearchParams[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url === "https://github.com/login/oauth/access_token") {
        tokenBodies.push(new URLSearchParams(String(init?.body)));
        return Response.json({ access_token: "github-access-token" });
      }
      if (url === "https://api.github.com/user") {
        return Response.json({
          id: identity.id,
          login: "ada",
          name: identity.name ?? "Ada Lovelace",
          avatar_url: "https://avatars.example.com/ada.png",
          email: null,
        });
      }
      if (url === "https://api.github.com/user/emails") {
        return Response.json([
          {
            email: identity.email,
            primary: true,
            verified: identity.verified,
          },
        ]);
      }
      throw new Error(`fetch inesperado: ${url}`);
    }),
  );
  return tokenBodies;
}

async function insertUser(email: string, emailVerified: boolean) {
  const id = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO users (id, email, password_hash, full_name, email_verified) VALUES (?, ?, ?, ?, ?)",
  )
    .bind(
      id,
      email,
      "pbkdf2$1$AA==$AA==",
      "Conta Existente",
      emailVerified ? 1 : 0,
    )
    .run();
  return id;
}

describe("login OAuth — GitHub", () => {
  it("identidade nova cria a conta vinculada e já entra", async () => {
    const bindings = runtime();
    const email = `nova-${crypto.randomUUID()}@example.com`;
    const tokenBodies = mockGithub({ id: 910001, email, verified: true });

    const transaction = await startOk(bindings, "github", {
      returnTo: "http://127.0.0.1:49152/auth/callback",
      country: "BR",
    });
    const authorize = new URL(transaction.authorizationUrl);
    expect(authorize.origin + authorize.pathname).toBe(
      "https://github.com/login/oauth/authorize",
    );
    expect(authorize.searchParams.get("redirect_uri")).toBe(
      "https://services.vectora.company/auth/oauth/github/callback",
    );
    expect(authorize.searchParams.get("scope")).toBe("read:user user:email");
    expect(authorize.searchParams.get("state")).toBe(transaction.state);
    expect(authorize.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authorize.searchParams.get("code_challenge")).toBeTruthy();
    expect(transaction.expiresIn).toBe(300);

    expect((await result(bindings, "github", transaction.state)).status).toBe(
      202,
    );

    const back = await callback(bindings, "github", transaction.state);
    expect(back.status).toBe(302);
    const location = new URL(back.headers.get("location")!);
    expect(location.origin + location.pathname).toBe(
      "http://127.0.0.1:49152/auth/callback",
    );
    expect(location.searchParams.get("state")).toBe(transaction.state);
    expect(location.searchParams.get("status")).toBe("ok");
    expect(location.toString()).not.toContain("session");
    expect(tokenBodies[0]?.get("code_verifier")).toBeTruthy();
    expect(tokenBodies[0]?.get("grant_type")).toBe("authorization_code");

    expect(
      (await result(bindings, "github", transaction.state, "x".repeat(43)))
        .status,
    ).toBe(403);

    const claimed = await result(bindings, "github", transaction.state);
    expect(claimed.status).toBe(200);
    const payload = (await claimed.json()) as {
      session_token: string;
      expires_at: string;
      vectora_token: string;
      created: boolean;
      linked: boolean;
      user: Record<string, unknown>;
    };
    expect(payload.created).toBe(true);
    expect(payload.linked).toBe(false);
    expect(payload.vectora_token).toBeTruthy();
    expect(payload.user).toMatchObject({
      email,
      full_name: "Ada Lovelace",
      avatar_url: "https://avatars.example.com/ada.png",
      country: "BR",
      email_verified: true,
      role: "user",
    });

    const me = await auth.request(
      "/me",
      { headers: { Authorization: `Bearer ${payload.session_token}` } },
      env,
    );
    expect(me.status).toBe(200);
    expect(await me.json()).toMatchObject({
      email,
      avatar_url: "https://avatars.example.com/ada.png",
    });

    const identity = await env.DB.prepare(
      "SELECT user_id FROM oauth_identities WHERE provider = 'github' AND provider_subject = '910001'",
    ).first<{ user_id: string }>();
    expect(identity?.user_id).toBe(payload.user.id);
    const subscription = await env.DB.prepare(
      "SELECT tier, currency FROM subscriptions WHERE user_id = ?",
    )
      .bind(payload.user.id)
      .first();
    expect(subscription).toEqual({ tier: "free", currency: "BRL" });

    // Resultado é de uso único: resgatar de novo não entrega outra sessão.
    expect((await result(bindings, "github", transaction.state)).status).toBe(
      202,
    );
  });

  it("identidade conhecida entra direto na mesma conta", async () => {
    const bindings = runtime();
    const email = `conhecida-${crypto.randomUUID()}@example.com`;
    mockGithub({ id: 910002, email, verified: true });
    const first = await startOk(bindings, "github");
    await callback(bindings, "github", first.state);
    const firstPayload = (await (
      await result(bindings, "github", first.state)
    ).json()) as { user: { id: string } };

    // Mesmo subject, e-mail trocado e não verificado: a identidade manda.
    mockGithub({
      id: 910002,
      email: `outro-${crypto.randomUUID()}@example.com`,
      verified: false,
    });
    const second = await startOk(bindings, "github");
    const back = await callback(bindings, "github", second.state);
    expect(back.status).toBe(200);
    const payload = (await (
      await result(bindings, "github", second.state)
    ).json()) as {
      created: boolean;
      linked: boolean;
      user: { id: string; email: string };
    };
    expect(payload.created).toBe(false);
    expect(payload.linked).toBe(false);
    expect(payload.user.id).toBe(firstPayload.user.id);
    expect(payload.user.email).toBe(email);
  });

  it("e-mail verificado vincula à conta existente verificada", async () => {
    const bindings = runtime();
    const email = `vincula-${crypto.randomUUID()}@example.com`;
    const userId = await insertUser(email, true);
    mockGithub({ id: 910003, email, verified: true });
    const transaction = await startOk(bindings, "github");
    await callback(bindings, "github", transaction.state);
    const payload = (await (
      await result(bindings, "github", transaction.state)
    ).json()) as {
      created: boolean;
      linked: boolean;
      user: { id: string; full_name: string };
    };
    expect(payload.created).toBe(false);
    expect(payload.linked).toBe(true);
    expect(payload.user.id).toBe(userId);
    expect(payload.user.full_name).toBe("Conta Existente");
  });

  it("e-mail não verificado não vincula, não cria e não toma a conta", async () => {
    const bindings = runtime();
    const email = `vitima-${crypto.randomUUID()}@example.com`;
    const userId = await insertUser(email, true);
    mockGithub({ id: 910004, email, verified: false });
    const transaction = await startOk(bindings, "github", {
      returnTo: "vectora://auth/callback",
    });
    const back = await callback(bindings, "github", transaction.state);
    expect(back.status).toBe(302);
    const location = new URL(back.headers.get("location")!);
    expect(location.searchParams.get("status")).toBe("error");
    expect(location.searchParams.get("error")).toBe("email_not_verified");

    const claimed = await result(bindings, "github", transaction.state);
    expect(claimed.status).toBe(400);
    expect(await claimed.json()).toEqual({ error: "email_not_verified" });

    const identity = await env.DB.prepare(
      "SELECT id FROM oauth_identities WHERE provider = 'github' AND provider_subject = '910004'",
    ).first();
    expect(identity).toBeNull();
    const sessions = await env.DB.prepare(
      "SELECT COUNT(*) AS total FROM sessions WHERE user_id = ?",
    )
      .bind(userId)
      .first<{ total: number }>();
    expect(sessions?.total).toBe(0);

    // Nem ocupa um endereço novo sem verificação.
    const freshEmail = `sem-verificar-${crypto.randomUUID()}@example.com`;
    mockGithub({ id: 910005, email: freshEmail, verified: false });
    const fresh = await startOk(bindings, "github");
    await callback(bindings, "github", fresh.state);
    expect((await result(bindings, "github", fresh.state)).status).toBe(400);
    const created = await env.DB.prepare("SELECT id FROM users WHERE email = ?")
      .bind(freshEmail)
      .first();
    expect(created).toBeNull();
  });

  it("não vincula a conta existente ainda não verificada", async () => {
    const bindings = runtime();
    const email = `pre-cadastro-${crypto.randomUUID()}@example.com`;
    await insertUser(email, false);
    mockGithub({ id: 910006, email, verified: true });
    const transaction = await startOk(bindings, "github");
    await callback(bindings, "github", transaction.state);
    const claimed = await result(bindings, "github", transaction.state);
    expect(claimed.status).toBe(400);
    expect(await claimed.json()).toEqual({
      error: "account_link_requires_verification",
    });
    const identity = await env.DB.prepare(
      "SELECT id FROM oauth_identities WHERE provider = 'github' AND provider_subject = '910006'",
    ).first();
    expect(identity).toBeNull();
  });

  it("state inválido ou reutilizado é recusado", async () => {
    const bindings = runtime();
    mockGithub({
      id: 910007,
      email: `state-${crypto.randomUUID()}@example.com`,
      verified: true,
    });
    expect((await callback(bindings, "github", "a".repeat(64))).status).toBe(
      400,
    );
    expect((await callback(bindings, "github", "curto")).status).toBe(400);

    const transaction = await startOk(bindings, "github");
    expect((await callback(bindings, "github", transaction.state)).status).toBe(
      200,
    );
    expect((await callback(bindings, "github", transaction.state)).status).toBe(
      400,
    );
  });
});

describe("login OAuth — retorno ao cliente", () => {
  it("aceita só a allowlist de returnTo", async () => {
    const bindings = runtime();
    for (const returnTo of [
      "https://vectora.company/auth/callback",
      "http://127.0.0.1:3000/auth/callback",
      "http://localhost:5173/auth/callback",
      "vectora://auth/callback",
      "vectora-bot://auth/callback",
    ]) {
      expect(validateReturnTo(returnTo)).toBeTruthy();
      expect((await start(bindings, "github", { returnTo })).status).toBe(200);
    }
    for (const returnTo of [
      "https://evil.example.com/auth/callback",
      "https://vectora.company.evil.example.com/auth/callback",
      "https://vectora.company/dashboard",
      "http://127.0.0.1:3000/outro",
      "http://192.168.0.10:3000/auth/callback",
      "https://vectora.company/auth/callback?next=/admin",
      "vectora://evil/callback",
      "javascript:alert(1)",
      "não é url",
    ]) {
      expect(validateReturnTo(returnTo)).toBeNull();
      const response = await start(bindings, "github", { returnTo });
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "invalid_return_to" });
    }
  });

  it("lista provedores configurados e recusa provedor sem cadastro", async () => {
    const bindings = runtime();
    const providers = await oauthLogin.request("/providers", {}, bindings);
    expect(await providers.json()).toEqual({
      providers: ["github", "google"],
    });
    expect((await start(bindings, "gitlab")).status).toBe(404);
    const unconfigured = {
      ...bindings,
      GITHUB_LOGIN_OAUTH_CLIENT_ID: undefined,
      GITHUB_LOGIN_OAUTH_CLIENT_SECRET: undefined,
    } as unknown as typeof env;
    const response = await start(unconfigured, "github");
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: "provider_not_configured",
    });
  });
});

function base64Url(bytes: Uint8Array): string {
  return btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(""))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

async function mockGoogle(claims: Record<string, unknown>) {
  const pair = (await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const jwk = (await crypto.subtle.exportKey(
    "jwk",
    pair.publicKey,
  )) as unknown as Record<string, unknown>;
  jwk.kid = "test-key";
  jwk.alg = "RS256";
  jwk.use = "sig";
  const header = base64Url(
    new TextEncoder().encode(JSON.stringify({ alg: "RS256", kid: "test-key" })),
  );
  const body = base64Url(
    new TextEncoder().encode(
      JSON.stringify({
        iss: "https://accounts.google.com",
        aud: "google-login-client",
        exp: Math.floor(Date.now() / 1000) + 600,
        ...claims,
      }),
    ),
  );
  const signature = new Uint8Array(
    await crypto.subtle.sign(
      "RSASSA-PKCS1-v1_5",
      pair.privateKey,
      new TextEncoder().encode(`${header}.${body}`),
    ),
  );
  const idToken = `${header}.${body}.${base64Url(signature)}`;
  const tokenBodies: URLSearchParams[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url === "https://oauth2.googleapis.com/token") {
        tokenBodies.push(new URLSearchParams(String(init?.body)));
        return Response.json({
          access_token: "google-access",
          id_token: idToken,
        });
      }
      if (url === "https://www.googleapis.com/oauth2/v3/certs") {
        return Response.json({ keys: [jwk] });
      }
      throw new Error(`fetch inesperado: ${url}`);
    }),
  );
  return tokenBodies;
}

describe("login OAuth — Google", () => {
  it("identidade nova cria a conta e entra, com PKCE e nonce", async () => {
    const bindings = runtime();
    const email = `google-${crypto.randomUUID()}@example.com`;
    const transaction = await startOk(bindings, "google", {
      returnTo: "http://localhost:8080/auth/callback",
    });
    const authorize = new URL(transaction.authorizationUrl);
    expect(authorize.searchParams.get("scope")).toBe("openid email profile");
    expect(authorize.searchParams.get("redirect_uri")).toBe(
      "https://services.vectora.company/auth/oauth/google/callback",
    );
    expect(authorize.searchParams.get("code_challenge_method")).toBe("S256");
    const nonce = authorize.searchParams.get("nonce");
    expect(nonce).toBeTruthy();

    const tokenBodies = await mockGoogle({
      sub: "google-subject-1",
      email,
      email_verified: true,
      name: "Grace Hopper",
      picture: "https://example.com/grace.png",
      nonce,
    });
    const back = await callback(bindings, "google", transaction.state);
    expect(back.status).toBe(302);
    expect(tokenBodies[0]?.get("code_verifier")).toBeTruthy();

    const payload = (await (
      await result(bindings, "google", transaction.state)
    ).json()) as {
      created: boolean;
      user: Record<string, unknown>;
    };
    expect(payload.created).toBe(true);
    expect(payload.user).toMatchObject({
      email,
      full_name: "Grace Hopper",
      avatar_url: "https://example.com/grace.png",
      email_verified: true,
    });
  });

  it("nonce divergente recusa o id_token e não cria conta", async () => {
    const bindings = runtime();
    const email = `nonce-${crypto.randomUUID()}@example.com`;
    const transaction = await startOk(bindings, "google");
    await mockGoogle({
      sub: "google-subject-2",
      email,
      email_verified: true,
      name: "Grace Hopper",
      nonce: "nonce-de-outra-transacao",
    });
    await callback(bindings, "google", transaction.state);
    const claimed = await result(bindings, "google", transaction.state);
    expect(claimed.status).toBe(400);
    expect(await claimed.json()).toEqual({ error: "invalid_id_token" });
    const created = await env.DB.prepare("SELECT id FROM users WHERE email = ?")
      .bind(email)
      .first();
    expect(created).toBeNull();
  });

  it("e-mail do Google não verificado não vincula à conta existente", async () => {
    const bindings = runtime();
    const email = `google-vitima-${crypto.randomUUID()}@example.com`;
    const userId = await insertUser(email, true);
    const transaction = await startOk(bindings, "google");
    const nonce = new URL(transaction.authorizationUrl).searchParams.get(
      "nonce",
    );
    await mockGoogle({
      sub: "google-subject-3",
      email,
      email_verified: false,
      name: "Impostor",
      nonce,
    });
    await callback(bindings, "google", transaction.state);
    const claimed = await result(bindings, "google", transaction.state);
    expect(claimed.status).toBe(400);
    expect(await claimed.json()).toEqual({ error: "email_not_verified" });
    const sessions = await env.DB.prepare(
      "SELECT COUNT(*) AS total FROM sessions WHERE user_id = ?",
    )
      .bind(userId)
      .first<{ total: number }>();
    expect(sessions?.total).toBe(0);
  });
});
