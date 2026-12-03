/**
 * Publica o manifesto de atualização de uma versão no R2 e move o canal de
 * release no KV (`channels.<channel>.version`).
 *
 * Uso (depois de a release existir no GitHub, a partir de services/):
 *   pnpm release -- --channel=latest --version=0.2.0 [--dist=<path>] [--release-url=<url>]
 *   pnpm release -- --channel=maintenance --version=0.1.23 [--dist=<path>]
 *
 * Os binários ficam na GitHub Release da Vectora e NÃO são enviados ao R2. O
 * `--dist` só é lido para calcular o hash e o tamanho de cada instalador. Cada
 * manifesto `latest.yml` (um por SO e arquitetura) lista a URL absoluta do
 * arquivo na release, e `<channel>/<os>/<arch>/<version>/downloads.json` mapeia
 * o nome público de cada instalador para essa URL, que `GET /download/...`
 * usa para redirecionar. `--release-url` troca a base dessas URLs; o padrão é
 * `https://github.com/vectora-company/vectora/releases/download/v<version>`.
 *
 * Os dois arquivos sobem pra key `<channel>/<os>/<arch>/<version>/<filename>`
 * (mesmo padrão que `updates/worker.ts` já lê). O manifesto tem o nome fixo
 * `latest.yml`, que `GET /updates/:channel/:os/:arch/latest.yml` espera.
 *
 * R2 via API S3. Requer CLOUDFLARE_ACCOUNT_ID + R2_ACCESS_KEY_ID +
 * R2_SECRET_ACCESS_KEY no env (API token R2 criado no dashboard Cloudflare). O
 * KV continua via wrangler (não tem API S3 e os valores são pequenos),
 * autenticado por CLOUDFLARE_API_TOKEN.
 */
import {
  DeleteObjectsCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  S3Client,
} from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  existsSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { stringify } from "yaml";
import { REQUIRED_RELEASE_FORMATS } from "../src/updates/release-matrix";

export { REQUIRED_RELEASE_FORMATS } from "../src/updates/release-matrix";

const CONTENT_TYPES: Record<string, string> = {
  exe: "application/x-msdownload",
  msi: "application/x-msi",
  dmg: "application/x-apple-diskimage",
  zip: "application/zip",
  AppImage: "application/x-executable",
  deb: "application/vnd.debian.binary-package",
  rpm: "application/x-rpm",
  snap: "application/vnd.snap",
  zst: "application/zstd",
  flatpak: "application/vnd.flatpak",
  gz: "application/gzip",
  yml: "application/x-yaml",
  json: "application/json",
  blockmap: "application/octet-stream",
  asc: "application/pgp-signature",
  SUMS: "text/plain; charset=utf-8",
};

// `Vectora-0.1.1-win-x64.exe` → { version: "0.1.1", os: "win", arch: "x64", ext: "exe" }
// Manifests (`latest.yml`, `latest-mac.yml`, `latest-linux.yml`) não seguem
// esse padrão — tratados à parte via MANIFEST_OS abaixo.
export const INSTALLER_RE =
  /^Vectora-(?<version>[^-]+)-(?<os>win|mac|linux)-(?<arch>x64|x86_64|amd64|aarch64|arm64|universal)\.(?<ext>pkg\.tar\.zst|pacman|tar\.gz|flatpak|AppImage|exe|msi|dmg|zip|deb|rpm|snap)$/;

/** Blockmaps are required for electron-updater differential downloads. */
export const BLOCKMAP_RE =
  /^Vectora-(?<version>[^-]+)-(?<os>win|mac|linux)-(?<arch>x64|x86_64|amd64|aarch64|arm64|universal)\.(?<ext>pkg\.tar\.zst|pacman|tar\.gz|flatpak|AppImage|exe|msi|dmg|zip|deb|rpm|snap)\.blockmap$/;

