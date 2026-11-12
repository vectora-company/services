# Acesso: público, Free, admin e Pro

Toda rota do Services pertence a um nível declarado em
[`src/access/policy.ts`](../src/access/policy.ts). Uma rota sem declaração é
recusada em runtime (`403 access_undeclared`) e reprova
`tests/access/policy.test.ts`: **nenhuma rota vai ao ar sem dizer se é pública,
Free, admin ou Pro.** Este documento acompanha a tabela do código; o teste
`tests/scripts/access-docs.test.ts` reprova se uma regra da política não
aparecer aqui com o mesmo nível.

| Nível    | Exige                                                                       |
| -------- | --------------------------------------------------------------------------- |
| `public` | nada; a rota autentica a si mesma quando precisa (token, assinatura, state) |
| `free`   | login (sessão web ou Vectora token), sem assinatura                         |
| `admin`  | login; o papel de administrador é conferido no handler                      |
| `pro`    | login e assinatura Pro ativa (`403 pro_required` sem ela)                   |

Free não significa sem login. Só o login, o servidor de updates, o webhook
assinado, o callback de OAuth e a saúde dispensam sessão.

## Pro: capacidades hospedadas

| Rota                                          | Nível | O que é                                                            |
| --------------------------------------------- | ----- | ------------------------------------------------------------------ |
| `/remote-relay/*`                             | pro   | relay remoto: direito de uso, sessões e auditoria                  |
| `/organizations/*`                            | pro   | organizações, membros, convites e direito de relay por organização |
| `/oauth/device`                               | pro   | device flow que liga a conta ao gateway                            |
| `/oauth/integrations/providers`               | pro   | provedores de integração disponíveis                               |
| `/oauth/integrations/:provider/start`         | pro   | início do OAuth central de GitHub, GitLab e Google                 |
| `/oauth/integrations/:provider/result/:state` | pro   | entrega do resultado do OAuth ao app                               |

O gateway (`gateway.vectora.chat`) também é Pro: `POST /register`, a sessão
WebSocket e a revogação conferem a assinatura da conta dona do token.

## Free: login, sem assinatura

| Rota                | Nível | O que é                                                     |
| ------------------- | ----- | ----------------------------------------------------------- |
| `/auth/logout`      | free  | encerra a sessão                                            |
| `/auth/me`          | free  | dados da conta logada                                       |
| `/profile/*`        | free  | nome, país e idioma                                         |
| `/billing/*`        | free  | assinatura, checkout e portal                               |
| `/license/*`        | free  | portal, rotação, status e histórico do Vectora token        |
| `/gdpr/*`           | free  | exportação e exclusão dos dados da conta                    |
| `/registry/*`       | free  | catálogos de MCP, skills e extensões (Library)              |
| `/memory-buckets/*` | free  | catálogo, download e publicação de Memory Buckets (Library) |

## Admin: login e papel de administrador

| Rota                      | Nível | O que é                                   |
| ------------------------- | ----- | ----------------------------------------- |
| `/admin/*`                | admin | usuários, cupons e presentes              |
| `/registry/admin/*`       | admin | verificação de skills                     |
| `/memory-buckets/admin/*` | admin | verificação de Memory Buckets             |
| `/organizations/admin/*`  | admin | gestão de organizações pela plataforma    |
| `/remote-relay/admin/*`   | admin | concessão, suspensão e auditoria do relay |

## Público: sem sessão

| Rota                                     | Nível  | Como se autentica                        |
| ---------------------------------------- | ------ | ---------------------------------------- |
| `/health`                                | public | não precisa                              |
| `/auth/signup`                           | public | cadastro, com Turnstile                  |
| `/auth/verify`                           | public | código de verificação de e-mail          |
| `/auth/login`                            | public | e-mail e senha                           |
| `/auth/magic-link`                       | public | link enviado por e-mail                  |
| `/license/validate`                      | public | Vectora token no corpo                   |
| `/license/agent-login`                   | public | e-mail e senha, devolve o Vectora token  |
| `/billing/webhooks`                      | public | assinatura do Stripe e do Asaas          |
| `/updates/*`                             | public | servidor de updates                      |
| `/download/*`                            | public | download da primeira instalação          |
| `/version/*`                             | public | versão estável do canal                  |
| `/telemetry/update-result`               | public | resultado de update, só enfileira        |
| `/oauth/integrations/:provider/callback` | public | retorno do provedor, validado pelo state |
| `/waitlist`                              | public | lista de espera, com Turnstile           |
| `/remote-relay/sessions/check`           | public | token da sessão de relay é a credencial  |

## Como adicionar uma rota

1. Declare o caminho e o nível em `src/access/policy.ts`.
2. Acrescente a linha neste documento.
3. Escreva o teste do nível: anônimo recebe 401 quando exige login, conta Free
   recebe 403 `pro_required` quando é Pro, e conta Pro passa.

Sem isso, `pnpm run test` reprova.
