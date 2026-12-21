import { describe, it, expect } from "vitest";
import { env, SELF } from "cloudflare:test";
import { sha256Hex } from "../../src/auth/session";

async function makeProVectoraToken(): Promise<string> {
  const userId = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO users (id, email, password_hash) VALUES (?, ?, ?)",
  )
    .bind(userId, `${userId}@example.com`, "pbkdf2$1$AA==$AA==")
    .run();
  await env.DB.prepare(
    "INSERT INTO subscriptions (id, user_id, tier, status, currency) VALUES (?, ?, 'pro', 'active', 'BRL')",
  )
    .bind(crypto.randomUUID(), userId)
    .run();
  const token = `vectora-token-${userId}`;
  await env.DB.prepare(
    "INSERT INTO tokens (id, user_id, token, token_hash) VALUES (?, ?, ?, ?)",
  )
    .bind(crypto.randomUUID(), userId, token, await sha256Hex(token))
    .run();
  return token;
}

async function register(
  fingerprint: string,
  vectora_token?: string,
): Promise<Response> {
  vectora_token ??= await makeProVectoraToken();
  return SELF.fetch("https://gateway.vectora.chat/register", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "CF-Connecting-IP": crypto.randomUUID(),
    },
    body: JSON.stringify({ fingerprint, vectora_token }),
  });
}

// Testes que só passam pelo Worker (sem tocar Durable Object) — rodam em todos OS.
describe("POST /register", () => {
  it("retorna token e subdomínio pra request autenticado com o token de licença Pro", async () => {
    const res = await register("fp-test");
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      token: string;
      subdomain: string;
      websocket_url: string;
      connector_secret: string;
    };
    expect(data.token).toMatch(/^[a-z0-9]{10}$/);
    expect(data.subdomain).toBe(`${data.token}.vectora.chat`);
    expect(data.websocket_url).toBe(
      `wss://gateway.vectora.chat/ws/${data.token}`,
    );
    expect(data.connector_secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it("retorna 400 sem vectora_token (nenhum segredo de app é aceito no lugar)", async () => {
    const res = await SELF.fetch("https://gateway.vectora.chat/register", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer qualquer-segredo-legado",
      },
      body: JSON.stringify({ fingerprint: "fp-test" }),
    });
    expect(res.status).toBe(400);
  });

  it("retorna 403 com vectora_token inválido", async () => {
    const res = await register("fp-test", "vectora-token-que-nao-existe");
    expect(res.status).toBe(403);
  });

  it("duas instalações diferentes com tokens de licença Pro autenticam", async () => {
    const first = await register("fp-installation-1");
    const second = await register("fp-installation-2");
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
  });

  it("retorna 400 para body malformado", async () => {
    const res = await SELF.fetch("https://gateway.vectora.chat/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "not-json",
    });
    expect(res.status).toBe(400);
  });

  it("retorna 400 quando falta fingerprint", async () => {
    const res = await SELF.fetch("https://gateway.vectora.chat/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ vectora_token: await makeProVectoraToken() }),
    });
    expect(res.status).toBe(400);
  });
});

// Verificação de payload é feita no Worker antes de criar o DO — sem SQLite.
describe("webhook — verificação de payload (Worker-level)", () => {
  it("retorna 413 para payload com content-length acima de 5MB", async () => {
    const res = await SELF.fetch("https://abc123.vectora.chat/webhooks/test", {
      method: "POST",
      headers: { "content-length": String(5 * 1024 * 1024 + 1) },
    });
    expect(res.status).toBe(413);
  });
});

// Guard clauses antes de tocar o Durable Object (sem SQLite, roda em todos OS).
describe("guard clauses (Worker-level, antes do DO)", () => {
  it("GET /ws/ sem token → 400", async () => {
    const res = await SELF.fetch("https://gateway.vectora.chat/ws/");
    expect(res.status).toBe(400);
  });

  it("GET /ws/{token} sem Upgrade: websocket → 426", async () => {
    const res = await SELF.fetch("https://gateway.vectora.chat/ws/abc123");
    expect(res.status).toBe(426);
  });

  it("GET /health/ sem token → 400", async () => {
    const res = await SELF.fetch("https://gateway.vectora.chat/health/");
    expect(res.status).toBe(400);
  });

  it("DELETE /gateway/session/ sem token → 400", async () => {
    const res = await SELF.fetch(
      "https://gateway.vectora.chat/gateway/session/",
      { method: "DELETE" },
    );
    expect(res.status).toBe(400);
  });

  it("rota desconhecida → 404", async () => {
    const res = await SELF.fetch("https://gateway.vectora.chat/nope");
    expect(res.status).toBe(404);
  });
});

