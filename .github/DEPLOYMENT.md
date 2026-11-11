# Deployment & GitHub Actions

## Pipeline (`services.yml`)

| Job           | Quando roda                                              | O que faz                                 |
| ------------- | -------------------------------------------------------- | ----------------------------------------- |
| `verify`      | todo PR e todo push                                      | typecheck e testes (vitest)               |
| `deploy`      | push ou disparo manual em `master`                       | schema D1, migrations e `wrangler deploy` |
| `tag-release` | push em `master` de um commit `chore(master): release X` | tag, GitHub Release e rotação das linhas  |

O `deploy` usa o Environment `Production` e é pulado, sem falhar, quando
`CLOUDFLARE_API_TOKEN` não existe. Num commit de release ele falha em vez de
pular, para a tag nunca sair sem deploy. O deploy prepara catálogos antigos,
aplica o bootstrap apenas se o D1 estiver vazio e então aplica migrations
versionadas. O Worker só é publicado depois de todos os passos passarem.

## Pré-requisitos do repositório

- **Settings → Actions → General → Workflow permissions:** marque "Allow GitHub
  Actions to create and approve pull requests". Sem isso o Release Please não
  consegue abrir o PR de release (`GitHub Actions is not permitted to create or
approve pull requests`).
- **Label `autorelease: pending`:** criado pelo próprio workflow.
- **Milestones `0.1.x` e `0.2`:** o workflow `PR Release Milestone` cria a
  milestone da linha quando ela falta.
- **Branch `release/0.2`:** é a linha de desenvolvimento definida em
  `.github/release-lines.json`. Ela precisa existir de antemão; depois da
  primeira release minor a rotação passa a criar a próxima sozinha.

## Secrets

No Environment `Production` do GitHub:

- `CLOUDFLARE_API_TOKEN`: escopo mínimo para este Worker, D1, R2, KV e filas
- `CLOUDFLARE_ACCOUNT_ID`

Os secrets de runtime do Worker (Stripe, Asaas, Resend, OAuth...) não
passam pelo GitHub: ficam no Cloudflare via `wrangler secret put`. A lista
está no [README](../README.md).

## Rollback

Reverter o código não exige reverter o banco, porque o schema do D1 só
cresce. Para voltar a uma versão anterior do Worker:

```bash
pnpm exec wrangler rollback
```

Para republicar uma versão específica, dispare o workflow `Services`
manualmente (`workflow_dispatch`) a partir do `master` no commit desejado.
