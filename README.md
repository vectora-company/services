# vectora-services

Worker único no Cloudflare que serve `gateway/`, `updates/` e
auth/billing/license/GDPR/api-keys/issues/memory-buckets/registry. Domínios:

- `gateway.vectora.chat` + `{token}.vectora.chat` — proxy WebSocket
  bidirecional de OAuth/webhooks pro app desktop (`src/gateway/`, ex-relay —
  renomeado sem alias de transição, decisão do produto: não havia clientes
  antigos em produção pra coordenar).
- `services.vectora.company` — tudo o mais montado num único Hono app em
  `src/index.ts`: auth/billing/license/GDPR/api-keys/issues/memory-buckets/
  registry/telemetry **e** updates (distribuição de releases pro
  `electron-updater` + download público de primeira instalação,
  `src/updates/`) — mesclado na raiz via `.route("/", updatesApp)`, sem
  domínio próprio.

Dispatch por hostname em `src/index.ts`: só gateway tem host dedicado;
qualquer outro host cai no app único de `services.vectora.company`.

**Decisão de arquitetura**: `src/gateway/index.ts` é um `ExportedHandler`
cru (roteamento manual por `startsWith`/`slice` de path), não um sub-app
Hono como todo o resto do repo — upgrade de WebSocket + Durable Object não
combina bem com o roteador padrão do Hono. Intencional, não um desvio de
padrão a corrigir.

## Rotas

**gateway** (`gateway.vectora.chat`):

- `POST /register` — autenticado por `VECTORA_APP_SECRET` (secret fixo por
  produto, embutido no binário Nuitka — igual pra toda instalação) via
  `Authorization: Bearer`; troca o fingerprint da máquina por um token de
  gateway de 6 caracteres + URL de WebSocket.
- `GET|POST /ws/:token` — upgrade pra WebSocket, vira a sessão ativa da
  Durable Object `GatewaySession`.
- `GET /health/:token` — `{connected, queued}`.
- `DELETE /gateway/session/:token` — revoga a sessão.
- `POST /oauth/token` / `GET /oauth/token/:state` — device flow de OAuth
  (a company grava o token trocado, o backend consome via polling).

**gateway** (`{token}.vectora.chat`, qualquer path): webhooks/callbacks OAuth
de terceiros (GitHub etc.) — encaminhados pro backend local via WebSocket se
conectado, ou enfileirados (TTL 10min) se offline.

**updates** (`services.vectora.company`, mesclado na raiz — sem prefixo):

- `GET /updates/:channel/:os/:arch/latest.yml` — manifesto do
  electron-updater (sem token — Free não tem conta).
- `GET /updates/:channel/:os/:arch/:version/:filename` — redireciona o
  instalador e o blockmap para o anexo da GitHub Release (versões antigas, com
  o binário no R2, continuam sendo servidas daqui).
- `GET /download/:channel/:target` (`:target` = `win-x64.exe`, `win-arm64.msi`,
  `mac-arm64.dmg`, `linux-x64.pkg.tar.zst` etc.) — download de primeira instalação (sem token, sem rollout — sempre a
  versão estável do canal). Redireciona (302) para o anexo da GitHub Release,
  pelo índice `downloads.json` da versão; sem o índice, serve o binário do R2.
- `POST /telemetry/update-result` — só enfileira (job `update_telemetry`); a
  contagem de sucesso/falha e a quarentena automática após 3 falhas em 1h
  rodam no consumer da fila `vectora-jobs` (`processUpdateTelemetry`).

**services** (`services.vectora.company`) — Hono, um router por
responsabilidade, tudo sobre D1 (sem RLS — autorização é código, em cada
handler):

- `/auth/*` — signup, login, logout, refresh, verificação de email.
- `/profile/*` — dados de perfil da conta.
- `/billing/*` — checkout/portal/webhooks (Stripe INTL + Asaas BR), sessão
  web autenticada por cookie.
