/**
 * Compatibilidade com o plano Pro: a assinatura continua sendo a fonte de
 * verdade da cobrança, e cada assinatura Pro vira grants derivados
 * (`source = 'subscription'`) dos recursos pagos. A conversão segue as mesmas
 * regras de `/license/validate`, então quem tem acesso hoje continua com ele.
 *
 * Um grant concedido por administrador (`manual`) nunca é alterado por
 * aqui.
 */
import { getRelayGrant, saveRelayGrant } from "./store";

/** Fim de validade de uma assinatura ativa: o encerramento vem da mudança de status. */
export const OPEN_ENDED = "2099-12-31T00:00:00.000Z";

export interface SubscriptionRow {
  tier: string;
  status: string;
  started_at: string | null;
  trial_ends_at: string | null;
}

export interface DerivedRelayGrant {
  status: "active" | "expired" | "revoked";
  validFrom: string;
  validUntil: string;
}

function toIso(value: string | null | undefined): string | null {
  if (!value) return null;
  const normalized = value.includes("T")
    ? value
    : `${value.replace(" ", "T")}Z`;
  const time = Date.parse(normalized);
  return Number.isNaN(time) ? null : new Date(time).toISOString();
}

/**
 * RelayGrant que a assinatura implica agora. `null` quando a conta nunca
 * teve plano pago (tier free sem grant derivado a encerrar).
 */
export function deriveFromSubscription(
  sub: SubscriptionRow | null,
  now: Date,
  previous: { validFrom: string; validUntil: string } | null,
): DerivedRelayGrant | null {
  const nowIso = now.toISOString();
  const validFrom = toIso(sub?.started_at) ?? previous?.validFrom ?? nowIso;

  if (sub?.tier === "pro") {
    if (sub.status === "active" || sub.status === "past_due") {
      return { status: "active", validFrom, validUntil: OPEN_ENDED };
    }
    if (sub.status === "trialing") {
      const trialEnd = toIso(sub.trial_ends_at);
      if (trialEnd && Date.parse(trialEnd) > Date.parse(validFrom)) {
        return { status: "active", validFrom, validUntil: trialEnd };
      }
    }
  }
  if (!previous) return null;
  return {
    status: sub?.status === "expired" ? "expired" : "revoked",
    validFrom: previous.validFrom,
    validUntil: previous.validUntil,
  };
}

/**
 * Alinha os grants derivados da conta com a assinatura atual. Só grava
 * quando algo mudou (a revisão não sobe à toa) e devolve 1 quando mudou, 0 quando não.
 */
export async function syncSubscriptionRelayGrant(
  db: D1Database,
  userId: string,
  now: Date = new Date(),
): Promise<number> {
  const sub = await db
    .prepare(
      "SELECT tier, status, started_at, trial_ends_at FROM subscriptions WHERE user_id = ?",
    )
    .bind(userId)
    .first<SubscriptionRow>();

  const current = await getRelayGrant(db, userId, null);
  if (current) {
    const origin = await db
      .prepare(
        "SELECT source FROM relay_grants WHERE account_id = ? AND organization_id IS NULL",
      )
      .bind(userId)
      .first<{ source: string }>();
    if (origin?.source !== "subscription") return 0;
  }

  const derived = deriveFromSubscription(sub, now, current);
  if (!derived) return 0;
  if (
    current &&
    current.status === derived.status &&
    current.validFrom === derived.validFrom &&
    current.validUntil === derived.validUntil
  ) {
    return 0;
  }
  await saveRelayGrant(db, {
    accountId: userId,
    organizationId: null,
    status: derived.status,
    validFrom: derived.validFrom,
    validUntil: derived.validUntil,
    limits: current?.limits ?? {},
    source: "subscription",
  });
  return 1;
}

/**
 * Passa por todas as contas com plano Pro ou com grant derivado e as
 * alinha. É a migração das assinaturas existentes e também corrige qualquer
 * divergência; pode rodar quantas vezes for preciso. Devolve quantos
 * grants mudaram.
 */
export async function reconcileSubscriptionRelayGrants(
  db: D1Database,
  now: Date = new Date(),
): Promise<number> {
  const { results } = await db
    .prepare(
      `SELECT user_id FROM subscriptions WHERE tier = 'pro'
        UNION
       SELECT account_id FROM relay_grants
        WHERE source = 'subscription' AND organization_id IS NULL`,
    )
    .all<{ user_id: string }>();
  let changed = 0;
  for (const row of results) {
    changed += await syncSubscriptionRelayGrant(db, row.user_id, now);
  }
  return changed;
}
