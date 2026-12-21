import { env } from "cloudflare:test";
import { describe, expect, it, vi, afterEach } from "vitest";
import { oauth } from "../../src/oauth/routes";
import { createSession } from "../../src/auth/session";

afterEach(() => {
  vi.unstubAllGlobals();
});

async function makeUserWithSession(withToken: boolean) {
  const userId = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO users (id, email, password_hash) VALUES (?, ?, ?)",
  )
    .bind(userId, `${userId}@example.com`, "pbkdf2$1$AA==$AA==")
    .run();
  await env.DB.prepare(
    "INSERT INTO tokens (id, user_id, token, token_hash) VALUES (?, ?, ?, ?)",
  )
    .bind(crypto.randomUUID(), userId, withToken ? "raw-token" : null, "hash")
    .run();
  const session = await createSession(env.DB, userId);
  return session.token;
}

describe("POST /oauth/device", () => {
  it("rejects unauthenticated requests and requests missing state", async () => {
    expect(
      (
        await oauth.request(
          "/device",
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: "{}",
          },
          env,
        )
      ).status,
    ).toBe(401);

    const token = await makeUserWithSession(true);
    const missingState = await oauth.request(
      "/device",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: "{}",
      },
      env,
    );
    expect(missingState.status).toBe(400);
  });

  it("returns no_token when the show-once token was already revealed", async () => {
    const token = await makeUserWithSession(false);
    const res = await oauth.request(
      "/device",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ state: "abc" }),
      },
      env,
    );
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "no_token" });
  });

  it("forwards the token to gateway/oauth/token and returns ok on success", async () => {
    const token = await makeUserWithSession(true);
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toBe("https://gateway.vectora.chat/oauth/token");
      expect(init.headers).toMatchObject({
        Authorization: "Bearer test-oauth-secret",
      });
      return new Response(JSON.stringify({ ok: true }));
    });
    vi.stubGlobal("fetch", fetchMock);

    const res = await oauth.request(
      "/device",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ state: "abc" }),
      },
      env,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it("returns a 502 when the gateway call fails", async () => {
    const token = await makeUserWithSession(true);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 500 })),
    );

    const res = await oauth.request(
      "/device",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ state: "abc" }),
      },
      env,
    );
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "gateway_error" });
  });
});

