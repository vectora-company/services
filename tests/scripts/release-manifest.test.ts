import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  buildArchManifest,
  buildDownloadIndex,
  canonicalAssetNames,
  defaultReleaseUrl,
  manifestDownloadUrl,
  normalizeReleaseUrl,
  parseArgs,
  sha512Base64,
} from "../../scripts/release";

const RELEASE =
  "https://github.com/vectora-company/vectora/releases/download/v0.3.0";

describe("URL da release que recebe os binários", () => {
  it("o padrão é a GitHub Release da versão no repositório da Vectora", () => {
    expect(defaultReleaseUrl("0.3.0")).toBe(RELEASE);
    expect(parseArgs(["--version=0.3.0"]).releaseUrl).toBe(RELEASE);
  });

  it("aceita --release-url e tira a barra final", () => {
    const { releaseUrl } = parseArgs([
      "--version=0.3.0",
      "--release-url=https://github.com/o/r/releases/download/v0.3.0/",
    ]);

    expect(releaseUrl).toBe("https://github.com/o/r/releases/download/v0.3.0");
  });

  it.each([
    "http://github.com/o/r/releases/download/v1",
    "https://evil.example/o/r/releases/download/v1",
    "https://github.com.evil.example/o/r/releases/download/v1",
    "ftp://github.com/o/r",
    "não é uma url",
    "",
  ])(
    "recusa a URL %j: o manifesto nunca aponta para fora do GitHub",
    (value) => {
      expect(() => normalizeReleaseUrl(value)).toThrow(/release-url|GitHub/);
    },
  );

  it("mantém o comportamento de --dist e --channel", () => {
    const args = parseArgs([
      "--version=0.3.0",
      "--channel=maintenance",
      "--dist=/tmp/x",
    ]);

    expect(args).toMatchObject({
      channel: "maintenance",
      version: "0.3.0",
      dist: "/tmp/x",
    });
  });
});

describe("manifesto que aponta para a release", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "release-manifest-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("a URL do arquivo usa o nome real do anexo, não o nome público", () => {
    expect(
      manifestDownloadUrl(
        RELEASE,
        join(dir, "Vectora-0.3.0-linux-x86_64.AppImage"),
      ),
    ).toBe(`${RELEASE}/Vectora-0.3.0-linux-x86_64.AppImage`);
  });

  it("files[0].url e path são absolutos e o hash é do arquivo", () => {
    const installer = join(dir, "Vectora-0.3.0-win-x64.exe");
    writeFileSync(installer, "conteudo do instalador");
    const url = manifestDownloadUrl(RELEASE, installer);

    const manifest = buildArchManifest(
      "0.3.0",
      installer,
      "Vectora-0.3.0-win-x64.exe",
      "notas",
      url,
    );

    expect(manifest.files).toEqual([
      {
        url: `${RELEASE}/Vectora-0.3.0-win-x64.exe`,
        sha512: sha512Base64(installer),
        size: "conteudo do instalador".length,
      },
    ]);
    expect(manifest.path).toBe(`${RELEASE}/Vectora-0.3.0-win-x64.exe`);
    expect(manifest.sha512).toBe(sha512Base64(installer));
  });

  it("sem URL, o manifesto continua com o nome do arquivo (comportamento anterior)", () => {
    const installer = join(dir, "Vectora-0.3.0-win-x64.exe");
    writeFileSync(installer, "x");

    const manifest = buildArchManifest(
      "0.3.0",
      installer,
      "Vectora-0.3.0-win-x64.exe",
    );

    expect(manifest.files[0]?.url).toBe("Vectora-0.3.0-win-x64.exe");
    expect(manifest.path).toBe("Vectora-0.3.0-win-x64.exe");
  });

  it("o YAML publicado traz a URL absoluta que o electron-updater segue", () => {
    const installer = join(dir, "Vectora-0.3.0-mac-arm64.dmg");
    writeFileSync(installer, "dmg");
    const manifest = buildArchManifest(
      "0.3.0",
      installer,
      "Vectora-0.3.0-mac-arm64.dmg",
      undefined,
      manifestDownloadUrl(RELEASE, installer),
    );

    const parsed = parseYaml(stringifyYaml(manifest)) as {
      files: { url: string }[];
    };

    expect(parsed.files[0]?.url).toMatch(
      /^https:\/\/github\.com\/vectora-company\/vectora\/releases\/download\/v0\.3\.0\//,
    );
  });
});

describe("índice de downloads por SO e arquitetura", () => {
  const files = [
    "Vectora-0.3.0-win-x64.exe",
    "Vectora-0.3.0-win-x64.exe.blockmap",
    "Vectora-0.3.0-win-x64.msi",
    "Vectora-0.3.0-linux-amd64.deb",
    "Vectora-0.3.0-linux-x86_64.AppImage",
    "Vectora-0.3.0-linux-x64.pacman",
    "Vectora-0.3.0-linux-aarch64.rpm",
    "Vectora-0.3.0-mac-arm64.dmg",
    "Vectora-0.2.0-win-x64.exe",
    "latest.yml",
    "SHA256SUMS",
  ];

  it("indexa o nome público de cada instalador para a URL do anexo real", () => {
    const index = buildDownloadIndex(
      files,
      "0.3.0",
      RELEASE,
      canonicalAssetNames(files, "0.3.0"),
    );

    expect(index.get("win/x64")).toEqual({
      "Vectora-0.3.0-win-x64.exe": `${RELEASE}/Vectora-0.3.0-win-x64.exe`,
      "Vectora-0.3.0-win-x64.msi": `${RELEASE}/Vectora-0.3.0-win-x64.msi`,
    });
    expect(index.get("linux/x64")).toEqual({
      "Vectora-0.3.0-linux-x64.deb": `${RELEASE}/Vectora-0.3.0-linux-amd64.deb`,
      "Vectora-0.3.0-linux-x64.AppImage": `${RELEASE}/Vectora-0.3.0-linux-x86_64.AppImage`,
      "Vectora-0.3.0-linux-x64.pkg.tar.zst": `${RELEASE}/Vectora-0.3.0-linux-x64.pacman`,
    });
    expect(index.get("linux/arm64")).toEqual({
      "Vectora-0.3.0-linux-arm64.rpm": `${RELEASE}/Vectora-0.3.0-linux-aarch64.rpm`,
    });
    expect(index.get("mac/arm64")).toEqual({
      "Vectora-0.3.0-mac-arm64.dmg": `${RELEASE}/Vectora-0.3.0-mac-arm64.dmg`,
    });
  });

  it("ignora blockmaps, manifestos, checksums e instaladores de outra versão", () => {
    const index = buildDownloadIndex(
      files,
      "0.3.0",
      RELEASE,
      canonicalAssetNames(files, "0.3.0"),
    );
    const urls = [...index.values()].flatMap((entry) => Object.values(entry));

    expect(urls.some((url) => url.endsWith(".blockmap"))).toBe(false);
    expect(urls.some((url) => url.includes("0.2.0"))).toBe(false);
    expect(urls.some((url) => /latest|SHA256SUMS/.test(url))).toBe(false);
    expect([...index.keys()].sort()).toEqual([
      "linux/arm64",
      "linux/x64",
      "mac/arm64",
      "win/x64",
    ]);
  });

  it("é vazio quando não há instalador da versão", () => {
    expect(
      buildDownloadIndex(["latest.yml"], "0.3.0", RELEASE, new Map()).size,
    ).toBe(0);
  });
});
