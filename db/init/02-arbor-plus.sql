-- Arbor+ schema additions. IDEMPOTENT: safe to run any number of times.
--
-- Runs in two places, so a fresh database and the live one cannot drift:
--   * docker-entrypoint-initdb.d on an EMPTY data dir (compose, CI e2e, a new
--     cluster), straight after 01-schemas.sql;
--   * the `db-migrate` Job (infra/k8s/base/postgres/migrate-job.yaml), an
--     ArgoCD Sync hook, against the EXISTING cluster database.
-- Every statement is therefore IF NOT EXISTS / guarded, and nothing here
-- deletes or rewrites existing rows.
--
-- Same ownership rules as 01-schemas.sql: each table lives in the schema of
-- the one service that writes it; the Orders read service gets SELECT only.

-- ---- auth: roles -------------------------------------------------------------
-- The role travels in the JWT; the GATEWAY enforces it (requireAdmin).
ALTER TABLE auth_svc.credentials ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'customer';
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'credentials_role_check') THEN
    ALTER TABLE auth_svc.credentials ADD CONSTRAINT credentials_role_check CHECK (role IN ('customer', 'admin'));
  END IF;
END $$;

-- Demo admin. LOCAL-DEV ONLY, like every password in these files:
-- admin@arbor.local / arbor-admin-dev (bcrypt hash below).
INSERT INTO user_svc.users (email, name) VALUES ('admin@arbor.local', 'Arbor Admin')
  ON CONFLICT (email) DO NOTHING;
INSERT INTO auth_svc.credentials (email, password_hash, user_id, role)
  SELECT 'admin@arbor.local', '$2a$10$Gsc3v1DjkM3Aa24O5A.DH.TukUhIx.9vxqZAnQA7gMAqWbUJuvMqq', u.id, 'admin'
  FROM user_svc.users u WHERE u.email = 'admin@arbor.local'
  ON CONFLICT (email) DO NOTHING;

-- ---- user: wishlist (moved from browser storage to the user service) --------
CREATE TABLE IF NOT EXISTS user_svc.wishlist (
  user_id    INTEGER NOT NULL,
  product_id INTEGER NOT NULL,          -- logical reference to product_svc.products
  added_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, product_id)
);

-- ---- product: live ratings ----------------------------------------------------
-- The catalogue ships with seeded ratings. Real verified reviews are BLENDED
-- with that seed; the seed is copied once into base_* so recomputing the live
-- value never compounds on itself.
ALTER TABLE product_svc.products ADD COLUMN IF NOT EXISTS base_rating NUMERIC(2,1);
ALTER TABLE product_svc.products ADD COLUMN IF NOT EXISTS base_review_count INTEGER;
UPDATE product_svc.products SET base_rating = rating, base_review_count = review_count
  WHERE base_rating IS NULL;

-- ---- product: search / filter / sort ----------------------------------------
-- Matches the WHERE / ORDER BY of GET /products. With 24 rows Postgres still
-- prefers a sequential scan (cheaper than any index at this size); these are
-- for when the catalogue grows, and EXPLAIN in docs shows both cases.
CREATE INDEX IF NOT EXISTS products_category_price_idx ON product_svc.products (category, price_cents);
CREATE INDEX IF NOT EXISTS products_price_idx          ON product_svc.products (price_cents);
CREATE INDEX IF NOT EXISTS products_rating_idx         ON product_svc.products (rating DESC);

-- ---- order: status lifecycle, timeline, reviews -----------------------------
-- New statuses: packed (between paid and shipped) and refunded (admin).
ALTER TABLE order_svc.orders DROP CONSTRAINT IF EXISTS orders_status_check;
ALTER TABLE order_svc.orders ADD CONSTRAINT orders_status_check
  CHECK (status IN ('pending','paid','packed','shipped','delivered','cancelled','refunded'));

CREATE TABLE IF NOT EXISTS order_svc.order_status_events (
  id       SERIAL PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES order_svc.orders(id) ON DELETE CASCADE,
  status   TEXT NOT NULL,
  source   TEXT NOT NULL DEFAULT 'system',   -- 'system' (simulated fulfilment worker), 'customer', 'admin'
  at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS order_status_events_order_idx ON order_svc.order_status_events (order_id, at);
-- The fulfilment worker selects by (status, created_at).
CREATE INDEX IF NOT EXISTS orders_status_created_idx ON order_svc.orders (status, created_at);
-- "Customers also bought" and verified-buyer checks join on product_id.
CREATE INDEX IF NOT EXISTS order_items_product_idx ON order_svc.order_items (product_id, order_id);
CREATE INDEX IF NOT EXISTS order_items_order_idx   ON order_svc.order_items (order_id);

-- Reviews live with ORDERS because "verified buyer" is an order fact. The
-- order service writes them (and pushes the new average to product); the
-- Orders read service serves them.
CREATE TABLE IF NOT EXISTS order_svc.reviews (
  id         SERIAL PRIMARY KEY,
  product_id INTEGER NOT NULL,
  user_id    INTEGER NOT NULL,
  rating     SMALLINT NOT NULL CHECK (rating BETWEEN 1 AND 5),
  title      TEXT NOT NULL DEFAULT '' CHECK (length(title) <= 120),
  body       TEXT NOT NULL DEFAULT '' CHECK (length(body) <= 2000),
  author     TEXT NOT NULL DEFAULT 'Verified buyer',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (product_id, user_id)               -- one review per buyer per product
);
CREATE INDEX IF NOT EXISTS reviews_product_idx ON order_svc.reviews (product_id, created_at DESC);

-- ---- grants (re-applied so new tables follow the same least-privilege rules) -
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA auth_svc    TO aiops_auth;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA user_svc    TO aiops_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA product_svc TO aiops_product;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA order_svc   TO aiops_order;
GRANT SELECT                         ON ALL TABLES IN SCHEMA order_svc   TO aiops_orders;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA auth_svc    TO aiops_auth;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA user_svc    TO aiops_user;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA product_svc TO aiops_product;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA order_svc   TO aiops_order;
