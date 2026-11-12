import type { LibraryKind } from "./types";

function isHttpsUrl(value: unknown): boolean {
  if (typeof value !== "string") return false;
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

/** Skills: repositórios com `SKILL.md`, descobertos no GitHub e curados. */
export const skillsKind: LibraryKind = {
  name: "skills",
  publicOrigins: ["curated", "official", "github", "community"],
  verify({ detail }) {
    return isHttpsUrl(detail.source) ? null : "skill_source_must_be_https";
  },
};