- `/license/*` — validação/rotação de `VECTORA_TOKEN`, `agent-login`
  (email+senha → token, usado pelo backend Python), `portal` (mesma lógica
  de `/billing/portal`, mas autenticado pelo token em vez de sessão — é a
  rota que o backend Python chama).
- `/oauth/*` — device flow que conecta a conta vectora.company ao gateway.
- `/gdpr/*` — soft-delete + Cron Trigger diário que só enfileira 1 job
  `gdpr_delete_user` por usuário expirado (hard-delete de verdade acontece
  no consumer, `hardDeleteOneUser`).
- `/entitlements/*` — `GET /:feature` devolve a decisão do servidor (liberado ou o motivo da negativa) e o entitlement da própria conta; `PUT /admin/:accountId/:feature` concede, suspende ou revoga (só administrador). Sessões de recurso: `POST /:feature/sessions` abre (respeita o limite de sessões simultâneas) e `POST /sessions/check` confere e refaz a decisão; mudar o entitlement derruba as sessões dependentes. `GET /admin/:accountId/audit` lê a auditoria. Detalhes em [docs/entitlements.md](docs/entitlements.md).
- `/organizations/*` — organizações com membros e papéis: `POST /` cria (quem cria é owner), `GET /` e `GET /:id` listam as suas, `/:id/members` lista, altera (`PATCH`) e remove (`DELETE`) membros conforme o papel, `POST /:id/transfer` passa a propriedade; `PUT /admin/:id` define assentos e suspensão e `PUT /admin/:id/entitlements/:feature` concede entitlement à organização (só administrador); `GET /:id/entitlements/:feature` devolve a decisão para membros. Convites: `POST /:id/invites` (owner/admin; ocupa assento, expira em 7 dias, token só no email), `GET` lista pendentes, `DELETE /:id/invites/:inviteId` revoga, `POST /:id/invites/:inviteId/resend` reenvia com token novo e `POST /invites/accept` consome o convite (uso único, só a conta do email convidado). `GET /:id/audit` lista a auditoria da organização (owner/admin).
- `/api-keys/*`, `/issues/*` — gestão de chaves e tickets de suporte.
- `/memory-buckets/*` — catálogo + download de bancos RAG pré-indexados (Fase E
  segue fora de escopo — nenhum pacote real ainda). `POST /:id/reindex`
  enfileira de verdade (`rag_reindex`), mas o consumer sempre marca
  `status='failed'`: não existe provedor de storage externo configurado.
- `/registry/*` — `mcp`, `skills`, `extensions` — um registry com catálogos
  relacionados. `mcp` já lê D1 de
  verdade (6 conectores curados no seed + discovery automático). `skills`
  também lê D1 e agora aceita publish da comunidade (`POST /skills`,
  autenticado, `verified=0` até curadoria via `PATCH
/admin/skills/:id/verify`) — lista vazia continua sendo estado válido até
  a primeira publicação/curadoria. `?q=`/`?category=`/`?tags=` filtram os
  dois catálogos. Só `extensions` continua placeholder (`{entries: []}`) —
  depende do SDK de extensões, que ainda não existe.
- `/telemetry/ingest` — ingestão genérica de eventos do backend Python local
  (sem auth — Free não tem conta); só enfileira (`telemetry_ingest`), grava
  em `telemetry_events` no consumer.

## Bindings (`wrangler.toml`)

- Durable Object `GATEWAY_SESSION` (classe `GatewaySession`).
- KV `GATEWAY_METRICS` — estado de OAuth device flow do gateway.
- R2 `R2` (bucket `vectora-r2`) — manifestos de atualização e índices de
  download. Os instaladores ficam na GitHub Release do Vectora, não no R2.
- KV `KV` — config de canais/rollout/quarentena do updates.
- D1 `DB` (`vectora-db`) — users/sessions/tokens/subscriptions/license_checks/
  payment_events/email_verifications/rag_packages/telemetry_events
  (`migrations/`).
