# Recursos da Engine

A API opcional armazena artefatos opacos por conta ou organização. O cliente
deve criptografar backups e credenciais antes do envio e manter a chave de
recuperação fora do Services. O servidor verifica o checksum dos bytes recebidos,
sem acesso ao conteúdo criptografado.

Todas as rotas exigem uma sessão Vectora válida. Use `account` para a conta
autenticada ou o ID de uma organização. Membros ativos podem consultar recursos
da organização. Apenas administradores e proprietários ativos podem gravá-los.

| Método | Rota                                 | Operação                                                   |
| ------ | ------------------------------------ | ---------------------------------------------------------- |
| GET    | `/engine-resources/:scope`           | Lista a revisão atual de cada recurso, incluindo exclusões |
| GET    | `/engine-resources/:scope/:kind/:id` | Obtém bytes da revisão atual ou de `?revision=N`           |
| PUT    | `/engine-resources/:scope/:kind/:id` | Grava bytes e cria a próxima revisão                       |
| DELETE | `/engine-resources/:scope/:kind/:id` | Registra exclusão na próxima revisão                       |

Tipos aceitos são `skills`, `mcp`, `memory-buckets` e `credentials`. IDs aceitam
letras ASCII, números, hífen e sublinhado. PUT e DELETE exigem
`X-Expected-Revision`, com zero para criação. Uma revisão divergente retorna 409. PUT exige `X-Content-SHA256` hexadecimal em minúsculas e aceita até 8 MiB.
Operações de escrita de credenciais exigem `X-Credential-Consent: true`.

GET retorna `X-Resource-Revision` e `X-Content-SHA256`. Exclusões são
registros de revisão e preservam versões anteriores para recuperação explícita.
Os clientes devem detectar conflitos, confirmar restaurações e verificar o
checksum antes de aplicar um recurso. Objetos são armazenados por digest no R2.
A retenção e remoção física das versões históricas exigem política própria.
