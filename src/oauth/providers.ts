import type { Env } from "../gateway/types";

type TokenAuth = "form" | "json" | "basic" | "basic-json";
export type ProviderDefinition = {
  id: string;
  credentials: string;
  authorizeUrl: string;
  tokenUrl: string;
  refreshUrl?: string;
  scopes?: string;
  pkce?: boolean;
  tokenAuth?: TokenAuth;
  scopeParameter?: "scope" | "user_scope";
  tokenLocation?: "authed_user";
  authorizeParameters?: Record<string, string>;
  refresh?: boolean;
  clientIdParameter?: "client_id" | "client_key";
};

// Somente endpoints fixos de fornecedores são aceitos. Credenciais são secrets
// do Worker, compartilhadas por produtos que usam o mesmo cadastro OAuth.
export const integrationProviders: readonly ProviderDefinition[] = [
  ...[
    ["google-calendar", "https://www.googleapis.com/auth/calendar.readonly"],
    ["google-docs", "https://www.googleapis.com/auth/documents.readonly"],
    ["google-sheets", "https://www.googleapis.com/auth/spreadsheets.readonly"],
    ["google-slides", "https://www.googleapis.com/auth/presentations.readonly"],
    ["google-forms", "https://www.googleapis.com/auth/forms.body.readonly"],
    [
      "google-photos",
      "https://www.googleapis.com/auth/photospicker.mediaitems.readonly",
    ],
    ["google-tasks", "https://www.googleapis.com/auth/tasks.readonly"],
    ["google-contacts", "https://www.googleapis.com/auth/contacts.readonly"],
    [
      "google-classroom",
      "https://www.googleapis.com/auth/classroom.courses.readonly",
    ],
    ["google-analytics", "https://www.googleapis.com/auth/analytics.readonly"],
    [
      "google-search-console",
      "https://www.googleapis.com/auth/webmasters.readonly",
    ],
    ["google-ads", "https://www.googleapis.com/auth/adwords"],
    ["youtube", "https://www.googleapis.com/auth/youtube.readonly"],
  ].map(([id, scope]): ProviderDefinition => ({
    id: id!,
    credentials: "GOOGLE",
    authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
    scopes: scope!,
    pkce: true,
    refresh: true,
    authorizeParameters: { access_type: "offline", prompt: "consent" },
  })),
  ...[
    ["outlook-mail", "Mail.Read"],
    ["outlook-calendar", "Calendars.Read"],
    ["onedrive", "Files.Read"],
    ["sharepoint", "Sites.Read.All"],
    ["excel", "Files.ReadWrite"],
    ["microsoft-todo", "Tasks.Read"],
    ["microsoft-teams", "Team.ReadBasic.All"],
  ].map(([id, scope]): ProviderDefinition => ({
    id: id!,
    credentials: "MICROSOFT",
    authorizeUrl:
      "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
    tokenUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/token",
    scopes: "offline_access " + scope,
    pkce: true,
    refresh: true,
  })),
  {
    id: "jira",
    credentials: "ATLASSIAN",
    authorizeUrl: "https://auth.atlassian.com/authorize",
    tokenUrl: "https://auth.atlassian.com/oauth/token",
    scopes: "read:jira-work write:jira-work read:jira-user offline_access",
    tokenAuth: "json",
    refresh: true,
    authorizeParameters: { audience: "api.atlassian.com", prompt: "consent" },
  },
  {
    id: "confluence",
    credentials: "ATLASSIAN",
    authorizeUrl: "https://auth.atlassian.com/authorize",
    tokenUrl: "https://auth.atlassian.com/oauth/token",
    scopes: "read:confluence-content.all offline_access",
    tokenAuth: "json",
    refresh: true,
    authorizeParameters: { audience: "api.atlassian.com", prompt: "consent" },
  },
  {
    id: "bitbucket",
    credentials: "BITBUCKET",
    authorizeUrl: "https://bitbucket.org/site/oauth2/authorize",
    tokenUrl: "https://bitbucket.org/site/oauth2/access_token",
    tokenAuth: "basic",
    refresh: true,
  },
  {
    id: "mailchimp",
    credentials: "MAILCHIMP",
    authorizeUrl: "https://login.mailchimp.com/oauth2/authorize",
    tokenUrl: "https://login.mailchimp.com/oauth2/token",
  },
  {
    id: "hubspot",
    credentials: "HUBSPOT",
    authorizeUrl: "https://app.hubspot.com/oauth/authorize",
    tokenUrl: "https://api.hubapi.com/oauth/v3/token",
    scopes: "crm.objects.contacts.read",
    refresh: true,
  },
  {
    id: "zoom",
    credentials: "ZOOM",
    authorizeUrl: "https://zoom.us/oauth/authorize",
    tokenUrl: "https://zoom.us/oauth/token",
    tokenAuth: "basic",
    refresh: true,
  },
  {
    id: "reddit",
    credentials: "REDDIT",
    authorizeUrl: "https://www.reddit.com/api/v1/authorize",
    tokenUrl: "https://www.reddit.com/api/v1/access_token",
    scopes: "identity read submit",
    tokenAuth: "basic",
    refresh: true,
    authorizeParameters: { duration: "permanent" },
  },
  {
    id: "pinterest",
    credentials: "PINTEREST",
    authorizeUrl: "https://www.pinterest.com/oauth/",
    tokenUrl: "https://api.pinterest.com/v5/oauth/token",
    scopes: "boards:read,pins:read",
    tokenAuth: "basic",
    refresh: true,
  },
  {
    id: "x",
    credentials: "X",
    authorizeUrl: "https://x.com/i/oauth2/authorize",
    tokenUrl: "https://api.x.com/2/oauth2/token",
    scopes: "tweet.read users.read offline.access",
    tokenAuth: "basic",
    pkce: true,
    refresh: true,
  },
  {
    id: "twitch",
    credentials: "TWITCH",
    authorizeUrl: "https://id.twitch.tv/oauth2/authorize",
    tokenUrl: "https://id.twitch.tv/oauth2/token",
    scopes: "user:read:email",
    refresh: true,
  },
  {
    id: "tiktok",
    credentials: "TIKTOK",
    authorizeUrl: "https://www.tiktok.com/v2/auth/authorize/",
    tokenUrl: "https://open.tiktokapis.com/v2/oauth/token/",
    scopes: "user.info.basic,video.list",
    clientIdParameter: "client_key",
    refresh: true,
  },
  {
    id: "instagram",
    credentials: "INSTAGRAM",
    authorizeUrl: "https://www.instagram.com/oauth/authorize",
    tokenUrl: "https://api.instagram.com/oauth/access_token",
    scopes:
      "instagram_business_basic,instagram_business_content_publish,instagram_business_manage_comments,instagram_business_manage_messages",
    authorizeParameters: { force_authentication: "1", enable_fb_login: "0" },
  },
  {
    id: "threads",
    credentials: "THREADS",
    authorizeUrl: "https://threads.net/oauth/authorize",
    tokenUrl: "https://graph.threads.net/oauth/access_token",
    scopes:
      "threads_basic,threads_content_publish,threads_read_replies,threads_manage_replies,threads_manage_insights",
  },
  {
    id: "facebook-pages",
    credentials: "FACEBOOK",
    authorizeUrl: "https://www.facebook.com/v23.0/dialog/oauth",
    tokenUrl: "https://graph.facebook.com/v23.0/oauth/access_token",
    scopes: "pages_show_list,pages_read_engagement,pages_manage_posts",
  },
  {
    id: "slack",
    credentials: "SLACK",
    authorizeUrl: "https://slack.com/oauth/v2/authorize",
    tokenUrl: "https://slack.com/api/oauth.v2.access",
    scopes: "channels:read,channels:history,chat:write,search:read,files:read",
    scopeParameter: "user_scope",
    tokenLocation: "authed_user",
    pkce: false,
  },
  {
    id: "linear",
    credentials: "LINEAR",
    authorizeUrl: "https://linear.app/oauth/authorize",
    tokenUrl: "https://api.linear.app/oauth/token",
    scopes: "read,write",
    pkce: true,
    refresh: true,
  },
  {
    id: "notion",
    credentials: "NOTION",
    authorizeUrl: "https://api.notion.com/v1/oauth/authorize",
    tokenUrl: "https://api.notion.com/v1/oauth/token",
    tokenAuth: "basic-json",
    authorizeParameters: { owner: "user" },
    refresh: true,
  },
  {
    id: "discord",
    credentials: "DISCORD",
    authorizeUrl: "https://discord.com/oauth2/authorize",
    tokenUrl: "https://discord.com/api/oauth2/token",
    scopes: "identify email guilds",
    tokenAuth: "basic",
    refresh: true,
  },
  {
    id: "asana",
    credentials: "ASANA",
    authorizeUrl: "https://app.asana.com/-/oauth_authorize",
    tokenUrl: "https://app.asana.com/-/oauth_token",
    scopes: "tasks:read projects:read",
    pkce: true,
    refresh: true,
  },
  {
    id: "spotify",
    credentials: "SPOTIFY",
    authorizeUrl: "https://accounts.spotify.com/authorize",
    tokenUrl: "https://accounts.spotify.com/api/token",
    scopes: "user-read-private playlist-read-private",
    tokenAuth: "basic",
    refresh: true,
  },
  {
    id: "linkedin",
    credentials: "LINKEDIN",
    authorizeUrl: "https://www.linkedin.com/oauth/v2/authorization",
    tokenUrl: "https://www.linkedin.com/oauth/v2/accessToken",
    scopes: "openid profile w_member_social",
  },
  {
    id: "dropbox",
    credentials: "DROPBOX",
    authorizeUrl: "https://www.dropbox.com/oauth2/authorize",
    tokenUrl: "https://api.dropboxapi.com/oauth2/token",
    tokenAuth: "basic",
    pkce: true,
    refresh: true,
    authorizeParameters: { token_access_type: "offline" },
  },
  {
    id: "microsoft",
    credentials: "MICROSOFT",
    authorizeUrl:
      "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
    tokenUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/token",
    scopes: "offline_access User.Read",
    pkce: true,
    refresh: true,
  },
  {
    id: "figma",
    credentials: "FIGMA",
    authorizeUrl: "https://www.figma.com/oauth",
    tokenUrl: "https://api.figma.com/v1/oauth/token",
    refreshUrl: "https://api.figma.com/v1/oauth/refresh",
    scopes: "file_content:read",
    tokenAuth: "basic",
    pkce: true,
    refresh: true,
  },
  {
    id: "clickup",
    credentials: "CLICKUP",
    authorizeUrl: "https://app.clickup.com/api",
    tokenUrl: "https://api.clickup.com/api/v2/oauth/token",
  },
  {
    id: "pipedrive",
    credentials: "PIPEDRIVE",
    authorizeUrl: "https://oauth.pipedrive.com/oauth/authorize",
    tokenUrl: "https://oauth.pipedrive.com/oauth/token",
    tokenAuth: "basic",
    refresh: true,
  },
  {
    id: "airtable",
    credentials: "AIRTABLE",
    authorizeUrl: "https://airtable.com/oauth2/v1/authorize",
    tokenUrl: "https://airtable.com/oauth2/v1/token",
    scopes: "data.records:read schema.bases:read",
    tokenAuth: "basic",
    pkce: true,
    refresh: true,
  },
  {
    id: "todoist",
    credentials: "TODOIST",
    authorizeUrl: "https://app.todoist.com/oauth/authorize",
    tokenUrl: "https://api.todoist.com/oauth/access_token",
    scopes: "data:read",
    pkce: true,
    refresh: true,
    authorizeParameters: { access_level: "read_only", response_type: "code" },
  },
  {
    id: "monday",
    credentials: "MONDAY",
    authorizeUrl: "https://auth.monday.com/oauth2/authorize",
    tokenUrl: "https://auth.monday.com/oauth2/token",
    scopes: "me:read boards:read",
  },
  {
    id: "canva",
    credentials: "CANVA",
    authorizeUrl: "https://www.canva.com/api/oauth/authorize",
    tokenUrl: "https://api.canva.com/rest/v1/oauth/token",
    scopes: "design:meta:read",
    tokenAuth: "basic",
    pkce: true,
    refresh: true,
  },
];

