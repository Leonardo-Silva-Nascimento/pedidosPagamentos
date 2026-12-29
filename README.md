# Pedidos e pagamentos

Loja de cafés (Cereja Café) com catálogo, pedidos, cobrança Pix pela Pagsmile em ambiente de testes e painel administrativo.

> Em desenvolvimento. Pendências ao final.

## Executar

Requer Docker com Compose.

```sh
cp .env.example .env
# preencha ORDER_TOKEN_SECRET, ADMIN_PASSWORD (12+ caracteres) e PAGSMILE_SECURITY_KEY (16+; qualquer valor com o simulador)
docker compose up --build --wait api worker simulator
```

| Endereço | O que é |
| --- | --- |
| http://localhost:3000 | Loja e painel (`/admin`) |
| http://localhost:4010 | Simulador: paga, expira, estorna e provoca falhas |
| http://localhost:3000/health/ready | Health check (`/health/live` para liveness) |

As migrações e os dados iniciais são aplicados pelo serviço `migrate` antes de a API subir. CPF fictício para testes, da documentação do provedor: `110.323.418-82`.

### Desenvolvimento e testes

Requer Node.js 22.12+ e o banco no ar (`docker compose up -d --wait db`).

```sh
npm ci
npm run lint && npm run typecheck
npm test
npm run migrate && npm run seed
npm run dev:api      # e, em outros terminais: dev:worker, dev:web, dev:simulator
```

Pare antes os contêineres `api`, `worker` e `simulator`, que usam as mesmas portas.

## Stack

Node.js, TypeScript, Express 5, PostgreSQL 18, React 19, Vite, Vitest e Docker.

## Arquitetura

```mermaid
flowchart LR
  B[Navegador] --> A[API Express]
  A --> D[(PostgreSQL)]
  A -->|cria cobrança| P[Pagsmile ou simulador]
  P -->|webhook assinado| A
  W[Worker] -->|pagamentos sem desfecho| D
  W -->|consulta| P
```

- `apps/api`: módulos `auth`, `products`, `orders` e `payments`; `shared` reúne banco, erros, logs e métricas.
- `apps/web`: interface. `apps/simulator`: provedor simulado, usado também nos testes.

Decisões em [docs/adr](docs/adr): [arquitetura](docs/adr/0001-monolito-modular-e-postgres.md), [idempotência e estados incertos](docs/adr/0002-idempotencia-e-estados-incertos.md), [confirmação de pagamento](docs/adr/0003-confirmacao-de-pagamento.md), [acesso e dados pessoais](docs/adr/0004-acesso-e-dados-pessoais.md).

### Modelo de dados

```mermaid
erDiagram
  users ||--o{ sessions : abre
  orders ||--|{ order_items : contem
  products ||--o{ order_items : aparece_em
  orders ||--|{ order_status_history : registra
  orders ||--o{ payments : recebe
```

`webhook_events` guarda a auditoria das notificações, sem o corpo. Valores são inteiros em centavos. Migrações são arquivos SQL em `apps/api/migrations`, aplicados em ordem, com checksum e trava; correções entram em um novo arquivo.

## API

