# ADR 0002: idempotência e estados incertos

> RASCUNHO gerado com IA. Revisar e reescrever com as próprias palavras antes da entrega.

**Contexto.** Cliques duplos, retentativas e timeouts não podem duplicar pedidos nem cobranças. Um timeout não informa se a cobrança foi criada.

**Decisão.**
- Pedido: `Idempotency-Key` obrigatória, com `UNIQUE` no banco e hash do conteúdo. Mesma chave com outro conteúdo é recusada (422).
- Cobrança: um índice único parcial permite no máximo uma ativa por pedido. O registro `CREATING` é gravado antes da chamada externa, que ocorre fora de transação.
- Timeout, HTTP 5xx ou resposta inválida levam a `UNCERTAIN`. A criação nunca é repetida às cegas: o worker consulta por `out_trade_no`.
  - Não existe, passada a carência de 30 s: `FAILED`, e o comprador pode tentar de novo.
  - Existe: a consulta não devolve o QR Code, então a cobrança vira `SUPERSEDED`, uma nova é liberada e a antiga continua monitorada.

**Trade-off assumido.** O comprador pode, em tese, pagar as duas. O pedido é pago uma vez e o excedente recebe `refund_required`, visível no painel. A alternativa, bloquear o pedido até a primeira expirar, evita o estorno, mas impede a compra.

**Limite.** O estorno é manual, no painel do provedor.
