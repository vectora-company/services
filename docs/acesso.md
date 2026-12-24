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

| Rota                  | Nível | O que é                                           |
| --------------------- | ----- | ------------------------------------------------- |
| `/remote-relay/*`     | pro   | relay remoto: direito de uso, sessões e auditoria |
| `POST /organizations` | pro   | criar uma organização (quem cria vira o dono)     |

O gateway (`gateway.vectora.chat`) também é Pro: `POST /register`, a sessão
WebSocket e a revogação conferem a assinatura da conta dona do token.

## Free: login, sem assinatura

Organizações: só o dono precisa de Pro. Os membros usam a organização com login
enquanto o dono tiver Pro (`403 owner_pro_required` sem ele), e a
transferência de propriedade exige que o novo dono tenha Pro.

| Rota                               | Nível  | O que é                                                             |
| ---------------------------------- | ------ | ------------------------------------------------------------------- |
| `/auth/logout`                     | free   | encerra a sessão                                                    |
| `/auth/me`                         | free   | dados da conta logada                                               |
| `/oauth/device`                    | free   | login do app pelo navegador (device flow com o Vectora token)       |
| `/profile/*`                       | free   | nome, país e idioma                                                 |
| `/billing/*`                       | free   | assinatura, checkout e portal                                       |
| `/license/*`                       | free   | portal, rotação, status e histórico do Vectora token                |
| `/gdpr/*`                          | free   | exportação e exclusão dos dados da conta                            |
| `/organizations/*`                 | free   | organização, membros, convites e auditoria, com o dono em Pro       |
| `/engine-oauth/*`                  | free   | acesso autenticado ao dispositivo da Engine                         |
| `/engine-oauth/:provider/callback` | public | callback com state de uso único                                     |
| `/engine-devices/*`                | free   | cadastro e revogação de dispositivos da conta                       |
| `/engine-resources/*`              | free   | recursos versionados da Engine por conta ou organização             |
| `/library/*`                       | free   | MCP, Skills e Memory Buckets: busca, versões, download e publicação |

## Admin: login e papel de administrador

| Rota                     | Nível | O que é                                            |
| ------------------------ | ----- | -------------------------------------------------- |
| `/admin/*`               | admin | usuários, cupons, presentes e operações do gateway |
| `/library/admin/*`       | admin | curadoria: marcar entradas como verificadas        |
| `/organizations/admin/*` | admin | gestão de organizações pela plataforma             |
| `/remote-relay/admin/*`  | admin | concessão, suspensão e auditoria do relay          |

## Público: sem sessão

| Rota                                               | Nível  | Como se autentica                                    |
| -------------------------------------------------- | ------ | ---------------------------------------------------- |
| `/health`                                          | public | não precisa                                          |
| `/auth/signup`                                     | public | cadastro, com Turnstile                              |
| `/auth/verify`                                     | public | código de verificação de e-mail                      |
| `/auth/login`                                      | public | e-mail e senha                                       |
| `/auth/magic-link`                                 | public | link enviado por e-mail                              |
| `GET /auth/oauth/providers`                        | public | provedores de login configurados                     |
| `POST /auth/oauth/:provider/start`                 | public | inicia login GitHub/Google com PKCE e verificador    |
| `GET /auth/oauth/:provider/callback`               | public | retorno do provedor, validado pelo state             |
| `POST /auth/oauth/:provider/result/:state`         | public | entrega única da sessão mediante verificador         |
| `/license/validate`                                | public | Vectora token no corpo                               |
| `/license/agent-login`                             | public | e-mail e senha, devolve o Vectora token              |
| `/billing/webhooks`                                | public | assinatura do Stripe e do Asaas                      |
| `/updates/*`                                       | public | servidor de updates                                  |
| `/download/*`                                      | public | download da primeira instalação                      |
| `/version/*`                                       | public | versão estável do canal                              |
| `/telemetry/update-result`                         | public | resultado de update, só enfileira                    |
| `/oauth/integrations/providers`                    | public | provedores configurados                              |
| `POST /oauth/integrations/:provider/start`         | public | inicia autorização com PKCE e verificador de entrega |
| `POST /oauth/integrations/:provider/result/:state` | public | entrega única mediante verificador                   |
| `POST /oauth/integrations/:provider/refresh`       | public | renova token no provedor configurado                 |
| `/oauth/integrations/:provider/callback`           | public | retorno do provedor, validado pelo state             |
| `/waitlist`                                        | public | lista de espera, com Turnstile                       |
| `/remote-relay/sessions/check`                     | public | token da sessão de relay é a credencial              |

## Como adicionar uma rota

1. Declare o caminho e o nível em `src/access/policy.ts`.
2. Acrescente a linha neste documento.
3. Escreva o teste do nível: anônimo recebe 401 quando exige login, conta Free
   recebe 403 `pro_required` quando é Pro, e conta Pro passa.

Sem isso, `pnpm run test` reprova.
