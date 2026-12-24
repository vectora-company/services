# vectora-services

Worker único no Cloudflare que serve `gateway/`, `updates/` e
auth/billing/license/GDPR/profile/library/relay remoto/organizações. Domínios:

- `gateway.vectora.chat` + `{token}.vectora.chat` — proxy WebSocket
  bidirecional de OAuth/webhooks pro app desktop (`src/gateway/`, ex-relay —
  renomeado sem alias de transição, decisão do produto: não havia clientes
  antigos em produção pra coordenar).
- `services.vectora.company` — tudo o mais montado num único Hono app em
  `src/index.ts`: auth/billing/license/GDPR/profile/library/
  relay remoto/organizações **e** updates (distribuição de releases pro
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

## Integrações

Consulte o [catálogo de integrações](docs/integracoes.md) para capacidades, autenticação e prioridades.

## Rotas

O nível de cada rota (público, Free, admin ou Pro) está em [docs/acesso.md](docs/acesso.md) e em `src/access/policy.ts`. Free exige login; o broker de integrações OAuth é público e valida cada transação pelo verificador. Uma rota nova só sobe depois de declarar o nível.

**gateway** (`gateway.vectora.chat`):

- `POST /register` — autenticado pelo token de licença Pro (`vectora_token` no
  corpo), sem segredo embutido no app; troca o fingerprint da máquina por um token de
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

- `/auth/*` — signup, login, magic-link e verificação de e-mail são **públicos**; `logout` e `me` são **Free**. `/auth/oauth/*` é o login com GitHub e Google (botão único: identidade nova cria a conta, conhecida entra, e-mail verificado vincula) — contrato e configuração em [docs/oauth-login.md](docs/oauth-login.md).
- `/profile/*` — **Free.** Dados de perfil da conta.
- `/billing/*` — **Free**, exceto o webhook (público, assinado). Checkout/portal/webhooks (Stripe INTL + Asaas BR), sessão
  web autenticada por cookie.
- `/license/*` — **Free**, exceto `validate` e `agent-login` (públicos). Validação/rotação de `VECTORA_TOKEN`, `agent-login`
  (email+senha → token, usado pelo backend Python), `portal` (mesma lógica
  de `/billing/portal`, mas autenticado pelo token em vez de sessão — é a
  rota que o backend Python chama).
- `/oauth/*` — `POST /oauth/device` é **Free** (login do app pelo navegador, que entrega o Vectora token ao app); o OAuth central das integrações (GitHub, GitLab, Google) é público, sem conta ou assinatura Vectora. A entrega exige o verificador de uso único.
- `/gdpr/*` — **Free.** Soft-delete + Cron Trigger diário que só enfileira 1 job
  `gdpr_delete_user` por usuário expirado (hard-delete de verdade acontece
  no consumer, `hardDeleteOneUser`).
- `/remote-relay/*` — **Pro.** `GET /` devolve a decisão do servidor (liberado ou o motivo da negativa) e o direito de uso da própria conta; `POST /sessions` abre uma sessão; `POST /sessions/check` (público, o token é a credencial) a confere; `/admin/*` concede, suspende e audita. Detalhes em [docs/remote-relay.md](docs/remote-relay.md).
- `/organizations/*` — criar exige **Pro**; os membros usam a organização com login (Free) enquanto o dono tiver Pro, e a transferência exige que o novo dono tenha Pro. Organizações com membros e papéis: `POST /` cria (quem cria é owner), `GET /` e `GET /:id` listam as suas, `/:id/members` lista, altera (`PATCH`) e remove (`DELETE`) membros conforme o papel, `POST /:id/transfer` passa a propriedade; `PUT /admin/:id` define assentos e suspensão e `PUT /admin/:id/remote-relay` concede o direito de uso do relay à organização (só administrador); `GET /:id/remote-relay` devolve a decisão para membros. Convites: `POST /:id/invites` (owner/admin; ocupa assento, expira em 7 dias, token só no email), `GET` lista pendentes, `DELETE /:id/invites/:inviteId` revoga, `POST /:id/invites/:inviteId/resend` reenvia com token novo e `POST /invites/accept` consome o convite (uso único, só a conta do email convidado). `GET /:id/audit` lista a auditoria da organização (owner/admin).
- `/waitlist` — **público.** Inscrição na lista de espera, com Turnstile.
- `/library/*` — **Free** (login). MCP, Skills e Memory Buckets numa só rota,
  com um registry único (`src/library/registry.ts`) e um módulo por tipo em
  `src/library/kinds/`. Cada tipo declara o manifesto, o verificador de
  integridade, as origens públicas e, quando guarda arquivos, o prefixo do R2.
  - `GET /library/:kind` (`mcp`, `skills`, `memory-buckets`) lista com `?q=`
    (busca FTS5 por prefixo), `?category=` e `?tags=`.
  - `GET /library/:kind/item?slug=` devolve a entrada e todas as versões; o
    `slug` vai na query porque pode conter `/`.
  - `GET /library/:kind/download?slug=&version=` serve o arquivo do R2 (ou
    redireciona para a fonte externa) e conta o download.
  - `POST /library/memory-buckets` publica (multipart: `name`, `embed_model`,
    `file`, e opcionais `description`, `license`, `version`, `package_name`).
    Só o publicador, ou um administrador, publica nova versão de um `slug`.
  - `GET /library/status/:kind` (`mcp` e `skills`) informa a última sincronização.
  - `PATCH /library/admin/verify` (**admin**) marca uma entrada como verificada.
  - O catálogo de MCP vem do registry oficial do MCP; as skills são
    descobertas por busca de `SKILL.md` no GitHub e curadas por administrador.
    Extensões (Vext) entram como um tipo novo quando o SDK existir.
  - D1 guarda o índice (`library_entries`, `library_versions`, `library_search`)
    e o R2 guarda os arquivos, sob `library/memory-buckets/`.

## Bindings (`wrangler.toml`)

- Durable Object `GATEWAY_SESSION` (classe `GatewaySession`).
- KV `GATEWAY_METRICS` — estado de OAuth device flow do gateway.
- R2 `R2` (bucket `vectora-r2`) — manifestos de atualização e índices de
  download. Os instaladores ficam na GitHub Release da Vectora, não no R2.
- KV `KV` — config de canais/rollout/quarentena do updates.
- D1 `DB` (`vectora-db`) — users/sessions/tokens/subscriptions/license_checks/
  payment_events/email_verifications/library_entries/library_versions/library_search e
  direitos de uso (`migrations/`).
- Cron Trigger diário (`[triggers]`) — GDPR (enfileira, não deleta direto).
- Queue `vectora-email` (producer `EMAIL_QUEUE`) — todo `sendEmail` real
  passa por aqui; consumer em `src/queue-consumer.ts`, DLQ
  `vectora-email-dlq`.
- Queue `vectora-jobs` (producer `JOBS_QUEUE`, `max_concurrency = 1`,
  proposital — serializa a telemetria de update, matando a race condition
  que existia no read-modify-write direto em KV) — jobs `gdpr_delete_user`,
  `update_telemetry`; DLQ
  `vectora-jobs-dlq`.

O preflight mantém compatibilidade com catálogos antigos. Novas mudanças de
schema devem ser migrations versionadas.

### Schema D1

`migrations/0001_schema.sql` é o bootstrap idempotente usado somente para
provisionar um D1 vazio. Mudanças em bancos existentes são migrations SQL
numeradas e rastreadas pelo Wrangler; não edite uma migration já aplicada.
Em um banco existente, execute as migrations pendentes:

```bash
pnpm install --frozen-lockfile
pnpm exec wrangler d1 migrations apply vectora-db --remote
```

O `scons prod` faz o mesmo e, antes das migrations, completa as colunas dos
catálogos antigos que a migration `0008` copia para a Library.

O bootstrap só é aplicado quando a tabela principal `users` ainda não existe.
Em deploys seguintes, o workflow aplica as migrations versionadas pendentes.
Compatibilidade legada deve ser expressa em uma migration numerada, nunca em
alterações avulsas de schema no workflow ou no preflight.

- Secrets (via `wrangler secret put`, não no `.toml`): `GATEWAY_HMAC_SECRET`,
  `VECTORA_OAUTH_SECRET` (gateway); `RESEND_API_KEY` (email transacional);
  `TURNSTILE_SECRET_KEY` (anti-bot); `STRIPE_SECRET_KEY`,
  `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_PRO_USD` (billing INTL);
  `ASAAS_API_KEY`, `ASAAS_API_URL`, `ASAAS_WEBHOOK_SECRET` (billing BR);
  `GITHUB_LOGIN_OAUTH_CLIENT_ID`, `GITHUB_LOGIN_OAUTH_CLIENT_SECRET`,
  `GOOGLE_LOGIN_OAUTH_CLIENT_ID`, `GOOGLE_LOGIN_OAUTH_CLIENT_SECRET` (login
  com GitHub/Google, cadastro separado do das integrações — ver
  docs/oauth-login.md); `GITHUB_TOKEN` (descoberta de skills da Library no GitHub, necessário para a
  busca autenticada de `SKILL.md`; sem ele a descoberta de terceiros fica
  desabilitada).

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
URLs é `https://github.com/vectora-company/vectora/releases/download/vX.Y.Z`; use
`--release-url=<url>` para trocá-la (só `https://github.com`). Para a linha de
manutenção, use `--channel=maintenance`.

## Diagnóstico local

`scons doctor` verifica as ferramentas, o `wrangler.toml` e as migrations em
SQLite em memória. Para saída estruturada, use
`uv run python utils/doctor.py --json`. O comando não acessa a Cloudflare.
O [runbook do relay](docs/relay-operacao.md) descreve a inspeção administrativa
e a medição operacional.

## Testes

`@cloudflare/vitest-plugin` (miniflare real, não mocks manuais) —
`pnpm test`. Alguns testes de Durable Object são pulados no Windows
(`TEST_IS_WINDOWS=1`) por um lock de SQLite do workerd que não libera antes
do cleanup do isolated storage; rodam normalmente em CI (Linux).
