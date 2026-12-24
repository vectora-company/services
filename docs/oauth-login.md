# Login com GitHub e Google

Um botão só por provedor, sem distinguir entrar de criar conta. Quem decide
é o Services, no callback:

- **Identidade conhecida** (`provider` + subject já vinculados): entra direto
  na conta dela, mesmo que o e-mail no provedor tenha mudado.
- **Identidade nova com e-mail verificado pelo provedor**: cria a conta
  (usuário, token de licença, assinatura Free, presente pendente) já
  vinculada e com e-mail verificado, e entra.
- **Identidade nova com e-mail verificado igual ao de uma conta existente e
  verificada**: vincula a identidade àquela conta e entra nela.
- **E-mail não verificado pelo provedor**: não cria conta nem vincula
  (`email_not_verified`). Criar ocuparia o endereço de outra pessoa;
  vincular tomaria a conta dela.
- **Conta existente ainda não verificada**: não vincula
  (`account_link_requires_verification`). Uma conta pré-cadastrada com o
  e-mail da vítima e senha de outra pessoa não pode virar a conta dela
  quando ela entrar pelo provedor; ela confirma o e-mail primeiro (link de
  verificação ou magic link) e tenta de novo.

A conta criada pelo provedor não tem senha utilizável; ela entra pelo
provedor ou por magic link. O token do provedor é usado só para ler a
identidade no callback e não é guardado nem devolvido. Escopos pedidos:
GitHub `read:user user:email`, Google `openid email profile` — só
identidade, nada das integrações (repo, Drive, Gmail), que continuam no
broker de `src/oauth/routes.ts` com cadastro próprio.

## Contrato para os clientes (desktop, Bot e site)

Base: `https://services.vectora.company`. A sessão nunca viaja em URL: o
cliente gera um verificador aleatório de 43 a 128 caracteres
(`[A-Za-z0-9_-]`), manda só o SHA-256 dele em hexadecimal no início e
resgata o resultado uma única vez com o verificador.

### `GET /auth/oauth/providers`

Quais botões mostrar: só provedores com credenciais configuradas.

```json
{ "providers": ["github", "google"] }
```

### `POST /auth/oauth/:provider/start`

`:provider` é `github` ou `google`. Corpo:

```json
{
  "claimHash": "<sha256 hex do verificador do cliente>",
  "returnTo": "http://127.0.0.1:49152/auth/callback",
  "country": "BR"
}
```

`returnTo` e `country` são opcionais. `country` (`BR` ou `INTL`, padrão
`INTL`) só vale se a conta for criada agora: define a moeda da assinatura.
`returnTo` precisa estar na allowlist abaixo; fora dela, `400
invalid_return_to`.

Resposta `200`:

```json
{
  "state": "<64 hex>",
  "authorizationUrl": "https://github.com/login/oauth/authorize?...",
  "expiresIn": 300
}
```

O cliente abre `authorizationUrl` no navegador do sistema e guarda `state`
e o verificador. A transação expira em 300 segundos e o `state` é de uso
único. PKCE S256 vai nos dois provedores; o Google também recebe `nonce`,
conferido no `id_token` (assinatura pelo JWKS, emissor, audiência e
expiração).

### Callback e retorno

O provedor volta para `GET /auth/oauth/:provider/callback` no Services.
Depois de resolver a identidade, o Services redireciona o navegador para o
`returnTo` com apenas `state`, `status` (`ok` ou `error`) e, no erro,
`error` — nunca sessão nem token na URL. Sem `returnTo`, mostra uma página
de conclusão e o cliente descobre o resultado pelo resgate.

Allowlist estrita de `returnTo` (sem query, fragmento ou credencial):

- `https://vectora.company/auth/callback`
- `http://127.0.0.1:<porta>/auth/callback` e
  `http://localhost:<porta>/auth/callback` (qualquer porta)
- `vectora://auth/callback` e `vectora-bot://auth/callback`

### `POST /auth/oauth/:provider/result/:state`

Corpo: `{ "verifier": "<verificador gerado pelo cliente>" }`. O cliente
chama em polling curto até sair do `202`:

- `202` sem corpo: ainda pendente (ou já resgatado/expirado).
- `200`: resultado, entregue uma única vez.

