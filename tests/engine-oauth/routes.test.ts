import { env } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSession } from "../../src/auth/session";
import { engineOAuth } from "../../src/engine-oauth/routes";

afterEach(() => vi.unstubAllGlobals());
async function setup() {
  const account = crypto.randomUUID(),
    device = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO users (id,email,password_hash,full_name,role) VALUES (?,?,?,?,?)",
  )
    .bind(account, account + "@example.com", "test", "Pessoa", "user")
    .run();
  await env.DB.prepare(
    "INSERT INTO subscriptions (id,user_id,tier,status,currency) VALUES (?,?,'free','active','BRL')",
  )
    .bind(crypto.randomUUID(), account)
    .run();
  await env.DB.prepare(
    "INSERT INTO engine_devices(account_id,device_id,name,public_key,created_ms) VALUES (?,?,?,?,?)",
  )
    .bind(account, device, "test", "{}", Date.now())
    .run();
  return {
    account,
    device,
    token: (await createSession(env.DB, account)).token,
  };
}
async function hash(text: string) {
  return Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)),
    ),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
}
function post(
  path: string,
  token: string,
  body: unknown,
  bindings: typeof env,
) {
  return engineOAuth.request(
    path,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    },
    bindings,
  );
}
describe("Engine OAuth broker", () => {
  it("uses the provider refresh endpoint and rejects unsupported refresh", async () => {
    const { device, token } = await setup();
    const bindings = {
      ...env,
      OAUTH_ENABLED_PROVIDERS: "figma,mailchimp",
      FIGMA_OAUTH_CLIENT_ID: "client",
      FIGMA_OAUTH_CLIENT_SECRET: "secret",
      MAILCHIMP_OAUTH_CLIENT_ID: "client",
      MAILCHIMP_OAUTH_CLIENT_SECRET: "secret",
      GITHUB_OAUTH_CLIENT_ID: "client",
      GITHUB_OAUTH_CLIENT_SECRET: "secret",
    };
    const fetchProvider = vi.fn(async () =>
      Response.json({
        access_token: "access",
        refresh_token: "rotated",
        expires_in: 3600,
      }),
    );
    vi.stubGlobal("fetch", fetchProvider);
    const response = await post(
      "/figma/refresh",
      token,
      {
        deviceId: device,
        refreshToken: "original",
      },
      bindings,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      accessToken: "access",
      refreshToken: "rotated",
    });
    expect(fetchProvider.mock.calls[0]).toBeDefined();
    const calls = fetchProvider.mock.calls as unknown as [
      string,
      RequestInit,
    ][];
    expect(calls[0]?.[0]).toBe("https://api.figma.com/v1/oauth/refresh");
    expect(String(calls[0]?.[1].body)).not.toContain("grant_type");
    const unsupported = await post(
      "/mailchimp/refresh",
      token,
      {
        deviceId: device,
        refreshToken: "original",
      },
      bindings,
    );
    expect(unsupported.status).toBe(400);
    expect(fetchProvider).toHaveBeenCalledTimes(1);
  });

  it("binds a PKCE transaction to the account and device and releases it once", async () => {
    const { device, token } = await setup();
    const bindings = {
      ...env,
      GITHUB_OAUTH_CLIENT_ID: "client",
      GITHUB_OAUTH_CLIENT_SECRET: "secret",
    };
    const verifier = "a".repeat(64);
    const start = await post(
      "/github/start",
      token,
      { deviceId: device, claimHash: await hash(verifier) },
      bindings,
    );
    expect(start.status).toBe(200);
    const data = (await start.json()) as {
      state: string;
      authorizationUrl: string;
    };
    const url = new URL(data.authorizationUrl);
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(
      (
        await post(
          `/github/result/${data.state}`,
          token,
          { deviceId: device, verifier },
          bindings,
        )
      ).status,
    ).toBe(202);
    const fetcher = vi.fn(
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        expect(
          new URLSearchParams(init?.body as URLSearchParams).get(
            "code_verifier",
          ),
        ).toHaveLength(64);
        return Response.json({
          access_token: "access",
          refresh_token: "refresh",
          expires_in: 3600,
        });
      },
    );
    vi.stubGlobal("fetch", fetcher);
    expect(
      (
        await engineOAuth.request(
          `/github/callback?state=${data.state}&code=code`,
          {},
          bindings,
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await engineOAuth.request(
          `/github/callback?state=${data.state}&code=code`,
          {},
          bindings,
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await post(
          `/github/result/${data.state}`,
          token,
          { deviceId: device, verifier: "b".repeat(64) },
          bindings,
        )
      ).status,
    ).toBe(404);
    const result = await post(
      `/github/result/${data.state}`,
      token,
      { deviceId: device, verifier },
      bindings,
    );
    expect(await result.json()).toEqual({
      accessToken: "access",
      refreshToken: "refresh",
      expiresIn: 3600,
    });
    expect(
      (
        await post(
          `/github/result/${data.state}`,
          token,
          { deviceId: device, verifier },
          bindings,
        )
      ).status,
    ).toBe(409);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("rejects unauthenticated and unregistered devices", async () => {
    const { token } = await setup();
    const bindings = {
      ...env,
      GITHUB_OAUTH_CLIENT_ID: "client",
      GITHUB_OAUTH_CLIENT_SECRET: "secret",
    };
    const body = { deviceId: crypto.randomUUID(), claimHash: "a".repeat(64) };
    expect(
      (await post("/github/start", "invalid", body, bindings)).status,
    ).toBe(401);
    expect((await post("/github/start", token, body, bindings)).status).toBe(
      403,
    );
  });
});
