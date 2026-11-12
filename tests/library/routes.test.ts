import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { createSession } from "../../src/auth/session";
import { library } from "../../src/library/routes";
import {
  rebuildSearch,
  upsertEntryStatement,
  upsertVersion,
  type UpsertEntryInput,
  type VersionInput,
} from "../../src/library/registry";

async function createUser(role: "user" | "admin" = "user") {
  const userId = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO users (id, email, password_hash, full_name, role) VALUES (?, ?, ?, ?, ?)",
  )
    .bind(userId, `${userId}@example.com`, "pbkdf2$1$AA==$AA==", "Pessoa", role)
    .run();
  const session = await createSession(env.DB, userId);
  return { userId, token: session.token };
}

function authed(token: string, init: RequestInit = {}) {
  return {
    ...init,
    headers: { ...(init.headers ?? {}), Authorization: `Bearer ${token}` },
  };
}

async function seed(
  entry: Omit<UpsertEntryInput, "detail"> & {
    detail?: Record<string, unknown>;
  },
  versions: VersionInput[] = [],
) {
  await upsertEntryStatement(env.DB, { detail: {}, ...entry }).run();
  for (const version of versions) {
    await upsertVersion(env.DB, entry.kind, entry.slug, version);
  }
  await rebuildSearch(env.DB, entry.kind);
}

async function get(path: string, token?: string) {
  const res = await library.request(path, token ? authed(token) : {}, env);
  return res;
}

describe("GET /library/:kind", () => {
  it("lista só as origens públicas do tipo e ordena por relevância", async () => {
    await seed({
      kind: "mcp",
      slug: "lib/official-a",
      name: "Official A",
      description: "alpha",
      origin: "official",
      rank: 5,
    });
    await seed({
      kind: "mcp",
      slug: "lib/official-b",
      name: "Official B",
      description: "beta",
      origin: "official",
      rank: 9,
    });
    await seed({
      kind: "mcp",
      slug: "lib/curated",
      name: "Curated",
      description: "oculto",
      origin: "curated",
    });

    const res = await get("/mcp");
    expect(res.status).toBe(200);
    const { entries } = await res.json<{ entries: Array<{ slug: string }> }>();
    const slugs = entries.map((entry) => entry.slug);
    expect(slugs).not.toContain("lib/curated");
    expect(slugs.indexOf("lib/official-b")).toBeLessThan(
      slugs.indexOf("lib/official-a"),
    );
  });

  it("busca por termo (prefixo, sem diferenciar maiúsculas) e filtra por categoria e tag", async () => {
    await seed({
      kind: "skills",
      slug: "someone/pdf-tools",
      name: "PDF Tools",
      description: "Extrai texto de PDF",
      category: "documents",
      tags: ["pdf", "text"],
      origin: "github",
    });
    await seed({
      kind: "skills",
      slug: "someone/git-helper",
      name: "Git Helper",
      description: "Ajuda com commits",
      category: "dev",
      tags: ["git"],
      origin: "github",
    });

    const byTerm = await (
      await get("/skills?q=pdf")
    ).json<{ entries: Array<{ slug: string }> }>();
    expect(byTerm.entries.map((e) => e.slug)).toEqual(["someone/pdf-tools"]);

    const byPrefix = await (
      await get("/skills?q=comm")
    ).json<{ entries: Array<{ slug: string }> }>();
    expect(byPrefix.entries.map((e) => e.slug)).toEqual(["someone/git-helper"]);

    const byCategory = await (
      await get("/skills?category=dev")
    ).json<{ entries: Array<{ slug: string }> }>();
    expect(byCategory.entries.map((e) => e.slug)).toEqual([
      "someone/git-helper",
    ]);

    const byTag = await (
      await get("/skills?tags=text")
    ).json<{ entries: Array<{ slug: string }> }>();
    expect(byTag.entries.map((e) => e.slug)).toEqual(["someone/pdf-tools"]);
  });

  it("trata consulta só com pontuação e termos com aspas sem erro (borda)", async () => {
    const punctuation = await get("/skills?q=%22%27*%28%29");
    expect(punctuation.status).toBe(200);
    expect((await punctuation.json<{ entries: unknown[] }>()).entries).toEqual(
      [],
    );
    const quoted = await get("/skills?q=pdf%22%20OR%20name");
    expect(quoted.status).toBe(200);
  });

  it("recusa tipo desconhecido com 400", async () => {
    expect((await get("/extensions")).status).toBe(400);
  });
});

