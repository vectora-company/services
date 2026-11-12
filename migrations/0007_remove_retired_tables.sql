-- Remove os dados das funcionalidades retiradas do Services, depois que o
-- Worker que não as usa já está publicado: portal de issues (as issues passam a
-- ser as do GitHub), chaves de API, ingestão de telemetria e as tabelas de
-- direitos e sessões substituídas por `relay_grants` e `relay_sessions`. A
-- lista de espera (`waitlist`) é preservada.
DROP TABLE IF EXISTS issue_promotion_effects;
DROP TABLE IF EXISTS issue_comments;
DROP TABLE IF EXISTS github_webhook_deliveries;
DROP TABLE IF EXISTS issues;
DROP TABLE IF EXISTS api_keys;
DROP TABLE IF EXISTS telemetry_events;
DROP TABLE IF EXISTS feature_sessions;
DROP TABLE IF EXISTS entitlements;
ALTER TABLE audit_events DROP COLUMN feature;
