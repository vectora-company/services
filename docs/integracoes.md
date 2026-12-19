# Catálogo de integrações do Vectora

Este é o catálogo de produto para a expansão das integrações entre Vectora e Services. Inclui provedores existentes e candidatos aprovados para planejamento. A presença nesta lista não significa que o conector esteja publicado ou disponível na conta de produção.

## Como ler

- **OAuth** — autorização delegada pelo usuário ou administrador.
- **API** — chave, token, credencial de serviço ou conexão específica do fornecedor.
- **Webhook** — recebimento de eventos, quando suportado.
- Os mecanismos são indicativos. Confirmar escopos, revisão do aplicativo, disponibilidade regional, preços e limites na documentação oficial antes de implementar.
- Produtos de uma mesma família podem compartilhar cadastro OAuth quando o fornecedor permitir. Cada capacidade mantém seus próprios escopos e consentimento.

## Redes sociais e marketing

| Integração     | Acesso previsto                         | Capacidades                                            |
| -------------- | --------------------------------------- | ------------------------------------------------------ |
| LinkedIn       | OAuth                                   | Publicações, comentários e páginas de organizações     |
| Facebook Pages | OAuth / token de página                 | Publicações e métricas de páginas autorizadas          |
| Instagram      | OAuth                                   | Mídia, comentários e mensagens de contas profissionais |
| Threads        | OAuth                                   | Publicações, respostas e métricas                      |
| TikTok         | OAuth                                   | Vídeos, fotos e acompanhamento de publicação           |
| YouTube        | OAuth                                   | Vídeos, playlists, comentários e métricas              |
| X / Twitter    | OAuth / API                             | Publicações e pesquisa conforme o plano de acesso      |
| Pinterest      | OAuth                                   | Pins, painéis e métricas                               |
| Reddit         | OAuth                                   | Comunidades, posts e comentários                       |
| Bluesky        | OAuth AT Protocol / senha de aplicativo | Posts e interações                                     |
| Mastodon       | OAuth por instância                     | Posts e notificações                                   |
| Twitch         | OAuth                                   | Canal, transmissões e chat                             |
| Snapchat       | OAuth conforme produto                  | Recursos dos produtos aprovados                        |
| Buffer         | API / OAuth conforme produto            | Agendamento de publicações                             |
| Hootsuite      | OAuth / API conforme produto            | Gestão de redes                                        |
| Meta Marketing | OAuth / token empresarial               | Campanhas e relatórios de anúncios                     |

## Mensageria e atendimento

| Integração         | Acesso previsto                   | Capacidades                          |
| ------------------ | --------------------------------- | ------------------------------------ |
| WhatsApp Business  | Token empresarial / webhook       | Mensagens de atendimento e modelos   |
| Facebook Messenger | OAuth / token de página / webhook | Atendimento de páginas               |
| Slack              | OAuth / bot / webhook             | Canais, mensagens e arquivos         |
| Discord            | OAuth / bot / webhook             | Servidores, mensagens e notificações |
| Telegram           | Bot API / webhook                 | Mensagens e comandos de bot          |
| Microsoft Teams    | OAuth via Microsoft Graph         | Mensagens e reuniões autorizadas     |
| Zoom               | OAuth / webhook                   | Reuniões e gravações autorizadas     |
| Matrix             | Token de acesso                   | Salas e mensagens                    |
| Twilio             | API / webhook                     | SMS, telefonia e mensagens           |
| Intercom           | OAuth / webhook                   | Conversas e atendimento              |
| Zendesk            | OAuth / webhook                   | Tickets e usuários                   |
| Freshdesk          | API / webhook                     | Tickets e atendimento                |

## Google e Microsoft