Contrato em [docs/openapi.yaml](docs/openapi.yaml) (OpenAPI 3.1; abra no [Swagger Editor](https://editor.swagger.io)). Os testes conferem as respostas reais contra ele.

```sh
API=http://localhost:3000/api/v1
PRODUTO=$(curl -s "$API/products?limit=1" | node -pe 'JSON.parse(require("fs").readFileSync(0)).items[0].id')
curl -s "$API/orders" -H 'content-type: application/json' -H "idempotency-key: $(uuidgen)" \
  -d "{\"customer\":{\"name\":\"Ana Teste\",\"email\":\"ana@example.com\"},\"items\":[{\"productId\":\"$PRODUTO\",\"quantity\":1}]}"
# use order.id e accessToken da resposta
curl -s "$API/orders/<id>/payments" -H 'content-type: application/json' -H 'x-order-token: <accessToken>' -d '{"document":"11032341882"}'
```

## Deploy

Plano para AWS, não aplicado, em [docs/deploy.md](docs/deploy.md): configuração, segredos, logs, alertas, rollback e backup.

## Integração de pagamento

Provedor: [Pagsmile](https://docs.pagsmile.com/reference/payin/submit-a-payin/brazil/pix.md), com `/trade/pay`, `/trade/query` e webhook. A aplicação se recusa a iniciar com o endereço de produção.

**Verificado no sandbox real (29/12/2026), com a credencial pública da documentação:** a autenticação e a consulta funcionam, mas criar cobranças retorna `trade-type-restricted`. Por isso o ambiente padrão usa o simulador, que segue o contrato documentado e as respostas observadas. **A criação de um Pix no sandbox real ainda não foi validada**; depende de credencial própria, solicitada ao provedor. Com ela, o painel de sandbox permite simular o pagamento ([MATCH STATUS](https://pagsmile.readme.io/docs/payin-merchant-dashboard)).

Para usar o sandbox no Compose, defina no `.env`: `COMPOSE_PAGSMILE_BASE_URL=https://gateway-test.pagsmile.com`, `COMPOSE_PAGSMILE_NOTIFY_URL` (URL pública HTTPS terminada em `/api/v1/webhooks/pagsmile`), `PAGSMILE_APP_ID`, `PAGSMILE_SECURITY_KEY` e `SIMULATOR_PUBLIC_URL=` vazio.

## Segurança

Entradas validadas com esquemas estritos (campo extra é recusado, não ignorado), consultas parametrizadas, sessão administrativa opaca e revogável com papéis `ADMIN`/`VIEWER`, cookie `HttpOnly`+`SameSite=Strict`, segredos só em variáveis de ambiente e nunca em log. O comprador acessa o próprio pedido por um token derivado; o pagamento só é confirmado pelo backend, com webhook assinado (HMAC-SHA256) vinculado ao `trade_no` da cobrança. O conjunto de testes inclui uma bateria de regressão de segurança (forja de webhook, controle de acesso, injeção e manipulação de valores).

## Testes

Os testes de integração usam PostgreSQL real e o cliente HTTP real contra o simulador. Cobrem valores manipulados, concorrência em pedidos, cobranças e webhooks, assinaturas forjadas, divergência de valor, timeouts antes e depois da criação, reconciliação e controle de acesso.

Os testes E2E (Playwright) percorrem a compra no navegador, inclusive sem webhook e com timeout. Usam um ambiente Docker descartável, em portas próprias:

```sh
npx playwright install --only-shell chromium
npm run test:stack -- up -d --build --wait api worker simulator
npm run test:e2e
npm run test:stack -- down -v
```

Resultados e análise do teste de carga em [docs/carga.md](docs/carga.md).

## Limitações conhecidas

- Sem controle de estoque; o estorno é feito no painel do provedor e o administrador o registra pela ação "Marcar como resolvido".
- Limite de requisições em memória, por instância.
- O histórico do comprador fica no navegador em que ele comprou.
- CNPJ alfanumérico ainda não é aceito.

## Uso de inteligência artificial

Utilizei o **Claude Code (Claude Opus)** como par de programação ao longo de todo o projeto: pesquisa da documentação dos provedores, proposta de arquitetura, implementação do código, testes automatizados, infraestrutura (Docker, CI) e rascunhos dos ADRs.

As **decisões** foram tomadas por mim a cada etapa, a partir das alternativas e trade-offs discutidos — escolha da stack, do provedor de pagamento, do modelo de monólito modular e do tratamento de estados incertos. **Validei** a aplicação manualmente pela interface, repetindo os fluxos de compra, de falha do provedor e de administração, e acompanhando o console e as requisições de rede do navegador. **Reescrevi os ADRs** com as minhas palavras e corrigi, com apoio da IA, os pontos em que a documentação divergia do código.

Compreendo a solução e consigo explicar as decisões; os commits com participação da IA levam `Co-Authored-By`.

## Pendências

- [ ] Validar a criação de Pix com credencial própria
- [ ] Revisão dos ADRs e do plano de deploy
