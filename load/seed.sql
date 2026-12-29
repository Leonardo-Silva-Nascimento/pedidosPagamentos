-- Volume para o teste de carga: 100 mil pedidos ja encerrados. Somente no ambiente descartavel.
BEGIN;
CREATE TEMP TABLE novos ON COMMIT DROP AS SELECT gen_random_uuid() AS id, n FROM generate_series(1, 100000) n;
INSERT INTO orders (id, status, customer_name, customer_email, total_cents, idempotency_key, request_hash, created_at)
  SELECT id, CASE WHEN n % 10 = 0 THEN 'CANCELLED' ELSE 'PAID' END, 'Carga', 'carga@example.com', 1000, gen_random_uuid(), 'carga', now() - n * interval '1 minute' FROM novos;
INSERT INTO order_items (order_id, product_id, product_name, unit_price_cents, quantity)
  SELECT novos.id, p.id, p.name, 1000, 1 FROM novos, (SELECT id, name FROM products LIMIT 1) p;
INSERT INTO order_status_history (order_id, to_status, actor, reason) SELECT id, 'AWAITING_PAYMENT', 'customer', 'Carga' FROM novos;
INSERT INTO payments (order_id, out_trade_no, status, amount_cents, refund_required)
  SELECT id, replace(id::text, '-', ''), CASE WHEN n % 10 = 0 THEN 'EXPIRED' ELSE 'PAID' END, 1000, n % 5000 = 1 FROM novos;
COMMIT;
ANALYZE;
