import { join } from "node:path";
import {
  unstable_getDurableObjectClassNameToUseSQLiteMap as sqliteClassMap,
  unstable_readConfig as readConfig,
} from "wrangler";
import { describe, expect, it } from "vitest";

/**
 * O `wrangler deploy` valida o histórico inteiro de migrations de Durable
 * Object do `wrangler.toml` antes de falar com a Cloudflare. Um histórico
 * inconsistente (por exemplo, renomear uma classe que nenhuma migration
 * anterior criou) derruba o deploy com "Cannot apply renamed_classes
 * migration to non-existent class", mesmo com o schema e o código certos.
 */
describe("histórico de migrations de Durable Object", () => {
  const configPath = join(__dirname, "..", "..", "wrangler.toml");

  it("é consistente e resulta nas classes que o Worker exporta", () => {
    const { migrations } = readConfig({ config: configPath });

    const classes = sqliteClassMap(migrations);

    expect([...classes.keys()].sort()).toEqual([
      "GatewaySession",
      "OAuthResult",
    ]);
    expect([...classes.values()]).toEqual([true, true]);
  });

  it("rejeita um histórico que renomeia uma classe nunca criada", () => {
    const inconsistent = [
      { tag: "v1", new_sqlite_classes: ["GatewaySession"] },
      {
        tag: "v2",
        renamed_classes: [{ from: "RelaySession", to: "GatewaySession" }],
      },
    ];

    expect(() => sqliteClassMap(inconsistent)).toThrow(/RelaySession/);
  });

  it("rejeita a recriação de uma classe que já existe", () => {
    const duplicated = [
      { tag: "v1", new_sqlite_classes: ["GatewaySession"] },
      { tag: "v2", new_sqlite_classes: ["GatewaySession"] },
    ];

    expect(() => sqliteClassMap(duplicated)).toThrow(/GatewaySession/);
  });
});
