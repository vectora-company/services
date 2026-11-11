## [0.1.2] (2026-11-11)

Esta seção reúne as alterações publicadas nesta versão.

### Features

Os recursos incluídos nesta versão são listados abaixo.

- feat: remove integração antiga e aplicar entitlement Pro (#38)

## [0.1.1] (2026-11-06)

Esta seção reúne as alterações publicadas nesta versão.

### Bug Fixes

As correções incluídas nesta versão são listadas abaixo.

- fix(ci): ler a data de tags anotadas como número único no Release Please (#34)

# Changelog

## [0.1.0] (2026-11-06)

Primeira versão do Services, o Worker da Cloudflare que serve o ecossistema Vectora. Todas as entradas abaixo são novidades desta versão.

### Features

- gateway: relay bidirecional de OAuth e webhooks por WebSocket para o app desktop, com sessão em Durable Object, registro por fingerprint da máquina, revogação de sessão e fila de entrega de 10 minutos quando o app está offline
- gateway: subdomínio por token (`{token}.vectora.chat`) para callbacks de terceiros
- oauth: device flow que conecta a conta vectora.company ao gateway
- auth: cadastro, login, logout, refresh de sessão e verificação de e-mail, com proteção anti-bot por Turnstile
- profile: dados de perfil da conta
- billing: checkout, portal e webhooks de pagamento com Stripe (internacional) e Asaas (Brasil), com sessão web por cookie
- license: validação e rotação do `VECTORA_TOKEN`, login de agente por e-mail e senha e acesso ao portal de cobrança pelo token
- entitlements: decisão do servidor sobre liberação de cada recurso, com concessão, suspensão e revogação administrativas
- organizations: organizações com membros e papéis, criação, listagem, alteração e remoção de membros
- api-keys: gestão de chaves de API
- issues: tickets de suporte
- gdpr: exclusão de conta com período de carência e remoção definitiva por job agendado
- memory-buckets: catálogo e download de bancos RAG pré-indexados, com reindexação enfileirada
- registry: catálogos de MCP, skills e extensions com busca por texto, categoria e tags, descoberta de skills no GitHub, publicação pela comunidade e curadoria administrativa
- audit: trilha de auditoria das ações administrativas
- telemetry: ingestão de eventos do backend local e resultado de atualizações, processados por fila
- updates: distribuição de releases do app pelo R2 e KV, com manifesto `latest.yml` para o electron-updater, canais `latest` e `maintenance`, rollout, quarentena automática após falhas e download público de primeira instalação
- updates: nomes públicos padronizados dos instaladores (`Vectora-<versão>-<os>-<arch>.<ext>`) para Windows, macOS e Linux, incluindo arm64 e pacman
- jobs: filas `vectora-email` e `vectora-jobs` com DLQ, e Cron Trigger diário para a rotina de GDPR
- d1: schema único e idempotente em `migrations/0001_schema.sql`, com preflight de compatibilidade para bancos existentes
- release: publicação dos instaladores com `pnpm release` e pelo workflow `publish-updates.yml`
- ci: workflows de testes e deploy, Release Please, linhas de release e milestones, rótulos e verificações de PR
- tooling: alvos SCons (`prod`, `tests`, `coverage`, `lint`, `update`, `clean`) para deploy e rotinas locais