describe("OAuth gratuito de integrações", () => {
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
            if (
              parsed.provider !== url.searchParams.get("provider") ||
              (url.searchParams.has("claim_hash") &&
                parsed.claimHash !== url.searchParams.get("claim_hash"))
            )
              return new Response(null, { status: 403 });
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
      AUTH_LOGIN_LIMITER: { limit: async () => ({ success: true }) },
      GITHUB_OAUTH_CLIENT_ID: "client",
      GITHUB_OAUTH_CLIENT_SECRET: "secret",
    } as unknown as typeof env;
  }
  const verifier = "v".repeat(43);
  async function hash(value: string) {
    return Array.from(
      new Uint8Array(
        await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)),
      ),
      (b) => b.toString(16).padStart(2, "0"),
    ).join("");
  }
  async function start(bindings: typeof env) {
    const response = await oauth.request(
      "/integrations/github/start",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ claimHash: await hash(verifier) }),
      },
      bindings,
    );
    expect(response.status).toBe(200);
    return (await response.json()) as {
      state: string;
      authorizationUrl: string;
    };
  }
  async function claim(bindings: typeof env, state: string, proof: string) {
    return oauth.request(
      `/integrations/github/result/${state}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ verifier: proof }),
      },
      bindings,
    );
  }
  it("lista provedores e inicia sem conta, licença ou segredo do Vectora", async () => {
    const bindings = runtime();
    const providers = await oauth.request(
      "/integrations/providers",
      {},
      bindings,
    );
    expect(await providers.json()).toMatchObject({
      providers: expect.arrayContaining(["github"]),
    });
    const transaction = await start(bindings);
    const url = new URL(transaction.authorizationUrl);
    expect(url.searchParams.get("state")).toBe(transaction.state);
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect((await claim(bindings, transaction.state, verifier)).status).toBe(
      202,
    );
  });
  it("protege o resultado com o verificador e permite apenas uma leitura", async () => {
    const bindings = runtime();
    const { state } = await start(bindings);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ access_token: "token" })),
    );
    expect(
      (
        await oauth.request(
          `/integrations/github/callback?state=${state}&code=code`,
          {},
          bindings,
        )
      ).status,
    ).toBe(200);
    expect((await claim(bindings, state, "x".repeat(43))).status).toBe(404);
    const result = await claim(bindings, state, verifier);
    expect(await result.json()).toEqual({
      provider: "github",
      accessToken: "token",
      refreshToken: null,
    });
    expect((await claim(bindings, state, verifier)).status).toBe(202);
    expect(
      (
        await oauth.request(
          `/integrations/github/callback?state=${state}&code=again`,
          {},
          bindings,
        )
      ).status,
    ).toBe(400);
  });
  it("entrega o token de usuário do Slack somente após consentimento", async () => {
    const bindings = {
      ...runtime(),
      SLACK_OAUTH_CLIENT_ID: "slack-client",
      SLACK_OAUTH_CLIENT_SECRET: "slack-secret",
      OAUTH_ENABLED_PROVIDERS: "slack",
    } as unknown as typeof env;
    const start = await oauth.request(
      "/integrations/slack/start",
      {
        method: "POST",
        body: JSON.stringify({ claimHash: await hash(verifier) }),
      },
      bindings,
    );
    expect(start.status).toBe(200);
    const transaction = (await start.json()) as {
      state: string;
      authorizationUrl: string;
    };
    const url = new URL(transaction.authorizationUrl);
    expect(url.searchParams.get("user_scope")).toContain("channels:read");
    expect(url.searchParams.has("code_challenge")).toBe(false);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          ok: true,
          authed_user: { access_token: "user-token" },
        }),
      ),
    );
    expect(
      (
        await oauth.request(
          `/integrations/slack/callback?state=${transaction.state}&code=code`,
          {},
          bindings,
        )
      ).status,
    ).toBe(200);
    const result = await oauth.request(
      `/integrations/slack/result/${transaction.state}`,
      { method: "POST", body: JSON.stringify({ verifier }) },
      bindings,
    );
    expect(await result.json()).toEqual({
      provider: "slack",
      accessToken: "user-token",
      refreshToken: null,
    });
  });
  it("renova apenas provedores habilitados que suportam refresh", async () => {
    const bindings = {
      ...runtime(),
      LINEAR_OAUTH_CLIENT_ID: "client",
      LINEAR_OAUTH_CLIENT_SECRET: "secret",
      OAUTH_ENABLED_PROVIDERS: "linear",
    } as unknown as typeof env;
    const fetchMock = vi.fn(async () =>
      Response.json({
        access_token: "renewed",
        refresh_token: "rotated",
        expires_in: 3600,
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const input = {
      method: "POST",
      body: JSON.stringify({ refreshToken: "refresh" }),
    };
    const response = await oauth.request(
      "/integrations/linear/refresh",
      input,
      bindings,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      accessToken: "renewed",
      refreshToken: "rotated",
      expiresIn: 3600,
    });
    expect(
      (await oauth.request("/integrations/slack/refresh", input, bindings))
        .status,
    ).toBe(503);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it("renova GitHub e GitLab e distingue revogação de indisponibilidade", async () => {
    const bindings = {
      ...runtime(),
      GITLAB_OAUTH_CLIENT_ID: "client",
      GITLAB_OAUTH_CLIENT_SECRET: "secret",
    } as unknown as typeof env;
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({ access_token: "new", refresh_token: "rotated" }),
      )
      .mockResolvedValueOnce(Response.json({ error: "bad_refresh_token" }))
      .mockResolvedValueOnce(
        Response.json({ error: "temporarily_unavailable" }, { status: 503 }),
      );
    vi.stubGlobal("fetch", fetchMock);
    const request = {
      method: "POST",
      body: JSON.stringify({ refreshToken: "refresh" }),
    };
    expect(
      (await oauth.request("/integrations/gitlab/refresh", request, bindings))
        .status,
    ).toBe(200);
    const revoked = await oauth.request(
      "/integrations/github/refresh",
      request,
      bindings,
    );
    expect(revoked.status).toBe(401);
    expect(await revoked.json()).toEqual({ error: "refresh_revoked" });
    const unavailable = await oauth.request(
      "/integrations/github/refresh",
      request,
      bindings,
    );
    expect(unavailable.status).toBe(503);
    expect(await unavailable.json()).toEqual({ error: "refresh_unavailable" });
  });
  it("trata recusa e entrada inválida sem expor tokens", async () => {
    const bindings = runtime();
    expect(
      (
        await oauth.request(
          "/integrations/github/start",
          { method: "POST", body: "{}" },
          bindings,
        )
      ).status,
    ).toBe(400);
    expect((await claim(bindings, "invalid", verifier)).status).toBe(400);
    const { state } = await start(bindings);
    expect(
      (
        await oauth.request(
          `/integrations/github/callback?state=${state}&error=access_denied`,
          {},
          bindings,
        )
      ).status,
    ).toBe(200);
    expect(await (await claim(bindings, state, verifier)).json()).toEqual({
      provider: "github",
      error: "authorization_denied",
    });
  });
});

describe("Google token renewal", () => {
  const bindings = {
    ...env,
    AUTH_LOGIN_LIMITER: { limit: async () => ({ success: true }) },
    GOOGLE_OAUTH_CLIENT_ID: "client",
    GOOGLE_OAUTH_CLIENT_SECRET: "secret",
  } as unknown as typeof env;

  it("renews a token without a Vectora session", async () => {
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      expect(_url).toBe("https://oauth2.googleapis.com/token");
      expect((init.body as URLSearchParams).get("refresh_token")).toBe(
        "refresh",
      );
      return Response.json({ access_token: "renewed", expires_in: 3600 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const response = await oauth.request(
      "/integrations/google/refresh",
      {
        method: "POST",
        body: JSON.stringify({ refreshToken: "refresh" }),
      },
      bindings,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      accessToken: "renewed",
      expiresIn: 3600,
    });
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });

  it("rejects missing or revoked refresh tokens", async () => {
    const invalid = await oauth.request(
      "/integrations/google/refresh",
      {
        method: "POST",
        body: "{}",
      },
      bindings,
    );
    expect(invalid.status).toBe(400);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({ error: "invalid_grant" }, { status: 400 }),
      ),
    );
    const revoked = await oauth.request(
      "/integrations/google/refresh",
      {
        method: "POST",
        body: JSON.stringify({ refreshToken: "revoked" }),
      },
      bindings,
    );
    expect(revoked.status).toBe(401);
  });

  it("does not report a provider outage as a revoked connection", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({ error: "server_error" }, { status: 503 }),
      ),
    );
    const response = await oauth.request(
      "/integrations/google/refresh",
      { method: "POST", body: JSON.stringify({ refreshToken: "refresh" }) },
      bindings,
    );
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "refresh_unavailable" });
  });
});
