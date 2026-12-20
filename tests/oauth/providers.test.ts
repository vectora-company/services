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
  it("usa os escopos configurados no Zoom e autentica a troca e renovação com Basic", () => {
    const env = {
      OAUTH_ENABLED_PROVIDERS: "zoom",
      ZOOM_OAUTH_CLIENT_ID: "zoom-id",
      ZOOM_OAUTH_CLIENT_SECRET: "zoom-secret",
    } as unknown as Env;
    const config = additionalConfigFor("zoom", env);
    expect(config).toMatchObject({
      authorizeUrl: "https://zoom.us/oauth/authorize",
      tokenUrl: "https://zoom.us/oauth/token",
      callbackPath: "/oauth/integrations/zoom/callback",
      tokenAuth: "basic",
      pkce: false,
      refresh: true,
    });
    if (!config) throw new Error("Zoom não configurado");
    const url = new URL(config.authorizeUrl);
    authorizationParameters(config, url, "challenge");
    expect(url.searchParams.has("scope")).toBe(false);
    expect(url.searchParams.has("code_challenge")).toBe(false);
    for (const grant_type of ["authorization_code", "refresh_token"]) {
      const request = tokenRequest(config, { grant_type });
      expect(request.headers).toMatchObject({
        Authorization: "Basic " + btoa("zoom-id:zoom-secret"),
        "Content-Type": "application/x-www-form-urlencoded",
      });
      expect((request.body as URLSearchParams).get("grant_type")).toBe(
        grant_type,
      );
    }
    expect(
      additionalConfigFor("zoom", {
        ...env,
        OAUTH_ENABLED_PROVIDERS: "",
      } as Env),
    ).toBeNull();
    expect(
      additionalConfigFor("zoom", {
        ...env,
        ZOOM_OAUTH_CLIENT_SECRET: "",
      } as Env),
    ).toBeNull();
  });
  it("usa o endpoint dedicado de renovação do Figma", () => {
    const env = {
      OAUTH_ENABLED_PROVIDERS: "figma",
      FIGMA_OAUTH_CLIENT_ID: "id",
      FIGMA_OAUTH_CLIENT_SECRET: "secret",
    } as unknown as Env;
    expect(additionalConfigFor("figma", env)).toMatchObject({
      tokenAuth: "basic",
      refresh: true,
      refreshUrl: "https://api.figma.com/v1/oauth/refresh",
    });
  });
  it("renova credenciais Todoist com PKCE e acesso somente de leitura", () => {
    const env = {
      OAUTH_ENABLED_PROVIDERS: "todoist",
      TODOIST_OAUTH_CLIENT_ID: "id",
      TODOIST_OAUTH_CLIENT_SECRET: "secret",
    } as unknown as Env;
    expect(additionalConfigFor("todoist", env)).toMatchObject({
      scopes: "data:read",
      pkce: true,
      refresh: true,
      authorizeParameters: { access_level: "read_only", response_type: "code" },
    });
  });

  it("habilita Asana, Linear e Slack apenas com cadastro e escopos esperados", () => {
    const env = {
      OAUTH_ENABLED_PROVIDERS: "asana,linear,slack",
      ASANA_OAUTH_CLIENT_ID: "asana-id",
      ASANA_OAUTH_CLIENT_SECRET: "asana-secret",
      LINEAR_OAUTH_CLIENT_ID: "linear-id",
      LINEAR_OAUTH_CLIENT_SECRET: "linear-secret",
      SLACK_OAUTH_CLIENT_ID: "slack-id",
      SLACK_OAUTH_CLIENT_SECRET: "slack-secret",
    } as unknown as Env;
    for (const provider of ["asana", "linear", "slack"]) {
      const config = additionalConfigFor(provider, env);
      expect(config?.callbackPath).toBe(
        `/oauth/integrations/${provider}/callback`,
      );
    }
    expect(additionalConfigFor("asana", env)).toMatchObject({
      scopes: "tasks:read projects:read",
      pkce: true,
      refresh: true,
    });
    expect(additionalConfigFor("linear", env)).toMatchObject({
      scopes: "read,write",
      pkce: true,
      refresh: true,
    });
    expect(additionalConfigFor("slack", env)).toMatchObject({
      scopeParameter: "user_scope",
      tokenLocation: "authed_user",
      pkce: false,
    });
    expect(
      additionalConfigFor("asana", {
        ...env,
        ASANA_OAUTH_CLIENT_SECRET: "",
      } as Env),
    ).toBeNull();
  });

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