describe("GET /library/:kind/item", () => {
  it("devolve a entrada com as versões da mais recente para a mais antiga", async () => {
    await seed(
      {
        kind: "memory-buckets",
        slug: "docs-fastapi",
        name: "FastAPI",
        description: "docs",
        origin: "community",
        detail: { embed_model: "m" },
      },
      [
        {
          version: "0.9.0",
          checksum: "a",
          storageKey: "library/memory-buckets/x/a.bin",
        },
        {
          version: "0.10.0",
          checksum: "b",
          storageKey: "library/memory-buckets/x/b.bin",
        },
      ],
    );
    const res = await get("/memory-buckets/item?slug=docs-fastapi");
    expect(res.status).toBe(200);
    const body = await res.json<{
      entry: { slug: string; version: string; embed_model: string };
      versions: Array<{ version: string }>;
    }>();
    expect(body.entry.version).toBe("0.10.0");
    expect(body.entry.embed_model).toBe("m");
    expect(body.versions.map((v) => v.version)).toEqual(["0.10.0", "0.9.0"]);
  });

  it("aceita slug com barra e responde 404 para ausente ou fora das origens públicas", async () => {
    await seed({
      kind: "mcp",
      slug: "io.github.example/server",
      name: "S",
      description: "d",
      origin: "official",
      detail: { install_cmd: "npx s" },
    });
    expect(
      (await get("/mcp/item?slug=io.github.example%2Fserver")).status,
    ).toBe(200);
    expect((await get("/mcp/item?slug=nao-existe")).status).toBe(404);
    await seed({
      kind: "mcp",
      slug: "interno",
      name: "I",
      description: "d",
      origin: "curated",
    });
    expect((await get("/mcp/item?slug=interno")).status).toBe(404);
    expect((await get("/mcp/item")).status).toBe(400);
  });
});

describe("GET /library/:kind/download", () => {
  it("serve o arquivo do R2, conta o download e respeita a versão pedida", async () => {
    await env.R2.put("library/memory-buckets/dl/bucket.bin", "conteudo-v2");
    await seed(
      {
        kind: "memory-buckets",
        slug: "dl-bucket",
        name: "DL",
        description: "d",
        origin: "community",
      },
      [
        {
          version: "2.0.0",
          storageKey: "library/memory-buckets/dl/bucket.bin",
        },
      ],
    );
    const res = await get("/memory-buckets/download?slug=dl-bucket");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("conteudo-v2");
    const row = await env.DB.prepare(
      "SELECT downloads_count FROM library_entries WHERE kind = 'memory-buckets' AND slug = 'dl-bucket'",
    ).first<{ downloads_count: number }>();
    expect(row?.downloads_count).toBe(1);
    expect(
      (await get("/memory-buckets/download?slug=dl-bucket&version=9.9.9"))
        .status,
    ).toBe(404);
  });

  it("redireciona para a fonte externa e nega chave fora do prefixo do tipo", async () => {
    await seed(
      {
        kind: "skills",
        slug: "ext/skill",
        name: "S",
        description: "d",
        origin: "github",
      },
      [{ version: "0.0.1", sourceUrl: "https://github.com/ext/skill" }],
    );
    const redirect = await library.request(
      "/skills/download?slug=ext%2Fskill",
      {},
      env,
    );
    expect(redirect.status).toBe(302);
    expect(redirect.headers.get("Location")).toBe(
      "https://github.com/ext/skill",
    );

    await seed(
      {
        kind: "memory-buckets",
        slug: "fora",
        name: "F",
        description: "d",
        origin: "community",
      },
      [{ version: "1.0.0", storageKey: "issues/segredo.png" }],
    );
    expect((await get("/memory-buckets/download?slug=fora")).status).toBe(404);
  });
});

