import { describe, expect, it } from "vitest";
import type { Env } from "../../src/gateway/types";
import {
  additionalConfigFor,
  authorizationParameters,
  integrationProviders,
  tokenPayload,
  tokenRequest,
} from "../../src/oauth/providers";

describe("provedores OAuth", () => {
  it("exige cadastro e habilitação explícita por produto", () => {
    const bindings = {
      GOOGLE_OAUTH_CLIENT_ID: "id",
      GOOGLE_OAUTH_CLIENT_SECRET: "secret",
      OAUTH_ENABLED_PROVIDERS: "google-calendar",
    } as unknown as Env;
    expect(additionalConfigFor("google-calendar", bindings)?.clientId).toBe(
      "id",
    );
    expect(additionalConfigFor("google-docs", bindings)).toBeNull();
    expect(additionalConfigFor("unknown", bindings)).toBeNull();
    expect(new Set(integrationProviders.map((p) => p.id)).size).toBe(
      integrationProviders.length,
    );
    expect(
      additionalConfigFor("google-calendar", {
        ...bindings,
        GOOGLE_OAUTH_CLIENT_SECRET: "",
      }),
    ).toBeNull();
  });

  it("monta consentimento Slack de usuário e PKCE quando suportado", () => {
    const url = new URL("https://slack.com/oauth/v2/authorize");
    authorizationParameters(
      { scopes: "channels:read", scopeParameter: "user_scope", pkce: false },
      url,
      "challenge",
    );
    expect(url.searchParams.get("user_scope")).toBe("channels:read");
    expect(url.searchParams.has("code_challenge")).toBe(false);
    authorizationParameters(
      {
        scopes: "read",
        pkce: true,
        authorizeParameters: { prompt: "consent" },
      },
      url,
      "challenge",
    );
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("prompt")).toBe("consent");
  });

  it("codifica credenciais conforme o fornecedor e rejeita respostas inválidas", () => {
    const credentials = { clientId: "id", clientSecret: "secret" };
    const basic = tokenRequest(
      { ...credentials, tokenAuth: "basic-json" },
      { code: "abc" },
    );
    expect(basic.headers).toMatchObject({
      Authorization: "Basic aWQ6c2VjcmV0",
      "Content-Type": "application/json",
    });
    expect(JSON.parse(basic.body as string)).toEqual({ code: "abc" });
    const form = tokenRequest(
      { ...credentials, clientIdParameter: "client_key" },
      { code: "abc" },
    );
    expect((form.body as URLSearchParams).get("client_key")).toBe("id");
    expect(
      tokenPayload(
        { tokenLocation: "authed_user" },
        { ok: true, authed_user: { access_token: "user-token" } },
      ),
    ).toEqual({ access_token: "user-token" });
    expect(
      tokenPayload(
        { tokenLocation: "authed_user" },
        { ok: false, authed_user: { access_token: "x" } },
      ),
    ).toBeNull();
    expect(tokenPayload({}, { error: "denied" })).toBeNull();
    expect(tokenPayload({}, {})).toBeNull();
  });
});
