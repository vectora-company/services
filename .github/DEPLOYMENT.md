# Deploy e GitHub Actions

## Pipeline (`services.yml`)

| Job      | Quando roda                                 | O que faz                                                                |
| -------- | ------------------------------------------- | ------------------------------------------------------------------------ |
| `verify` | Todo PR e push                              | Typecheck e testes (Vitest)                                              |
| `deploy` | Push em `master`/`main` após `verify` verde | `scons prod`: preflight, schema e migrations D1, depois deploy do Worker |

O job de produção usa o Environment `Production`, serializa deploys e falha se
`CLOUDFLARE_API_TOKEN` ou `CLOUDFLARE_ACCOUNT_ID` estiver ausente. O comando
`uv tool run --with scons scons prod` é o mesmo alvo de produção usado
localmente e aplica migrations antes de publicar o Worker. Deploy manual é
permitido somente nas branches `master` e `main`.

## Secrets

Configure no Environment `Production`:

- `CLOUDFLARE_API_TOKEN`: token com escopo mínimo para o Worker e seus recursos
- `CLOUDFLARE_ACCOUNT_ID`

Secrets de runtime (Stripe, Asaas, Resend, OAuth etc.) permanecem no Cloudflare,
configurados via `wrangler secret`; não os copie para GitHub Actions.

## Rollback

O schema D1 evolui por migrations versionadas compatíveis com deploy incremental.
Para voltar o Worker, use `pnpm exec wrangler rollback`; para republicar o estado
atual de uma branch principal, execute `Services` manualmente nessa branch.
