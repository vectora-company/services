import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { unstable_readConfig as readConfig } from "wrangler";
import { describe, expect, it } from "vitest";

const root = join(__dirname, "..", "..");
const inventory = readFileSync(join(root, "docs", "inventario.md"), "utf-8");
const config = readConfig({ config: join(root, "wrangler.toml") });

/**
 * O inventário só vale se acompanhar o que o `wrangler.toml` declara: um
 * binding novo sem linha no documento reprova aqui.
 */
describe("docs/inventario.md acompanha o wrangler.toml", () => {
  it("cita todo binding e fila declarados", () => {
    const names = [
      ...(config.durable_objects.bindings ?? []).flatMap((b) => [
        b.name,
        b.class_name,
      ]),
      ...(config.kv_namespaces ?? []).map((k) => k.binding),
      ...(config.r2_buckets ?? []).flatMap((b) => [b.binding, b.bucket_name]),
      ...(config.d1_databases ?? []).flatMap((d) => [
        d.binding,
        d.database_name,
      ]),
      ...(config.queues.producers ?? []).flatMap((q) => [q.binding, q.queue]),
      ...(config.queues.consumers ?? []).flatMap((q) => [
        q.queue,
        q.dead_letter_queue,
      ]),
      ...(config.unsafe?.bindings ?? []).map((b) => b.name),
      ...(config.ratelimits ?? []).map((r) => r.name),
    ].filter((name): name is string => typeof name === "string");

    expect(names.length).toBeGreaterThan(10);
    const missing = [...new Set(names)].filter(
      (name) => !inventory.includes(name),
    );
    expect(missing).toEqual([]);
  });

  it("cita a rota do gateway e o cron", () => {
    for (const route of config.routes ?? []) {
      const pattern = typeof route === "string" ? route : route.pattern;
      expect(inventory).toContain(pattern);
    }
    for (const cron of config.triggers.crons ?? []) {
      expect(inventory).toContain(cron);
    }
  });

  it("cita todo módulo de src/", () => {
    const modules = readdirSync(join(root, "src"), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);

    expect(modules).toContain("gateway");
    const missing = modules.filter(
      (name) => !inventory.includes(`\`${name}\``),
    );
    expect(missing).toEqual([]);
  });

  it("não afirma custo nem retenção que ninguém mediu", () => {
    expect(inventory).toMatch(/não medido/i);
    expect(inventory).not.toMatch(
      /R\$\s?\d|US\$\s?\d|\$\s?\d+(\.\d+)?\s*\/\s*mês/,
    );
  });
});