describe("POST /oauth/token (device flow store)", () => {
  it("rejeita sem o secret certo, body malformado, e campos faltando", async () => {
    const unauthorized = await SELF.fetch(
      "https://gateway.vectora.chat/oauth/token",
      { method: "POST", body: "{}" },
    );
    expect(unauthorized.status).toBe(401);

    const badJson = await SELF.fetch(
      "https://gateway.vectora.chat/oauth/token",
      {
        method: "POST",
        headers: { Authorization: "Bearer test-oauth-secret" },
        body: "not-json",
      },
    );
    expect(badJson.status).toBe(400);

    const missingFields = await SELF.fetch(
      "https://gateway.vectora.chat/oauth/token",
      {
        method: "POST",
        headers: {
          Authorization: "Bearer test-oauth-secret",
          "Content-Type": "application/json",
        },
        body: "{}",
      },
    );
    expect(missingFields.status).toBe(400);
  });

  it("armazena o token e o poll subsequente encontra e consome (uso único)", async () => {
    const store = await SELF.fetch("https://gateway.vectora.chat/oauth/token", {
      method: "POST",
      headers: {
        Authorization: "Bearer test-oauth-secret",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ state: "state-1", token: "device-token" }),
    });
    expect(store.status).toBe(200);

    const poll = await SELF.fetch(
      "https://gateway.vectora.chat/oauth/token/state-1",
      { headers: { Authorization: "Bearer test-oauth-secret" } },
    );
    expect(poll.status).toBe(200);
    expect(await poll.json()).toEqual({ token: "device-token" });

    // Consumido — segunda consulta não encontra mais (202 pending).
    const pollAgain = await SELF.fetch(
      "https://gateway.vectora.chat/oauth/token/state-1",
      { headers: { Authorization: "Bearer test-oauth-secret" } },
    );
    expect(pollAgain.status).toBe(202);
  });

  it("poll rejeita sem o secret certo", async () => {
    const res = await SELF.fetch(
      "https://gateway.vectora.chat/oauth/token/never-stored",
    );
    expect(res.status).toBe(401);
  });
});

// Testes que criam Durable Object (SQLite no disco). Em Windows, workerd não
// libera o lock do arquivo SQLite antes do cleanup do isolated storage (EBUSY).
// Passam em CI (Linux/Ubuntu). Referência: https://developers.cloudflare.com/workers/testing/vitest-integration/known-issues/#isolated-storage
const itDO = env.TEST_IS_WINDOWS === "1" ? it.skip : it;

describe("GET /health/{token}", () => {
  itDO(
    "exige acesso Pro e retorna connected=false para sessão registrada",
    async () => {
      const registration = await register("fp-health-pro");
      const { token } = (await registration.json()) as { token: string };
      const res = await SELF.fetch(
        `https://gateway.vectora.chat/health/${token}`,
      );
      expect(res.status).toBe(200);
      const data = (await res.json()) as { connected: boolean; queued: number };
      expect(data.connected).toBe(false);
      expect(data.queued).toBe(0);
    },
  );
});

describe("DELETE /gateway/session/{token}", () => {
  itDO("retorna 200 ao revogar token existente", async () => {
    const registration = await register("fp-revoke-pro");
    const { token } = (await registration.json()) as { token: string };
    const res = await SELF.fetch(
      `https://gateway.vectora.chat/gateway/session/${token}`,
      {
        method: "DELETE",
      },
    );
    expect(res.status).toBe(200);
  });
});

describe("webhook via subdomínio (Durable Object)", () => {
  itDO(
    "retorna 202 quando backend está offline (sem WebSocket ativo)",
    async () => {
      const registration = await register("fp-webhook-pro");
      const { token } = (await registration.json()) as { token: string };
      const res = await SELF.fetch(
        `https://${token}.vectora.chat/webhooks/github`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-GitHub-Event": "push",
          },
          body: JSON.stringify({ ref: "refs/heads/main" }),
        },
      );
      expect(res.status).toBe(202);
    },
  );
});

