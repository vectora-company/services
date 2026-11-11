/**
 * vectora-services — Worker único que serve `gateway/`, `updates/` e o
 * backend da company. Dispatch por hostname:
 *
 * - `gateway.vectora.chat` e `{token}.vectora.chat` → gateway (WebSocket
 *   bidirecional de OAuth/webhooks pro app desktop — ex-relay, renomeado
 *   sem alias de transição por decisão do produto).
 * - Qualquer outro host → um único Hono app com auth/profile/billing/
 *   license/gdpr/api-keys/issues/memory-buckets/registry/telemetry e updates
 *   (electron-updater + download público, `src/updates/worker.ts`, mesclado
 *   na raiz via `.route("/", ...)`) — sem domínio dedicado.
 *
 * `queue()` processa as duas filas do Worker (`vectora-email`, `vectora-jobs`
 * — ver src/queue-consumer.ts e wrangler.toml). `scheduled()` também roda
 * `runDiscovery` (src/registry/discovery.ts) — popula mcp_catalog/
 * skills_catalog automaticamente, além do seed manual da migration.
 */

import { Hono } from "hono";
import gatewayHandler, {
  GatewaySession,
  GATEWAY_HOST,
  GATEWAY_BASE_DOMAIN,
} from "./gateway";
import updatesApp from "./updates/worker";
import { auth } from "./auth/routes";
import { admin } from "./admin/routes";
import { profile } from "./profile/routes";
import { billing } from "./billing/routes";
import { license } from "./license/routes";
import { oauth } from "./oauth/routes";
import { gdpr, enqueueExpiredUserDeletions } from "./gdpr/routes";
import { expireGiftSubscriptions } from "./billing/routes";
import { apiKeys } from "./api-keys/routes";
import { issues, reconcilePendingIssueResponses } from "./issues/routes";
import { ragLibrary } from "./memory-buckets/routes";
import { registry } from "./registry/routes";
import { runDiscovery } from "./registry/discovery";
import { reconcilePendingPromotions } from "./issues/promotion";
import { telemetry } from "./telemetry/routes";
import { entitlements } from "./entitlements/routes";
import { expireDueEntitlements } from "./entitlements/store";
import { reconcileSubscriptionEntitlements } from "./entitlements/subscription";
import { organizations } from "./organizations/routes";
import { handleQueue } from "./queue-consumer";
import type { Env } from "./gateway/types";
import { OAuthResult } from "./oauth/oauth-result";
import { hasProSubscription } from "./billing/access";
import { requireUserId } from "./auth/routes";

export { GatewaySession, OAuthResult };

function isGatewayHost(hostname: string): boolean {
  return (
    hostname === GATEWAY_HOST || hostname.endsWith(`.${GATEWAY_BASE_DOMAIN}`)
  );
}

const servicesApp = new Hono<{ Bindings: Env }>();

const FREE_SERVICE_PREFIXES = [
  "/auth",
  "/billing",
  "/license",
  "/gdpr",
  "/updates",
  "/download",
  "/admin",
];

function isOAuthBrokerRoute(path: string): boolean {
  return (
    path === "/oauth/integrations/providers" ||
    /^\/oauth\/integrations\/(github|gitlab|google)\/(start|callback)$/.test(
      path,
    ) ||
    /^\/oauth\/integrations\/(github|gitlab|google)\/result\/[A-Za-z0-9_-]{32,128}$/.test(
      path,
    )
  );
}

function isPublicIssueAssetOrWaitlist(method: string, path: string): boolean {
  return (
    (method === "GET" && path.startsWith("/issues/files/")) ||
    (method === "POST" && path === "/issues/waitlist")
  );
}

servicesApp.use("*", async (c, next) => {
  const path = c.req.path;
  if (
    path === "/health" ||
    path === "/issues/github/webhook" ||
    path === "/telemetry/update-result" ||
    isPublicIssueAssetOrWaitlist(c.req.method, path) ||
    isOAuthBrokerRoute(path) ||
    FREE_SERVICE_PREFIXES.some(
      (prefix) => path === prefix || path.startsWith(`${prefix}/`),
    )
  ) {
    return next();
  }

  const userId = await requireUserId(c);
  if (!userId) return c.json({ error: "unauthorized" }, 401);
  if (!(await hasProSubscription(c.env.DB, userId))) {
    return c.json({ error: "pro_required" }, 403);
  }
  return next();
});

servicesApp.route("/auth", auth);
servicesApp.route("/admin", admin);
servicesApp.route("/entitlements", entitlements);
servicesApp.route("/organizations", organizations);
servicesApp.route("/profile", profile);
servicesApp.route("/billing", billing);
servicesApp.route("/license", license);
servicesApp.route("/oauth", oauth);
servicesApp.route("/gdpr", gdpr);
servicesApp.route("/api-keys", apiKeys);
servicesApp.route("/issues", issues);
servicesApp.route("/memory-buckets", ragLibrary);
// Compatibilidade com URLs persistidas antes da renomeação de rag-library.
servicesApp.route("/rag-library", ragLibrary);
servicesApp.route("/registry", registry);
servicesApp.route("/telemetry", telemetry);
// updates/worker.ts mesclado na raiz, sem prefixo: /download/*, /updates/*,
// /telemetry/update-result somam às rotas acima.
servicesApp.route("/", updatesApp);
servicesApp.get("/health", (c) =>
  c.json({ ok: true, server: "vectora-services" }),
);

// Handler global de erro: centraliza o registro estruturado e a resposta
// segura para exceções que escapem dos handlers de rota. Assim, falhas de
// D1, KV ou serviços externos continuam correlacionáveis sem expor detalhes
// internos ao cliente e sem duplicar o mesmo try/catch em cada módulo.
servicesApp.onError((err, c) => {
  console.error("unhandled_error", {
    method: c.req.method,
    path: c.req.path,
    message: err instanceof Error ? err.message : String(err),
    stack: err instanceof Error ? err.stack : undefined,
  });
  return c.json({ error: "internal_error" }, 500);
});

export default {
  fetch(
    request: Request,
    env: Env,
    ctx: ExecutionContext,
  ): Response | Promise<Response> {
    const url = new URL(request.url);
    if (isGatewayHost(url.hostname)) {
      return gatewayHandler.fetch(request, env);
    }
    return servicesApp.fetch(request, env, ctx);
  },

  async scheduled(
    _controller: ScheduledController,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<void> {
    ctx.waitUntil(enqueueExpiredUserDeletions(env).then(() => undefined));
    ctx.waitUntil(expireGiftSubscriptions(env.DB).then(() => undefined));
    ctx.waitUntil(
      reconcileSubscriptionEntitlements(env.DB)
        .then(() => expireDueEntitlements(env.DB))
        .then(() => undefined),
    );
    ctx.waitUntil(runDiscovery(env));
    ctx.waitUntil(reconcilePendingIssueResponses(env));
    ctx.waitUntil(reconcilePendingPromotions(env));
  },

  async queue(batch: MessageBatch<unknown>, env: Env): Promise<void> {
    await handleQueue(batch, env);
  },
} satisfies ExportedHandler<Env>;
