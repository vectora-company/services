# Inventário do Vectora Services

Este documento descreve o que o Worker `vectora-services` declara hoje: bindings, módulos, dados guardados, limites e dependências. Ele acompanha o `wrangler.toml`: um binding novo sem linha aqui reprova o teste `tests/scripts/inventory.test.ts`.

Onde a tabela diz **não medido**, ninguém mediu ainda: custo e retenção entram na etapa de operação e observabilidade da issue guarda-chuva, e nenhum número é inventado aqui.

## Bindings declarados

| Binding                    | Tipo             | Nome                       | Dono (módulo)               | O que guarda                                                                                                                                                 | Limites declarados                                                                     | Retenção                                                                          | Custo      |
| -------------------------- | ---------------- | -------------------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ---------- |
| `GATEWAY_SESSION`          | Durable Object   | `GatewaySession`           | `gateway`                   | sessão do conector, socket único, fila offline de requisições                                                                                                | payload de 5 MB (`MAX_PAYLOAD_BYTES`), fila offline com TTL de 10 min (`QUEUE_TTL_MS`) | fila offline: 10 min; sessão: não medido                                          | não medido |
| `OAUTH_RESULT`             | Durable Object   | `OAuthResult`              | `oauth`                     | resultado do device flow de OAuth para polling                                                                                                               | —                                                                                      | não medido                                                                        | não medido |
| `GATEWAY_METRICS`          | KV               | `GATEWAY_METRICS`          | `gateway`                   | estado do device flow de OAuth (`oauth:<state>` até o polling consumir)                                                                                      | —                                                                                      | não medido                                                                        | não medido |
| `KV`                       | KV               | `KV`                       | `updates`                   | canais, rollout e quarentena de releases                                                                                                                     | —                                                                                      | permanente até a próxima release                                                  | não medido |
| `R2`                       | R2               | `vectora-r2`               | `updates`, `library`        | manifestos de atualização, índices de download e Memory Buckets publicados                                                                                   | limites de anexo em `issues`                                                           | não medido                                                                        | não medido |
| `DB`                       | D1               | `vectora-db`               | todos os módulos de domínio | contas, sessões, tokens, assinaturas, direitos de relay, sessões de recurso, auditoria, organizações e membros, licenças, pagamentos, catálogos e telemetria | schema base idempotente mais migrations versionadas em `migrations/`                   | conta apagada: soft-delete e hard-delete após 30 dias; demais tabelas: não medido | não medido |
| `EMAIL_QUEUE`              | Queue (producer) | `vectora-email`            | `lib`                       | e-mails transacionais                                                                                                                                        | consumer em lotes de 10, 3 tentativas                                                  | até a entrega ou a DLQ                                                            | não medido |
| `JOBS_QUEUE`               | Queue (producer) | `vectora-jobs`             | `lib`, `updates`, `gdpr`    | jobs `gdpr_delete_user`, `update_telemetry`                                                                                                                  | lotes de 10, 3 tentativas, `max_concurrency = 1`                                       | até o processamento ou a DLQ                                                      | não medido |
| DLQ de e-mail              | Queue (consumer) | `vectora-email-dlq`        | `lib`                       | mensagens de e-mail que esgotaram as tentativas                                                                                                              | —                                                                                      | não medido                                                                        | não medido |
| DLQ de jobs                | Queue (consumer) | `vectora-jobs-dlq`         | `lib`                       | jobs que esgotaram as tentativas                                                                                                                             | —                                                                                      | não medido                                                                        | não medido |
| `LICENSE_VALIDATE_LIMITER` | Rate limit       | `LICENSE_VALIDATE_LIMITER` | `license`                   | contador por IP                                                                                                                                              | 30 por 60 s                                                                            | janela de 60 s                                                                    | não medido |
| `AUTH_LOGIN_LIMITER`       | Rate limit       | `AUTH_LOGIN_LIMITER`       | `auth`, `license`           | contador por IP                                                                                                                                              | 10 por 60 s                                                                            | janela de 60 s                                                                    | não medido |
| `GATEWAY_LIMITER`          | Rate limit       | `GATEWAY_LIMITER`          | `gateway`                   | contador por IP                                                                                                                                              | 20 por 60 s                                                                            | janela de 60 s                                                                    | não medido |
| Cron                       | Trigger          | `0 3 * * *`                | `gdpr`                      | enfileira um job de apagamento por usuário expirado                                                                                                          | uma execução por dia                                                                   | —                                                                                 | não medido |
| Rota                       | Zona             | `*.vectora.chat/*`         | `gateway`                   | `gateway.vectora.chat` e `{token}.vectora.chat`                                                                                                              | —                                                                                      | —                                                                                 | não medido |

## Módulos de `src/`