describe("GET /library/:kind/files/*", () => {
  it("serve só chaves sob o prefixo do tipo", async () => {
    await env.R2.put("library/memory-buckets/f/a.txt", "ok");
    await env.R2.put("issues/privado.png", "nao");
    expect(
      await (
        await get("/memory-buckets/files/library/memory-buckets/f/a.txt")
      ).text(),
    ).toBe("ok");
    expect((await get("/memory-buckets/files/issues/privado.png")).status).toBe(
      404,
    );
    expect(
      (await get("/mcp/files/library/memory-buckets/f/a.txt")).status,
    ).toBe(404);
  });
});

describe("POST /library/:kind (publicação)", () => {
  function bucketForm(fields: Record<string, string>, content = "conteudo") {
    const form = new FormData();
    for (const [key, value] of Object.entries(fields)) form.set(key, value);
    form.set("file", new File([content], "bucket.lance"), "bucket.lance");
    return form;
  }

  it("publica um Memory Bucket como Free: R2, índice, busca e checksum dos bytes", async () => {
    const { userId, token } = await createUser("user");
    const content = "bytes do bucket";
    const res = await library.request(
      "/memory-buckets",
      authed(token, {
        method: "POST",
        body: bucketForm(
          {
            name: "Meu Bucket Publicado",
            description: "descrição",
            embed_model: "text-embedding-3-small",
            license: "MIT",
          },
          content,
        ),
      }),
      env,
    );
    expect(res.status).toBe(200);
    const body = await res.json<{
      slug: string;
      verified: boolean;
      version: string;
    }>();
    expect(body).toMatchObject({
      slug: "Meu Bucket Publicado",
      verified: false,
      version: "0.0.1",
    });

    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(content),
    );
    const expected = Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    const version = await env.DB.prepare(
      `SELECT v.checksum, v.storage_key FROM library_versions v JOIN library_entries e ON e.id = v.entry_id WHERE e.slug = ?`,
    )
      .bind("Meu Bucket Publicado")
      .first<{ checksum: string; storage_key: string }>();
    expect(version?.checksum).toBe(expected);
    expect(version?.storage_key.startsWith("library/memory-buckets/")).toBe(
      true,
    );
    expect(await (await env.R2.get(version!.storage_key))?.text()).toBe(
      content,
    );

    const found = await (
      await get("/memory-buckets?q=publicado")
    ).json<{ entries: Array<{ slug: string; publisher_id: string }> }>();
    expect(
      found.entries.find((e) => e.slug === "Meu Bucket Publicado")
        ?.publisher_id,
    ).toBe(userId);
  });

  it("recusa anônimo, tipo sem publicação, manifesto inválido e arquivo ausente", async () => {
    const { token } = await createUser("user");
    const anonymous = await library.request(
      "/memory-buckets",
      { method: "POST", body: bucketForm({ name: "x", embed_model: "m" }) },
      env,
    );
    expect(anonymous.status).toBe(401);

    const notSupported = await library.request(
      "/mcp",
      authed(token, { method: "POST", body: bucketForm({ name: "x" }) }),
      env,
    );
    expect(notSupported.status).toBe(405);

    const noModel = await library.request(
      "/memory-buckets",
      authed(token, {
        method: "POST",
        body: bucketForm({ name: "sem modelo" }),
      }),
      env,
    );
    expect(noModel.status).toBe(400);
    expect((await noModel.json<{ error: string }>()).error).toBe(
      "invalid_manifest",
    );

    const form = new FormData();
    form.set("name", "sem arquivo");
    form.set("embed_model", "m");
    const noFile = await library.request(
      "/memory-buckets",
      authed(token, { method: "POST", body: form }),
      env,
    );
    expect(noFile.status).toBe(400);

    const json = await library.request(
      "/memory-buckets",
      authed(token, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      }),
      env,
    );
    expect(json.status).toBe(400);
  });

  it("não deixa outra conta publicar sobre o mesmo slug, mas um administrador pode", async () => {
    const owner = await createUser("user");
    const stranger = await createUser("user");
    const admin = await createUser("admin");
    const fields = { name: "Bucket Disputado", embed_model: "m" };
    const first = await library.request(
      "/memory-buckets",
      authed(owner.token, { method: "POST", body: bucketForm(fields) }),
      env,
    );
    expect(first.status).toBe(200);
    const intruder = await library.request(
      "/memory-buckets",
      authed(stranger.token, {
        method: "POST",
        body: bucketForm({ ...fields, version: "9.0.0" }),
      }),
      env,
    );
    expect(intruder.status).toBe(403);
    const asAdmin = await library.request(
      "/memory-buckets",
      authed(admin.token, {
        method: "POST",
        body: bucketForm({ ...fields, version: "1.0.0" }),
      }),
      env,
    );
    expect(asAdmin.status).toBe(200);
  });
});

