import type { EmailMessage, JobMessage } from "../lib/queue-types";

export interface Env {
  GATEWAY_SESSION: DurableObjectNamespace;
  OAUTH_RESULT: DurableObjectNamespace;
  GATEWAY_METRICS: KVNamespace;
  // Nunca embutido em nenhum binário distribuído — só o Worker conhece este
  // valor. Prova que uma chamada a `/_health`, `/_revoke`, `/_set-secret`
  // veio do próprio gatewayHandler, não de um client externo batendo direto
  // no subdomínio `{token}.vectora.chat`.
  GATEWAY_INTERNAL_SECRET: string;
  GATEWAY_HMAC_SECRET: string;
  VECTORA_OAUTH_SECRET: string;
  GITHUB_OAUTH_CLIENT_ID?: string;
  GITHUB_OAUTH_CLIENT_SECRET?: string;
  GITLAB_OAUTH_CLIENT_ID?: string;
  GITLAB_OAUTH_CLIENT_SECRET?: string;
  GITLAB_BASE_URL?: string;
  GOOGLE_OAUTH_CLIENT_ID?: string;
  GOOGLE_OAUTH_CLIENT_SECRET?: string;
  // Login com GitHub/Google (src/auth/oauth-login.ts): cadastro próprio no
  // provedor, escopo só de identidade, separado das integrações acima.
  GITHUB_LOGIN_OAUTH_CLIENT_ID?: string;
  GITHUB_LOGIN_OAUTH_CLIENT_SECRET?: string;
  GOOGLE_LOGIN_OAUTH_CLIENT_ID?: string;
  GOOGLE_LOGIN_OAUTH_CLIENT_SECRET?: string;
  GATEWAY_URL: string;
  MAX_PAYLOAD_BYTES: string;
  QUEUE_TTL_MS: string;
  TEST_IS_WINDOWS?: string;
  // updates/
  R2: R2Bucket;
  KV: KVNamespace;
  // auth/billing/license/gdpr/profile/waitlist
  DB: D1Database;
  APP_URL: string;
  OAUTH_PUBLIC_URL?: string;
  RESEND_API_KEY: string;
  TURNSTILE_SECRET_KEY?: string;
  STRIPE_SECRET_KEY: string;
  STRIPE_WEBHOOK_SECRET: string;
  STRIPE_PRICE_PRO_USD: string;
  ASAAS_API_KEY: string;
  ASAAS_API_URL: string;
  ASAAS_WEBHOOK_SECRET: string;
  // queues
  EMAIL_QUEUE: Queue<EmailMessage>;
  JOBS_QUEUE: Queue<JobMessage>;
  // license
  LICENSE_VALIDATE_LIMITER: RateLimit;
  // auth/license — /auth/login, /license/agent-login
  AUTH_LOGIN_LIMITER: RateLimit;
  // gateway/index.ts — POST /register (token de app já defende, isto é
  // defesa em profundidade contra automação em massa).
  GATEWAY_LIMITER: RateLimit;
  // registry/discovery.ts — token operacional opcional para a busca de
  // SKILL.md no GitHub. MCPs usam o registry oficial público e não precisam
  // deste token; sem ele, somente a descoberta de Skills fica desabilitada.
  GITHUB_TOKEN?: string;
}

export interface RegisterRequest {
  fingerprint: string;
  vectora_token: string;
}

export interface RegisterResponse {
  token: string;
  subdomain: string;
  websocket_url: string;
  // Devolvido só nesta resposta — o Worker guarda apenas o hash (ver
  // hashConnectorSecret em auth.ts). Sem isto, o WS não abre (ver
  // GatewaySession::handleWebSocketUpgrade).
  connector_secret: string;
}

export interface QueuedRequest {
  id: string;
  method: string;
  path: string;
  headers: Record<string, string>;
  body: string;
  enqueuedAt: number;
}

// WebSocket protocol messages (gateway ↔ Python client)
export type GatewayMessage =
  | {
      type: "request";
      id: string;
      method: string;
      path: string;
      headers: Record<string, string>;
      body: string;
    }
  | { type: "queued"; items: QueuedRequest[] }
  | { type: "ping" }
  | { type: "health"; connected: boolean; queued: number };

export type ClientMessage =
  | {
      type: "response";
      id: string;
      status: number;
      headers: Record<string, string>;
      body: string;
    }
  | { type: "pong" };