/** Electron-builder uses several spellings for the x64 Linux architecture. */
export function normalizeInstallerArch(
  arch: string,
): "x64" | "arm64" | "universal" {
  if (arch === "x86_64" || arch === "amd64") return "x64";
  if (arch === "aarch64") return "arm64";
  if (arch === "x64" || arch === "arm64" || arch === "universal") return arch;
  throw new Error(`Arquitetura de instalador não suportada: ${arch}`);
}

/** O pacote do Arch sai do electron-builder como `.pacman`, mas é `.pkg.tar.zst`. */
function canonicalExtension(ext: string): string {
  return ext === "pacman" ? "pkg.tar.zst" : ext;
}

/**
 * Nome público de um artefato: `Vectora-<versão>-<os>-<arch>.<ext>` com a
 * arquitetura `x64`/`arm64`, que é o que `GET /download/:canal/<os>-<arch>.<ext>`
 * e o site procuram. O electron-builder escreve a arquitetura de cada formato
 * à sua maneira (`amd64` no deb, `x86_64` no rpm e no AppImage, `aarch64` no
 * rpm de arm64). Blockmaps e assinaturas acompanham o nome do instalador.
 * Devolve `null` para o que não é instalador.
 */
export function canonicalAssetName(filename: string): string | null {
  const suffix =
    [".blockmap", ".asc"].find((end) => filename.endsWith(end)) ?? "";
  const base = suffix ? filename.slice(0, -suffix.length) : filename;
  const match = INSTALLER_RE.exec(base);
  if (!match?.groups) return null;
  const { version, os, arch, ext } = match.groups;
  return `Vectora-${version}-${os}-${normalizeInstallerArch(arch)}.${canonicalExtension(ext)}${suffix}`;
}

/**
 * Mapeia cada artefato da versão publicada para o nome público. Falha se dois
 * arquivos distintos resultarem no mesmo nome, para um não sobrescrever o outro
 * no R2.
 */
export function canonicalAssetNames(
  files: string[],
  version: string,
): Map<string, string> {
  const names = new Map<string, string>();
  const owners = new Map<string, string>();
  for (const file of files) {
    const canonical = canonicalAssetName(file);
    if (!canonical || !canonical.startsWith(`Vectora-${version}-`)) continue;
    const owner = owners.get(canonical);
    if (owner && owner !== file) {
      throw new Error(
        `Os arquivos ${owner} e ${file} resultam no mesmo nome público (${canonical}).`,
      );
    }
    owners.set(canonical, file);
    names.set(file, canonical);
  }
  return names;
}

/** Maps integrity artifacts to a versioned R2 location without treating them as installers. */
export function releaseSupportAsset(
  channel: string,
  version: string,
  filename: string,
): { key: string; contentType: string } | null {
  if (filename === "SHA256SUMS") {
    return {
      key: `${channel}/all/all/${version}/${filename}`,
      contentType: CONTENT_TYPES.SUMS,
    };
  }
  if (filename === "SHA256SUMS.asc" || filename === "vectora-release-key.asc") {
    return {
      key: `${channel}/all/all/${version}/${filename}`,
      contentType: CONTENT_TYPES.asc,
    };
  }
  if (!filename.endsWith(".asc")) return null;
  const match = INSTALLER_RE.exec(filename.slice(0, -4));
  const canonical = canonicalAssetName(filename);
  if (!match?.groups || !canonical || match.groups.version !== version) {
    return null;
  }
  const { os, arch: rawArch } = match.groups;
  const arch = normalizeInstallerArch(rawArch);
  return {
    key: `${channel}/${os}/${arch}/${version}/${canonical}`,
    contentType: CONTENT_TYPES.asc,
  };
}

/** Todos os formatos de instalador aceitos pelo canal de distribuição. */
export const INSTALLER_EXTENSIONS = [
  "exe",
  "msi",
  "dmg",
  "zip",
  "AppImage",
  "deb",
  "rpm",
  "pkg.tar.zst",
  "snap",
  "flatpak",
  "tar.gz",
] as const;