export function additionalConfigFor(id: string, env: Env) {
  const definition = integrationProviders.find((item) => item.id === id);
  if (!definition) return null;
  const bindings = env as unknown as Record<string, unknown>;
  const enabled = bindings.OAUTH_ENABLED_PROVIDERS;
  if (
    typeof enabled !== "string" ||
    !enabled
      .split(",")
      .map((value) => value.trim())
      .includes(id)
  )
    return null;
  const clientId = bindings[definition.credentials + "_OAUTH_CLIENT_ID"];
  const clientSecret =
    bindings[definition.credentials + "_OAUTH_CLIENT_SECRET"];
  if (
    typeof clientId !== "string" ||
    !clientId ||
    typeof clientSecret !== "string" ||
    !clientSecret
  )
    return null;
  return {
    ...definition,
    pkce: definition.pkce ?? false,
    refresh: definition.refresh ?? false,
    clientId,
    clientSecret,
    scopes: definition.scopes ?? "",
    callbackPath: "/oauth/integrations/" + id + "/callback",
  };
}

export type IntegrationConfig = NonNullable<
  ReturnType<typeof additionalConfigFor>
>;

export function authorizationParameters(
  config: {
    scopes: string;
    pkce?: boolean;
    scopeParameter?: "scope" | "user_scope";
    authorizeParameters?: Record<string, string>;
  },
  url: URL,
  challenge: string,
) {
  if (config.scopes)
    url.searchParams.set(config.scopeParameter ?? "scope", config.scopes);
  if (config.pkce !== false) {
    url.searchParams.set("code_challenge", challenge);
    url.searchParams.set("code_challenge_method", "S256");
  }
  for (const [key, value] of Object.entries(config.authorizeParameters ?? {}))
    url.searchParams.set(key, value);
}

