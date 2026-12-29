# Estratégia de deploy

> Plano para AWS. **Não foi aplicado**: nenhuma infraestrutura foi criada, e tempos e metas abaixo são estimativas a validar.
> Texto gerado com IA; revisar antes da entrega.

## Visão geral

```mermaid
flowchart LR
  U[Navegador] -->|HTTPS| L[ALB + WAF]
  P[Pagsmile] -->|webhook HTTPS| L
  L --> A[ECS Fargate: api, 2+ tarefas]
  A --> R[(RDS PostgreSQL Multi-AZ)]
  W[ECS Fargate: worker, 1+ tarefa] --> R
  A -->|via NAT| P
  W -->|via NAT| P
  S[Secrets Manager] -.-> A
  S -.-> W
  A -.-> C[CloudWatch]
  W -.-> C
```

- **Rede:** ALB em sub-redes públicas; tarefas e banco em privadas, em duas zonas. O banco aceita conexões só do grupo de segurança das tarefas.
- **Computação:** uma imagem para `api`, `worker` e `migrate`, no ECR com tags imutáveis (SHA do commit) e varredura de vulnerabilidades. Vários workers podem rodar juntos, pois a fila usa `SKIP LOCKED`.
- **Por que Fargate:** sem servidores para manter e com rollback nativo. Uma EC2 com Compose custa menos, mas é ponto único de falha; Kubernetes é complexidade sem retorno neste tamanho.

O simulador **não** vai para nenhum ambiente público: ele permite marcar cobranças como pagas.

## Configuração e segredos

| Variável | Origem | Valor no ambiente publicado |
| --- | --- | --- |
| `NODE_ENV` | definição da tarefa | `production` (ativa cookie `Secure` e HSTS) |
| `TRUST_PROXY` | definição da tarefa | `1` (um ALB à frente). Valor errado permite burlar o limite por IP |
| `PAGSMILE_BASE_URL`, `PAGSMILE_NOTIFY_URL`, `PAGSMILE_APP_ID` | definição da tarefa | sandbox e domínio público |
| `SIMULATOR_PUBLIC_URL` | definição da tarefa | vazio |
| `DATABASE_URL`, `ORDER_TOKEN_SECRET`, `PAGSMILE_SECURITY_KEY`, `METRICS_TOKEN` | Secrets Manager | injetados pelo ECS ao iniciar |

- A aplicação valida tudo ao iniciar e falha com o nome da variável, sem mostrar o valor.
- O papel de execução lê só os segredos deste serviço. O CI assume um papel via OIDC, sem chaves permanentes.
- **Rotação.** `PAGSMILE_SECURITY_KEY`: trocar no provedor e reiniciar as tarefas; webhooks recusados no intervalo são cobertos pela reconciliação. `ORDER_TOKEN_SECRET`: invalida os acessos dos compradores a pedidos existentes; só em caso de vazamento.

## Entrega

1. O CI executa lint, tipos, testes e build, e publica a imagem com o SHA.
2. Uma tarefa avulsa executa `node apps/api/dist/migrate.js`. Se falhar, o deploy para e a versão atual segue no ar.
3. O ECS troca as tarefas gradualmente (`minimumHealthyPercent: 100`). O ALB usa `/health/ready`.
4. Verificação: `/health/ready`, listagem de produtos e métricas por 15 minutos.

O usuário inicial é criado uma única vez, com `seed.js` em tarefa avulsa e senha vinda do Secrets Manager. Ele também cadastra os produtos de exemplo, que devem ser removidos em um ambiente real.

`stopTimeout` de 30 s: ao receber `SIGTERM`, a API espera as requisições em andamento por até o timeout do provedor mais 5 s. Se ainda assim cair durante uma cobrança, o registro `CREATING` é resolvido pelo worker.

## Migrações

```sh
npm run migrate                      # desenvolvimento
node apps/api/dist/migrate.js        # imagem
```

São somente para frente, com checksum e trava consultiva. Seguem expandir e contrair: primeiro adicionar o que é compatível com a versão anterior, publicar o código e só remover o antigo em uma entrega posterior. É isso que torna o rollback do código seguro. Índices em tabelas grandes pedem `CREATE INDEX CONCURRENTLY`, que não roda em transação e exigiria suporte no executor atual.

## Rollback

| Situação | Ação |
| --- | --- |
| Tarefas novas não ficam saudáveis | O circuit breaker do ECS volta sozinho à revisão anterior |
| Erro funcional após o deploy | Atualizar o serviço para a revisão anterior; a imagem é imutável |
| Migração com problema | Nova migração corretiva; o código anterior continua compatível |
| Dados corrompidos | Restaurar para um instante anterior em nova instância, comparar e corrigir |

Restaurar o banco apaga pagamentos recebidos depois do instante escolhido. Nesse caso, é preciso conciliar com o extrato do provedor antes de reabrir.

## Logs, métricas e alertas

Os logs são JSON em stdout, enviados ao CloudWatch com retenção de 30 dias. `requestId` correlaciona uma requisição, e `jobId`, um ciclo do worker. `/metrics` expõe métricas Prometheus da API com token; o worker ainda não expõe as suas.

| Alerta | Condição inicial | Significado |
| --- | --- | --- |
| Divergência com o provedor | qualquer log `divergencia com o provedor` | Valor ou identificador não confere |
| Fila parada | `next_check_at` vencido há mais de 5 min | Worker parado |
| Provedor instável | mais de 10% de chamadas com falha em 5 min | Cobranças ficando incertas |
| Webhooks recusados | mais de 5 assinaturas inválidas em 5 min | Ataque ou chave trocada |
| Erros da API | mais de 1% de respostas 5xx em 5 min | Falha geral |
| Estorno pendente | `refund_required` há mais de 24 h | Dinheiro do cliente parado |

## Backup e continuidade

- RDS com recuperação para um instante (retenção de 14 dias) e snapshot diário copiado para outra região.
- Metas: perda máxima de 5 minutos e retorno em até 1 hora. Precisam ser provadas com um ensaio de restauração trimestral.
- Falha de zona: o Multi-AZ promove a réplica; as tarefas já rodam em duas zonas.
- Provedor fora do ar: a loja continua aceitando pedidos; as cobranças ficam incertas e são resolvidas quando ele voltar.

## Antes de ir para produção

- [ ] TLS verificado com o RDS: incluir o certificado da AWS na imagem e usar `sslmode=verify-full`.
- [ ] Limite de requisições compartilhado (WAF ou Redis): hoje é por tarefa, então cresce com o número delas.
- [ ] Restringir `/api/v1/webhooks` aos IPs de origem do provedor (no WAF/ALB): a assinatura já barra forja, isto reduz superfície e custo de flood.
- [ ] Expor métricas e sinal de vida do worker.
- [ ] Usuários de banco separados para migração e aplicação.
- [ ] Liberar o endereço de produção do provedor, hoje bloqueado em `config.ts` de propósito.
- [ ] Política de retenção e exclusão de dados pessoais (nome e e-mail dos pedidos).