describe("achado de segurança: rotas de controle (_health/_revoke) não são alcançáveis direto pelo subdomínio", () => {
  itDO(
    "GET direto em {token}.vectora.chat/_health não devolve o JSON de status — cai como request tunelado comum (202, sem client conectado)",
    async () => {
      const registration = await register("fp-health-private");
      const { token } = (await registration.json()) as { token: string };
      const res = await SELF.fetch(`https://${token}.vectora.chat/_health`);
      expect(res.status).toBe(202);
    },
  );

  itDO(
    "DELETE direto em {token}.vectora.chat/_revoke não revoga a sessão — cai como request tunelado comum",
    async () => {
      const registration = await register("fp-revoke-private");
      const { token } = (await registration.json()) as { token: string };
      const res = await SELF.fetch(`https://${token}.vectora.chat/_revoke`, {
        method: "DELETE",
      });
      // Nunca o 200 estruturado de handleRevoke — sem client conectado,
      // forwardToLocal enfileira (202) em vez de aceitar como comando.
      expect(res.status).toBe(202);
    },
  );

  itDO(
    "a rota oficial gateway.vectora.chat/health/{token} continua funcionando normalmente",
    async () => {
      const registration = await register("fp-health-official");
      const { token } = (await registration.json()) as { token: string };
      const res = await SELF.fetch(
        `https://gateway.vectora.chat/health/${token}`,
      );
      expect(res.status).toBe(200);
      const data = (await res.json()) as { connected: boolean };
      expect(data.connected).toBe(false);
    },
  );
});

describe("achado de segurança: WebSocket exige o connector_secret quando um já foi emitido", () => {
  itDO(
    "abrir /ws/{token} sem Authorization, depois de /register já ter emitido um secret → 401",
    async () => {
      const registration = await register("fp-ws-sem-secret");
      const { token } = (await registration.json()) as { token: string };

      const res = await SELF.fetch(`https://gateway.vectora.chat/ws/${token}`, {
        headers: { Upgrade: "websocket" },
      });
      expect(res.status).toBe(401);
    },
  );

  itDO("abrir /ws/{token} com Authorization errado → 401", async () => {
    const registration = await register("fp-ws-secret-errado");
    const { token } = (await registration.json()) as { token: string };

    const res = await SELF.fetch(`https://gateway.vectora.chat/ws/${token}`, {
      headers: {
        Upgrade: "websocket",
        Authorization: "Bearer secret-que-nao-e-o-certo",
      },
    });
    expect(res.status).toBe(401);
  });

  itDO(
    "abrir /ws/{token} com o connector_secret certo → aceita o upgrade (par de acerto)",
    async () => {
      const registration = await register("fp-ws-secret-certo");
      const { token, connector_secret } = (await registration.json()) as {
        token: string;
        connector_secret: string;
      };

      const res = await SELF.fetch(`https://gateway.vectora.chat/ws/${token}`, {
        headers: {
          Upgrade: "websocket",
          Authorization: `Bearer ${connector_secret}`,
        },
      });
      expect(res.status).toBe(101);
    },
  );

  itDO(
    "sem /register prévio (secretHash nunca setado) — upgrade rejeitado mesmo sem Authorization",
    async () => {
      const res = await SELF.fetch(
        "https://gateway.vectora.chat/ws/token-nunca-registrado",
        { headers: { Upgrade: "websocket" } },
      );
      expect(res.status).toBe(403);
    },
  );

  itDO(
    "sem /register prévio (secretHash nunca setado) — upgrade rejeitado mesmo com Authorization presente",
    async () => {
      const res = await SELF.fetch(
        "https://gateway.vectora.chat/ws/outro-token-nunca-registrado",
        {
          headers: {
            Upgrade: "websocket",
            Authorization: "Bearer qualquer-coisa",
          },
        },
      );
      expect(res.status).toBe(403);
    },
  );

  itDO(
    "trocar o secret via novo /register fecha a conexão WS ativa (secret comprometido não continua autenticado)",
    async () => {
      const vectoraToken = await makeProVectoraToken();
      const register1 = await register("fp-rotacao-secret", vectoraToken);
      const { token, connector_secret: secret1 } = (await register1.json()) as {
        token: string;
        connector_secret: string;
      };

      const ws1 = await SELF.fetch(`https://gateway.vectora.chat/ws/${token}`, {
        headers: { Upgrade: "websocket", Authorization: `Bearer ${secret1}` },
      });
      expect(ws1.status).toBe(101);
      ws1.webSocket!.accept();

      const closed = new Promise<void>((resolve) => {
        ws1.webSocket!.addEventListener("close", () => resolve());
      });

      // Novo /register — mesmo fingerprint (token determinístico), secret NOVO.
      const register2 = await register("fp-rotacao-secret", vectoraToken);
      const { connector_secret: secret2 } = (await register2.json()) as {
        connector_secret: string;
      };
      expect(secret2).not.toBe(secret1);

      await closed;

      const wsOld = await SELF.fetch(
        `https://gateway.vectora.chat/ws/${token}`,
        {
          headers: { Upgrade: "websocket", Authorization: `Bearer ${secret1}` },
        },
      );
      expect(wsOld.status).toBe(401);

      const wsNew = await SELF.fetch(
        `https://gateway.vectora.chat/ws/${token}`,
        {
          headers: { Upgrade: "websocket", Authorization: `Bearer ${secret2}` },
        },
      );
      expect(wsNew.status).toBe(101);
    },
  );
});

