import { describe, expect, it } from "vitest";
import {
  CONTRACT_VERSIONS,
  CallbackSchema,
  CommandAckSchema,
  CommandEnvelopeSchema,
  DevicePairingSchema,
  EntitlementSchema,
  EventEnvelopeSchema,
  JobSchema,
  PrincipalSchema,
  REMOTE_OPERATIONS,
  RemoteSessionSchema,
  canTransition,
  cursorAction,
  evaluateEntitlement,
  jobIdempotencyKey,
  negotiateMajor,
  pairingState,
} from "../../src/contracts";
import * as fx from "./fixtures";

describe("fixtures v1 continuam válidos", () => {
  it.each([
    ["principal de conta", PrincipalSchema, fx.accountPrincipal],
    ["principal de dispositivo", PrincipalSchema, fx.devicePrincipal],
    ["entitlement", EntitlementSchema, fx.entitlement],
    ["pareamento", DevicePairingSchema, fx.pairing],
    ["comando", CommandEnvelopeSchema, fx.command],
    ["confirmação", CommandAckSchema, fx.ack],
    ["evento", EventEnvelopeSchema, fx.event],
    ["job", JobSchema, fx.job],
    ["callback", CallbackSchema, fx.callback],
    ["sessão remota", RemoteSessionSchema, fx.session],
  ])("%s", (_name, schema, payload) => {
    expect(schema.safeParse(payload).success).toBe(true);
  });
});

describe("os contratos recusam entrada malformada", () => {
  it.each([
    ["campo desconhecido", { ...fx.entitlement, extra: 1 }],
    ["versão de schema errada", { ...fx.entitlement, schemaVersion: 2 }],
    ["status inválido", { ...fx.entitlement, status: "gold" }],
    ["revisão negativa", { ...fx.entitlement, revision: -1 }],
    ["data fora do formato", { ...fx.entitlement, validUntil: "amanhã" }],
    ["id com caractere de caminho", { ...fx.entitlement, accountId: "../x" }],
    ["id vazio", { ...fx.entitlement, accountId: "" }],
  ])("entitlement: %s", (_name, payload) => {
    expect(EntitlementSchema.safeParse(payload).success).toBe(false);
  });

  it("comando só aceita operação da lista positiva", () => {
    expect(REMOTE_OPERATIONS).toContain("hitl.decide");
    for (const operation of ["fs.write", "terminal.run", "http.proxy", ""]) {
      expect(
        CommandEnvelopeSchema.safeParse({ ...fx.command, operation }).success,
      ).toBe(false);
    }
  });

  it("comando sem validade, sem dispositivo ou com revisão inválida é recusado", () => {
    const { expiresAt: _a, ...semValidade } = fx.command;
    const { deviceId: _b, ...semDispositivo } = fx.command;
    expect(CommandEnvelopeSchema.safeParse(semValidade).success).toBe(false);
    expect(CommandEnvelopeSchema.safeParse(semDispositivo).success).toBe(false);
    expect(
      CommandEnvelopeSchema.safeParse({ ...fx.command, expectedRevision: 1.5 })
        .success,
    ).toBe(false);
  });

  it("principal desconhecido, vazio ou sem tipo é recusado", () => {
    for (const bad of [
      {},
      { kind: "root", accountId: "a" },
      { kind: "device", deviceId: "d" },
      null,
    ]) {
      expect(PrincipalSchema.safeParse(bad).success).toBe(false);
    }
  });

  it("evento exige sequência inteira e não negativa", () => {
    for (const sequence of [-1, 1.5, "1"]) {
      expect(
        EventEnvelopeSchema.safeParse({ ...fx.event, sequence }).success,
      ).toBe(false);
    }
  });

  it("callback de sucesso exige o texto e o de falha exige o erro", () => {
    expect(
      CallbackSchema.safeParse({ ...fx.callback, reviewText: undefined })
        .success,
    ).toBe(false);
    expect(
      CallbackSchema.safeParse({
        schemaVersion: 1,
        jobId: "job_01",
        status: "failed",
      }).success,
    ).toBe(false);
    expect(
      CallbackSchema.safeParse({
        schemaVersion: 1,
        jobId: "job_01",
        status: "failed",
        error: "modelo indisponível",
      }).success,
    ).toBe(true);
  });

  it("texto de revisão acima do limite é recusado", () => {
    expect(
      CallbackSchema.safeParse({
        ...fx.callback,
        reviewText: "x".repeat(70_000),
      }).success,
    ).toBe(false);
  });

  it("job com tentativas acima do máximo é recusado", () => {
    expect(
      JobSchema.safeParse({ ...fx.job, attempts: 4, maxAttempts: 3 }).success,
    ).toBe(false);
    expect(JobSchema.safeParse({ ...fx.job, maxAttempts: 0 }).success).toBe(
      false,
    );
  });
});

describe("negociação de versão", () => {
  it("escolhe a maior versão maior em comum", () => {
    expect(negotiateMajor({ min: 1, max: 3 }, { min: 2, max: 4 })).toBe(3);
    expect(negotiateMajor({ min: 1, max: 1 }, { min: 1, max: 1 })).toBe(1);
  });

  it("devolve null quando as faixas não se cruzam ou são inválidas", () => {
    expect(negotiateMajor({ min: 1, max: 1 }, { min: 2, max: 3 })).toBeNull();
    expect(negotiateMajor({ min: 3, max: 1 }, { min: 1, max: 3 })).toBeNull();
    expect(negotiateMajor({ min: 0, max: 0 }, { min: 0, max: 0 })).toBeNull();
  });

  it("todo contrato publicado declara faixa mínima e máxima coerente", () => {
    for (const [name, range] of Object.entries(CONTRACT_VERSIONS)) {
      expect(range.min, name).toBeGreaterThanOrEqual(1);
      expect(range.max, name).toBeGreaterThanOrEqual(range.min);
    }
  });
});

