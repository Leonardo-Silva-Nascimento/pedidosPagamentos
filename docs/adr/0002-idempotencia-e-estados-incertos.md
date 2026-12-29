# ADR 0002: idempotência e estados incertos

**Contexto.** Cliques duplos, retentativas de rede e timeouts não podem duplicar pedidos nem cobranças. O caso difícil é o timeout: ele não informa se a cobrança foi criada do outro lado, e repetir a chamada às cegas é justamente o que duplica.

**Decisão.**

- **Pedido.** `Idempotency-Key` obrigatória no `POST /orders`, com `UNIQUE` no banco e hash do conteúdo. Mesma chave com conteúdo diferente é recusada com `422`; mesma chave com mesmo conteúdo devolve o pedido já criado, no estado atual, com `200` em vez de `201`.
- **Cobrança.** Um índice único parcial garante no máximo uma cobrança ativa por pedido. O registro nasce em `CREATING` **antes** da chamada ao provedor, que acontece fora de transação — o estado é gravado para que um timeout não deixe rastro zero.
- **Incerteza.** Timeout, HTTP 5xx ou resposta inválida levam a `UNCERTAIN`. A criação nunca é repetida às cegas: o worker consulta o provedor por `out_trade_no`.
  - Não existe, passada a carência de 30 s → `FAILED`; o comprador pode tentar de novo.
  - Existe e já tem desfecho (paga, expirada) → aplicamos esse estado.
  - Existe e segue pendente → a consulta não devolve o QR Code, então a cobrança vira `SUPERSEDED`, uma nova é liberada para o pedido e a antiga continua monitorada.

**Alternativas.** Deduplicar por campos de negócio (comprador + valor + janela de tempo) gera falso positivo e não cobre retentativa legítima. Deixar o cliente resolver transfere o problema para quem tem menos informação. Bloquear o pedido até a primeira cobrança expirar evita o estorno, mas impede a compra — e compra bloqueada é pior que estorno raro.

**Trade-off assumido.** O comprador pode, em tese, pagar as duas cobranças. O pedido é pago uma vez e o excedente recebe `refund_required`, visível no painel. Escolhemos estorno ocasional em vez de impedir a compra.

**Consequências.** A tabela de cobranças carrega estados que só o worker resolve, então o worker é parte do caminho crítico de pagamento — monitorar `UNCERTAIN` parado é obrigatório. O estorno é manual, no painel do provedor; o administrador registra que o fez pela ação de resolução (ver ADR 0003), e automatizar a emissão é o passo seguinte quando o volume justificar. O índice único parcial é o que impede duplicata mesmo sob corrida, então ele não pode ser removido em nome de performance.