| Integração            | Acesso previsto                 | Capacidades                             |
| --------------------- | ------------------------------- | --------------------------------------- |
| Google Calendar       | OAuth                           | Agendas e eventos                       |
| Google Docs           | OAuth                           | Documentos                              |
| Google Sheets         | OAuth                           | Planilhas                               |
| Google Slides         | OAuth                           | Apresentações                           |
| Google Forms          | OAuth                           | Formulários e respostas                 |
| Google Photos         | OAuth                           | Mídia nas APIs e permissões disponíveis |
| Google Tasks          | OAuth                           | Tarefas                                 |
| Google Contacts       | OAuth                           | Contatos pela People API                |
| Google Classroom      | OAuth                           | Turmas e atividades                     |
| Google Analytics 4    | OAuth                           | Relatórios de audiência                 |
| Google Search Console | OAuth                           | Desempenho de busca                     |
| Google Ads            | OAuth / token de desenvolvedor  | Campanhas e relatórios                  |
| Google Drive          | OAuth                           | Arquivos e permissões                   |
| Gmail                 | OAuth                           | E-mail e mensagens                      |
| Outlook Mail          | OAuth via Graph                 | E-mails                                 |
| Outlook Calendar      | OAuth via Graph                 | Eventos                                 |
| OneDrive              | OAuth via Graph                 | Arquivos                                |
| SharePoint            | OAuth via Graph                 | Sites e documentos                      |
| Microsoft Excel       | OAuth via Graph                 | Planilhas                               |
| Microsoft To Do       | OAuth via Graph                 | Tarefas                                 |
| Microsoft Entra ID    | OAuth / identidade de aplicação | Diretório empresarial                   |

## Projetos, documentos e design

| Integração   | Acesso previsto             | Capacidades              |
| ------------ | --------------------------- | ------------------------ |
| Notion       | OAuth / token de integração | Páginas e bases de dados |
| Linear       | OAuth / API                 | Issues e projetos        |
| Jira         | OAuth                       | Issues e workflows       |
| Confluence   | OAuth                       | Documentação             |
| Trello       | API / token                 | Quadros e cartões        |
| Asana        | OAuth                       | Tarefas e projetos       |
| ClickUp      | OAuth / API                 | Projetos e tarefas       |
| Monday.com   | OAuth / API                 | Quadros e automações     |
| Airtable     | OAuth / token               | Bases e registros        |
| Basecamp     | OAuth                       | Projetos e mensagens     |
| Todoist      | OAuth / API                 | Tarefas e prioridades    |
| ClickUp Docs | API ClickUp                 | Documentação             |
| Coda         | API                         | Documentos e tabelas     |
| Smartsheet   | OAuth / API                 | Planilhas e projetos     |
| Calendly     | OAuth / API                 | Agendamentos             |
| Miro         | OAuth                       | Quadros colaborativos    |
| Figma        | OAuth / token               | Designs e componentes    |
| Canva        | OAuth                       | Designs e exportações    |
| Dropbox      | OAuth                       | Arquivos                 |
| Box          | OAuth                       | Documentos empresariais  |

## Desenvolvimento e infraestrutura

| Integração      | Acesso previsto                    | Capacidades                          |
| --------------- | ---------------------------------- | ------------------------------------ |
| GitHub          | OAuth / GitHub App                 | Repositórios, issues e pull requests |
| GitLab          | OAuth / token                      | Projetos e pipelines                 |
| Bitbucket       | OAuth / token suportado            | Repositórios                         |
| Azure DevOps    | Microsoft Entra / token            | Pipelines e work items               |
| Cloudflare      | API token                          | Workers, D1, R2 e DNS                |
| Vercel          | API token                          | Projetos e deployments               |
| Netlify         | OAuth / API                        | Deployments                          |
| Sentry          | OAuth / token                      | Erros e releases                     |
| Datadog         | API / application key              | Logs, métricas e alertas             |
| Grafana         | Token de conta de serviço          | Dashboards e alertas                 |
| PagerDuty       | OAuth / API                        | Incidentes                           |
| New Relic       | API                                | Observabilidade                      |
| AWS             | IAM / credenciais temporárias      | Recursos de nuvem                    |
| Google Cloud    | IAM / conta de serviço             | Infraestrutura                       |
| Azure           | Microsoft Entra                    | Infraestrutura                       |
| Docker Hub      | Token                              | Imagens e repositórios               |
| npm             | Token                              | Pacotes e publicações                |
| Terraform Cloud | API token                          | Workspaces e planos                  |
| Kubernetes      | Identidade de cluster / kubeconfig | Clusters e workloads                 |
| Supabase        | API / token                        | Projetos, banco e storage            |

## Bancos de dados e busca

