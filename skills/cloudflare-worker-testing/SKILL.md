# TDD e testes de Worker no Services

## Quando usar

Use em rotas, Durable Objects, filas, migrations, integrações Cloudflare e correções de regressão.

## Fluxo

1. Identifique o contrato observável, incluindo autorização e efeitos colaterais.
2. Para defeitos, escreva a regressão primeiro. Para novos comportamentos, cubra sucesso e erro no mesmo recorte de domínio.
3. Teste também vazio, nulo, limites, duplicado, ordem trocada, payload malformado e concorrência quando aplicável.
4. Confirme RED, faça a menor mudança GREEN e refatore sem remover cobertura de erro.

## Padrões locais

- Vitest usa o plugin Cloudflare e Miniflare real; mantenha esse ambiente ao testar Workers em vez de simular manualmente APIs nativas sem necessidade.
- Testes de Durable Object podem ser condicionais no Windows conforme `TEST_IS_WINDOWS=1`; preserva-se o caminho que roda em CI.
- Cubra que a chamada ao serviço/binding e o estado persistido sejam corretos; teste fallbacks, falhas de rede, timeout e retry.
- Rode `pnpm run typecheck`, `pnpm run test` e, para a suíte completa descrita no guia, `uv run pytest`.
- Não declare cobertura total sem relatório medido; reporte integrações condicionais como não executadas.
