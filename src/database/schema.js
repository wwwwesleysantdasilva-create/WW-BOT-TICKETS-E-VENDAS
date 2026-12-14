const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS gateway_configs (
  gateway_name TEXT PRIMARY KEY,
  encrypted_credentials TEXT NOT NULL,
  is_enabled INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS users (
  discord_id TEXT PRIMARY KEY,
  username TEXT,
  global_name TEXT,
  account_created_at TEXT,
  joined_server_at TEXT,
  total_spent_cents INTEGER NOT NULL DEFAULT 0,
  total_orders INTEGER NOT NULL DEFAULT 0,
  med_count INTEGER NOT NULL DEFAULT 0,
  risk_score INTEGER NOT NULL DEFAULT 0,
  is_blacklisted INTEGER NOT NULL DEFAULT 0,
  blacklist_reason TEXT,
  first_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_seen_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS user_identifiers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  discord_id TEXT NOT NULL,
  type TEXT NOT NULL CHECK(type IN ('EMAIL', 'DOCUMENT', 'PAYER_NAME')),
  value TEXT NOT NULL,
  normalized_value TEXT NOT NULL,
  first_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(discord_id, type, normalized_value),
  FOREIGN KEY (discord_id) REFERENCES users(discord_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS blacklist (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL CHECK(type IN ('DISCORD_ID', 'DOCUMENT', 'EMAIL')),
  value TEXT NOT NULL,
  normalized_value TEXT NOT NULL,
  reason TEXT NOT NULL,
  added_by TEXT,
  order_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(type, normalized_value)
);

CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  banner_url TEXT,
  panel_channel_id TEXT,
  panel_message_id TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS product_variations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  price_cents INTEGER NOT NULL CHECK(price_cents >= 100),
  stock_type TEXT NOT NULL CHECK(stock_type IN ('UNITARIO', 'FIXO')),
  fixed_content TEXT,
  max_sales INTEGER,
  sold_count INTEGER NOT NULL DEFAULT 0,
  role_id TEXT,
  low_stock_alert INTEGER NOT NULL DEFAULT 3,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS stock_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  variation_id INTEGER NOT NULL,
  content TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'AVAILABLE' CHECK(status IN ('AVAILABLE', 'RESERVED', 'SOLD')),
  order_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  sold_at TEXT,
  FOREIGN KEY (variation_id) REFERENCES product_variations(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS coupons (
  code TEXT PRIMARY KEY,
  discount_type TEXT NOT NULL CHECK(discount_type IN ('PERCENT', 'FIXED')),
  discount_value INTEGER NOT NULL CHECK(discount_value > 0),
  max_uses INTEGER,
  uses_count INTEGER NOT NULL DEFAULT 0,
  max_uses_per_user INTEGER NOT NULL DEFAULT 1,
  product_id INTEGER,
  expires_at TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS coupon_usages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  coupon_code TEXT NOT NULL,
  discord_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  used_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (coupon_code) REFERENCES coupons(code) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS orders (
  order_id TEXT PRIMARY KEY,
  discord_id TEXT NOT NULL,
  product_id INTEGER NOT NULL,
  variation_id INTEGER NOT NULL,
  quantity INTEGER NOT NULL DEFAULT 1,
  coupon_code TEXT,
  amount_gross_cents INTEGER NOT NULL,
  amount_discount_cents INTEGER NOT NULL DEFAULT 0,
  amount_net_cents INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'CART' CHECK(status IN ('CART', 'PENDING', 'PAID', 'DELIVERED', 'EXPIRED', 'CANCELLED', 'MED')),
  gateway TEXT,
  external_id TEXT,
  txid TEXT,
  end_to_end_id TEXT,
  pix_copy_paste TEXT,
  payer_name TEXT,
  payer_document TEXT,
  payer_bank TEXT,
  customer_email TEXT,
  cart_channel_id TEXT,
  cart_message_id TEXT,
  delivery_dm_ok INTEGER NOT NULL DEFAULT 0,
  delivery_dm_msg_id TEXT,
  delivery_channel_ok INTEGER NOT NULL DEFAULT 0,
  delivery_channel_msg_id TEXT,
  delivery_role_ok INTEGER NOT NULL DEFAULT 0,
  delivery_payload_snapshot TEXT,
  delivery_proof_hash TEXT,
  cart_transcript_path TEXT,
  expires_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  paid_at TEXT,
  delivered_at TEXT,
  FOREIGN KEY (discord_id) REFERENCES users(discord_id),
  FOREIGN KEY (product_id) REFERENCES products(id),
  FOREIGN KEY (variation_id) REFERENCES product_variations(id)
);

CREATE TABLE IF NOT EXISTS tickets (
  ticket_id TEXT PRIMARY KEY,
  channel_id TEXT UNIQUE,
  discord_id TEXT NOT NULL,
  category_key TEXT NOT NULL,
  category_label TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK(status IN ('OPEN', 'CLAIMED', 'WAITING_STAFF', 'WAITING_CUSTOMER', 'CLOSED')),
  claimed_by TEXT,
  close_reason TEXT,
  closed_by TEXT,
  rating INTEGER CHECK(rating BETWEEN 1 AND 5),
  rating_comment TEXT,
  transcript_path TEXT,
  last_message_at TEXT NOT NULL DEFAULT (datetime('now')),
  inactivity_warned_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  closed_at TEXT,
  FOREIGN KEY (discord_id) REFERENCES users(discord_id)
);

CREATE TABLE IF NOT EXISTS med_cases (
  med_id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL,
  discord_id TEXT NOT NULL,
  protocol TEXT,
  reason TEXT,
  html_path TEXT,
  txt_path TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (order_id) REFERENCES orders(order_id),
  FOREIGN KEY (discord_id) REFERENCES users(discord_id)
);

CREATE TABLE IF NOT EXISTS audit_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_type TEXT NOT NULL,
  discord_id TEXT,
  order_id TEXT,
  ticket_id TEXT,
  actor_id TEXT,
  details_json TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_user_identifiers_lookup ON user_identifiers(type, normalized_value);
CREATE INDEX IF NOT EXISTS idx_user_identifiers_discord ON user_identifiers(discord_id);
CREATE INDEX IF NOT EXISTS idx_blacklist_lookup ON blacklist(type, normalized_value);
CREATE INDEX IF NOT EXISTS idx_stock_items_avail ON stock_items(variation_id, status);
CREATE INDEX IF NOT EXISTS idx_orders_discord ON orders(discord_id);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
CREATE INDEX IF NOT EXISTS idx_orders_external ON orders(external_id);
CREATE INDEX IF NOT EXISTS idx_orders_txid ON orders(txid);
CREATE INDEX IF NOT EXISTS idx_orders_e2e ON orders(end_to_end_id);
CREATE INDEX IF NOT EXISTS idx_orders_document ON orders(payer_document);
CREATE INDEX IF NOT EXISTS idx_tickets_discord ON tickets(discord_id);
CREATE INDEX IF NOT EXISTS idx_tickets_status ON tickets(status);
CREATE INDEX IF NOT EXISTS idx_audit_discord ON audit_events(discord_id);
CREATE INDEX IF NOT EXISTS idx_audit_order ON audit_events(order_id);
`;

const DEFAULT_SETTINGS = {
  store_name: 'Central de Vendas',
  active_gateway: 'pushinpay',
  fallback_gateway: '',
  require_email: 'false',
  pix_expiration_minutes: '15',
  cart_close_after_delivery_minutes: '10',
  min_account_age_days: '7',
  ticket_inactivity_hours: '24',
  ticket_inactivity_grace_hours: '6',
  staff_role_ids: '[]',
  admin_role_ids: '[]',
  cart_category_id: '',
  ticket_category_id: '',
  log_sales_channel_id: '',
  log_stock_channel_id: '',
  log_tickets_channel_id: '',
  log_security_channel_id: '',
  log_med_channel_id: '',
  log_ratings_channel_id: '',
  ticket_panel_channel_id: '',
  ticket_panel_message_id: '',
  ticket_categories: JSON.stringify([
    { key: 'suporte', label: 'Suporte Tecnico', description: 'Ajuda com produtos adquiridos e configuracao.' },
    { key: 'pre_venda', label: 'Duvidas Pre-Venda', description: 'Informacoes antes de realizar sua compra.' },
    { key: 'financeiro', label: 'Financeiro / MED', description: 'Pagamentos, comprovantes e questoes financeiras.' },
    { key: 'parcerias', label: 'Parcerias', description: 'Propostas comerciais e divulgacao.' },
  ]),
};

module.exports = {
  SCHEMA_SQL,
  DEFAULT_SETTINGS,
};
