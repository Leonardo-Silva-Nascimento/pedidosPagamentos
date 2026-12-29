-- Valores monetarios sao sempre inteiros em centavos de BRL.

CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL UNIQUE CHECK (email = lower(email)),
  password_hash text NOT NULL,
  role          text NOT NULL CHECK (role IN ('ADMIN', 'VIEWER')),
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sessions (
  token_hash text PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sessions_user_idx ON sessions (user_id);
CREATE INDEX sessions_expires_idx ON sessions (expires_at);

CREATE TABLE products (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq         bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  sku         text NOT NULL UNIQUE,
  name        text NOT NULL,
  description text NOT NULL DEFAULT '',
  price_cents integer NOT NULL CHECK (price_cents > 0),
  active      boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX products_active_seq_idx ON products (seq DESC) WHERE active;

CREATE TABLE orders (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number          bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  status          text NOT NULL CHECK (status IN ('AWAITING_PAYMENT', 'PAID', 'CANCELLED', 'REFUNDED')),
  customer_name   text NOT NULL,
  customer_email  text NOT NULL,
  total_cents     integer NOT NULL CHECK (total_cents > 0),
  idempotency_key uuid NOT NULL UNIQUE,
  request_hash    text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX orders_status_number_idx ON orders (status, number DESC);

-- Nome e preco sao copiados: alterar o produto nao altera pedidos antigos.
CREATE TABLE order_items (
  order_id         uuid NOT NULL REFERENCES orders (id),
  product_id       uuid NOT NULL REFERENCES products (id),
  product_name     text NOT NULL,
  unit_price_cents integer NOT NULL CHECK (unit_price_cents > 0),
  quantity         integer NOT NULL CHECK (quantity BETWEEN 1 AND 100),
  PRIMARY KEY (order_id, product_id)
);
CREATE INDEX order_items_product_idx ON order_items (product_id);

CREATE TABLE order_status_history (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id    uuid NOT NULL REFERENCES orders (id),
  from_status text,
  to_status   text NOT NULL,
  actor       text NOT NULL,
  reason      text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX order_status_history_order_idx ON order_status_history (order_id, id);

CREATE TABLE payments (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id          uuid NOT NULL REFERENCES orders (id),
  out_trade_no      text NOT NULL UNIQUE,
  provider_trade_no text UNIQUE,
  -- CREATING: gravado antes da chamada externa. UNCERTAIN: nao sabemos se a cobranca existe.
  -- SUPERSEDED: existe no provedor, mas foi substituida; continua monitorada.
  status            text NOT NULL CHECK (status IN
                      ('CREATING', 'UNCERTAIN', 'PENDING', 'SUPERSEDED', 'PAID', 'FAILED', 'EXPIRED', 'REFUNDED')),
  amount_cents      integer NOT NULL CHECK (amount_cents > 0),
  qr_code           text,
  failure_code      text,
  -- Dinheiro recebido que nao corresponde a um pedido em aberto (pagamento em dobro ou pedido cancelado).
  refund_required   boolean NOT NULL DEFAULT false,
  -- Divergencia com o provedor que exige analise humana.
  review_reason     text,
  next_check_at     timestamptz,
  check_attempts    integer NOT NULL DEFAULT 0,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX payments_order_idx ON payments (order_id, created_at DESC);
-- Ultima barreira contra cobranca duplicada: no maximo uma ativa por pedido.
CREATE UNIQUE INDEX payments_one_active_per_order ON payments (order_id)
  WHERE status IN ('CREATING', 'UNCERTAIN', 'PENDING');
-- Fila de reconciliacao do worker.
CREATE INDEX payments_next_check_idx ON payments (next_check_at) WHERE next_check_at IS NOT NULL;
CREATE INDEX payments_attention_idx ON payments (order_id) WHERE refund_required OR review_reason IS NOT NULL;

-- Auditoria das notificacoes autenticas. O corpo nao e guardado porque contem dados do pagador.
CREATE TABLE webhook_events (
  body_hash    text PRIMARY KEY,
  out_trade_no text NOT NULL,
  trade_status text NOT NULL,
  outcome      text NOT NULL,
  deliveries   integer NOT NULL DEFAULT 1,
  received_at  timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX webhook_events_trade_idx ON webhook_events (out_trade_no);
