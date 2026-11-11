# Contribuindo com o Vectora Services

Este arquivo reúne o setup local e o fluxo de contribuição. Detalhes operacionais de produção ficam em [`.github/DEPLOYMENT.md`](.github/DEPLOYMENT.md).

## Setup

Pré-requisitos: Node 24, pnpm 11 e [uv](https://docs.astral.sh/uv/) (para o
tooling de `utils/`).

```bash
pnpm install --frozen-lockfile
uv sync
```

Checagens antes de abrir o PR:

```bash
pnpm run typecheck
pnpm run test
uv run pytest
```

O Worker roda localmente com `pnpm exec wrangler dev`.

## Fluxo

Abra uma issue, crie uma branch (`feat/`, `fix/`, `chore/`...) e envie o PR.
O título do PR segue Conventional Commits (`feat: ...`, `fix: ...`,
`docs: ...`) e deve descrever a mudança.

## CI e deploy

O workflow `Services` valida cada PR. Após merge em `master` ou `main`, o mesmo
workflow executa `scons prod`: valida o estado legado do D1, aplica o schema
quando necessário, aplica migrations versionadas e só então publica o Worker.
O deploy exige `CLOUDFLARE_API_TOKEN` e `CLOUDFLARE_ACCOUNT_ID` no Environment
`Production`; se faltar uma credencial, o job falha explicitamente.

Não há milestones nem automação de Release Please. A publicação acompanha cada
merge aprovado na branch principal; tags e releases são operações separadas.

## Tooling compartilhado

`utils/checks.py` e os testes verificam os contratos deste repositório. Não presuma que tooling de release de outro produto também exista aqui.
