# ADR 0003: confirmação de pagamento

> RASCUNHO gerado com IA. Revisar e reescrever com as próprias palavras antes da entrega.

**Contexto.** O navegador não é fonte confiável. Webhooks podem ser forjados, repetidos, atrasados, chegar fora de ordem ou não chegar.

**Decisão.**
- O webhook é aceito só com HMAC-SHA256 válido sobre os bytes originais do corpo, `app_id`, valor e moeda corretos.
- O worker consulta o provedor com backoff e jitter, e confirma mesmo sem webhook.
- As duas vias usam a mesma função de transição, com trava no pedido e depois no pagamento. `PAID` só muda para `REFUNDED`.
- Divergência de valor não confirma: marca `review_reason` e aparece no painel.

**Sobre o timestamp da assinatura.** A documentação define o HMAC apenas sobre o corpo; o `t` do cabeçalho não é assinado. Rejeitar por idade não impediria replay e poderia descartar reenvios legítimos, que ocorrem até 14 h depois. A proteção contra replay é a transição idempotente.

**Consequência.** Quem obtiver a chave do provedor consegue forjar um pagamento. Uma defesa adicional seria exigir também a consulta antes de confirmar, ao custo de depender da disponibilidade do provedor.
