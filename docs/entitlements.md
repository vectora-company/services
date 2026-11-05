# Entitlements, sessões de recurso e auditoria

O servidor decide quem pode usar cada recurso (`remote_relay`, `gha_bot`) a
partir de entitlements versionados. Nenhum cliente libera recurso por conta
própria.

## Sessões de recurso

- `POST /entitlements/:feature/sessions` abre uma sessão para a conta, ou para
  uma organização da qual a conta é membro ativo (`{ "organizationId": "…" }`).
  Responde `201` com `token`, `expiresAt` e `entitlementRevision`, ou `403`
  com o motivo da negativa (`missing`, `expired`, `revoked`, `suspended`,
  `not_yet_valid`, `wrong_feature`) e `409 session_limit_reached` quando o
  limite de sessões simultâneas do entitlement já foi atingido.
- `POST /entitlements/sessions/check` confere o token e refaz a decisão a cada
  chamada. O token é a credencial; a rota não exige a sessão web.
- A sessão vale no máximo uma hora e nunca passa do fim do entitlement.

## O que derruba uma sessão

| Evento                                       | Motivo registrado        |
| -------------------------------------------- | ------------------------ |
| Entitlement revogado                         | `entitlement_revoked`    |
| Entitlement suspenso                         | `entitlement_suspended`  |
| Validade vencida (cron ou conferência)       | `entitlement_expired`    |
| Concessão que reduz validade ou algum limite | `entitlement_downgraded` |
| Membro removido da organização               | `member_removed`         |
| Membro suspenso                              | `member_suspended`       |
| Organização suspensa                         | `organization_suspended` |

Renovar ou ampliar o entitlement não derruba nada. Uma sessão derrubada
responde `401 session_revoked` com o motivo.

## Serviço indisponível e uso offline

- O servidor é a única fonte da decisão. Se `sessions/check` não responder, o
  cliente pode continuar usando a sessão que já tem **até o `expiresAt` dela**
  (no máximo uma hora, e nunca além do fim do entitlement). Passado esse prazo
  sem conseguir conferir, o cliente nega o recurso: falha fechada.
- Nenhuma falha de rede estende a validade nem concede um recurso novo.
- Sem conexão não é possível abrir sessão nova, porque abrir exige a decisão do
  servidor.
- O que cada produto faz offline além disso (por exemplo, o app continuar
  funcionando sem os recursos remotos) é decisão do cliente e fica na issue do
  Vectora que consome esta API.

## Auditoria

`audit_events` só recebe registros e não tem chave estrangeira, então sobrevive
à remoção de conta, organização ou membro. Ações registradas:
`entitlement.granted`, `.renewed`, `.expired`, `.revoked`, `.suspended`,
`.changed`; `access.granted` e `access.denied`; `invite.created`, `.resent`,
`.revoked`, `.accepted`; `member.role_changed`, `.status_changed`, `.removed`;
`organization.created`, `.updated`, `.transferred`.

- `GET /organizations/:id/audit?limit=` — owner e admin da organização.
- `GET /entitlements/admin/:accountId/audit?limit=` — administrador da
  plataforma.

O `detail` guarda fatos pequenos (revisão, papéis antes e depois, motivo) e
nunca tokens.

## Compatibilidade com o plano Pro

A assinatura continua sendo a fonte da cobrança. Cada conta com `tier = 'pro'`
recebe entitlements derivados (`source = 'subscription'`) de `remote_relay` e
`gha_bot`, seguindo as regras de `/license/validate`:

| Assinatura                           | Entitlement derivado                       |
| ------------------------------------ | ------------------------------------------ |
| `active` ou `past_due`               | ativo, sem fim fixo (o status encerra)     |
| `trialing` com `trial_ends_at`       | ativo até o fim do trial                   |
| cancelada ou `expired` depois de Pro | `revoked` ou `expired`, sessões derrubadas |
| `free` que nunca foi Pro             | nenhum                                     |

- O alinhamento acontece na consulta (`GET /entitlements/:feature`, abertura e
  conferência de sessão) e no cron diário, que também migra de uma vez todas as
  assinaturas existentes. Pode rodar quantas vezes for preciso e só grava quando
  algo mudou.
- Entitlement concedido por administrador (`source = 'manual'`) nunca é
  alterado pela assinatura; conceder por cima de um derivado passa o registro
  para `manual`.
- `license` e `billing` seguem decidindo pelo plano; nada nessas rotas mudou.
