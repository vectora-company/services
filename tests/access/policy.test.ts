import { describe, expect, it } from "vitest";
import { ACCESS_POLICY, resolveAccess } from "../../src/access/policy";
import { servicesApp } from "../../src/index";

describe("access policy", () => {
  it("declara o nível de toda rota registrada no app", () => {
    const undeclared = servicesApp.routes
      .filter((route) => !(route.method === "ALL" && route.path === "/*"))
      .filter((route) => resolveAccess(route.path, route.method) === null)
      .map((route) => `${route.method} ${route.path}`);
    expect(undeclared).toEqual([]);
  });

  it("não repete caminhos na tabela", () => {
    const keys = ACCESS_POLICY.map(
      (rule) => `${rule.method ?? "*"} ${rule.path}`,
    );
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("recusa caminho sem entrada e prefere a regra mais específica", () => {
    expect(resolveAccess("/rota-inexistente")).toBeNull();
    expect(resolveAccess("/library/mcp")).toBe("free");
    expect(resolveAccess("/library/admin/verify")).toBe("admin");
    expect(resolveAccess("/oauth/integrations/github/callback")).toBe("public");
    expect(resolveAccess("/oauth/integrations/github/start", "POST")).toBe(
      "public",
    );
    expect(resolveAccess("/organizations", "POST")).toBe("pro");
    expect(resolveAccess("/organizations", "GET")).toBe("free");
    expect(resolveAccess("/organizations/o1/members", "GET")).toBe("free");
    expect(resolveAccess("/organizations/invites/accept", "POST")).toBe("free");
    expect(resolveAccess("/auth/login")).toBe("public");
    expect(resolveAccess("/auth/me")).toBe("free");
    expect(resolveAccess("/oauth/device", "POST")).toBe("free");
  });
});
