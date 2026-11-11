import { describe, expect, it } from "vitest";
import app, { githubReleaseUrl } from "../../src/updates/worker";

const RELEASE =
  "https://github.com/vectora-company/vectora/releases/download/v1.2.0";

const CONFIG = {
  channels: { latest: { version: "1.2.0", rollout_percent: 100 } },
  quarantined: [] as string[],
};

function downloadIndex(files: Record<string, string>): string {
  return JSON.stringify({ version: "1.2.0", files });
}

function fakeEnv(options: {
  config?: object;
  objects?: Record<string, string>;
}) {
  const KV = {
    get: async () => JSON.stringify(options.config ?? CONFIG),
    put: async () => {},
  };
  const R2 = {
    get: async (key: string) => {
      const body = options.objects?.[key];
      if (body === undefined) return null;
      return {
        body,
        text: async () => body,
        httpMetadata: { contentType: "application/octet-stream" },
        httpEtag: `"etag-${key}"`,
      };
    },
  };
  return { KV, R2 };
}

describe("githubReleaseUrl", () => {
  it("aceita só URLs https do github.com", () => {
    expect(githubReleaseUrl(`${RELEASE}/Vectora-1.2.0-win-x64.exe`)).toBe(
      `${RELEASE}/Vectora-1.2.0-win-x64.exe`,
    );
  });

  it.each([
    "http://github.com/o/r/releases/download/v1/a.exe",
    "https://evil.example/a.exe",
    "https://github.com.evil.example/a.exe",
    "javascript:alert(1)",
    "não é url",
    "",
    42,
    null,
    undefined,
  ])("recusa %j", (value) => {
    expect(githubReleaseUrl(value)).toBeNull();
  });
});

describe("GET /download/:channel/:target com o índice da release", () => {
  const objects = {
    "latest/win/x64/1.2.0/downloads.json": downloadIndex({
      "Vectora-1.2.0-win-x64.exe": `${RELEASE}/Vectora-1.2.0-win-x64.exe`,
    }),
    "latest/linux/x64/1.2.0/downloads.json": downloadIndex({
      "Vectora-1.2.0-linux-x64.pkg.tar.zst": `${RELEASE}/Vectora-1.2.0-linux-x64.pacman`,
    }),
  };

  it("redireciona para o anexo da release, sem servir o binário", async () => {
    const res = await app.request(
      "/download/latest/win-x64.exe",
      {},
      fakeEnv({ objects }) as never,
    );

    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe(
      `${RELEASE}/Vectora-1.2.0-win-x64.exe`,
    );
    expect(res.headers.get("X-Vectora-Version")).toBe("1.2.0");
    expect(res.headers.get("Cache-Control")).toBe("public, max-age=300");
    expect(await res.text()).toBe("");
  });

  it("o nome público do pacote Arch aponta para o anexo .pacman", async () => {
    const res = await app.request(
      "/download/latest/linux-x64.pkg.tar.zst",
      {},
      fakeEnv({ objects }) as never,
    );

    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe(
      `${RELEASE}/Vectora-1.2.0-linux-x64.pacman`,
    );
  });

  it("versão em quarentena redireciona para a anterior", async () => {
    const config = {
      channels: {
        latest: {
          version: "1.2.0",
          rollout_percent: 100,
          previous_stable: "1.1.0",
        },
      },
      quarantined: ["1.2.0"],
    };
    const previous =
      "https://github.com/vectora-company/vectora/releases/download/v1.1.0";
    const res = await app.request(
      "/download/latest/win-x64.exe",
      {},
      fakeEnv({
        config,
        objects: {
          "latest/win/x64/1.1.0/downloads.json": downloadIndex({
            "Vectora-1.1.0-win-x64.exe": `${previous}/Vectora-1.1.0-win-x64.exe`,
          }),
        },
      }) as never,
    );

    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe(
      `${previous}/Vectora-1.1.0-win-x64.exe`,
    );
    expect(res.headers.get("X-Vectora-Version")).toBe("1.1.0");
  });

  it("sem índice, serve o binário do R2 como antes (versões antigas)", async () => {
    const res = await app.request(
      "/download/latest/win-x64.exe",
      {},
      fakeEnv({
        objects: {
          "latest/win/x64/1.2.0/Vectora-1.2.0-win-x64.exe": "binario",
        },
      }) as never,
    );

    expect(res.status).toBe(200);
    expect(await res.text()).toBe("binario");
  });

  it("formato que o índice não tem cai no R2 e, sem ele, dá 404", async () => {
    const res = await app.request(
      "/download/latest/win-x64.msi",
      {},
      fakeEnv({ objects }) as never,
    );

    expect(res.status).toBe(404);
  });

  it("URL fora do GitHub no índice nunca vira redirect", async () => {
    const res = await app.request(
      "/download/latest/win-x64.exe",
      {},
      fakeEnv({
        objects: {
          "latest/win/x64/1.2.0/downloads.json": downloadIndex({
            "Vectora-1.2.0-win-x64.exe": "https://evil.example/Vectora.exe",
          }),
        },
      }) as never,
    );

    expect(res.status).toBe(404);
    expect(res.headers.get("Location")).toBeNull();
  });

  it.each(["isto não é json", "[]", "null", '{"files":"x"}', '{"files":[1]}'])(
    "índice inválido (%s) não quebra o download",
    async (broken) => {
      const res = await app.request(
        "/download/latest/win-x64.exe",
        {},
        fakeEnv({
          objects: { "latest/win/x64/1.2.0/downloads.json": broken },
        }) as never,
      );

      expect(res.status).toBe(404);
    },
  );
});

describe("GET /updates/:channel/:os/:arch/:version/:filename com o índice da release", () => {
  const objects = {
    "latest/linux/x64/1.2.0/downloads.json": downloadIndex({
      "Vectora-1.2.0-linux-x64.AppImage": `${RELEASE}/Vectora-1.2.0-linux-x86_64.AppImage`,
    }),
  };

  it("redireciona o instalador para o anexo da release", async () => {
    const res = await app.request(
      "/updates/latest/linux/x64/1.2.0/Vectora-1.2.0-linux-x64.AppImage",
      {},
      fakeEnv({ objects }) as never,
    );

    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe(
      `${RELEASE}/Vectora-1.2.0-linux-x86_64.AppImage`,
    );
  });

  it("o blockmap acompanha o anexo do instalador", async () => {
    const res = await app.request(
      "/updates/latest/linux/x64/1.2.0/Vectora-1.2.0-linux-x64.AppImage.blockmap",
      {},
      fakeEnv({ objects }) as never,
    );

    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe(
      `${RELEASE}/Vectora-1.2.0-linux-x86_64.AppImage.blockmap`,
    );
  });

  it("um objeto no R2 continua tendo prioridade sobre o índice", async () => {
    const res = await app.request(
      "/updates/latest/linux/x64/1.2.0/Vectora-1.2.0-linux-x64.AppImage",
      {},
      fakeEnv({
        objects: {
          ...objects,
          "latest/linux/x64/1.2.0/Vectora-1.2.0-linux-x64.AppImage": "do-r2",
        },
      }) as never,
    );

    expect(res.status).toBe(200);
    expect(await res.text()).toBe("do-r2");
  });

  it("arquivo que o índice não conhece é 404", async () => {
    const res = await app.request(
      "/updates/latest/linux/x64/1.2.0/outro-arquivo.bin",
      {},
      fakeEnv({ objects }) as never,
    );

    expect(res.status).toBe(404);
  });
});
