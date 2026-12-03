# D1, migrations e filas

## Quando usar

Use em schema SQL, stores, consumers, jobs assíncronos, Durable Objects e efeitos externos.

## Diretrizes

- Mudanças em bancos já provisionados são migrations numeradas e rastreadas pelo Wrangler. Não edite migration que já foi aplicada em ambientes existentes.
- Prefira migrations aditivas e idempotentes: novas colunas com defaults compatíveis, tabelas novas e índices. Avalie a ordem de deploy: migrations são aplicadas antes do Worker.
- Preserve compatibilidade de leitura/escrita entre versões do Worker durante deploy. Não assuma que todos os ambientes já executaram a migration.
- Efeitos demorados ou que possam precisar de retry devem usar filas conforme o padrão existente. Mantenha jobs idempotentes, com chave de deduplicação e erros que permitam retry seguro.
- Considere concorrência, entrega duplicada, ordem, TTL, DLQ e efeitos parciais. Em operações destrutivas, não transforme falha intermediária em sucesso.
- Teste contra o ambiente Miniflare/Cloudflare real fornecido pelo Vitest plugin; atualize fixtures e migrations de teste junto com o schema.

## Verificação

Rode `pnpm run test` e `pnpm run typecheck`. Para deploy/schema, confira a ordem das migrations e o workflow de produção sem executar deploy como parte de uma validação local.