```json
{
  "provider": "github",
  "session_token": "<sessão opaca do Services, 30 dias>",
  "expires_at": "2027-01-23T00:00:00.000Z",
  "vectora_token": "<token de licença da conta>",
  "created": true,
  "linked": false,
  "user": {
    "id": "<uuid>",
    "email": "ada@example.com",
    "full_name": "Ada Lovelace",
    "avatar_url": "https://avatars.githubusercontent.com/u/1?v=4",
    "country": "BR",
    "language": "pt",
    "email_verified": true,
    "role": "user"
  }
}
```

`created` diz que a conta nasceu agora; `linked`, que a identidade foi
vinculada a uma conta que já existia. `avatar_url` pode ser `null`. A
sessão é a mesma do login por e-mail: `Authorization: Bearer
<session_token>` nas rotas Free, inclusive `GET /auth/me` (que também
devolve `avatar_url`) e `POST /auth/logout`.

- `400 { "error": "<código>" }`: o login falhou; o código é um dos da lista
  abaixo e o resultado já foi consumido.
- `403 { "error": "invalid_claim" }`: verificador errado; o resultado
  continua resgatável com o verificador certo até expirar.
- `404 { "error": "invalid_transaction" }`: transação desconhecida.

### Erros

| Onde     | Código                               | Significado                                                             |
| -------- | ------------------------------------ | ----------------------------------------------------------------------- |
| start    | `provider_not_supported` (404)       | provedor fora de `github`/`google`                                      |
| start    | `provider_not_configured` (503)      | credenciais do provedor ausentes no Worker                              |
| start    | `invalid_request` (400)              | corpo fora do formato                                                   |
| start    | `invalid_return_to` (400)            | `returnTo` fora da allowlist                                            |
| start    | `rate_limited` (429)                 | limite por IP                                                           |
| result   | `authorization_denied`               | pessoa recusou ou o provedor não mandou código                          |
| result   | `email_not_verified`                 | e-mail não verificado pelo provedor; nada foi criado                    |
| result   | `email_unavailable`                  | provedor não entregou e-mail                                            |
| result   | `account_link_requires_verification` | conta existente com esse e-mail ainda não verificada                    |
| result   | `invalid_id_token`                   | `id_token` do Google não passou na validação                            |
| result   | `token_exchange_failed`              | troca do código recusada pelo provedor                                  |
| result   | `provider_unavailable`               | provedor inacessível                                                    |
| result   | `provider_profile_failed`            | perfil do GitHub ilegível                                               |
| result   | `account_unavailable`                | conta resolvida sumiu antes da sessão                                   |
| result   | `login_failed`                       | falha inesperada                                                        |
| callback | página/`status=error`                | `state` inválido, expirado ou reutilizado não gera resultado resgatável |

## Configuração nos provedores

Cadastro **separado** do das integrações, porque o callback e o escopo são
outros. Segredos só como secrets do Worker (`wrangler secret put <nome>`),
nunca no código nem no `wrangler.toml`:

| Variável                           | Onde pegar                                                                               |
| ---------------------------------- | ---------------------------------------------------------------------------------------- |
| `GITHUB_LOGIN_OAUTH_CLIENT_ID`     | GitHub → Settings → Developer settings → OAuth Apps → New OAuth App                      |
| `GITHUB_LOGIN_OAUTH_CLIENT_SECRET` | mesmo cadastro, "Generate a new client secret"                                           |
| `GOOGLE_LOGIN_OAUTH_CLIENT_ID`     | Google Cloud Console → APIs & Services → Credentials → OAuth client ID (Web application) |
| `GOOGLE_LOGIN_OAUTH_CLIENT_SECRET` | mesmo cadastro                                                                           |

Redirect URIs exatas para registrar:

- GitHub (Authorization callback URL):
  `https://services.vectora.company/auth/oauth/github/callback`
- Google (Authorized redirect URI):
  `https://services.vectora.company/auth/oauth/google/callback`

O Worker monta o callback a partir de `OAUTH_PUBLIC_URL`
(`https://services.vectora.company` em produção); se ela mudar, os cadastros
acima mudam junto. Sem as credenciais de um provedor, ele some de
`GET /auth/oauth/providers` e o start responde `503
provider_not_configured`; o resto do auth não é afetado.

A migration `0014_oauth_identities.sql` roda antes do Worker, como as
demais: cria `oauth_identities` e a coluna `users.avatar_url`.