/** Bloqueia publicação parcial antes de promover o canal no R2/KV. */
export function validateReleaseFormats(files: string[], version: string): void {
  const available = new Map<string, Set<string>>();
  for (const file of files) {
    const match = INSTALLER_RE.exec(file);
    if (!match?.groups || match.groups.version !== version) continue;
    const arch = normalizeInstallerArch(match.groups.arch);
    if (match.groups.os === "mac" && arch !== "arm64") {
      throw new Error(
        `Arquitetura macOS não suportada: ${arch}; somente Apple Silicon (arm64) é publicado`,
      );
    }
    const key = `${match.groups.os}/${arch}`;
    const formats = available.get(key) ?? new Set<string>();
    formats.add(canonicalExtension(match.groups.ext));
    available.set(key, formats);
  }

  const missing = Object.entries(REQUIRED_RELEASE_FORMATS).flatMap(
    ([target, required]) => {
      const actual = available.get(target) ?? new Set<string>();
      return required
        .filter((format) => !actual.has(format))
        .map((format) => `${target}.${format}`);
    },
  );
  if (missing.length > 0) {
    throw new Error(
      `Release ${version} incompleta; publicação no R2 bloqueada. Artefatos ausentes: ${missing.join(", ")}`,
    );
  }
}

export const MANIFEST_OS: Record<string, string> = {
  "latest.yml": "win",
  "latest-mac.yml": "mac",
  "latest-linux.yml": "linux",
};

// Arquiteturas reais publicadas por SO (electron-builder.yml). macOS é
// publicado apenas para Apple Silicon; Windows e Linux publicam ambas.
export const MANIFEST_ARCHES: Record<string, string[]> = {
  win: ["x64", "arm64"],
  mac: ["arm64"],
  linux: ["x64", "arm64"],
};

export interface InstallerManifestFile {
  url: string;
  sha512: string;
  size: number;
}

export interface ArchManifest {
  version: string;
  files: InstallerManifestFile[];
  path: string;
  sha512: string;
  releaseDate: string;
  releaseNotes?: string;
}

export function sha512Base64(filePath: string): string {
  return createHash("sha512").update(readFileSync(filePath)).digest("base64");
}

/**
 * Monta o manifesto `latest.yml` de UMA arch a partir do instalador real
 * daquela combinação (os, arch) — nunca do `latest.yml` bruto gerado pelo
 * electron-builder, que ao buildar duas arches na mesma job (win, linux)
 * sobrescreve o arquivo a cada arch buildada e nunca contém as duas
 * variantes. Publicar o YAML cru sob os dois prefixos R2 faz uma das arches
 * apontar pro instalador da outra — daí a reconstrução por arch aqui.
 */
export interface InstallerEntry {
  filename: string;
  path: string;
  /**
   * Todos os instaladores disponíveis para esta combinação de SO/arquitetura.
   * `filename` é apenas o artefato usado no manifesto do electron-updater;
   * cada item desta lista continua sendo enviado ao R2 pelo loop de upload.
   */
  availableFiles?: string[];
}

/**
 * Acha o instalador real de uma combinação (os, arch), ou lança — nunca
 * deixa `main()` publicar um manifesto de arch sem instalador
 * correspondente no `dist/` (regressão do bug de manifesto cross-arch).
 */
export function resolveInstaller(
  installersByOsArch: Map<string, InstallerEntry>,
  os: string,
  arch: string,
  manifestFile: string,
): InstallerEntry {
  const installer = installersByOsArch.get(`${os}/${arch}`);
  if (!installer) {
    throw new Error(
      `Manifesto ${manifestFile} precisa de um instalador ${os}/${arch}, mas nenhum foi encontrado — recusando publicar um latest.yml sem instalador correspondente.`,
    );
  }
  return installer;
}

