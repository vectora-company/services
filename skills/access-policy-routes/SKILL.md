# Rotas e política de acesso

## Quando usar

Use ao adicionar ou alterar rota, middleware, auth, RBAC, billing, licença ou acesso a dados de conta.

## Diretrizes

- Toda rota deve declarar seu nível em `src/access/policy.ts` e em `docs/acesso.md`: `public`, `free`, `admin` ou `pro`. Rota sem política deve continuar falhando fechado.
- `free` exige login; `admin` também verifica o papel no handler; `pro` exige entitlement válido. `public` é exceção explícita, e continua autenticando tokens, assinaturas ou state quando o fluxo exigir.
- Não confie na política isolada como autorização completa: confira identidade, propriedade do recurso e papel no handler. D1 não tem RLS.
- Verifique precedência de regras específicas, método HTTP e padrões de rota. Atualize testes de política para cada método e caminho incluído ou alterado.
- Para webhooks, valide assinatura antes de qualquer efeito. Para rotas públicas por token, trate token como credencial e não o registre em logs.
- Limite permissões GitHub, admin e integrações ao mínimo necessário; não infira entitlement a partir de dados controlados pelo browser.

## Verificação

Rode os testes em `tests/access/` e os testes do handler alterado, além de `pnpm run typecheck`.
