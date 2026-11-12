/** waitlist/ — inscrição pública na lista de espera, protegida por Turnstile. */
import { Hono } from "hono";
import type { Env } from "../gateway/types";
import { verifyTurnstile } from "../lib/turnstile";
import { waitlistJoinedHtml } from "../lib/email";
import { enqueueEmail } from "../lib/queue";

export const waitlist = new Hono<{ Bindings: Env }>();

waitlist.post("/", async (c) => {
  const body = await c.req.json<{
    email?: string;
    source?: string;
    turnstileToken?: string;
  }>();

  if (!body.email || !body.email.includes("@")) {
    return c.json({ error: "invalid_email" }, 400);
  }
  if (!body.turnstileToken) return c.json({ error: "turnstile_required" }, 400);

  const turnstile = await verifyTurnstile(
    body.turnstileToken,
    c.env.TURNSTILE_SECRET_KEY,
    c.req.header("cf-connecting-ip"),
  );
  if (!turnstile.success) return c.json({ error: "turnstile_failed" }, 400);

  try {
    await c.env.DB.prepare(
      "INSERT INTO waitlist (id, email, source) VALUES (?, ?, ?)",
    )
      .bind(crypto.randomUUID(), body.email.toLowerCase(), body.source ?? null)
      .run();

    await enqueueEmail(c.env, {
      to: body.email,
      subject: "Você está na lista — Vectora",
      html: waitlistJoinedHtml(),
    });
  } catch {
    // já cadastrado (email UNIQUE) — idempotente do ponto de vista do
    // usuário, não é erro visível.
  }

  return c.json({ ok: true });
});
