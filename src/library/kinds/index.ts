import { mcpKind } from "./mcp";
import { memoryBucketsKind } from "./memory-buckets";
import { skillsKind } from "./skills";
import { LIBRARY_KINDS, type LibraryKind, type LibraryKindName } from "./types";

const KINDS: Record<LibraryKindName, LibraryKind> = {
  mcp: mcpKind,
  skills: skillsKind,
  "memory-buckets": memoryBucketsKind,
};

export function getKind(name: string): LibraryKind | null {
  return (LIBRARY_KINDS as readonly string[]).includes(name)
    ? KINDS[name as LibraryKindName]
    : null;
}

export { LIBRARY_KINDS };
export type { LibraryKind, LibraryKindName, LibraryOrigin } from "./types";