describe("evaluateEntitlement", () => {
  const at = (iso: string) => new Date(iso);

  it("libera dentro da validade e do recurso pedido", () => {
    expect(
      evaluateEntitlement(fx.entitlement, "remote_relay", at(fx.NOW)),
    ).toEqual({ allowed: true });
  });

  it.each([
    [
      "antes da vigência",
      { ...fx.entitlement, validFrom: "2026-12-01T00:00:00.000Z" },
      "not_yet_valid",
    ],
    [
      "expirado",
      { ...fx.entitlement, validUntil: "2026-11-01T00:00:00.000Z" },
      "expired",
    ],
    ["revogado", { ...fx.entitlement, status: "revoked" }, "revoked"],
    ["suspenso", { ...fx.entitlement, status: "suspended" }, "suspended"],
    [
      "recurso diferente",
      { ...fx.entitlement, feature: "gha_bot" },
      "wrong_feature",
    ],
  ])("nega: %s", (_name, ent, reason) => {
    expect(
      evaluateEntitlement(ent as never, "remote_relay", at(fx.NOW)),
    ).toEqual({ allowed: false, reason });
  });

  it("nega quando não há entitlement e quando o relógio é inválido", () => {
    expect(evaluateEntitlement(null, "remote_relay", at(fx.NOW))).toEqual({
      allowed: false,
      reason: "missing",
    });
    expect(
      evaluateEntitlement(fx.entitlement, "remote_relay", new Date("x")),
    ).toEqual({ allowed: false, reason: "invalid_clock" });
  });

  it("a borda final da validade já está expirada", () => {
    expect(
      evaluateEntitlement(
        fx.entitlement,
        "remote_relay",
        at(fx.entitlement.validUntil),
      ),
    ).toEqual({ allowed: false, reason: "expired" });
  });
});

describe("pairingState", () => {
  it("distingue ativo, expirado e revogado, com a revogação vencendo", () => {
    const later = new Date("2028-01-01T00:00:00.000Z");
    const revoked = { ...fx.pairing, revokedAt: "2026-11-02T00:00:00.000Z" };
    expect(pairingState(fx.pairing, new Date(fx.NOW))).toBe("active");
    expect(pairingState(fx.pairing, later)).toBe("expired");
    expect(pairingState(revoked, new Date(fx.NOW))).toBe("revoked");
    expect(pairingState(revoked, later)).toBe("revoked");
  });
});

describe("máquina de estados do job", () => {
  it("permite o caminho feliz e cancelamento ou expiração antes do fim", () => {
    expect(canTransition("pending", "running")).toBe(true);
    expect(canTransition("running", "succeeded")).toBe(true);
    expect(canTransition("running", "failed")).toBe(true);
    expect(canTransition("pending", "cancelled")).toBe(true);
    expect(canTransition("running", "cancelled")).toBe(true);
    expect(canTransition("pending", "expired")).toBe(true);
  });

  it("estados finais não mudam e não se volta atrás", () => {
    const all = [
      "pending",
      "running",
      "succeeded",
      "failed",
      "cancelled",
      "expired",
    ] as const;
    for (const final of [
      "succeeded",
      "failed",
      "cancelled",
      "expired",
    ] as const) {
      for (const next of all) {
        expect(canTransition(final, next), `${final}->${next}`).toBe(false);
      }
    }
    expect(canTransition("running", "pending")).toBe(false);
    expect(canTransition("pending", "succeeded")).toBe(false);
  });
});

describe("jobIdempotencyKey", () => {
  it("é estável e ignora a caixa do repositório e do commit", () => {
    const a = jobIdempotencyKey({
      repository: "Vectora-LTDA/Vectora",
      pullRequest: 12,
      commitSha: "ABCDEF0",
    });
    const b = jobIdempotencyKey({
      repository: "vectora-ltda/vectora",
      pullRequest: 12,
      commitSha: "abcdef0",
    });
    expect(a).toBe(b);
    expect(a).toBe("review:vectora-ltda/vectora:12:abcdef0");
  });

  it("recusa repositório, PR ou commit inválidos", () => {
    expect(() =>
      jobIdempotencyKey({
        repository: "sem-barra",
        pullRequest: 1,
        commitSha: "abc1234",
      }),
    ).toThrow();
    expect(() =>
      jobIdempotencyKey({
        repository: "a/b",
        pullRequest: 0,
        commitSha: "abc1234",
      }),
    ).toThrow();
    expect(() =>
      jobIdempotencyKey({
        repository: "a/b",
        pullRequest: 1,
        commitSha: "zzz",
      }),
    ).toThrow();
  });
});

describe("cursorAction", () => {
  it("retoma com o cursor disponível e pede snapshot quando ele já saiu", () => {
    expect(cursorAction({ cursor: 10, firstAvailable: 5, latest: 20 })).toBe(
      "resume",
    );
    expect(cursorAction({ cursor: 20, firstAvailable: 5, latest: 20 })).toBe(
      "resume",
    );
    expect(cursorAction({ cursor: 3, firstAvailable: 5, latest: 20 })).toBe(
      "snapshot",
    );
  });

  it("recusa cursor do futuro ou valores inválidos", () => {
    expect(cursorAction({ cursor: 25, firstAvailable: 5, latest: 20 })).toBe(
      "invalid",
    );
    expect(cursorAction({ cursor: -1, firstAvailable: 5, latest: 20 })).toBe(
      "invalid",
    );
    expect(cursorAction({ cursor: 1.5, firstAvailable: 5, latest: 20 })).toBe(
      "invalid",
    );
  });
});
