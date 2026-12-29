# ADR 0001: monólito modular com PostgreSQL

> RASCUNHO gerado com IA. Revisar e reescrever com as próprias palavras antes da entrega.

**Contexto.** Produtos, pedidos e pagamentos precisam mudar juntos de forma consistente. A equipe e o volume são pequenos.

**Decisão.** Um único código com dois processos: API (Express) e worker. Módulos em `apps/api/src/modules`; o domínio conhece o provedor só pela porta `payments/gateway.ts`. PostgreSQL guarda os dados e também a fila de reconciliação (`payments.next_check_at` com `FOR UPDATE SKIP LOCKED`).

**Alternativas.** Microsserviços trariam transações distribuídas sem necessidade. Redis ou RabbitMQ seriam mais um serviço a operar e criariam escrita dupla (banco e fila) sem outbox. ORM: dispensado porque travas, índices parciais e `ON CONFLICT` são o centro da solução; o custo é escrever SQL à mão.

**Consequências.** Um deploy, uma transação. A fila disputa recursos com o banco: com volume alto ou novos consumidores (e-mail, nota fiscal), o passo seguinte é uma tabela outbox publicando em SQS ou RabbitMQ.
