import { env } from "cloudflare:test";
import { describe, expect, it, vi, afterEach } from "vitest";
import { waitlist } from "../../src/waitlist/routes";

afterEach(() => {
  vi.unstubAllGlobals();
});

function mockResendFetch() {
  return vi.fn(async () => new Response(JSON.stringify({})));
}

describe("POST /waitlist", () => {
  it("is idempotent for a duplicate email", async () => {
    vi.stubGlobal("fetch", mockResendFetch());
    const emailAddr = `${crypto.randomUUID()}@example.com`;
    const body = { email: emailAddr, turnstileToken: "test-token" };
    const first = await waitlist.request(
      "/",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
      env,
    );
    expect(first.status).toBe(200);

    const second = await waitlist.request(
      "/",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
      env,
    );
    expect(second.status).toBe(200);

    const row = await env.DB.prepare(
      "SELECT COUNT(*) as count FROM waitlist WHERE email = ?",
    )
      .bind(emailAddr)
      .first<{ count: number }>();
    expect(row?.count).toBe(1);
  });

  it("rejects an invalid email and a missing turnstile token", async () => {
    const res = await waitlist.request(
      "/",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "not-an-email",
          turnstileToken: "test-token",
        }),
      },
      env,
    );
    expect(res.status).toBe(400);

    const noTurnstile = await waitlist.request(
      "/",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "a@b.com" }),
      },
      env,
    );
    expect(noTurnstile.status).toBe(400);
  });

  it("rejects a failed turnstile verification", async () => {
    const customEnv = { ...env, TURNSTILE_SECRET_KEY: "test-secret" };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ success: false }))),
    );

    const res = await waitlist.request(
      "/",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "a@b.com", turnstileToken: "bad" }),
      },
      customEnv as never,
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "turnstile_failed" });
  });
});