/**
 * Build the per-architecture update manifest consumed by electron-updater.
 * `downloadUrl` é a URL absoluta do arquivo na GitHub Release; sem ela, o
 * manifesto lista só o nome do arquivo, relativo ao endereço do manifesto.
 */
export function buildArchManifest(
  version: string,
  installerPath: string,
  installerFilename: string,
  releaseNotes?: string,
  downloadUrl?: string,
): ArchManifest {
  const sha512 = sha512Base64(installerPath);
  const size = statSync(installerPath).size;
  const location = downloadUrl ?? installerFilename;
  return {
    version,
    files: [{ url: location, sha512, size }],
    path: location,
    sha512,
    releaseDate: new Date().toISOString(),
    ...(releaseNotes?.trim() ? { releaseNotes: releaseNotes.trim() } : {}),
  };
}

/** Repositório cujas GitHub Releases guardam os instaladores. */
export const DEFAULT_RELEASE_REPOSITORY = "vectora-company/vectora";

/** Base padrão das URLs de download: a GitHub Release da versão. */
export function defaultReleaseUrl(version: string): string {
  return `https://github.com/${DEFAULT_RELEASE_REPOSITORY}/releases/download/v${version}`;
}

/**
 * Valida a base das URLs de download e tira a barra final. O manifesto é
 * lido por todos os clientes instalados, então ele só pode apontar para
 * `https://github.com`.
 */