| Integração    | Acesso previsto        | Capacidades         |
| ------------- | ---------------------- | ------------------- |
| PostgreSQL    | Credenciais de conexão | Consultas SQL       |
| MySQL         | Credenciais de conexão | Consultas SQL       |
| MongoDB       | Credenciais de conexão | Documentos          |
| Redis         | Credenciais de conexão | Cache e filas       |
| Neon          | API token              | Projetos PostgreSQL |
| Pinecone      | API key                | Busca vetorial      |
| Qdrant        | API key / conexão      | Busca vetorial      |
| Weaviate      | API key / identidade   | Busca vetorial      |
| Elasticsearch | API key                | Pesquisa e logs     |
| Algolia       | API key                | Pesquisa indexada   |

## Comércio, pagamentos, CRM e e-mail

| Integração    | Acesso previsto              | Capacidades                      |
| ------------- | ---------------------------- | -------------------------------- |
| Stripe        | API / Connect OAuth          | Pagamentos e cobranças           |
| Mercado Pago  | OAuth / API                  | Pagamentos                       |
| PayPal        | OAuth de aplicação           | Transações                       |
| Shopify       | OAuth                        | Produtos e pedidos               |
| WooCommerce   | API key                      | Loja e pedidos                   |
| Mercado Livre | OAuth                        | Anúncios e vendas                |
| HubSpot       | OAuth / token de aplicativo  | CRM e negócios                   |
| Salesforce    | OAuth                        | CRM empresarial                  |
| Pipedrive     | OAuth / API                  | Funil de vendas                  |
| RD Station    | OAuth / API conforme produto | Marketing e CRM                  |
| Brevo         | API key                      | Campanhas e contatos             |
| Mailchimp     | OAuth / API                  | Listas e campanhas               |
| Klaviyo       | OAuth / API                  | Marketing de comércio eletrônico |
| Resend        | API key                      | E-mail transacional              |
| SendGrid      | API key / webhook            | E-mail transacional              |
| Mailgun       | API key / webhook            | E-mail transacional              |
| Email Connect | Credenciais do conector      | Mensagens por e-mail             |

## IA, pesquisa e processamento

| Integração   | Acesso previsto             | Capacidades           |
| ------------ | --------------------------- | --------------------- |
| OpenAI       | API key                     | Modelos e ferramentas |
| Anthropic    | API key                     | Modelos Claude        |
| Gemini       | API key / identidade Google | Modelos Gemini        |
| Cohere       | API key                     | Modelos e reranking   |
| OpenRouter   | API key                     | Acesso a modelos      |
| Ollama       | Endpoint local              | Modelos locais        |
| llama.cpp    | Endpoint local              | Inferência local      |
| Mistral      | API key                     | Modelos de linguagem  |
| Groq         | API key                     | Inferência            |
| DeepSeek     | API key                     | Modelos de linguagem  |
| xAI          | API key                     | Modelos Grok          |
| Hugging Face | Token                       | Modelos e inferência  |
| Replicate    | API token                   | Modelos multimodais   |
| ElevenLabs   | API key                     | Voz e áudio           |
| Deepgram     | API key                     | Transcrição           |
| AssemblyAI   | API key                     | Transcrição           |
| Perplexity   | API key                     | Pesquisa com IA       |
| Brave Search | API key                     | Pesquisa web          |
| Exa          | API key                     | Pesquisa semântica    |
| SerpAPI      | API key                     | Resultados de busca   |
| Firecrawl    | API key                     | Extração de páginas   |
| Tavily       | API key                     | Pesquisa para agentes |

## Automação e serviços gerais

| Integração     | Acesso previsto                                 | Capacidades                       |
| -------------- | ----------------------------------------------- | --------------------------------- |
| n8n            | API / webhook                                   | Workflows                         |
| Zapier         | OAuth / webhook conforme produto                | Automações                        |
| Make           | API / webhook                                   | Cenários                          |
| Home Assistant | Token                                           | Dispositivos e automações         |
| Spotify        | OAuth                                           | Playlists e reprodução autorizada |
| Google Maps    | API key                                         | Locais e rotas                    |
| Mapbox         | Token                                           | Mapas                             |
| WeatherAPI     | API key                                         | Clima                             |
| Amazon S3      | IAM / credenciais                               | Arquivos                          |
| WordPress      | Senha de aplicativo / OAuth conforme instalação | Publicações                       |

## Estado e implementação

### Configuração do broker