describe("operações do gateway", () => {
  itDO(
    "expira a fila pelo item mais antigo e persiste a revogação",
    async () => {
      const registration = await register("fp-operations");
      const { token } = (await registration.json()) as { token: string };
      const stub = env.GATEWAY_SESSION.get(
        env.GATEWAY_SESSION.idFromName(token),
      );
      const base = `https://${token}.vectora.chat`;
      expect((await SELF.fetch(base + "/test?query=preserved")).status).toBe(
        202,
      );
      expect((await SELF.fetch(base + "/test?second=1")).status).toBe(202);
      const internal = {
        "X-Vectora-Internal": "Bearer test-internal-secret-worker-only",
      };
      const { runInDurableObject, runDurableObjectAlarm } =
        await import("cloudflare:test");
      await runInDurableObject(stub, async (instance, state) => {
        const queue =
          (await state.storage.get<Array<{ path: string; enqueuedAt: number }>>(
            "queue",
          ))!;
        expect(queue[0]?.path).toBe("/test?query=preserved");
        queue[0]!.enqueuedAt = Date.now() - 700_000;
        (instance as unknown as { queue: typeof queue }).queue = queue;
        await state.storage.put("queue", queue);
      });
      expect(await runDurableObjectAlarm(stub)).toBe(true);
      await runInDurableObject(stub, async (_instance, state) => {
        const queue = (await state.storage.get<unknown[]>("queue"))!;
        expect(queue).toHaveLength(1);
        expect(await state.storage.getAlarm()).not.toBeNull();
      });
      const ops = await stub.fetch(
        new Request("https://gateway.vectora.chat/_operations", {
          headers: internal,
        }),
      );
      const body = await ops.json<{
        operations: { counts: Record<string, number> };
        queued: number;
      }>();
      expect(body.queued).toBe(1);
      expect(body.operations.counts.expired).toBe(1);
      expect(body.operations.counts.queued).toBe(2);
      expect(
        (
          await stub.fetch(
            new Request("https://gateway.vectora.chat/_revoke", {
              method: "DELETE",
              headers: internal,
            }),
          )
        ).status,
      ).toBe(200);
      await runInDurableObject(stub, async (_instance, state) => {
        expect(await state.storage.get("queue")).toEqual([]);
        expect(await state.storage.getAlarm()).toBeNull();
      });
    },
  );

  itDO("não expõe contadores pela rota pública", async () => {
    const registration = await register("fp-operations-private");
    const { token } = (await registration.json()) as { token: string };
    const res = await SELF.fetch(`https://${token}.vectora.chat/_operations`);
    expect(res.status).toBe(202);
    const health = await SELF.fetch(
      `https://gateway.vectora.chat/health/${token}`,
    );
    const body = await health.json<Record<string, unknown>>();
    expect(body).not.toHaveProperty("operations");
  });
});
