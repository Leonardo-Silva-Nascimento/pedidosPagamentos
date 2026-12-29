# Teste de carga

Medição local de 29/12/2026: notebook com Intel i5-1235U, com API, banco e gerador de carga **na mesma máquina**. Serve para comparar cenários e achar gargalos, não para dimensionar produção.

Condições: 100 mil pedidos no banco, 20 conexões simultâneas, 6 s por cenário, uma instância da API, pool de 10 conexões.

| Cenário | req/s | p50 | p97,5 | p99 | Falhas |
| --- | ---: | ---: | ---: | ---: | ---: |
| Listar produtos | 2.761 | 5 ms | 20 ms | 25 ms | 0 |
| Consultar pedido (polling) | 1.757 | 9 ms | 25 ms | 30 ms | 0 |
| Criar pedido | 466 | 40 ms | 70 ms | 77 ms | 0 |
| Painel: listar | 1.150 | 15 ms | 35 ms | 41 ms | 0 |
| Painel: página profunda | 1.188 | 14 ms | 37 ms | 46 ms | 0 |
| Painel: exigem atenção | 1.024 | 18 ms | 33 ms | 39 ms | 0 |

## Análise

- **Paginação:** a página profunda custa o mesmo que a primeira. O cursor usa o índice de `number`; com `OFFSET`, o custo cresceria com a profundidade.
- **Pedidos que exigem atenção:** o índice parcial `payments_attention_idx` contém só as cobranças sinalizadas. A consulta executou em 0,3 ms (`EXPLAIN ANALYZE`), sem varrer os 100 mil pedidos.
- **Criar pedido é o mais lento:** são várias idas ao banco (busca da chave, transação de escrita e releitura do pedido) e um commit em disco. Primeira otimização possível: montar a resposta sem reler o pedido.
- **Polling:** cada comprador aguardando pagamento faz uma consulta a cada 3 s. Se virar gargalo, as opções são aumentar o intervalo com o tempo ou usar Server-Sent Events.

## O que não foi medido

A criação de cobranças, que depende da latência do provedor. A chamada externa ocorre fora de transação e não segura conexão do banco, então um provedor lento não esgota o pool. Também não foram medidos longa duração, várias instâncias nem rede real.

## Reproduzir

```sh
npm run test:stack -- up -d --build --wait api worker simulator
npm run test:stack -- exec -T db psql -U app -d pedidos < load/seed.sql
npm run test:load
npm run test:stack -- down -v
```