| Módulo          | Responsabilidade                                                                                                                                                                                                 | Autenticação                                                                                               |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `gateway`       | registro do host, WebSocket, health e revogação da sessão, encaminhamento de webhooks e callbacks                                                                                                                | token de gateway, token de licença Pro no registro, segredo interno entre Worker e Durable Object          |
| `oauth`         | device flow que liga a conta ao gateway e o OAuth central das integrações                                                                                                                                        | sessão web ou segredo de polling                                                                           |
| `auth`          | cadastro, login, logout, refresh e verificação de e-mail                                                                                                                                                         | sessão por cookie                                                                                          |
| `profile`       | dados do perfil da conta (Free)                                                                                                                                                                                  | sessão                                                                                                     |
| `billing`       | checkout, portal e webhooks do Stripe e do Asaas                                                                                                                                                                 | sessão; webhooks por assinatura                                                                            |
| `license`       | validação e rotação do token de licença, login do agente, portal                                                                                                                                                 | token de licença ou sessão; validação pública com rate limit                                               |
| `gdpr`          | soft-delete e hard-delete por fila                                                                                                                                                                               | sessão                                                                                                     |
| `library`       | MCP, Skills e Memory Buckets: índice único, busca, versões, download, publicação e curadoria (Free)                                                                                                              |
| `access`        | política declarada de acesso de cada rota: público, Free, admin ou Pro                                                                                                                                           |
| `waitlist`      | inscrição pública na lista de espera                                                                                                                                                                             |
| `updates`       | distribuição de releases, rollout e quarentena                                                                                                                                                                   | pública para download e manifesto                                                                          |
| `admin`         | operações administrativas e curadoria                                                                                                                                                                            | papel administrativo                                                                                       |
| `remote-relay`  | direito de uso do relay remoto (Pro), sessões de uso e auditoria, decididos no servidor; concessão restrita a administradores                                                                                    |
| `audit`         | trilha de auditoria só de acréscimo: concessões, acessos, convites, papéis e organização                                                                                                                         | não expõe rota própria; leitura por `/organizations/:id/audit` e `/direitos de uso/admin/:accountId/audit` |
| `organizations` | organizações (tenants) com membros, papéis owner/admin/member, assentos, convites por email (expiração, revogação, reenvio, uso único) auditoria e direitos de uso por organização; transferência de propriedade | sessão web; assentos, suspensão e concessão por administrador                                              |
| `contracts`     | contratos versionados de identidade, direitos de uso, dispositivos, sessões e eventos                                                                                                                            | não expõe rota                                                                                             |
| `lib`           | e-mail, filas, Turnstile e versionamento                                                                                                                                                                         | —                                                                                                          |

| `engine-devices` | cadastro e revogação de chaves públicas de dispositivos | sessão autenticada e escopo de conta |
| `engine-oauth` | broker OAuth de provedores, PKCE, entrega de uso único e renovação | sessão autenticada, dispositivo e prova de posse |

| `engine-resources` | revisões de recursos opacos da Engine em D1 e R2 | sessão autenticada e autorização por conta ou organização |

## Segredos

Os valores ficam no Cloudflare (`wrangler secret put`) e nunca neste repositório. O README lista os nomes e o `wrangler.toml` comenta o papel de cada um.

## Contratos versionados

`src/contracts` declara, com `zod`, os formatos v1 de principal, direito de uso, pareamento de dispositivo, sessão remota, comando, confirmação e evento, além de funções puras de decisão de direito de uso, estado do pareamento, chave de idempotência e ação sobre o cursor de retomada. O remote-relay usa contratos de direito de uso e sessão. Os demais contratos dependem de seus consumidores.

- **Faixa suportada:** `CONTRACT_VERSIONS` declara a versão maior mínima e máxima de cada contrato, e `negotiateMajor` escolhe a maior versão em comum entre cliente e servidor.
- **Compatibilidade:** `tests/contracts/fixtures.ts` guarda payloads v1 congelados. Uma mudança que os quebre exige uma nova versão maior.
- **Remoção:** uma versão só sai da faixa depois de a seguinte ter ficado publicada por pelo menos uma versão maior.
- **Rigor:** todo objeto é estrito. Campo desconhecido, id com separador, data fora do formato e operação fora da lista positiva são recusados.

## Lacunas conhecidas

- Custo e retenção das tabelas, dos Durable Objects e das filas: não medido.
- O gateway atual mantém um único socket de conector, correlaciona uma resposta HTTP inteira e guarda requisições offline por 10 minutos, o que não serve a decisões de aprovação humana remota.
- Direitos de uso por conta existem em `direitos de uso` e já são consultáveis, mas `license` e `billing` ainda decidem pelo plano Pro da assinatura, que gera os direitos de relay derivados.
- Organizações, membros e direitos de relay possuem escopo de organização. Revisões de recursos da Engine isolam conta e organização.

O módulo `engine-oauth` oferece autorização intermediada para GitHub, GitLab
e Google configurados. O callback registrado em cada provedor é
`/engine-oauth/<provider>/callback` no domínio público do Worker. A entrega
exige conta Pro, dispositivo ativo e verificador de uso único. O segredo OAuth
permanece no Worker. A renovação utiliza o endpoint do provedor configurado.
A rotação do segredo de criptografia do Worker invalida transações pendentes.

## Operação e diagnóstico

`scons doctor` ou `uv run python utils/doctor.py --json` verifica ferramentas,
bindings, limites e aplica migrations em SQLite em memória. Não acessa o
Cloudflare nem altera bancos locais ou remotos. Node deve ser da linha 24.x.
A verificação não comprova que os secrets ou bindings remotos estão ativos.

O endpoint administrativo de operações do gateway fornece contadores por
sessão de gateway desde a primeira medição. Consulte
[runbook do relay](relay-operacao.md). Custos e retenção real de infraestrutura
continuam dependentes de medição no ambiente Cloudflare.
