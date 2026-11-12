-- Remove os dados das funcionalidades retiradas do Services: portal de issues
-- (as issues passam a ser as do GitHub), chaves de API e ingestão de
-- telemetria. A lista de espera (`waitlist`) é preservada.
DROP TABLE IF EXISTS issue_promotion_effects;
DROP TABLE IF EXISTS issue_comments;
DROP TABLE IF EXISTS github_webhook_deliveries;
DROP TABLE IF EXISTS issues;
DROP TABLE IF EXISTS api_keys;
DROP TABLE IF EXISTS telemetry_events;