O registro em `src/oauth/providers.ts` define os endpoints e escopos de cada
produto. Para habilitar um produto, cadastre o aplicativo no fornecedor e grave
`<FAMILIA>_OAUTH_CLIENT_ID` e `<FAMILIA>_OAUTH_CLIENT_SECRET` como secrets do
Worker. Configure `OAUTH_ENABLED_PROVIDERS` com os IDs habilitados separados
por vírgula. A família aparece no campo `credentials` do registro. Google e
Microsoft compartilham credenciais entre seus respectivos produtos.

Cadastre a URL de callback exata do produto em
`https://services.vectora.company/oauth/integrations/<id>/callback`.
Para o fluxo autenticado da Engine, cadastre também
`https://services.vectora.company/engine-oauth/<id>/callback`.
Se o fornecedor limitar o número de callbacks, use cadastros separados ou
implemente um callback compartilhado antes de habilitar o produto.

`GET /oauth/integrations/providers` informa os provedores efetivamente
configurados. O fluxo público inicia com `POST /oauth/integrations/:provider/start`
e `claimHash`, e entrega o resultado uma única vez mediante o verificador em
`POST /oauth/integrations/:provider/result/:state`. O fluxo da Engine usa
`/engine-oauth` e exige uma sessão e um dispositivo ativo. Para integrações
gratuitas sem conta Vectora, use o fluxo público.
`POST /oauth/integrations/:provider/refresh` recebe o refresh token para
provedores com renovação habilitada.

Os registros de OAuth não criam aplicativos nos fornecedores. Aprovações,
escopos, callbacks e credenciais precisam ser configurados no console de cada
fornecedor. Não registre tokens ou segredos neste documento. Integrações por
chave de API, credenciais de serviço e URLs por instância exigem conectores
específicos e não são habilitadas pelo broker OAuth.

O manifesto `docs/oauth/slack-manifest.json` configura o acesso delegado ao
usuário do Slack. O Socket Mode continua exigindo os tokens próprios de bot e
aplicativo. O aplicativo precisa de distribuição habilitada para atender
workspaces externos, conforme as regras do Slack.

O registro do Vectora já inclui Gemini, OpenAI, Anthropic, Cohere, Tavily, GitHub, GitLab, Google, Google Drive, Gmail, Slack, Telegram, Discord, Email Connect, Home Assistant, Linear, Jira, Notion, Resend, SendGrid, OpenRouter, Cloudflare, Ollama, llama.cpp e Mailgun. O Services contém fluxos OAuth para GitHub, GitLab e Google em código. A disponibilidade depende da configuração do ambiente e do produto habilitado. A ferramenta pública de YouTube não estabelece autorização da conta.

Prioridade sugerida

1. Completar e validar as conexões existentes, incluindo Slack, Discord e Telegram.
2. LinkedIn, Facebook Pages, Instagram, Threads, YouTube e WhatsApp Business.
3. Google Calendar e demais produtos Google, Microsoft Graph, Asana, ClickUp, Figma e Canva.
4. HubSpot, Shopify, Stripe, Mercado Pago e Zendesk.
5. Vercel, Sentry, AWS, Supabase e Datadog.
6. Novos provedores de IA e pesquisa conforme demanda.

## Regras de entrega

- Integrações OAuth devem funcionar no plano Free do Vectora, com consentimento do fornecedor. Custos e restrições do fornecedor continuam aplicáveis.
- O Services guarda segredos de aplicação em secrets do Worker. Tokens de usuários devem ser protegidos, vinculados à conta e isolados por organização quando aplicável.
- Validar state, PKCE quando suportado, redirect URI e expiração. Renovar e revogar tokens conforme o fornecedor. Desconectar deve remover o acesso local.
- Solicitar permissões mínimas por capacidade. Publicações, pagamentos e mudanças de infraestrutura exigem autorização explícita da operação.
- Verificar assinaturas de webhooks, deduplicar eventos e aplicar limites de uso. Registrar falhas sem expor credenciais.
- Declarar a política de acesso de cada rota e testar sucesso, negação, expiração, revogação e isolamento entre contas.
- Manter a interface do Vectora sincronizada com a disponibilidade real do Services. Um cadastro no catálogo não habilita automaticamente uma integração.
- Conferir aprovação e restrições dos fornecedores antes de anunciar capacidades. LinkedIn e Meta exigem permissões específicas; TikTok pode restringir publicação pública até auditoria. WhatsApp usa a plataforma Business.