- Cron Trigger diário (`[triggers]`) — GDPR (enfileira, não deleta direto).
- Queue `vectora-email` (producer `EMAIL_QUEUE`) — todo `sendEmail` real
  passa por aqui; consumer em `src/queue-consumer.ts`, DLQ
  `vectora-email-dlq`.
- Queue `vectora-jobs` (producer `JOBS_QUEUE`, `max_concurrency = 1`,
  proposital — serializa a telemetria de update, matando a race condition
  que existia no read-modify-write direto em KV) — jobs `gdpr_delete_user`,
  `update_telemetry`, `telemetry_ingest`, `rag_reindex`; DLQ
  `vectora-jobs-dlq`.

O preflight acima prepara bancos existentes para receber o schema completo e as
operações de registry descritas a seguir.

### Schema D1

`migrations/0001_schema.sql` é a única migration SQL do serviço. Ela declara o
shape completo das tabelas e índices e usa apenas operações idempotentes
(`CREATE ... IF NOT EXISTS`, `INSERT OR IGNORE` e `ON CONFLICT`). Reaplique o
arquivo inteiro quando necessário. Em um banco já existente, execute primeiro
o preflight de compatibilidade para adicionar colunas legadas ausentes:

```bash
pnpm install --frozen-lockfile
bash scripts/d1_catalog_preflight.sh
pnpm exec wrangler d1 execute vectora-db --remote --file=migrations/0001_schema.sql
```

O preflight consulta o schema antes de cada alteração e pode ser repetido com
segurança. Em bancos novos, ele não altera nada e o `CREATE TABLE` do 0001
provisiona o shape completo.

O workflow de deploy mantém uma etapa de compatibilidade separada somente para
bancos D1 legados que ainda não possuem colunas introduzidas antes da
consolidação; essa etapa consulta `PRAGMA table_info` antes de cada alteração e
é segura para ser executada novamente. Nenhuma nova migration numerada deve
ser criada.

- Secrets (via `wrangler secret put`, não no `.toml`): `VECTORA_APP_SECRET`
  (secret fixo por produto, autentica `POST /register`), `GATEWAY_HMAC_SECRET`,
  `VECTORA_OAUTH_SECRET` (gateway); `RESEND_API_KEY` (email transacional);
  `TURNSTILE_SECRET_KEY` (anti-bot); `STRIPE_SECRET_KEY`,
  `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_PRO_USD` (billing INTL);
  `ASAAS_API_KEY`, `ASAAS_API_URL`, `ASAAS_WEBHOOK_SECRET` (billing BR);
  `GHA_BOT_ENCRYPTION_KEY` (gha-bot, chave mestra AES-256-GCM);
  `GITHUB_TOKEN` (registry discovery de skills no GitHub, necessário para a
  busca autenticada de `SKILL.md`; sem ele a descoberta de terceiros fica
  desabilitada e o catálogo ainda pode receber publicações via `POST /skills`).

## Publicar a distribuição de updates

Os instaladores são gerados pelo pipeline do app (repositório `vectora`) e
ficam na GitHub Release dele. Depois que a release existe, com os artefatos
numa pasta local (lidos só para calcular hash e tamanho):

```powershell
pnpm run release -- --channel=latest --version=X.Y.Z --dist=<pasta dos instaladores>
```

Sobe para o R2 apenas o manifesto `latest.yml` de cada SO e arquitetura, com a
URL de cada arquivo na release, e o índice `downloads.json` da versão, e atualiza
o canal no KV (`scripts/release.ts`). Nenhum binário é enviado ao R2. A base das
URLs é `https://github.com/vectora-ltda/vectora/releases/download/vX.Y.Z`; use
`--release-url=<url>` para trocá-la (só `https://github.com`). Para a linha de
manutenção, use `--channel=maintenance`.

## Testes

`@cloudflare/vitest-plugin` (miniflare real, não mocks manuais) —
`pnpm test`. Alguns testes de Durable Object são pulados no Windows
(`TEST_IS_WINDOWS=1`) por um lock de SQLite do workerd que não libera antes
do cleanup do isolated storage; rodam normalmente em CI (Linux).
