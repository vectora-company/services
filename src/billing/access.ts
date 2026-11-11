import { sha256Hex } from "../auth/session";
import type { Env } from "../gateway/types";

interface SubscriptionRow {
  tier: string;
  status: string;
  trial_ends_at: string | null;
}

export async function hasProSubscription(
  db: D1Database,
  userId: string,
  now = Date.now(),
): Promise<boolean> {
  const subscription = await db
    .prepare(
      "SELECT tier, status, trial_ends_at FROM subscriptions WHERE user_id = ?",
    )
    .bind(userId)
    .first<SubscriptionRow>();

  if (subscription?.tier !== "pro") return false;
  if (subscription.status === "active" || subscription.status === "past_due") {
    return true;
  }
  return (
    subscription.status === "trialing" &&
    Boolean(subscription.trial_ends_at) &&
    Date.parse(subscription.trial_ends_at!) > now
  );
}

export async function userIdForVectoraToken(
  env: Pick<Env, "DB">,
  token: string,
): Promise<string | null> {
  const tokenHash = await sha256Hex(token);
  const row = await env.DB.prepare(
    "SELECT user_id FROM tokens WHERE token_hash = ?",
  )
    .bind(tokenHash)
    .first<{ user_id: string }>();

  return row?.user_id ?? null;
}

export async function proUserIdForToken(
  env: Pick<Env, "DB">,
  token: string,
): Promise<string | null> {
  const userId = await userIdForVectoraToken(env, token);
  if (!userId || !(await hasProSubscription(env.DB, userId))) return null;
  return userId;
}
