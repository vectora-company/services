import { env } from "cloudflare:test";

/** Dá à conta uma assinatura Pro ativa. */
export async function givePro(userId: string): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO subscriptions (id, user_id, tier, status, currency)
     VALUES (?, ?, 'pro', 'active', 'BRL')
     ON CONFLICT (user_id) DO UPDATE SET tier = 'pro', status = 'active'`,
  )
    .bind(crypto.randomUUID(), userId)
    .run();
}
