# Inventário do Vectora Services

Este documento descreve o que o Worker `vectora-services` declara hoje: bindings, módulos, dados guardados, limites e dependências, mais os fluxos de review hospedado e self-hosted. Ele acompanha o `wrangler.toml`: um binding novo sem linha aqui reprova o teste `tests/scripts/inventory.test.ts`.

Onde a tabela diz **não medido**, ninguém mediu ainda: custo e retenção entram na etapa de operação e observabilidade da issue guarda-chuva, e nenhum número é inventado aqui.

## Bindings declarados

| Binding                    | Tipo             | Nome                       | Dono (módulo)                  | O que guarda                                                                                                                                                                   | Limites declarados                                                                     | Retenção                                                                          | Custo      |
| -------------------------- | ---------------- | -------------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ---------- |
| `GATEWAY_SESSION`          | Durable Object   | `GatewaySession`           | `gateway`                      | sessão do conector, socket único, fila offline de requisições                                                                                                                  | payload de 5 MB (`MAX_PAYLOAD_BYTES`), fila offline com TTL de 10 min (`QUEUE_TTL_MS`) | fila offline: 10 min; sessão: não medido                                          | não medido |
| `OAUTH_RESULT`             | Durable Object   | `OAuthResult`              | `oauth`                        | resultado do device flow de OAuth para polling                                                                                                                                 | —                                                                                      | não medido                                                                        | não medido |
| `GATEWAY_METRICS`          | KV               | `GATEWAY_METRICS`          | `gateway`                      | estado do device flow de OAuth (`oauth:<state>` até o polling consumir)                                                                                                        | —                                                                                      | não medido                                                                        | não medido |
| `KV`                       | KV               | `KV`                       | `updates`                      | canais, rollout e quarentena de releases                                                                                                                                       | —                                                                                      | permanente até a próxima release                                                  | não medido |
| `R2`                       | R2               | `vectora-r2`               | `updates`, `gha-bot`, `issues` | instaladores e manifestos, binário do `vectora-cli`, anexos de issues                                                                                                          | limites de anexo em `issues`                                                           | não medido                                                                        | não medido |
| `DB`                       | D1               | `vectora-db`               | todos os módulos de domínio    | contas, sessões, tokens, assinaturas, entitlements, sessões de recurso, auditoria, organizações e membros, licenças, pagamentos, catálogos, configuração do GH Bot, telemetria | schema único e idempotente em `migrations/0001_schema.sql`                             | conta apagada: soft-delete e hard-delete após 30 dias; demais tabelas: não medido | não medido |
| `EMAIL_QUEUE`              | Queue (producer) | `vectora-email`            | `lib`                          | e-mails transacionais                                                                                                                                                          | consumer em lotes de 10, 3 tentativas                                                  | até a entrega ou a DLQ                                                            | não medido |
| `JOBS_QUEUE`               | Queue (producer) | `vectora-jobs`             | `lib`, `updates`, `gdpr`       | jobs `gdpr_delete_user`, `update_telemetry`, `telemetry_ingest`, `rag_reindex`                                                                                                 | lotes de 10, 3 tentativas, `max_concurrency = 1`                                       | até o processamento ou a DLQ                                                      | não medido |
| DLQ de e-mail              | Queue (consumer) | `vectora-email-dlq`        | `lib`                          | mensagens de e-mail que esgotaram as tentativas                                                                                                                                | —                                                                                      | não medido                                                                        | não medido |
| DLQ de jobs                | Queue (consumer) | `vectora-jobs-dlq`         | `lib`                          | jobs que esgotaram as tentativas                                                                                                                                               | —                                                                                      | não medido                                                                        | não medido |
| `LICENSE_VALIDATE_LIMITER` | Rate limit       | `LICENSE_VALIDATE_LIMITER` | `license`                      | contador por IP                                                                                                                                                                | 30 por 60 s                                                                            | janela de 60 s                                                                    | não medido |
| `AUTH_LOGIN_LIMITER`       | Rate limit       | `AUTH_LOGIN_LIMITER`       | `auth`, `license`              | contador por IP                                                                                                                                                                | 10 por 60 s                                                                            | janela de 60 s                                                                    | não medido |
| `GATEWAY_LIMITER`          | Rate limit       | `GATEWAY_LIMITER`          | `gateway`                      | contador por IP                                                                                                                                                                | 20 por 60 s                                                                            | janela de 60 s                                                                    | não medido |
| Cron                       | Trigger          | `0 3 * * *`                | `gdpr`                         | enfileira um job de apagamento por usuário expirado                                                                                                                            | uma execução por dia                                                                   | —                                                                                 | não medido |
| Rota                       | Zona             | `*.vectora.chat/*`         | `gateway`                      | `gateway.vectora.chat` e `{token}.vectora.chat`                                                                                                                                | —                                                                                      | —                                                                                 | não medido |

## Módulos de `src/`

