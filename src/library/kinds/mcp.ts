import type { LibraryKind } from "./types";

/** Servidores MCP: catálogo sincronizado do registry oficial, sem publicação. */
export const mcpKind: LibraryKind = {
  name: "mcp",
  publicOrigins: ["official"],
  verify({ detail }) {
    const installCmd =
      typeof detail.install_cmd === "string" ? detail.install_cmd.trim() : "";
    const serverUrl =
      typeof detail.server_url === "string" ? detail.server_url.trim() : "";
    return installCmd || serverUrl ? null : "mcp_without_install_target";
  },
};
