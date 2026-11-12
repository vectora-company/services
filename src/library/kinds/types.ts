import type { ZodType } from "zod";

export const LIBRARY_KINDS = ["mcp", "skills", "memory-buckets"] as const;
export type LibraryKindName = (typeof LIBRARY_KINDS)[number];

export type LibraryOrigin = "curated" | "official" | "github" | "community";

/**
 * O que um tipo da Library entrega ao registry. Busca, versões, download,
 * contadores e curadoria são do motor; o tipo só declara o que é específico
 * dele.
 */
export interface LibraryKind {
  name: LibraryKindName;
  /** Origens que aparecem na listagem pública. */
  publicOrigins: readonly LibraryOrigin[];
  /** Schema do manifesto de uma publicação; ausente quando o tipo não aceita publicação. */
  manifest?: ZodType<Record<string, unknown>>;
  /** Prefixo do R2 e teto de bytes dos arquivos; ausente quando o tipo só guarda metadados. */
  storage?: { prefixes: readonly string[]; maxBytes: number };
  /**
   * Verificador de integridade: devolve o motivo da recusa, ou `null` quando a
   * entrada pode entrar no índice. Não substitui a curadoria do administrador.
   */
  verify(entry: {
    slug: string;
    detail: Record<string, unknown>;
    version: { checksum?: string | null; sourceUrl?: string | null };
  }): string | null;
}
