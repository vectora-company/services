/**
 * Criação de conta compartilhada pelo cadastro por e-mail e pelo login
 * OAuth: usuário, token de licença, assinatura Free e presente pendente
 * nascem juntos, qualquer que seja a porta de entrada.
 */
import { randomToken, sha256Hex } from "./session";

/** Aplica um presente 'pending' com esse email (podia ter sido concedido
 * antes mesmo da conta existir — ver admin/routes.ts). */
async function applyPendingGift(
  db: D1Database,
  userId: string,
  email: string,
): Promise<void> {
  const gift = await db
    .prepare(
      "SELECT id, duration_months FROM gifts WHERE email = ? AND status = 'pending'",
    )
    .bind(email)
    .first<{ id: string; duration_months: number | null }>();
  if (!gift) return;

  const currentPeriodEnd = gift.duration_months
    ? (() => {
        const d = new Date();
        d.setMonth(d.getMonth() + gift.duration_months!);
        return d.toISOString();
      })()
    : null;

  await db
    .prepare(
      "UPDATE subscriptions SET tier = 'pro', status = 'active', provider = 'gift', current_period_end = ?, updated_at = datetime('now') WHERE user_id = ?",
    )
    .bind(currentPeriodEnd, userId)
    .run();

  await db
    .prepare(
      "UPDATE gifts SET status = 'claimed', claimed_user_id = ?, claimed_at = datetime('now') WHERE id = ?",
    )
    .bind(userId, gift.id)
    .run();
}

export interface NewAccount {
  email: string;
  name: string;
  country: "BR" | "INTL";
  /** Hash PBKDF2, ou um valor inutilizável para conta só-OAuth. */
  passwordHash: string;
  emailVerified: boolean;
  avatarUrl?: string | null;
}

export async function createAccount(
  db: D1Database,
  account: NewAccount,
): Promise<string> {
  const userId = crypto.randomUUID();
  await db
    .prepare(
      "INSERT INTO users (id, email, password_hash, full_name, country, email_verified, avatar_url) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(
      userId,
      account.email,
      account.passwordHash,
      account.name,
      account.country,
      account.emailVerified ? 1 : 0,
      account.avatarUrl ?? null,
    )
    .run();

  // Token de licença (VECTORA_TOKEN) — recuperável a qualquer momento pelo
  // dashboard (GET /license/token/reveal), identifica a conta e o plano
  // ativo (free ou pro) pro app local. Toda conta recebe um, mesmo Free.
  const rawToken = randomToken();
  const tokenHash = await sha256Hex(rawToken);
  await db
    .prepare(
      "INSERT INTO tokens (id, user_id, token, token_hash) VALUES (?, ?, ?, ?)",
    )
    .bind(crypto.randomUUID(), userId, rawToken, tokenHash)
    .run();

  await db
    .prepare(
      "INSERT INTO subscriptions (id, user_id, tier, status, currency, trial_ends_at) VALUES (?, ?, 'free', 'active', ?, NULL)",
    )
    .bind(crypto.randomUUID(), userId, account.country === "BR" ? "BRL" : "USD")
    .run();

  await applyPendingGift(db, userId, account.email);
  return userId;
}

/** Token de licença atual da conta, regenerando a linha legada sem raw. */
export async function ensureVectoraToken(
  db: D1Database,
  userId: string,
): Promise<string | null> {
  const row = await db
    .prepare("SELECT token FROM tokens WHERE user_id = ?")
    .bind(userId)
    .first<{ token: string | null }>();
  if (!row) return null;
  if (row.token) return row.token;
  const raw = randomToken();
  await db
    .prepare("UPDATE tokens SET token = ?, token_hash = ? WHERE user_id = ?")
    .bind(raw, await sha256Hex(raw), userId)
    .run();
  return raw;
}
