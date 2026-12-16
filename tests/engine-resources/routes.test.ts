import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { createSession } from "../../src/auth/session";
import { engineResources } from "../../src/engine-resources/routes";
import { createOrganization } from "../../src/organizations/store";

async function user() {
  const id = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO users (id,email,password_hash,full_name,role) VALUES (?,?,?,?,?)",
  )
    .bind(id, `${id}@example.com`, "test", "Pessoa", "user")
    .run();
  return { id, token: (await createSession(env.DB, id)).token };
}

async function put(
  token: string,
  path: string,
  revision: number,
  text: string,
) {
  const bytes = new TextEncoder().encode(text);
  const hash = Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
  return engineResources.request(
    path,
    {
      method: "PUT",
      body: text,
      headers: {
        Authorization: `Bearer ${token}`,
        "x-expected-revision": String(revision),
        "x-content-sha256": hash,
      },
    },
    env,
  );
}

function get(token: string, path: string) {
  return engineResources.request(
    path,
    { headers: { Authorization: `Bearer ${token}` } },
    env,
  );
}

describe("Engine resource revisions", () => {
  it("isolates accounts, preserves revisions and records deletion", async () => {
    const a = await user(),
      b = await user();
    const path = "/account/skills/example";
    expect((await put(a.token, path, 0, "ciphertext")).status).toBe(201);
    expect((await get(b.token, path)).status).toBe(404);
    expect(await (await get(a.token, path)).text()).toBe("ciphertext");
    expect((await put(a.token, path, 0, "stale")).status).toBe(409);
    const deleted = await engineResources.request(
      path,
      {
        method: "DELETE",
        headers: {
          Authorization: `Bearer ${a.token}`,
          "x-expected-revision": "1",
        },
      },
      env,
    );
    expect(deleted.status).toBe(201);
    expect((await get(a.token, path)).status).toBe(404);
    expect(await (await get(a.token, path + "?revision=1")).text()).toBe(
      "ciphertext",
    );
  });

  it("allows only one concurrent revision and rejects invalid checksums", async () => {
    const a = await user(),
      path = "/account/mcp/server";
    const responses = await Promise.all([
      put(a.token, path, 0, "one"),
      put(a.token, path, 0, "two"),
    ]);
    expect(responses.map((r) => r.status).sort()).toEqual([201, 409]);
    const bad = await engineResources.request(
      path,
      {
        method: "PUT",
        body: "bad",
        headers: {
          Authorization: `Bearer ${a.token}`,
          "x-expected-revision": "1",
          "x-content-sha256": "wrong",
        },
      },
      env,
    );
    expect(bad.status).toBe(400);
  });

  it("requires organization membership and denies other accounts", async () => {
    const a = await user(),
      b = await user();
    const org = await createOrganization(env.DB, a.id, "Test");
    const path = `/${org.id}/memory-buckets/data`;
    expect((await put(a.token, path, 0, "data")).status).toBe(201);
    expect((await get(b.token, path)).status).toBe(403);
    expect((await put(b.token, path, 1, "other")).status).toBe(403);
    expect((await engineResources.request(path, {}, env)).status).toBe(401);
  });
});
