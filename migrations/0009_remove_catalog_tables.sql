-- Remove os catálogos substituídos pela Library (`library_entries`,
-- `library_versions`): MCP, Skills e Memory Buckets agora vivem no índice
-- único criado pela migration 0008, que já copiou os dados.
DROP TABLE IF EXISTS mcp_catalog;
DROP TABLE IF EXISTS skills_catalog;
DROP TABLE IF EXISTS rag_packages;
