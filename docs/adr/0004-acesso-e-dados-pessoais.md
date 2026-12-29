# ADR 0004: acesso e dados pessoais

> RASCUNHO gerado com IA. Revisar e reescrever com as próprias palavras antes da entrega.

**Decisão.**
- Administração: sessão opaca em cookie `HttpOnly` e `SameSite=Strict`, com só o hash no banco. Foi preferida a JWT porque a revogação é imediata. Papéis: `ADMIN` e `VIEWER`. Senhas com scrypt.
- Comprador: não tem conta. Cada pedido tem um token derivado por HMAC, enviado em `X-Order-Token`. Token errado responde 404.
- CPF/CNPJ: exigido pelo provedor, apenas atravessa a API; não é gravado nem registrado em log. O corpo do webhook, que traz dados do pagador, também não é guardado.

**Consequências.** O histórico do comprador fica restrito ao navegador em que comprou. Trocar `ORDER_TOKEN_SECRET` invalida os links existentes. Como o CPF não é guardado, gerar um novo Pix exige informá-lo de novo.
