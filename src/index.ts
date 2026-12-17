import { engineOAuth } from "./engine-oauth/routes";
import { engineDevices } from "./engine-devices/routes";
import { engineResources } from "./engine-resources/routes";
/**
 * vectora-services — Worker único que serve `gateway/`, `updates/` e o
 * backend da company. Dispatch por hostname:
 *
 * - `gateway.vectora.chat` e `{token}.vectora.chat` → gateway (WebSocket
 *   bidirecional de OAuth/webhooks pro app desktop — ex-relay, renomeado
 *   sem alias de transição por decisão do produto).
 * - Qualquer outro host → um único Hono app com auth/profile/billing/
 *   license/gdpr/profile/library/relay remoto e updates
 *   (electron-updater + download público, `src/updates/worker.ts`, mesclado
 *   na raiz via `.route("/", ...)`) — sem domínio dedicado.
 *
 * `queue()` processa as duas filas do Worker (`vectora-email`, `vectora-jobs`
 * — ver src/queue-consumer.ts e wrangler.toml). `scheduled()` também roda
 * `runDiscovery` (src/library/discovery.ts) — popula as entradas de MCP e
 * Skills da Library automaticamente.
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
import { library } from "./library/routes";
import { waitlist } from "./waitlist/routes";
import { runDiscovery } from "./library/discovery";
import { remoteRelay } from "./remote-relay/routes";
import { expireDueRelayGrants } from "./remote-relay/store";
import { reconcileSubscriptionRelayGrants } from "./remote-relay/subscription";
import { organizations } from "./organizations/routes";
import { handleQueue } from "./queue-consumer";
import type { Env } from "./gateway/types";
import { OAuthResult } from "./oauth/oauth-result";
import { hasProSubscription } from "./billing/access";
import { requireUserId } from "./auth/routes";
import { resolveAccess } from "./access/policy";

export { GatewaySession, OAuthResult, servicesApp };

function isGatewayHost(hostname: string): boolean {
  return (
    hostname === GATEWAY_HOST || hostname.endsWith(`.${GATEWAY_BASE_DOMAIN}`)
  );
}

const servicesApp = new Hono<{ Bindings: Env }>();

servicesApp.use("*", async (c, next) => {
  const path = c.req.path;
  const access = resolveAccess(path, c.req.method);
  if (access === null) {
    console.error("access_undeclared", { method: c.req.method, path });
    return c.json({ error: "access_undeclared" }, 403);
  }
  if (access === "public") return next();

  const userId = await requireUserId(c);
  if (!userId) return c.json({ error: "unauthorized" }, 401);
  if (access === "pro" && !(await hasProSubscription(c.env.DB, userId))) {
    return c.json({ error: "pro_required" }, 403);
  }
  return next();
});

servicesApp.route("/auth", auth);
servicesApp.route("/admin", admin);
servicesApp.route("/remote-relay", remoteRelay);
servicesApp.route("/organizations", organizations);
servicesApp.route("/profile", profile);
servicesApp.route("/billing", billing);
servicesApp.route("/license", license);
servicesApp.route("/oauth", oauth);
servicesApp.route("/gdpr", gdpr);
servicesApp.route("/waitlist", waitlist);
servicesApp.route("/library", library);
servicesApp.route("/engine-resources", engineResources);
servicesApp.route("/engine-devices", engineDevices);
servicesApp.route("/engine-oauth", engineOAuth);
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
      reconcileSubscriptionRelayGrants(env.DB)
        .then(() => expireDueRelayGrants(env.DB))
        .then(() => undefined),
    );
    ctx.waitUntil(runDiscovery(env));
  },

  async queue(batch: MessageBatch<unknown>, env: Env): Promise<void> {
    await handleQueue(batch, env);
  },
} satisfies ExportedHandler<Env>;