export function tokenRequest(
  config: {
    clientId: string;
    clientSecret: string;
    tokenAuth?: TokenAuth;
    pkce?: boolean;
    clientIdParameter?: "client_id" | "client_key";
  },
  parameters: Record<string, string>,
): RequestInit {
  const auth = config.tokenAuth ?? "form";
  const headers: Record<string, string> = { Accept: "application/json" };
  const fields = { ...parameters };
  if (auth === "form" || auth === "json") {
    Object.assign(fields, {
      [config.clientIdParameter ?? "client_id"]: config.clientId,
      client_secret: config.clientSecret,
    });
  } else {
    const bytes = new TextEncoder().encode(
      config.clientId + ":" + config.clientSecret,
    );
    headers.Authorization =
      "Basic " +
      btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(""));
  }
  headers["Content-Type"] =
    auth === "basic-json" || auth === "json"
      ? "application/json"
      : "application/x-www-form-urlencoded";
  return {
    method: "POST",
    headers,
    body:
      auth === "basic-json" || auth === "json"
        ? JSON.stringify(fields)
        : new URLSearchParams(fields),
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
  };
}

export function tokenPayload(
  config: { tokenLocation?: "authed_user" },
  payload: Record<string, unknown>,
) {
  if (payload.ok === false || payload.error) return null;
  const value =
    config.tokenLocation === "authed_user" ? payload.authed_user : payload;
  if (!value || typeof value !== "object") return null;
  const token = value as Record<string, unknown>;
  if (typeof token.access_token !== "string" || !token.access_token)
    return null;
  return token;
}
