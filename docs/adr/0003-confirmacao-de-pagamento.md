# ADR 0003: confirmação de pagamento

**Contexto.** O navegador não é fonte confiável: qualquer confirmação vinda do cliente pode ser forjada. Webhooks são a fonte primária, mas podem ser forjados, repetidos, atrasados, chegar fora de ordem ou simplesmente não chegar. A confirmação precisa sobreviver a todos esses casos.

**Decisão.**

- **Webhook.** Só é processado com HMAC-SHA256 válido sobre os bytes originais do corpo e `app_id` correto; caso contrário, é rejeitado sem tocar no estado.
- **Consulta ativa.** O worker consulta o provedor com backoff e jitter e confirma mesmo sem webhook — o webhook acelera, a consulta garante.
- **Transição única.** As duas vias chamam a mesma função de transição, com trava no pedido e depois no pagamento. `PAID` só muda para `REFUNDED`; qualquer outro aviso é ignorado e respondido com `200`, para o provedor não reenviar.
- **Vínculo com a cobrança.** Além da assinatura, o aviso precisa trazer o `trade_no` que o provedor devolveu ao criar a cobrança. Um `trade_no` que não bate é recusado como `TRADE_NO_MISMATCH` — forjar um pagamento exige a chave **e** esse identificador interno, não só a chave.
- **Divergência.** Valor ou moeda que não bate com a cobrança não confirma: respondemos `200`, marcamos `review_reason` e o caso aparece no painel para decisão humana. Um administrador fecha a pendência com uma ação explícita, registrada no histórico (`POST /admin/orders/:id/payments/:paymentId/resolve`); nunca é automático.

**Sobre o timestamp da assinatura.** A documentação do provedor define o HMAC apenas sobre o corpo; o `t` do cabeçalho não é assinado. O provedor recomenda tolerância de ±300 s na primeira entrega. Não adotamos porque o `t` não é assinado e não há como distinguir com segurança uma primeira entrega de um reenvio. Rejeitar por idade não impediria replay — o atacante reenviaria com `t` novo — e poderia descartar reenvios legítimos, que ocorrem até 14 h depois. A proteção contra replay é a transição idempotente, não o timestamp.

**Alternativas.** Confiar no retorno do navegador: forjável, descartado. Confiar só no webhook: perde pagamento quando o webhook não chega. Confiar só na consulta ativa: funciona, mas atrasa a confirmação e gasta chamadas ao provedor sem necessidade. Exigir consulta antes de confirmar por webhook: fecharia a brecha da chave vazada, mas acopla a confirmação à disponibilidade do provedor — o webhook deixaria de servir como caminho rápido.

**Consequências.** Quem obtiver a chave do provedor **e** o `trade_no` da cobrança consegue forjar um pagamento; só a chave não basta. A defesa adicional seria exigir a consulta antes de confirmar, ao custo de depender da disponibilidade do provedor. O `review_reason` cria uma fila de revisão humana que precisa de dono. O worker é o caminho de garantia, então atraso nele é atraso de confirmação — monitorar a idade do pagamento pendente mais antigo é obrigatório.