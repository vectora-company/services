import { describe, expect, it } from "vitest";
import { ACCESS_POLICY, resolveAccess } from "../../src/access/policy";
import { servicesApp } from "../../src/index";

describe("access policy", () => {
  it("declara o nível de toda rota registrada no app", () => {
    const undeclared = servicesApp.routes
      .filter((route) => !(route.method === "ALL" && route.path === "/*"))
      .filter((route) => resolveAccess(route.path) === null)
      .map((route) => `${route.method} ${route.path}`);
    expect(undeclared).toEqual([]);
  });

  it("não repete caminhos na tabela", () => {
    const paths = ACCESS_POLICY.map((rule) => rule.path);
    expect(new Set(paths).size).toBe(paths.length);
  });

  it("recusa caminho sem entrada e prefere a regra mais específica", () => {
    expect(resolveAccess("/rota-inexistente")).toBeNull();
    expect(resolveAccess("/registry/mcp")).toBe("free");
    expect(resolveAccess("/registry/admin/skills/x/verify")).toBe("admin");
    expect(resolveAccess("/oauth/integrations/github/callback")).toBe("public");
    expect(resolveAccess("/oauth/integrations/github/start")).toBe("pro");
    expect(resolveAccess("/organizations")).toBe("pro");
    expect(resolveAccess("/organizations/o1/members")).toBe("pro");
    expect(resolveAccess("/auth/login")).toBe("public");
    expect(resolveAccess("/auth/me")).toBe("free");
  });
});
