# Contribuindo com o Vectora Services

Este arquivo reúne o setup local e as regras de branches, milestones e
releases. Detalhes operacionais de produção ficam em
[`.github/DEPLOYMENT.md`](.github/DEPLOYMENT.md).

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
`docs: ...`); ele vira o commit de squash e alimenta o versionamento e o
changelog.

## Linhas de release

As linhas ativas estão em `.github/release-lines.json`: `master` é a linha de
manutenção (milestone `0.1.x`) e `release/0.2` é a linha de desenvolvimento
(milestone `0.2`). Escolha a milestone antes da aprovação: o workflow
`PR Release Milestone` verifica a combinação entre base, milestone e tipo de
mudança e bloqueia as incompatíveis.

Uma correção aplicada em `master` é propagada para a linha de desenvolvimento
pelo workflow `Sync stable fixes to active minor`.

## Releases

O workflow `Release Please` abre o PR `chore(master): release X.Y.Z` com o
changelog e os arquivos de versão listados em `version_files`. Ao mesclá-lo, o
workflow `Services` publica o Worker (schema e migrations do D1 primeiro) e,
só depois do deploy bem-sucedido, cria a tag e a GitHub Release. A tag
reinicia o ciclo e rotaciona as linhas de release.

## Tooling compartilhado

`utils/release.py` e `utils/checks.py` (com os testes) são os mesmos do
repositório do app. Uma correção feita aqui deve ser aplicada lá também, para
os dois continuarem idênticos.