describe("PATCH /library/admin/verify", () => {
  const patch = (token: string | null, body: unknown) =>
    library.request(
      "/admin/verify",
      {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(body),
      },
      env,
    );

  it("só administrador marca como verificada; erros de entrada e inexistente", async () => {
    await seed({
      kind: "skills",
      slug: "cur/skill",
      name: "S",
      description: "d",
      origin: "github",
    });
    const user = await createUser("user");
    const admin = await createUser("admin");
    expect(
      (await patch(null, { kind: "skills", slug: "cur/skill" })).status,
    ).toBe(403);
    expect(
      (await patch(user.token, { kind: "skills", slug: "cur/skill" })).status,
    ).toBe(403);
    expect((await patch(admin.token, { kind: "skills" })).status).toBe(400);
    expect(
      (await patch(admin.token, { kind: "extensions", slug: "x" })).status,
    ).toBe(400);
    expect(
      (await patch(admin.token, { kind: "skills", slug: "nao/existe" })).status,
    ).toBe(404);

    const ok = await patch(admin.token, { kind: "skills", slug: "cur/skill" });
    expect(ok.status).toBe(200);
    const row = await env.DB.prepare(
      "SELECT verified FROM library_entries WHERE kind = 'skills' AND slug = 'cur/skill'",
    ).first<{ verified: number }>();
    expect(row?.verified).toBe(1);
  });
});

describe("GET /library/status/:kind", () => {
  it("devolve o estado da sincronização e recusa tipos sem sincronização", async () => {
    const res = await get("/status/mcp");
    expect(res.status).toBe(200);
    expect((await res.json<{ source: string }>()).source).toBe("mcp");
    expect((await get("/status/memory-buckets")).status).toBe(400);
  });
});

describe("Library e exclusão de conta", () => {
  it("recusa slug com barra ou caracteres de caminho", async () => {
    const { token } = await createUser("user");
    for (const name of ["../escape", "dono/bucket", "-começa-com-hífen"]) {
      const form = new FormData();
      form.set("name", name);
      form.set("embed_model", "m");
      form.set("file", new File(["x"], "b.lance"), "b.lance");
      const res = await library.request(
        "/memory-buckets",
        authed(token, { method: "POST", body: form }),
        env,
      );
      expect(res.status, name).toBe(400);
      expect((await res.json<{ error: string }>()).error).toBe("invalid_slug");
    }
  });

  it("apagar a conta mantém a entrada publicada sem o publicador", async () => {
    const { userId } = await createUser("user");
    await seed({
      kind: "memory-buckets",
      slug: "orfao-gdpr",
      name: "Órfão",
      description: "d",
      origin: "community",
      publisherId: userId,
    });
    const { hardDeleteOneUser } = await import("../../src/gdpr/routes");
    await hardDeleteOneUser(env, userId);

    const row = await env.DB.prepare(
      "SELECT publisher_id FROM library_entries WHERE kind = 'memory-buckets' AND slug = 'orfao-gdpr'",
    ).first<{ publisher_id: string | null }>();
    expect(row).toEqual({ publisher_id: null });
  });
});