| Módulo           | Responsabilidade                                                                                                                                                                                              | Autenticação                                                                                            |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `gateway`        | registro do host, WebSocket, health e revogação da sessão, encaminhamento de webhooks e callbacks                                                                                                             | token de gateway, `VECTORA_APP_SECRET` no registro, segredo interno entre Worker e Durable Object       |
| `oauth`          | device flow que liga a conta ao gateway e o OAuth central das integrações                                                                                                                                     | sessão web ou segredo de polling                                                                        |
| `auth`           | cadastro, login, logout, refresh e verificação de e-mail                                                                                                                                                      | sessão por cookie                                                                                       |
| `profile`        | dados do perfil da conta                                                                                                                                                                                      | sessão                                                                                                  |
| `billing`        | checkout, portal e webhooks do Stripe e do Asaas                                                                                                                                                              | sessão; webhooks por assinatura                                                                         |
| `license`        | validação e rotação do token de licença, login do agente, portal                                                                                                                                              | token de licença ou sessão; validação pública com rate limit                                            |
| `gdpr`           | soft-delete e hard-delete por fila                                                                                                                                                                            | sessão                                                                                                  |
| `api-keys`       | chaves de API da conta                                                                                                                                                                                        | sessão                                                                                                  |
| `issues`         | portal de issues, anexos e sincronização com o GitHub                                                                                                                                                         | Turnstile contra automação e segredo do webhook do GitHub                                               |
| `memory-buckets` | catálogo e download de bancos RAG pré-indexados                                                                                                                                                               | sessão; operações de curadoria por administrador                                                        |
| `registry`       | catálogos de MCP, skills e extensões                                                                                                                                                                          | leitura pública; publicação autenticada; verificação por administrador                                  |
| `telemetry`      | ingestão de eventos e resultado de update                                                                                                                                                                     | pública, só enfileira                                                                                   |
| `updates`        | distribuição de releases, rollout e quarentena                                                                                                                                                                | pública para download e manifesto                                                                       |
| `admin`          | operações administrativas e curadoria                                                                                                                                                                         | papel administrativo                                                                                    |
| `entitlements`   | decisão de acesso a recursos no servidor, a partir de entitlements versionados por conta; concessão restrita a administradores                                                                                | sessão web; concessão por administrador                                                                 |
| `audit`          | trilha de auditoria só de acréscimo: concessões, acessos, convites, papéis e organização                                                                                                                      | não expõe rota própria; leitura por `/organizations/:id/audit` e `/entitlements/admin/:accountId/audit` |
| `organizations`  | organizações (tenants) com membros, papéis owner/admin/member, assentos, convites por email (expiração, revogação, reenvio, uso único) auditoria e entitlements por organização; transferência de propriedade | sessão web; assentos, suspensão e concessão por administrador                                           |
| `gha-bot`        | tokens, configuração, jobs de review e callbacks do GH Bot                                                                                                                                                    | token do bot e segredo de callback por job                                                              |
| `contracts`      | contratos versionados de identidade, entitlements, dispositivos, sessões, eventos, jobs e callbacks                                                                                                           | não expõe rota                                                                                          |
| `lib`            | e-mail, filas, Turnstile e versionamento                                                                                                                                                                      | —                                                                                                       |

## Segredos

Os valores ficam no Cloudflare (`wrangler secret put`) e nunca neste repositório. O README lista os nomes e o `wrangler.toml` comenta o papel de cada um.

## Fluxos de review do GH Bot

### Hospedado (a chave do provider vai ao runner)

```mermaid
sequenceDiagram
  participant A as Action no runner
  participant S as Services
  participant R as R2
  A->>S: GET /gha-bot/config (token do bot)
  S-->>A: mode hosted, provider, modelo, chave
  A->>S: GET /gha-bot/download/latest
  S->>R: vectora-cli-linux-x64.tar.gz
  R-->>A: binário
  A->>A: vectora-cli run (diff por stdin)
  A->>A: publica o comentário com o token do GitHub
```

### Self-hosted (o review roda na instância do usuário)

```mermaid
sequenceDiagram
  participant A as Action no runner
  participant S as Services
  participant G as GatewaySession
  participant H as Host self-hosted
  A->>S: GET /gha-bot/config (token do bot)
  S-->>A: mode self-hosted e job_endpoint
  A->>S: POST /gha-bot/review (diff e metadados)
  S->>G: despacha review_job pelo túnel
  S-->>A: 202 com job_id
  G->>H: review_job
  H->>S: POST /gha-bot/review/:id/result (segredo do job)
  A->>S: GET /gha-bot/review/:id até terminar
  S-->>A: review_text ou erro
  A->>A: publica o comentário com o token do GitHub
```

### Relay Pro para o Mobile Companion (alvo, não implementado)

Ainda não existe. O desenho está na issue guarda-chuva: conector de saída do host, Worker que valida o entitlement antes do upgrade e Durable Object com papéis separados de host e dispositivos, com eventos incrementais por cursor. O que já está definido é o contrato em `src/contracts`; a sessão do gateway atual continua com um único socket e não serve a esse fluxo.

## Contratos versionados

`src/contracts` declara, com `zod`, os formatos v1 de principal, entitlement, pareamento de dispositivo, sessão remota, comando, confirmação, evento, job e callback, além de funções puras (decisão de entitlement, estado do pareamento, máquina de estados do job, chave de idempotência e ação sobre o cursor de retomada). Nenhuma rota usa esses contratos ainda.

- **Faixa suportada:** `CONTRACT_VERSIONS` declara a versão maior mínima e máxima de cada contrato, e `negotiateMajor` escolhe a maior versão em comum entre cliente e servidor.
- **Compatibilidade:** `tests/contracts/fixtures.ts` guarda payloads v1 congelados. Uma mudança que os quebre exige uma nova versão maior.
- **Remoção:** uma versão só sai da faixa depois de a seguinte ter ficado publicada por pelo menos uma versão maior.
- **Rigor:** todo objeto é estrito. Campo desconhecido, id com separador, data fora do formato e operação fora da lista positiva são recusados.

## Lacunas conhecidas

- Custo e retenção das tabelas, dos Durable Objects e das filas: não medido.
- O gateway atual mantém um único socket de conector, correlaciona uma resposta HTTP inteira e guarda requisições offline por 10 minutos, o que não serve a decisões de aprovação humana remota.
- Entitlements por conta existem em `entitlements` e já são consultáveis, mas `license` e `billing` ainda decidem pelo plano Pro binário da assinatura; a migração é uma fatia própria da issue de entitlements.
- Não há isolamento por organização: o modelo de dados é por conta.
