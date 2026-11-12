import { z } from "zod";
import type { LibraryKind } from "./types";

/**
 * O Worker lê o upload inteiro em memória (limite de 128 MB), então o teto
 * fica bem abaixo disso.
 */
export const MEMORY_BUCKET_MAX_BYTES = 25 * 1024 * 1024;
export const MEMORY_BUCKET_PREFIX = "library/memory-buckets/";

export const MemoryBucketManifestSchema = z
  .object({
    name: z.string().trim().min(1),
    description: z.string().trim().default(""),
    embed_model: z.string().trim().min(1),
    license: z.string().trim().default(""),
    version: z.string().trim().default("0.0.1"),
    package_name: z.string().trim().optional(),
  })
  .strict();

/** Memory Buckets: bancos RAG pré-indexados, publicados por usuários. */
export const memoryBucketsKind: LibraryKind = {
  name: "memory-buckets",
  publicOrigins: ["curated", "official", "github", "community"],
  manifest: MemoryBucketManifestSchema as unknown as NonNullable<
    LibraryKind["manifest"]
  >,
  // Os buckets anteriores à Library ficaram em `memory-buckets/`.
  storage: {
    prefixes: [MEMORY_BUCKET_PREFIX, "memory-buckets/"],
    maxBytes: MEMORY_BUCKET_MAX_BYTES,
  },
  verify({ detail, version }) {
    if (version.sourceUrl) return null;
    if (!version.checksum) return "bucket_without_checksum";
    const embedModel =
      typeof detail.embed_model === "string" ? detail.embed_model : "";
    return embedModel ? null : "bucket_without_embed_model";
  },
};
