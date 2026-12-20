# Operação do relay

O gateway mantém um socket por objeto. A fila offline expira cada item após
`QUEUE_TTL_MS` e o alarme aponta para o item mais antigo. A resposta HTTP
síncrona expira em 30 segundos. A revogação limpa a fila persistida e encerra
o socket. A recuperação de sockets hibernados preserva a conexão aceita pelo
Durable Object. O host continua responsável por autorizar operações.

## Inspeção

Um administrador autenticado pode enviar `POST /admin/relay/operations` com
JSON `{"token":"<identificador de gateway>"}`. Use o token no corpo e não em
URLs, histórico de shell ou logs. A resposta contém conexão atual, tamanho
da fila, instante do item mais antigo, TTL e contadores desde `since` em
milissegundos Unix. `operations: null` significa ausência de medição.

Contadores registram conexões, desconexões, encaminhamentos, itens enfileirados,
expirados e enviados da fila, timeouts e revogações. São contadores cumulativos
por objeto, de melhor esforço, sem conteúdo de mensagens ou identificadores
no valor armazenado. Uma gravação adicional por evento tem custo próprio.
Não servem para faturamento. Não há expiração automática desses contadores;
consulte a política de retenção operacional antes de ampliar a coleta.

## Incidentes

- Desconexão: confira `connected`, fila e timeouts. O cliente deve reconectar
  com credencial válida. O envio da fila não confirma execução pelo host.
- Fila antiga: confira TTL e alarmes. Itens vencidos são descartados e
  contabilizados. Reenvie somente operações cuja idempotência foi verificada.
- Revogação: confirme o fechamento do socket e a fila vazia. Reautorize pelo
  fluxo de registro quando aplicável.
- Reinício: verifique recuperação do socket e do estado persistido. Teste
  localmente com a suíte `tests/gateway/gateway-session.test.ts`.

## Custos e capacidade

Os contadores descrevem tráfego observado, sem estimar cobrança. Para medir
custos reais, o operador deve registrar o intervalo, consultar o painel de
uso e faturamento Cloudflare para Workers, Durable Objects, D1, KV e filas e
comparar com os contadores no mesmo intervalo. Registre separadamente leituras,
gravações, duração, armazenamento e retenção efetiva. Use um ambiente de
teste para medir carga e custo incremental da instrumentação. Nenhum SLA ou
valor de custo foi medido por este runbook.