export function normalizeReleaseUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`--release-url inválida: ${JSON.stringify(value)}`);
  }
  if (url.protocol !== "https:" || url.hostname !== "github.com") {
    throw new Error(
      `--release-url precisa ser uma URL https do GitHub (github.com): ${JSON.stringify(value)}`,
    );
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

/** URL do anexo na release: o nome do anexo é o do arquivo real, não o público. */
export function manifestDownloadUrl(
  releaseUrl: string,
  installerPath: string,
): string {
  return `${releaseUrl}/${basename(installerPath)}`;
}

/**
 * Índice de download por `os/arch`: nome público do instalador → URL do anexo
 * na release (que mantém o nome do electron-builder, como `amd64` ou
 * `.pacman`). Só entram instaladores da versão publicada; blockmaps,
 * manifestos e checksums ficam de fora.
 */
export function buildDownloadIndex(
  files: string[],
  version: string,
  releaseUrl: string,
  publicNames: Map<string, string>,
): Map<string, Record<string, string>> {
  const index = new Map<string, Record<string, string>>();
  for (const file of files) {
    const match = INSTALLER_RE.exec(file);
    if (!match?.groups || match.groups.version !== version) continue;
    const publicName = publicNames.get(file);
    if (!publicName) continue;
    const key = `${match.groups.os}/${normalizeInstallerArch(match.groups.arch ?? "")}`;
    const entry = index.get(key) ?? {};
    entry[publicName] = `${releaseUrl}/${file}`;
    index.set(key, entry);
  }
  return index;
}

/**
 * Reads the first release section from the packaged changelog. The release
 * manifest carries this text because an installed app cannot read the next
 * version's local CHANGELOG.md before downloading it.
 */
export function readReleaseNotes(
  changelogPath = join(__dirname, "..", "..", "vectora", "CHANGELOG.md"),
): string {
  if (!existsSync(changelogPath)) return "";
  const lines = readFileSync(changelogPath, "utf8").split(/\r?\n/);
  const section: string[] = [];
  let started = false;
  for (const line of lines) {
    if (line.startsWith("## ")) {
      if (started) break;
      started = true;
    }
    if (started) section.push(line);
  }
  return section.join("\n").trim();
}

// Quantas versões ficam disponíveis em R2 por canal. A poda apaga pelas
// chaves que cada versão gravou no KV (`uploads` abaixo), não por listagem
// do bucket — a lista registrada é a fonte de verdade do que cada versão
// publicou. 3 dá margem pra quem já está baixando uma versão no meio de um
// up-release nunca ver o download sumir no meio do caminho.
export const RETENTION_COUNT = 3;

const RELEASE_VERSION_RE = /^(\d+)\.(\d+)\.(\d+)$/;

/** Extracts a release version from a channel/object key. */
export function releaseVersionFromKey(
  channel: string,
  key: string,
): string | null {
  const prefix = `${channel}/`;
  if (!key.startsWith(prefix)) return null;
  const parts = key.slice(prefix.length).split("/");
  const version = parts.length >= 4 ? parts[2] : null;
  return version && RELEASE_VERSION_RE.test(version) ? version : null;
}

/** Sorts release versions numerically, independent of their discovery order. */
export function sortReleaseVersions(versions: Iterable<string>): string[] {
  return [...new Set(versions)].sort((left, right) => {
    const a = left.match(RELEASE_VERSION_RE);
    const b = right.match(RELEASE_VERSION_RE);
    if (!a || !b) return left.localeCompare(right);
    return (
      Number(a[1]) - Number(b[1]) ||
      Number(a[2]) - Number(b[2]) ||
      Number(a[3]) - Number(b[3])
    );
  });
}

export function computeRetention(
  history: string[],
  newVersion: string,
  retain: number = RETENTION_COUNT,
): { retained: string[]; pruned: string[] } {
  const safeRetain = Math.max(retain, 1);
  const updated = [...history.filter((v) => v !== newVersion), newVersion];
  if (updated.length <= safeRetain) {
    return { retained: updated, pruned: [] };
  }
  return {
    retained: updated.slice(updated.length - safeRetain),
    pruned: updated.slice(0, updated.length - safeRetain),
  };
}

/** Canais públicos de atualização usados pelas linhas de release do produto. */
export type UpdateChannel = "latest" | "maintenance" | (string & {});

export function parseArgs(argv: string[]): {
  channel: UpdateChannel;
  version: string;
  dist: string;
  releaseUrl: string;
} {
  const args: Record<string, string | undefined> = Object.fromEntries(
    argv
      .filter((a) => a.startsWith("--"))
      .map((a): [string, string | undefined] => {
        const equals = a.indexOf("=");
        return equals === -1
          ? [a.slice(2), undefined]
          : [a.slice(2, equals), a.slice(equals + 1)];
      }),
  );
  const channel = (args.channel?.trim() || "latest") as UpdateChannel;
  const version = args.version;
  const dist =
    args.dist ??
    join(__dirname, "..", "..", "vectora", "frontend", "dist-electron");
  if (!version) {
    throw new Error("--version=X.Y.Z é obrigatório");
  }
  const releaseUrl =
    args["release-url"] === undefined
      ? defaultReleaseUrl(version)
      : normalizeReleaseUrl(args["release-url"]);
  return { channel, version, dist, releaseUrl };
}

export function extOf(filename: string): string {
  if (filename.endsWith(".pkg.tar.zst")) return "zst";
  if (filename.endsWith(".tar.gz")) return "gz";
  const dot = filename.lastIndexOf(".");
  return dot === -1 ? "" : filename.slice(dot + 1);
}

export interface R2ClientConfig {
  region: "auto";
  endpoint: string;
  credentials: { accessKeyId: string; secretAccessKey: string };
}

export function r2ClientConfig(
  env: Record<string, string | undefined> = process.env,
): R2ClientConfig {
  const required = [
    "CLOUDFLARE_ACCOUNT_ID",
    "R2_ACCESS_KEY_ID",
    "R2_SECRET_ACCESS_KEY",
  ] as const;
  const missing = required.filter((name) => !env[name]);
  if (missing.length > 0) {
    throw new Error(
      `Credenciais R2 ausentes no env: ${missing.join(", ")} — ` +
        "crie um API token R2 (dashboard Cloudflare → R2 → Manage API Tokens) " +
        "e exporte as três variáveis.",
    );
  }
  return {
    region: "auto",
    endpoint: `https://${env.CLOUDFLARE_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    credentials: {
      accessKeyId: env.R2_ACCESS_KEY_ID as string,
      secretAccessKey: env.R2_SECRET_ACCESS_KEY as string,
    },
  };
}

let s3Singleton: S3Client | null = null;

function s3Client(): S3Client {
  s3Singleton ??= new S3Client(r2ClientConfig());
  return s3Singleton;
}

async function uploadBuffer(
  bucket: string,
  key: string,
  body: Buffer,
  contentType: string,
): Promise<void> {
  console.log(`↑ ${key}`);
  await new Upload({
    client: s3Client(),
    params: { Bucket: bucket, Key: key, Body: body, ContentType: contentType },
  }).done();
}

/** Confirms that every upload can be read from R2 before the KV channel moves. */
export async function verifyR2Publication(
  keys: string[],
  headObject: (key: string) => Promise<unknown>,
): Promise<void> {
  for (const key of keys) {
    try {
      await headObject(key);
    } catch (cause) {
      throw new Error(
        `Publicação no R2 não confirmada para ${key}; o canal não será atualizado.`,
        { cause },
      );
    }
  }
}

/** Delete uploaded objects in S3-compatible batches of at most 1,000 keys. */
async function deleteFiles(bucket: string, keys: string[]): Promise<void> {
  for (let offset = 0; offset < keys.length; offset += 1000) {
    const batch = keys.slice(offset, offset + 1000);
    if (batch.length === 0) continue;
    console.log(`✗ ${batch.length} objetos antigos`);
    await s3Client().send(
      new DeleteObjectsCommand({
        Bucket: bucket,
        Delete: { Objects: batch.map((Key) => ({ Key })), Quiet: true },
      }),
    );
  }
}

/** List every object currently published under one update channel. */
async function listChannelObjects(
  bucket: string,
  channel: string,
): Promise<string[]> {
  const keys: string[] = [];
  let continuationToken: string | undefined;
  do {
    const page = await s3Client().send(
      new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: `${channel}/`,
        ContinuationToken: continuationToken,
      }),
    );
    for (const object of page.Contents ?? []) {
      if (object.Key) keys.push(object.Key);
    }
    continuationToken = page.IsTruncated
      ? page.NextContinuationToken
      : undefined;
  } while (continuationToken);
  return keys;
}

interface StoredConfig {
  channels: Record<
    string,
    {
      version: string;
      rollout_percent: number;
      previous_stable?: string;
      history: string[];
    }
  >;
  quarantined: string[];
  // "<channel>/<version>" → chaves R2 publicadas por essa versão, pra poda
  // apagar com precisão sem precisar listar o bucket.
  uploads: Record<string, string[]>;
}

function readConfig(): StoredConfig {
  try {
    const raw = execFileSync(
      "npx",
      ["wrangler", "kv", "key", "get", "config", "--binding=KV", "--remote"],
      { encoding: "utf-8", env: process.env, shell: true },
    );
    const parsed = JSON.parse(raw) as Partial<StoredConfig>;
    return {
      channels: parsed.channels ?? {},
      quarantined: parsed.quarantined ?? [],
      uploads: parsed.uploads ?? {},
    };
  } catch {
    return { channels: {}, quarantined: [], uploads: {} };
  }
}

function writeConfig(config: StoredConfig) {
  // O JSON passa por arquivo (--path), não como argv direto: no Windows,
  // execFileSync com shell:true roda via cmd.exe, que engole as aspas duplas
  // de uma string grande no argumento — corrompe o JSON antes de chegar no
  // wrangler (config gravada sem nenhuma aspa, JSON.parse quebra no worker).
  const tmpFile = join(tmpdir(), `vectora-release-config-${Date.now()}.json`);
  writeFileSync(tmpFile, JSON.stringify(config));
  try {
    execFileSync(
      "npx",
      [
        "wrangler",
        "kv",
        "key",
        "put",
        "config",
        "--path",
        tmpFile,
        "--binding=KV",
        "--remote",
      ],
      { stdio: "inherit", env: process.env, shell: true },
    );
  } finally {
    rmSync(tmpFile, { force: true });
  }
}

/**
 * Grava a nova versão no canal, descobre o estado real do prefixo R2 e poda
 * versões além de RETENTION_COUNT. O KV continua registrando uploads novos,
 * mas a listagem do bucket também recupera versões criadas antes desse índice.
 */
async function publishVersionAndPrune(
  bucket: string,
  channel: string,
  version: string,
  uploadedKeys: string[],
): Promise<void> {
  const config = readConfig();
  const existing = config.channels[channel];
  const bucketKeys = await listChannelObjects(bucket, channel);
  const discoveredVersions = bucketKeys
    .map((key) => releaseVersionFromKey(channel, key))
    .filter((candidate): candidate is string => candidate !== null);
  const { retained, pruned } = computeRetention(
    sortReleaseVersions([...(existing?.history ?? []), ...discoveredVersions]),
    version,
  );

  config.channels[channel] = {
    version,
    rollout_percent: existing?.rollout_percent ?? 100,
    ...(existing?.version ? { previous_stable: existing.version } : {}),
    history: retained,
  };
  config.uploads[`${channel}/${version}`] = uploadedKeys;

  const keysByVersion = new Map<string, string[]>();
  for (const key of bucketKeys) {
    const keyVersion = releaseVersionFromKey(channel, key);
    if (!keyVersion) continue;
    const keys = keysByVersion.get(keyVersion) ?? [];
    keys.push(key);
    keysByVersion.set(keyVersion, keys);
  }
  const keysToDelete: string[] = [];
  for (const prunedVersion of pruned) {
    const prunedKey = `${channel}/${prunedVersion}`;
    keysToDelete.push(
      ...(keysByVersion.get(prunedVersion) ?? config.uploads[prunedKey] ?? []),
    );
    delete config.uploads[prunedKey];
  }
  await deleteFiles(bucket, [...new Set(keysToDelete)]);

  writeConfig(config);
  if (pruned.length > 0) {
    console.log(
      `✓ versões podadas do canal "${channel}": ${pruned.join(", ")}`,
    );
  }
}

/**
 * Indexa os instaladores reais de `files` por `os/arch`, restrito à
 * `version` publicada — um instalador de release anterior sobrando em
 * `dist` (build incremental, limpeza incompleta) nunca vira o conteúdo do
 * manifesto desta versão. Usado ANTES de montar qualquer manifesto: cada
 * um é reconstruído a partir do instalador real da combinação (ver
 * `buildArchManifest`), nunca do `latest.yml` bruto do disco.
 */
export function indexInstallersByOsArch(
  files: string[],
  dist: string,
  version: string,
): Map<string, InstallerEntry> {
  const installersByOsArch = new Map<string, InstallerEntry>();
  for (const file of files) {
    const match = INSTALLER_RE.exec(file);
    if (!match?.groups) continue;
    const { version: installerVersion, os, arch: rawArch } = match.groups;
    if (installerVersion !== version) continue;
    const key = `${os}/${normalizeInstallerArch(rawArch)}`;
    const already = installersByOsArch.get(key);
    if (already) {
      // Uma combinação pode ter vários formatos (por exemplo, Linux x64 tem
      // AppImage, deb e rpm). O manifesto do electron-updater aceita um único
      // arquivo, mas isso não autoriza descartar os demais: eles são enviados
      // separadamente no loop abaixo e ficam disponíveis para /download.
      const availableFiles = [
        ...(already.availableFiles ?? [already.filename]),
        file,
      ]
        .filter((name, index, names) => names.indexOf(name) === index)
        .sort((left, right) => left.localeCompare(right));
      installersByOsArch.set(key, {
        filename: already.filename,
        path: already.path,
        availableFiles,
      });
      continue;
    }
    installersByOsArch.set(key, {
      filename: file,
      path: join(dist, file),
      availableFiles: [file],
    });
  }
  for (const [key, entry] of installersByOsArch) {
    const os = key.split("/", 1)[0] ?? "";
    const availableFiles = entry.availableFiles ?? [entry.filename];
    const original = selectManifestInstaller(os, availableFiles);
    installersByOsArch.set(key, {
      filename: canonicalAssetName(original) ?? original,
      path: join(dist, original),
      availableFiles,
    });
  }
  return installersByOsArch;
}

/**
 * Escolhe o único arquivo exigido pelo manifesto do electron-updater.
 * Isso não é uma seleção de publicação: todos os candidatos continuam sendo
 * publicados no R2. Os formatos nativos só servem ao download explícito do
 * usuário, enquanto o updater usa o formato que ele próprio entende.
 */
export function selectManifestInstaller(
  os: string,
  filenames: string[],
): string {
  const updaterExtension =
    os === "win" ? ".exe" : os === "mac" ? ".dmg" : ".AppImage";
  const filename = filenames
    .filter((name) => name.endsWith(updaterExtension))
    .sort((left, right) => left.localeCompare(right))[0];
  if (!filename) {
    throw new Error(
      `Nenhum instalador ${updaterExtension} disponível para ${os}`,
    );
  }
  return filename;
}

async function main(): Promise<void> {
  const { channel, version, dist, releaseUrl } = parseArgs(
    process.argv.slice(2),
  );
  const bucket = "vectora-r2";
  const releaseNotes = readReleaseNotes();

  const files = readdirSync(dist).filter(
    (f) => !f.endsWith(".yml.tmp") && !f.startsWith("."),
  );

  const installersByOsArch = indexInstallersByOsArch(files, dist, version);
  validateReleaseFormats(files, version);
  const publicNames = canonicalAssetNames(files, version);

  // Os binários já estão na GitHub Release. O R2 recebe só o manifesto de cada
  // SO e arquitetura e o índice de downloads; os instaladores em `dist` são
  // lidos apenas para calcular hash e tamanho.
  const uploadedKeys: string[] = [];
  for (const file of files) {
    const manifestOs = MANIFEST_OS[file];
    if (!manifestOs) continue;
    for (const arch of MANIFEST_ARCHES[manifestOs] ?? []) {
      const installer = resolveInstaller(
        installersByOsArch,
        manifestOs,
        arch,
        file,
      );
      const manifest = buildArchManifest(
        version,
        installer.path,
        installer.filename,
        releaseNotes,
        manifestDownloadUrl(releaseUrl, installer.path),
      );
      const key = `${channel}/${manifestOs}/${arch}/${version}/latest.yml`;
      await uploadBuffer(
        bucket,
        key,
        Buffer.from(stringify(manifest)),
        CONTENT_TYPES.yml,
      );
      uploadedKeys.push(key);
    }
  }

  const downloadIndex = buildDownloadIndex(
    files,
    version,
    releaseUrl,
    publicNames,
  );
  for (const [osArch, entry] of downloadIndex) {
    const key = `${channel}/${osArch}/${version}/downloads.json`;
    await uploadBuffer(
      bucket,
      key,
      Buffer.from(JSON.stringify({ version, files: entry }, null, 2)),
      CONTENT_TYPES.json,
    );
    uploadedKeys.push(key);
  }

  if (uploadedKeys.length === 0) {
    throw new Error(`Nenhum instalador/manifesto reconhecido em ${dist}`);
  }

  await verifyR2Publication(uploadedKeys, async (key) =>
    s3Client().send(new HeadObjectCommand({ Bucket: bucket, Key: key })),
  );
  await publishVersionAndPrune(bucket, channel, version, uploadedKeys);
  console.log(
    `✓ ${uploadedKeys.length} arquivo(s) publicados no canal "${channel}" v${version}`,
  );
}

if (require.main === module) {
  main().catch((err: unknown) => {
    console.error(err);
    process.exit(1);
  });
}
