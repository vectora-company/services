/**
 * access/ — política de acesso declarada de cada rota do app Hono.
 *
 * Toda rota pertence a exatamente um nível:
 *
 * - `public`: sem sessão (login, servidor de updates, webhook assinado,
 *   callback de OAuth, saúde). Cada rota pública autentica a si mesma quando
 *   precisa (token no corpo, assinatura, state).
 * - `free`: exige login (sessão web ou Vectora token), sem assinatura.
 * - `admin`: exige login; o papel de administrador é conferido no handler.
 * - `pro`: exige login e assinatura Pro ativa.
 *
 * Uma rota sem entrada aqui é recusada em runtime e reprova
 * `tests/access/policy.test.ts`: nenhuma rota vai ao ar sem declarar o nível.
 * Entradas com `:param` casam qualquer segmento; `/*` no fim casa qualquer
 * profundidade. Vale a entrada mais específica (mais segmentos literais; com
 * empate, a que declara o método).
 */

export type AccessLevel = "public" | "free" | "admin" | "pro";

export interface AccessRule {
  path: string;
  access: AccessLevel;
  /** Restringe a regra a um método HTTP; sem ele, vale para todos. */
  method?: string;
}

export const ACCESS_POLICY: readonly AccessRule[] = [
  // público
  { path: "/health", access: "public" },
  { path: "/auth/signup", access: "public" },
  { path: "/auth/verify", access: "public" },
  { path: "/auth/login", access: "public" },
  { path: "/auth/magic-link", access: "public" },
  { path: "/auth/oauth/providers", method: "GET", access: "public" },
  { path: "/auth/oauth/:provider/start", method: "POST", access: "public" },
  { path: "/auth/oauth/:provider/callback", method: "GET", access: "public" },
  {
    path: "/auth/oauth/:provider/result/:state",
    method: "POST",
    access: "public",
  },
  { path: "/license/validate", access: "public" },
  { path: "/license/agent-login", access: "public" },
  { path: "/billing/webhooks", access: "public" },
  { path: "/updates/*", access: "public" },
  { path: "/download/*", access: "public" },
  { path: "/version/*", access: "public" },
  { path: "/telemetry/update-result", access: "public" },
  { path: "/oauth/integrations/providers", access: "public" },
  {
    path: "/oauth/integrations/:provider/start",
    method: "POST",
    access: "public",
  },
  {
    path: "/oauth/integrations/:provider/result/:state",
    method: "POST",
    access: "public",
  },
  {
    path: "/oauth/integrations/:provider/refresh",
    method: "POST",
    access: "public",
  },
  { path: "/oauth/integrations/:provider/callback", access: "public" },
  { path: "/waitlist", access: "public" },
  { path: "/remote-relay/sessions/check", access: "public" },

  // free (login)
  { path: "/engine-resources/*", access: "free" },
  { path: "/engine-devices/*", access: "free" },
  { path: "/engine-oauth/:provider/callback", access: "public" },
  { path: "/engine-oauth/*", access: "free" },
  { path: "/auth/logout", access: "free" },
  { path: "/auth/me", access: "free" },
  // Login do app pelo navegador: entrega o Vectora token da conta ao app.
  { path: "/oauth/device", access: "free" },
  { path: "/profile/*", access: "free" },
  { path: "/billing/*", access: "free" },
  { path: "/license/*", access: "free" },
  { path: "/gdpr/*", access: "free" },
  { path: "/library/*", access: "free" },

  // admin (login + papel verificado no handler)
  { path: "/admin/*", access: "admin" },
  { path: "/library/admin/*", access: "admin" },
  { path: "/organizations/admin/*", access: "admin" },
  { path: "/remote-relay/admin/*", access: "admin" },

  // pro (login + assinatura)
  // Organizações: só quem cria precisa de Pro. Membros usam a organização
  // com login enquanto o dono dela tiver Pro (conferido em
  // `src/organizations/routes.ts`).
  { path: "/organizations", method: "POST", access: "pro" },
  { path: "/organizations/*", access: "free" },
  { path: "/remote-relay/*", access: "pro" },
];

function segments(path: string): string[] {
  return path.split("/").filter((segment) => segment !== "");
}

/** Especificidade de `rule` para `target`, ou -1 quando não casa. */
function matchScore(rule: string, target: string): number {
  const ruleSegments = segments(rule);
  const targetSegments = segments(target);
  const wildcard = ruleSegments[ruleSegments.length - 1] === "*";
  const fixed = wildcard ? ruleSegments.slice(0, -1) : ruleSegments;

  if (
    wildcard
      ? targetSegments.length < fixed.length
      : targetSegments.length !== fixed.length
  ) {
    return -1;
  }
  let score = 0;
  for (let index = 0; index < fixed.length; index += 1) {
    const expected = fixed[index]!;
    const actual = targetSegments[index]!;
    if (expected.startsWith(":")) continue;
    if (expected !== actual) return -1;
    score += 2;
  }
  return wildcard ? score : score + 1;
}

/** Nível declarado para `method path`, ou `null` quando nenhuma entrada casa. */
export function resolveAccess(
  path: string,
  method?: string,
): AccessLevel | null {
  let best: { score: number; access: AccessLevel } | null = null;
  for (const rule of ACCESS_POLICY) {
    if (rule.method && rule.method !== method) continue;
    const base = matchScore(rule.path, path);
    if (base < 0) continue;
    const score = base * 2 + (rule.method ? 1 : 0);
    if (best === null || score > best.score) {
      best = { score, access: rule.access };
    }
  }
  return best ? best.access : null;
}
