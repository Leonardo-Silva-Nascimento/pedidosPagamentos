# ADR 0004: acesso e dados pessoais

**Contexto.** Há dois públicos com necessidades opostas. A administração precisa de sessão revogável e papéis; o comprador não tem conta e só deve enxergar o próprio pedido. Ao mesmo tempo, o provedor exige CPF/CNPJ, que é dado pessoal e não temos motivo para reter.

**Decisão.**

- **Administração.** Sessão opaca em cookie `HttpOnly` e `SameSite=Strict`, com só o hash no banco. Preferida a JWT porque a revogação é imediata — não há janela de token válido após logout ou remoção de acesso. Papéis: `ADMIN` e `VIEWER`. Senhas com scrypt.
- **Comprador.** Não tem conta. Cada pedido tem um token derivado por HMAC, enviado em `X-Order-Token`. Token errado responde `404`, não `401` — não confirmamos sequer a existência do pedido.
- **CPF/CNPJ.** Exigido pelo provedor, apenas atravessa a API: não é gravado nem registrado em log. O corpo do webhook, que traz dados do pagador, também não é guardado.

**Alternativas.** JWT na administração: exigiria lista de revogação, que é sessão opaca com outro nome. Conta de comprador: mais superfície de ataque e mais dados pessoais para guardar, sem demanda. Guardar CPF para reemitir Pix: conveniência que não justifica reter dado pessoal sem base. Guardar o corpo do webhook: útil para depuração, mas traz dados do pagador para o nosso banco.

**Consequências.** O acesso do comprador fica no navegador em que comprou: limpar os dados do navegador é perder o acesso. Trocar `ORDER_TOKEN_SECRET` invalida os acessos existentes, então a rotação precisa ser planejada. Como o CPF não é guardado, gerar um novo Pix exige informá-lo de novo. A ausência do corpo do webhook dificulta depuração de divergência; o `review_reason` do ADR 0003 é o que sobra para investigar.