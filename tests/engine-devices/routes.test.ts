import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { createSession } from "../../src/auth/session";
import { engineDevices } from "../../src/engine-devices/routes";

async function user() {
  const id = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO users (id,email,password_hash,full_name,role) VALUES (?,?,?,?,?)",
  )
    .bind(id, `${id}@example.com`, "test", "Pessoa", "user")
    .run();
  return (await createSession(env.DB, id)).token;
}

async function key() {
  const pair = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  );
  const jwk = (await crypto.subtle.exportKey(
    "jwk",
    (pair as CryptoKeyPair).publicKey,
  )) as JsonWebKey;
  return { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y };
}

function request(token: string, path: string, method = "GET", body?: unknown) {
  return engineDevices.request(
    path,
    {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
    env,
  );
}

describe("Engine device registry", () => {
  it("enrolls, isolates and permanently revokes devices", async () => {
    const a = await user(),
      b = await user(),
      id = crypto.randomUUID();
    const body = { id, publicKey: await key(), name: "Laptop" };
    expect((await request(a, "/", "POST", body)).status).toBe(201);
    expect((await request(a, "/", "POST", body)).status).toBe(409);
    expect((await request(b, `/${id}`, "DELETE")).status).toBe(404);
    expect((await request(a, `/${id}`, "DELETE")).status).toBe(200);
    const list = (await (await request(a, "/")).json()) as {
      devices: { revoked_ms: number | null }[];
    };
    expect(list.devices[0]?.revoked_ms).toBeTypeOf("number");
    expect((await request(a, "/", "POST", body)).status).toBe(409);
    expect(
      ((await (await request(b, "/")).json()) as { devices: unknown[] })
        .devices,
    ).toEqual([]);
  });
  it("rejects invalid keys and unauthenticated access", async () => {
    const token = await user();
    expect(
      (
        await request(token, "/", "POST", {
          id: crypto.randomUUID(),
          publicKey: { kty: "EC" },
          name: "bad",
        })
      ).status,
    ).toBe(400);
    expect((await request("invalid", "/")).status).toBe(401);
  });
});

it("mounts device routes without a trailing slash", async () => {
  const { servicesApp } = await import("../../src/index");
  const token = await user();
  const response = await servicesApp.request(
    "/engine-devices",
    {
      headers: { Authorization: `Bearer ${token}` },
    },
    env,
  );
  expect(response.status).toBe(200);
});

it("verifies proof once and rejects revoked devices", async () => {
  const token = await user();
  const id = crypto.randomUUID();
  const pair = (await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const jwk = (await crypto.subtle.exportKey(
    "jwk",
    pair.publicKey,
  )) as JsonWebKey;
  const publicKey = { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y };
  expect(
    (await request(token, "/", "POST", { id, publicKey, name: "Device" }))
      .status,
  ).toBe(201);
  const challenge = (await (
    await request(token, `/${id}/challenge`, "POST")
  ).json()) as { nonce: string; message: string };
  const signature = new Uint8Array(
    await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      pair.privateKey,
      new TextEncoder().encode(challenge.message),
    ),
  );
  const encoded = btoa(String.fromCharCode(...signature))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  const body = { nonce: challenge.nonce, signature: encoded };
  const verify = async () =>
    engineDevices.request(
      `/${id}/verify`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "Content-Length": String(JSON.stringify(body).length),
        },
        body: JSON.stringify(body),
      },
      env,
    );
  expect((await verify()).status).toBe(200);
  expect((await verify()).status).toBe(409);
  expect((await request(token, `/${id}`, "DELETE")).status).toBe(200);
  expect((await request(token, `/${id}/challenge`, "POST")).status).toBe(404);
});
