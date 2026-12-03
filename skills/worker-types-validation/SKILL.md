# TypeScript e validação no Services

## Quando usar

Use em handlers Hono, clientes externos, filas, Durable Objects, contratos e tooling TypeScript.

## Diretrizes

- Preserve o TypeScript estrito configurado no projeto. Prefira `unknown` a `any` para payloads sem forma conhecida e faça narrowing antes de acessar campos.
- Valide corpo, query, headers, eventos de fila, webhooks e configuração externa com Zod antes de produzir efeitos. Tipos estáticos não validam dados recebidos em runtime.
- Reutilize schemas e contratos de `src/contracts/` quando o payload for compartilhado; não mantenha cópias incompatíveis em handlers.
- Modele respostas de erro de forma explícita e limitada. Não envie stack trace, credenciais ou conteúdo sensível ao cliente.
- Use o contexto/bindings Cloudflare tipados e trate cada binding como dependência possivelmente ausente ou indisponível onde o contrato permitir.

## Verificação

Rode `pnpm run typecheck` e os testes Vitest da área alterada. Evite assertions para contornar divergências entre o schema validado e o tipo usado.
