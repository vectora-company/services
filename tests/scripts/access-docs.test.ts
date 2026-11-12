import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ACCESS_POLICY } from "../../src/access/policy";

const doc = readFileSync(
  join(__dirname, "..", "..", "docs", "acesso.md"),
  "utf-8",
);

describe("docs/acesso.md acompanha a política de acesso", () => {
  it("lista toda regra com o mesmo nível", () => {
    const missing = ACCESS_POLICY.filter(
      (rule) =>
        !new RegExp(
          `\\|\\s*\`${`${rule.method ? `${rule.method} ` : ""}${rule.path}`.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\`\\s*\\|\\s*${rule.access}\\s*\\|`,
        ).test(doc),
    ).map((rule) => `${rule.method ?? ""} ${rule.path} (${rule.access})`);
    expect(missing).toEqual([]);
  });
});
