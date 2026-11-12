import { describe, expect, it } from "vitest";
import { getKind, LIBRARY_KINDS } from "../../src/library/kinds";
import { buildSearchQuery } from "../../src/library/registry";

describe("kinds da Library", () => {
  it("expõe os três tipos e recusa nomes desconhecidos", () => {
    expect(LIBRARY_KINDS).toEqual(["mcp", "skills", "memory-buckets"]);
    expect(getKind("extensions")).toBeNull();
    expect(getKind("mcp")?.name).toBe("mcp");
  });

  it("MCP só vai ao índice com alvo de instalação", () => {
    const mcp = getKind("mcp")!;
    expect(
      mcp.verify({ slug: "a", detail: { install_cmd: "npx a" }, version: {} }),
    ).toBeNull();
    expect(
      mcp.verify({
        slug: "a",
        detail: { server_url: "https://a.example" },
        version: {},
      }),
    ).toBeNull();
    expect(
      mcp.verify({ slug: "a", detail: { install_cmd: "  " }, version: {} }),
    ).toBe("mcp_without_install_target");
  });

  it("Skills exigem fonte https", () => {
    const skills = getKind("skills")!;
    expect(
      skills.verify({
        slug: "a",
        detail: { source: "https://github.com/a/b" },
        version: {},
      }),
    ).toBeNull();
    expect(
      skills.verify({
        slug: "a",
        detail: { source: "http://github.com/a/b" },
        version: {},
      }),
    ).toBe("skill_source_must_be_https");
    expect(skills.verify({ slug: "a", detail: {}, version: {} })).toBe(
      "skill_source_must_be_https",
    );
  });

  it("Memory Buckets exigem checksum e modelo de embedding quando guardam arquivo", () => {
    const buckets = getKind("memory-buckets")!;
    expect(
      buckets.verify({
        slug: "a",
        detail: { embed_model: "m" },
        version: { checksum: "abc" },
      }),
    ).toBeNull();
    expect(
      buckets.verify({ slug: "a", detail: { embed_model: "m" }, version: {} }),
    ).toBe("bucket_without_checksum");
    expect(
      buckets.verify({ slug: "a", detail: {}, version: { checksum: "abc" } }),
    ).toBe("bucket_without_embed_model");
    expect(
      buckets.verify({
        slug: "a",
        detail: {},
        version: { sourceUrl: "https://x.example/a.tgz" },
      }),
    ).toBeNull();
  });
});

describe("buildSearchQuery", () => {
  it("vira prefixos entre aspas e descarta pontuação", () => {
    expect(buildSearchQuery("pdf tools")).toBe('"pdf"* "tools"*');
    expect(buildSearchQuery('x" OR y')).toBe('"x"* "OR"* "y"*');
    expect(buildSearchQuery("***")).toBeNull();
    expect(buildSearchQuery("açúcar")).toBe('"açúcar"*');
  });
});
