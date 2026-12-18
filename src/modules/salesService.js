const {
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  SectionBuilder,
  ThumbnailBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
} = require('discord.js');
const { getDb, getSetting, getSettingNumber, getSettingJson } = require('../database/db');
const { generateId, sha256 } = require('../utils/crypto');
const theme = require('../ui/theme');
const emojis = require('../ui/emojis');
const { createContainer, withOutsideRows, buildV2Payload } = require('../ui/containerHelper');
const gatewayManager = require('../gateways/gatewayManager');
const { logEvent } = require('./auditService');
const dataCross = require('./dataCross');
const customizerService = require('./customizerService');
const telegramService = require('./telegramService');

const FENCE = '`'.repeat(3);

const CART_STATUS_EMOJI = {
  CREATED: '🛒',
  PAYMENT: '💱',
  DELIVERED: '✅',
};

const DELIVERY_MODES = ['TELEGRAM_AUTO', 'UNITARIO', 'FIXO', 'MANUAL'];

const DELIVERY_MODE_LABELS = {
  TELEGRAM_AUTO: 'Telegram Automático',
  UNITARIO: 'Estoque Unitário',
  FIXO: 'Entrega Fixa',
  MANUAL: 'Entrega Manual',
};

const DELIVERY_EMOJI = {
  done: '<a:scriptescadaverde:1582575818713075842>',
  pkg: '<:package1:1571125254733041725>',
  verify: emojis.verify || '<:v_:1543470056304807938>',
  feedback: '<:like_StorM:1530945533214982214>',
  support: '<:suporte_emoji:1558760623582478437>',
  access: '<:Auditoria:1571124517693300852>',
  productBelowGrid:
    '<:emoji_93:1582567402594504784><:emoji_94:1582567732925440061><:emoji_95:1582567780190920774><:emoji_96:1582567821450280960><:emoji_97:1582567861321474160><:emoji_98:1582567900722765965><:emoji_99:1582567946969161888><:emoji_100:1582567981995663390>',
};

function getEffectiveDeliveryMode(variation) {
  if (!variation) return 'UNITARIO';
  const dm = String(variation.delivery_mode || '').trim().toUpperCase();
  if (DELIVERY_MODES.includes(dm)) return dm;
  if (variation.telegram_group_id) return 'TELEGRAM_AUTO';
  return String(variation.stock_type || 'UNITARIO').toUpperCase() === 'FIXO' ? 'FIXO' : 'UNITARIO';
}

function getDeliveryModeLabel(mode) {
  return DELIVERY_MODE_LABELS[String(mode || '').toUpperCase()] || 'Estoque Unitário';
}

function supportsMultiQuantity(variation) {
  const mode = getEffectiveDeliveryMode(variation);
  return mode === 'UNITARIO' || mode === 'TELEGRAM_AUTO';
}

function getEmoji(key, fallback = '') {
  return (typeof emojis.get === 'function' ? emojis.get(key) : emojis[key]) || fallback;
}

function getOfficialFooter(extra = '') {
  const shield = getEmoji('shield', '<:escudo:1473536744954662965>');
  const storeName = getSetting('store_name', 'WW SENSI') || 'WW SENSI';
  return extra ? `${shield} ${storeName} • ${extra}` : `${shield} Atendimento oficial ${storeName}.`;
}

function formatDotDateBR(input = new Date()) {
  const raw =
    input instanceof Date
      ? input
      : new Date(typeof input === 'string' && !input.includes('T') ? `${input.replace(' ', 'T')}Z` : input);
  const d = Number.isNaN(raw.getTime()) ? new Date() : raw;
  const parts = new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(d);

  const map = {};
  for (const p of parts) map[p.type] = p.value;
  return `${map.day}/${map.month}/${map.year} · ${map.hour}:${map.minute}.`;
}

function sanitizeThreadUsername(userOrName) {
  const raw =
    typeof userOrName === 'string'
      ? userOrName
      : userOrName?.username || userOrName?.tag || 'cliente';
  return raw.toLowerCase().replace(/[^a-z0-9._-]/g, '').slice(0, 22) || 'cliente';
}

function buildCartThreadName(statusEmoji, userOrName, orderId) {
  const emoji = String(statusEmoji || CART_STATUS_EMOJI.CREATED).trim();
  const slug = sanitizeThreadUsername(userOrName);
  const cleanOrderId = String(orderId || '').trim();
  const name = cleanOrderId ? `${emoji}・${slug}-${cleanOrderId}` : `${emoji}・${slug}`;
  return name.slice(0, 100);
}

function parseCustomEmoji(raw) {
  const match = String(raw || '').trim().match(/^<(a?):([a-zA-Z0-9_]+):(\d+)>$/);
  if (!match) return undefined;
  return {
    animated: match[1] === 'a',
    name: match[2],
    id: match[3],
  };
}

function extractDeliveryUrl(text) {
  const trimmed = String(text || '').trim();
  const matches = trimmed.match(/https?:\/\/[^\s<>"'`]+/gi);
  if (!matches || matches.length !== 1) return null;
  const cleanUrl = matches[0].replace(/[),.;!?]+$/, '');
  if (cleanUrl.length > 512) return null;
  return /^https?:\/\/\S+\.\S+/i.test(cleanUrl) ? cleanUrl : null;
}

function makeAccessProductButton(url) {
  const btn = new ButtonBuilder()
    .setLabel('Acessar produto')
    .setURL(url)
    .setStyle(ButtonStyle.Link);
  const accessEmoji = parseCustomEmoji(DELIVERY_EMOJI.access);
  if (accessEmoji) btn.setEmoji(accessEmoji);
  return btn;
}

function pairButtonRows(buttons) {
  const list = buttons.filter(Boolean);
  const rows = [];
  for (let i = 0; i < list.length; i += 2) {
    rows.push(new ActionRowBuilder().addComponents(list.slice(i, i + 2)));
  }
  return rows;
}

function buildDeliveryActionRows({ order, deliveryText, includeClose = false }) {
  const buttons = [];

  const feedbackBtn = new ButtonBuilder()
    .setCustomId('cart_delivery_feedback')
    .setLabel('Deixar meu Feedback')
    .setStyle(ButtonStyle.Success);
  const feedbackEmoji = parseCustomEmoji(DELIVERY_EMOJI.feedback);
  if (feedbackEmoji) feedbackBtn.setEmoji(feedbackEmoji);
  buttons.push(feedbackBtn);

  const helpBtn = new ButtonBuilder()
    .setCustomId('cart_delivery_help')
    .setLabel('Solicitar suporte')
    .setStyle(ButtonStyle.Primary);
  const supportEmoji = parseCustomEmoji(DELIVERY_EMOJI.support);
  if (supportEmoji) helpBtn.setEmoji(supportEmoji);
  buttons.push(helpBtn);

  const deliveryUrl = extractDeliveryUrl(deliveryText);
  if (deliveryUrl) {
    buttons.push(makeAccessProductButton(deliveryUrl));
  }

  if (includeClose && order?.order_id) {
    const closeBtn = new ButtonBuilder()
      .setCustomId(`cart_close_delivered:${order.order_id}`)
      .setLabel('Fechar carrinho')
      .setStyle(ButtonStyle.Secondary);
    const verifyEmoji = parseCustomEmoji(DELIVERY_EMOJI.verify);
    if (verifyEmoji) closeBtn.setEmoji(verifyEmoji);
    buttons.push(closeBtn);
  }

  return pairButtonRows(buttons);
}

async function clearCartChannelMessages(channel, knownMessageId = null) {
  try {
    const fetched = await channel.messages.fetch({ limit: 50 }).catch(() => null);
    if (fetched && fetched.size > 0) {
      const deletable = fetched.filter((m) => m.deletable && !m.system);
      if (deletable.size > 0) {
        if (typeof channel.bulkDelete === 'function' && deletable.size > 1) {
          await channel.bulkDelete(deletable, true).catch(async () => {
            for (const msg of deletable.values()) {
              await msg.delete().catch(() => {});
            }
          });
        } else {
          for (const msg of deletable.values()) {
            await msg.delete().catch(() => {});
          }
        }
      }
    }
    if (knownMessageId) {
      const qrMsg = await channel.messages.fetch(knownMessageId).catch(() => null);
      if (qrMsg && qrMsg.deletable && !qrMsg.system) {
        await qrMsg.delete().catch(() => {});
      }
    }
  } catch (err) {
    console.warn(`[DELIVERY] Falha ao limpar mensagens do carrinho ${channel?.id}:`, err.message);
  }
}

let schemaChecked = false;

function ensureExtraSchemaColumns() {
  if (schemaChecked) return;
  const db = getDb();

  const prodCols = db.prepare('PRAGMA table_info(products)').all().map((c) => c.name);
  if (!prodCols.includes('preview_url')) {
    db.exec('ALTER TABLE products ADD COLUMN preview_url TEXT');
  }
  if (!prodCols.includes('auto_delivery')) {
    db.exec('ALTER TABLE products ADD COLUMN auto_delivery INTEGER NOT NULL DEFAULT 1');
  }
  if (!prodCols.includes('cart_description')) {
    db.exec('ALTER TABLE products ADD COLUMN cart_description TEXT');
  }
  if (!prodCols.includes('accent_color')) {
    db.exec('ALTER TABLE products ADD COLUMN accent_color TEXT');
  }

  const varCols = db.prepare('PRAGMA table_info(product_variations)').all().map((c) => c.name);
  if (!varCols.includes('telegram_group_id')) {
    db.exec('ALTER TABLE product_variations ADD COLUMN telegram_group_id TEXT');
  }
  if (!varCols.includes('delivery_mode')) {
    db.exec('ALTER TABLE product_variations ADD COLUMN delivery_mode TEXT');
  }

  const orderCols = db.prepare('PRAGMA table_info(orders)').all().map((c) => c.name);
  if (!orderCols.includes('cart_items_json')) {
    db.exec('ALTER TABLE orders ADD COLUMN cart_items_json TEXT');
  }

  schemaChecked = true;
}

// -------------------- PRODUTOS E VARIAÇÕES --------------------

function createProduct({
  name,
  description,
  bannerUrl = null,
  previewUrl = null,
  cartDescription = null,
  accentColor = null,
  autoDelivery = true,
}) {
  ensureExtraSchemaColumns();
  const db = getDb();
  const res = db
    .prepare(
      'INSERT INTO products (name, description, banner_url, preview_url, cart_description, accent_color, auto_delivery) VALUES (?, ?, ?, ?, ?, ?, ?)'
    )
    .run(
      name.trim(),
      description.trim(),
      bannerUrl ? bannerUrl.trim() : null,
      previewUrl ? previewUrl.trim() : null,
      cartDescription ? cartDescription.trim() : null,
      accentColor ? String(accentColor).trim() : null,
      autoDelivery ? 1 : 0
    );
  return db.prepare('SELECT * FROM products WHERE id = ?').get(res.lastInsertRowid);
}

function updateProduct(productId, patch = {}) {
  ensureExtraSchemaColumns();
  const db = getDb();
  const current = db.prepare('SELECT * FROM products WHERE id = ?').get(productId);
  if (!current) throw new Error('Produto não encontrado.');

  db.prepare(
    `UPDATE products
     SET name = ?, description = ?, banner_url = ?, preview_url = ?, cart_description = ?, accent_color = ?, auto_delivery = ?, panel_channel_id = ?, panel_message_id = ?, is_active = ?, updated_at = datetime('now')
     WHERE id = ?`
  ).run(
    patch.name ?? current.name,
    patch.description ?? current.description,
    patch.banner_url !== undefined ? patch.banner_url : current.banner_url,
    patch.preview_url !== undefined ? patch.preview_url : current.preview_url,
    patch.cart_description !== undefined ? patch.cart_description : current.cart_description,
    patch.accent_color !== undefined ? patch.accent_color : (current.accent_color ?? null),
    patch.auto_delivery !== undefined ? (patch.auto_delivery ? 1 : 0) : (current.auto_delivery ?? 1),
    patch.panel_channel_id !== undefined ? patch.panel_channel_id : current.panel_channel_id,
    patch.panel_message_id !== undefined ? patch.panel_message_id : current.panel_message_id,
    patch.is_active !== undefined ? (patch.is_active ? 1 : 0) : current.is_active,
    productId
  );
  return db.prepare('SELECT * FROM products WHERE id = ?').get(productId);
}

function deleteProduct(productId) {
  const db = getDb();
  const id = Number(productId);

  const tx = db.transaction(() => {
    const variations = db.prepare('SELECT id FROM product_variations WHERE product_id = ?').all(id);
    const varIds = variations.map((v) => v.id);

    const paidCount = db
      .prepare("SELECT COUNT(*) AS cnt FROM orders WHERE product_id = ? AND status IN ('PAID', 'DELIVERED', 'MED')")
      .get(id).cnt;

    if (paidCount > 0) {
      if (varIds.length > 0) {
        const placeholders = varIds.map(() => '?').join(',');
        db.prepare(`DELETE FROM stock_items WHERE variation_id IN (${placeholders}) AND status = 'AVAILABLE'`).run(...varIds);
        db.prepare('UPDATE product_variations SET is_active = 0 WHERE product_id = ?').run(id);
      }
      db.prepare('UPDATE coupons SET product_id = NULL WHERE product_id = ?').run(id);
      return (
        db
          .prepare(
            "UPDATE products SET is_active = 0, panel_channel_id = NULL, panel_message_id = NULL, updated_at = datetime('now') WHERE id = ?"
          )
          .run(id).changes > 0
      );
    }

    const unpaidOrders = db.prepare('SELECT order_id FROM orders WHERE product_id = ?').all(id);
    if (unpaidOrders.length > 0) {
      const orderPlaceholders = unpaidOrders.map(() => '?').join(',');
      const orderIds = unpaidOrders.map((o) => o.order_id);
      db.prepare(`DELETE FROM coupon_usages WHERE order_id IN (${orderPlaceholders})`).run(...orderIds);
      db.prepare('DELETE FROM orders WHERE product_id = ?').run(id);
    }

    if (varIds.length > 0) {
      const placeholders = varIds.map(() => '?').join(',');
      db.prepare(`DELETE FROM stock_items WHERE variation_id IN (${placeholders}) AND status = 'AVAILABLE'`).run(...varIds);
      db.prepare('DELETE FROM product_variations WHERE product_id = ?').run(id);
    }

    db.prepare('UPDATE coupons SET product_id = NULL WHERE product_id = ?').run(id);
    return db.prepare('DELETE FROM products WHERE id = ?').run(id).changes > 0;
  });

  return tx();
}

function listProducts(onlyActive = true) {
  ensureExtraSchemaColumns();
  const db = getDb();
  const sql = onlyActive
    ? 'SELECT * FROM products WHERE is_active = 1 ORDER BY id DESC'
    : 'SELECT * FROM products ORDER BY id DESC';
  return db.prepare(sql).all();
}

function getVariationStockInfo(variation) {
  const db = getDb();
  if (!variation) return { available: 0, label: '0', mode: 'UNITARIO' };

  const mode = getEffectiveDeliveryMode(variation);

  if (mode === 'TELEGRAM_AUTO') {
    if (!variation.telegram_group_id) {
      return { available: 0, label: 'Vincule um grupo Telegram', mode };
    }
    if (variation.max_sales && variation.max_sales > 0) {
      const remaining = Math.max(0, variation.max_sales - Number(variation.sold_count || 0));
      return { available: remaining, label: `${remaining}/${variation.max_sales} vaga(s) (Telegram)`, mode };
    }
    return { available: 999999, label: 'Ilimitado (Telegram Auto)', mode };
  }

  if (mode === 'MANUAL') {
    if (variation.max_sales && variation.max_sales > 0) {
      const remaining = Math.max(0, variation.max_sales - Number(variation.sold_count || 0));
      return { available: remaining, label: `${remaining}/${variation.max_sales} vaga(s) (Manual)`, mode };
    }
    return { available: 999999, label: 'Ilimitado (Entrega Manual)', mode };
  }

  if (mode === 'UNITARIO') {
    const row = db
      .prepare("SELECT COUNT(*) AS cnt FROM stock_items WHERE variation_id = ? AND status = 'AVAILABLE'")
      .get(variation.id);
    const count = Number(row?.cnt || 0);
    return { available: count, label: `${count} unidade(s)`, mode };
  }

  if (variation.max_sales && variation.max_sales > 0) {
    const remaining = Math.max(0, variation.max_sales - Number(variation.sold_count || 0));
    return { available: remaining, label: `${remaining}/${variation.max_sales} vaga(s)`, mode };
  }

  return { available: 999999, label: 'Ilimitado (Entrega Fixa)', mode };
}

function getProductWithVariations(productId) {
  ensureExtraSchemaColumns();
  const db = getDb();
  const product = db.prepare('SELECT * FROM products WHERE id = ?').get(productId);
  if (!product) return null;

  const variations = db
    .prepare('SELECT * FROM product_variations WHERE product_id = ? AND is_active = 1 ORDER BY price_cents ASC, id ASC')
    .all(productId)
    .map((v) => ({
      ...v,
      delivery_mode: getEffectiveDeliveryMode(v),
      stock: getVariationStockInfo(v),
    }));

  return { ...product, variations };
}

function mapModeToDbStockType(mode) {
  const clean = String(mode || 'UNITARIO').trim().toUpperCase();
  return clean === 'FIXO' || clean === 'MANUAL' ? 'FIXO' : 'UNITARIO';
}

function createVariation({
  productId,
  name,
  description = '',
  priceCents,
  stockType = 'UNITARIO',
  deliveryMode = null,
  fixedContent = null,
  maxSales = null,
  roleId = null,
  lowStockAlert = 3,
  telegramGroupId = null,
}) {
  ensureExtraSchemaColumns();
  const db = getDb();
  const resolvedMode = DELIVERY_MODES.includes(String(deliveryMode || stockType || '').toUpperCase())
    ? String(deliveryMode || stockType).toUpperCase()
    : telegramGroupId
      ? 'TELEGRAM_AUTO'
      : 'UNITARIO';
  const dbStockType = mapModeToDbStockType(resolvedMode);

  const res = db
    .prepare(
      `INSERT INTO product_variations
       (product_id, name, description, price_cents, stock_type, delivery_mode, fixed_content, max_sales, role_id, low_stock_alert, telegram_group_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      productId,
      name.trim(),
      description ? description.trim() : null,
      Math.round(Number(priceCents)),
      dbStockType,
      resolvedMode,
      fixedContent ? fixedContent.trim() : null,
      maxSales ? Number(maxSales) : null,
      roleId ? roleId.trim() : null,
      Number(lowStockAlert || 3),
      telegramGroupId ? String(telegramGroupId).trim() : null
    );
  return getVariationById(res.lastInsertRowid);
}

function updateVariation(variationId, patch = {}) {
  ensureExtraSchemaColumns();
  const db = getDb();
  const current = db.prepare('SELECT * FROM product_variations WHERE id = ?').get(variationId);
  if (!current) throw new Error('Variação não encontrada.');

  const nextMode =
    patch.delivery_mode !== undefined
      ? DELIVERY_MODES.includes(String(patch.delivery_mode || '').toUpperCase())
        ? String(patch.delivery_mode).toUpperCase()
        : getEffectiveDeliveryMode(current)
      : patch.stock_type !== undefined && DELIVERY_MODES.includes(String(patch.stock_type).toUpperCase())
        ? String(patch.stock_type).toUpperCase()
        : getEffectiveDeliveryMode(current);

  const dbStockType = mapModeToDbStockType(nextMode);
  const nextTgGroup =
    patch.telegram_group_id !== undefined
      ? patch.telegram_group_id
      : nextMode === 'TELEGRAM_AUTO'
        ? current.telegram_group_id ?? null
        : null;

  db.prepare(
    `UPDATE product_variations
     SET name = ?, description = ?, price_cents = ?, stock_type = ?, delivery_mode = ?, fixed_content = ?, max_sales = ?, role_id = ?, low_stock_alert = ?, telegram_group_id = ?, is_active = ?
     WHERE id = ?`
  ).run(
    patch.name ?? current.name,
    patch.description !== undefined ? patch.description : current.description,
    patch.price_cents !== undefined ? Math.round(Number(patch.price_cents)) : current.price_cents,
    dbStockType,
    nextMode,
    patch.fixed_content !== undefined ? patch.fixed_content : current.fixed_content,
    patch.max_sales !== undefined ? patch.max_sales : current.max_sales,
    patch.role_id !== undefined ? patch.role_id : current.role_id,
    patch.low_stock_alert !== undefined ? patch.low_stock_alert : current.low_stock_alert,
    nextTgGroup,
    patch.is_active !== undefined ? (patch.is_active ? 1 : 0) : current.is_active,
    variationId
  );
  return getVariationById(variationId);
}

function deleteVariation(variationId) {
  const db = getDb();
  const id = Number(variationId);

  const tx = db.transaction(() => {
    const paidCount = db
      .prepare("SELECT COUNT(*) AS cnt FROM orders WHERE variation_id = ? AND status IN ('PAID', 'DELIVERED', 'MED')")
      .get(id).cnt;

    if (paidCount > 0) {
      db.prepare("DELETE FROM stock_items WHERE variation_id = ? AND status = 'AVAILABLE'").run(id);
      return db.prepare('UPDATE product_variations SET is_active = 0 WHERE id = ?').run(id).changes > 0;
    }

    const unpaidOrders = db.prepare('SELECT order_id FROM orders WHERE variation_id = ?').all(id);
    if (unpaidOrders.length > 0) {
      const orderPlaceholders = unpaidOrders.map(() => '?').join(',');
      const orderIds = unpaidOrders.map((o) => o.order_id);
      db.prepare(`DELETE FROM coupon_usages WHERE order_id IN (${orderPlaceholders})`).run(...orderIds);
      db.prepare('DELETE FROM orders WHERE variation_id = ?').run(id);
    }

    db.prepare('DELETE FROM stock_items WHERE variation_id = ?').run(id);
    return db.prepare('DELETE FROM product_variations WHERE id = ?').run(id).changes > 0;
  });

  return tx();
}

function getVariationById(variationId) {
  ensureExtraSchemaColumns();
  const db = getDb();
  const v = db.prepare('SELECT * FROM product_variations WHERE id = ?').get(variationId);
  if (!v) return null;
  return {
    ...v,
    delivery_mode: getEffectiveDeliveryMode(v),
    stock: getVariationStockInfo(v),
  };
}

// -------------------- ESTOQUE --------------------

function addUnitStock(variationId, rawLines) {
  const db = getDb();
  const lines = String(rawLines || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lines.length === 0) return 0;

  const insert = db.prepare('INSERT INTO stock_items (variation_id, content) VALUES (?, ?)');
  const tx = db.transaction((items) => {
    for (const item of items) {
      insert.run(variationId, item);
    }
  });
  tx(lines);
  return lines.length;
}

function clearAvailableUnitStock(variationId) {
  const db = getDb();
  const res = db
    .prepare("DELETE FROM stock_items WHERE variation_id = ? AND status = 'AVAILABLE'")
    .run(variationId);
  return res.changes;
}

function peekAvailableUnitStock(variationId, limit = 15) {
  const db = getDb();
  return db
    .prepare("SELECT id, content, created_at FROM stock_items WHERE variation_id = ? AND status = 'AVAILABLE' ORDER BY id ASC LIMIT ?")
    .all(variationId, limit);
}

// -------------------- CUPONS --------------------

function createCoupon({
  code,
  discountType,
  discountValue,
  maxUses = null,
  maxUsesPerUser = 1,
  productId = null,
  expiresAt = null,
}) {
  const db = getDb();
  const cleanCode = String(code || '').trim().toUpperCase();
  if (!cleanCode) throw new Error('Código do cupom obrigatório.');

  db.prepare(
    `INSERT INTO coupons (code, discount_type, discount_value, max_uses, max_uses_per_user, product_id, expires_at, is_active)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1)
     ON CONFLICT(code) DO UPDATE SET
       discount_type = excluded.discount_type,
       discount_value = excluded.discount_value,
       max_uses = excluded.max_uses,
       max_uses_per_user = excluded.max_uses_per_user,
       product_id = excluded.product_id,
       expires_at = excluded.expires_at,
       is_active = 1`
  ).run(
    cleanCode,
    discountType,
    Math.round(Number(discountValue)),
    maxUses ? Number(maxUses) : null,
    Number(maxUsesPerUser || 1),
    productId ? Number(productId) : null,
    expiresAt || null
  );
  return db.prepare('SELECT * FROM coupons WHERE code = ?').get(cleanCode);
}

function listCoupons() {
  const db = getDb();
  return db.prepare('SELECT * FROM coupons ORDER BY created_at DESC').all();
}

function deleteCoupon(code) {
  const db = getDb();
  return db.prepare('DELETE FROM coupons WHERE code = ?').run(String(code).trim().toUpperCase()).changes > 0;
}

function toggleCoupon(code) {
  const db = getDb();
  const clean = String(code).trim().toUpperCase();
  const row = db.prepare('SELECT is_active FROM coupons WHERE code = ?').get(clean);
  if (!row) return null;
  const next = row.is_active ? 0 : 1;
  db.prepare('UPDATE coupons SET is_active = ? WHERE code = ?').run(next, clean);
  return Boolean(next);
}

function validateCoupon(code, discordId, productIds, grossCents) {
  const db = getDb();
  const clean = String(code || '').trim().toUpperCase();
  const coupon = db.prepare('SELECT * FROM coupons WHERE code = ?').get(clean);

  if (!coupon || !coupon.is_active) {
    return { valid: false, reason: 'Cupom inexistente ou desativado.' };
  }
  if (coupon.expires_at && new Date(coupon.expires_at).getTime() < Date.now()) {
    return { valid: false, reason: 'Cupom expirado.' };
  }

  const ids = Array.isArray(productIds) ? productIds.map(Number) : [Number(productIds)];
  if (coupon.product_id && !ids.includes(Number(coupon.product_id))) {
    return { valid: false, reason: 'Este cupom não é válido para os produtos do carrinho.' };
  }

  if (coupon.max_uses && coupon.uses_count >= coupon.max_uses) {
    return { valid: false, reason: 'Este cupom atingiu o limite máximo de usos.' };
  }

  const userUses = db
    .prepare('SELECT COUNT(*) AS cnt FROM coupon_usages WHERE coupon_code = ? AND discord_id = ?')
    .get(clean, discordId);
  if (coupon.max_uses_per_user && Number(userUses?.cnt || 0) >= coupon.max_uses_per_user) {
    return { valid: false, reason: 'Você já utilizou este cupom o número máximo de vezes.' };
  }

  let discountCents = 0;
  if (coupon.discount_type === 'PERCENT') {
    discountCents = Math.floor((grossCents * Math.min(99, coupon.discount_value)) / 100);
  } else {
    discountCents = Math.min(grossCents - 100, coupon.discount_value);
  }

  discountCents = Math.max(0, discountCents);
  const netCents = Math.max(100, grossCents - discountCents);

  return {
    valid: true,
    coupon,
    discountCents,
    netCents,
  };
}

// -------------------- PEDIDOS E CARRINHO --------------------

function getOrderItems(order) {
  if (!order) return [];
  if (order.cart_items_json) {
    try {
      const parsed = JSON.parse(order.cart_items_json);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed;
      }
    } catch {}
  }

  const qty = Math.max(1, Number(order.quantity || 1));
  const unitPrice = Math.round(Number(order.amount_gross_cents || 0) / qty);
  return [
    {
      product_id: Number(order.product_id),
      variation_id: Number(order.variation_id),
      product_name: order.product_name || `Produto #${order.product_id}`,
      variation_name: order.variation_name || '',
      price_cents: unitPrice,
      quantity: qty,
      stock_type: order.stock_type || 'UNITARIO',
      delivery_mode: getEffectiveDeliveryMode(order),
    },
  ];
}

function getOrderById(orderId) {
  ensureExtraSchemaColumns();
  const db = getDb();
  const row = db
    .prepare(
      `SELECT o.*, p.name AS product_name, p.banner_url AS product_banner_url, p.preview_url AS product_preview_url,
              p.auto_delivery AS product_auto_delivery,
              v.name AS variation_name, v.stock_type, v.delivery_mode, v.role_id, v.low_stock_alert, v.fixed_content, v.telegram_group_id
       FROM orders o
       LEFT JOIN products p ON p.id = o.product_id
       LEFT JOIN product_variations v ON v.id = o.variation_id
       WHERE o.order_id = ?`
    )
    .get(orderId);
  if (!row) return null;
  return {
    ...row,
    items: getOrderItems(row),
  };
}

function getActiveCartForUserProduct(discordId, productId) {
  ensureExtraSchemaColumns();
  const db = getDb();
  return db
    .prepare(
      `SELECT * FROM orders
       WHERE discord_id = ? AND product_id = ? AND status IN ('CART', 'PENDING')
       ORDER BY created_at DESC LIMIT 1`
    )
    .get(discordId, productId);
}

function createCartOrder({ orderId = null, discordId, productId, variationId, quantity = 1, cartChannelId }) {
  ensureExtraSchemaColumns();
  const db = getDb();
  const product = db.prepare('SELECT * FROM products WHERE id = ?').get(productId);
  const variation = getVariationById(variationId);
  if (!product || !variation) throw new Error('Produto ou variação não encontrada.');

  const qty = supportsMultiQuantity(variation) ? Math.max(1, Number(quantity || 1)) : 1;
  const grossCents = variation.price_cents * qty;
  const finalOrderId = orderId ? String(orderId).trim() : generateId('PED');

  const items = [
    {
      product_id: Number(product.id),
      variation_id: Number(variation.id),
      product_name: product.name,
      variation_name: variation.name,
      price_cents: variation.price_cents,
      quantity: qty,
      stock_type: variation.stock_type,
      delivery_mode: variation.delivery_mode,
    },
  ];

  db.prepare(
    `INSERT INTO orders
     (order_id, discord_id, product_id, variation_id, quantity, amount_gross_cents, amount_discount_cents, amount_net_cents, status, cart_channel_id, cart_items_json)
     VALUES (?, ?, ?, ?, ?, ?, 0, ?, 'CART', ?, ?)`
  ).run(finalOrderId, discordId, productId, variationId, qty, grossCents, grossCents, cartChannelId, JSON.stringify(items));

  logEvent({
    eventType: 'CART_OPENED',
    discordId,
    orderId: finalOrderId,
    details: { productId, variationId, quantity: qty, cartChannelId },
  });

  return getOrderById(finalOrderId);
}

function persistOrderItemsAndTotals(order, items, couponCodeOverride = undefined) {
  const db = getDb();
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error('O carrinho precisa ter pelo menos 1 item.');
  }

  let grossCents = 0;
  let totalQty = 0;
  const refreshedItems = [];

  for (const rawItem of items) {
    const product = db.prepare('SELECT * FROM products WHERE id = ?').get(rawItem.product_id);
    const variation = getVariationById(rawItem.variation_id);
    if (!product || !variation || !variation.is_active) {
      throw new Error(`Item indisponível no momento: ${rawItem.product_name || rawItem.variation_id}.`);
    }

    const qty = supportsMultiQuantity(variation)
      ? Math.max(1, Math.min(25, Number(rawItem.quantity || 1)))
      : 1;

    if (variation.stock.available < qty) {
      throw new Error(`Estoque insuficiente para ${product.name} (${variation.name}). Disponível: ${variation.stock.available}.`);
    }

    grossCents += variation.price_cents * qty;
    totalQty += qty;
    refreshedItems.push({
      product_id: Number(product.id),
      variation_id: Number(variation.id),
      product_name: product.name,
      variation_name: variation.name,
      price_cents: variation.price_cents,
      quantity: qty,
      stock_type: variation.stock_type,
      delivery_mode: variation.delivery_mode,
    });
  }

  const targetCoupon = couponCodeOverride === undefined ? order.coupon_code : couponCodeOverride;
  let discountCents = 0;
  let finalCoupon = null;

  if (targetCoupon) {
    const productIds = refreshedItems.map((i) => i.product_id);
    const check = validateCoupon(targetCoupon, order.discord_id, productIds, grossCents);
    if (!check.valid) {
      if (couponCodeOverride !== undefined) {
        throw new Error(check.reason);
      }
    } else {
      discountCents = check.discountCents;
      finalCoupon = check.coupon.code;
    }
  }

  const netCents = Math.max(100, grossCents - discountCents);
  const first = refreshedItems[0];

  db.prepare(
    `UPDATE orders
     SET product_id = ?,
         variation_id = ?,
         quantity = ?,
         coupon_code = ?,
         amount_gross_cents = ?,
         amount_discount_cents = ?,
         amount_net_cents = ?,
         cart_items_json = ?
     WHERE order_id = ?`
  ).run(
    first.product_id,
    first.variation_id,
    totalQty,
    finalCoupon,
    grossCents,
    discountCents,
    netCents,
    JSON.stringify(refreshedItems),
    order.order_id
  );

  return getOrderById(order.order_id);
}

function recalculateOrderTotals(orderId, { variationId = null, quantity = null, couponCode = undefined } = {}) {
  const order = getOrderById(orderId);
  if (!order || order.status !== 'CART') {
    throw new Error('Pedido não está mais editável.');
  }

  const items = getOrderItems(order).map((i) => ({ ...i }));

  if (variationId !== null && variationId !== undefined) {
    items[0].variation_id = Number(variationId);
  }
  if (quantity !== null && quantity !== undefined) {
    items[0].quantity = Number(quantity);
  }

  return persistOrderItemsAndTotals(order, items, couponCode);
}

function adjustOrderQuantity(orderId, delta) {
  const order = getOrderById(orderId);
  if (!order || order.status !== 'CART') {
    throw new Error('Pedido não está mais editável.');
  }

  const items = getOrderItems(order).map((i) => ({ ...i }));
  let targetIdx = -1;
  for (let i = items.length - 1; i >= 0; i--) {
    const v = getVariationById(items[i].variation_id);
    if (v && supportsMultiQuantity(v)) {
      targetIdx = i;
      break;
    }
  }

  if (targetIdx === -1) {
    throw new Error('Este produto possui entrega fixa/manual e quantidade única (1 unidade).');
  }

  const nextQty = Number(items[targetIdx].quantity || 1) + Number(delta);
  if (nextQty < 1) {
    throw new Error('A quantidade mínima é 1 unidade.');
  }
  if (nextQty > 25) {
    throw new Error('A quantidade máxima por item é 25 unidades.');
  }

  items[targetIdx].quantity = nextQty;
  return persistOrderItemsAndTotals(order, items);
}

function addItemToCartOrder(orderId, productId, variationId) {
  const order = getOrderById(orderId);
  if (!order || order.status !== 'CART') {
    throw new Error('Pedido não está mais editável.');
  }

  const db = getDb();
  const product = db.prepare('SELECT * FROM products WHERE id = ? AND is_active = 1').get(productId);
  const variation = getVariationById(variationId);
  if (!product || !variation || !variation.is_active) {
    throw new Error('Produto ou variação indisponível.');
  }
  if (variation.stock.available <= 0) {
    throw new Error('Este produto está sem estoque no momento.');
  }

  const items = getOrderItems(order).map((i) => ({ ...i }));
  const existingIdx = items.findIndex((i) => Number(i.variation_id) === Number(variation.id));

  if (existingIdx >= 0) {
    if (!supportsMultiQuantity(variation)) {
      throw new Error('Este produto já está no seu carrinho.');
    }
    items[existingIdx].quantity = Number(items[existingIdx].quantity || 1) + 1;
  } else {
    items.push({
      product_id: Number(product.id),
      variation_id: Number(variation.id),
      product_name: product.name,
      variation_name: variation.name,
      price_cents: variation.price_cents,
      quantity: 1,
      stock_type: variation.stock_type,
      delivery_mode: variation.delivery_mode,
    });
  }

  return persistOrderItemsAndTotals(order, items);
}

async function generatePixForOrder({ orderId, customerEmail = null }) {
  const db = getDb();
  const order = getOrderById(orderId);
  if (!order) throw new Error('Pedido não encontrado.');
  if (order.status !== 'CART') throw new Error('Este pedido já possui pagamento gerado ou foi encerrado.');

  const items = getOrderItems(order);
  for (const item of items) {
    const variation = getVariationById(item.variation_id);
    if (!variation || variation.stock.available < item.quantity) {
      throw new Error(`Estoque insuficiente para ${item.product_name} no momento da geração do Pix.`);
    }
  }

  if (customerEmail) {
    dataCross.recordIdentifier(order.discord_id, 'EMAIL', customerEmail);
  }

  const expMinutes = getSettingNumber('pix_expiration_minutes', 15);
  const summaryName =
    items.length === 1
      ? `${items[0].product_name} - ${items[0].variation_name}`
      : `${items.length} produtos (${order.quantity} itens)`;

  const charge = await gatewayManager.createChargeWithFallback({
    orderId: order.order_id,
    amountCents: order.amount_net_cents,
    description: `${summaryName} (${order.order_id})`,
    customerEmail,
    expirationMinutes: expMinutes,
  });

  const expiresAt = new Date(Date.now() + expMinutes * 60 * 1000).toISOString();

  db.prepare(
    `UPDATE orders
     SET status = 'PENDING',
         gateway = ?,
         external_id = ?,
         txid = ?,
         pix_copy_paste = ?,
         customer_email = COALESCE(?, customer_email),
         expires_at = ?
     WHERE order_id = ?`
  ).run(
    charge.gateway,
    charge.external_id,
    charge.txid || charge.external_id,
    charge.pix_copy_paste,
    customerEmail || null,
    expiresAt,
    orderId
  );

  logEvent({
    eventType: 'PIX_GENERATED',
    discordId: order.discord_id,
    orderId,
    details: {
      gateway: charge.gateway,
      usedFallback: charge.usedFallback,
      externalId: charge.external_id,
      amountNetCents: order.amount_net_cents,
      customerEmail: customerEmail || null,
      itemsCount: items.length,
    },
  });

  return {
    order: getOrderById(orderId),
    usedFallback: charge.usedFallback,
  };
}

function cancelOrder(orderId, reason = 'Cancelado pelo usuário', actorId = null) {
  const db = getDb();
  const order = getOrderById(orderId);
  if (!order) return false;
  if (['PAID', 'DELIVERED', 'MED'].includes(order.status)) return false;

  db.prepare("UPDATE orders SET status = 'CANCELLED' WHERE order_id = ?").run(orderId);
  logEvent({
    eventType: 'ORDER_CANCELLED',
    discordId: order.discord_id,
    orderId,
    actorId,
    details: { reason },
  });
  return true;
}

// -------------------- BUILDERS VISUAIS DE ENTREGA (DM + CARRINHO) --------------------

function formatDeliveryProductHeadline(order) {
  const db = getDb();
  const orderItems = getOrderItems(order);
  const productsSummary = orderItems
    .map((i) => {
      const pId = Number(i.product_id || i.productId || 0);
      const pName = String(i.product_name || i.productName || 'Produto').trim();
      const vName = String(i.variation_name || i.variationName || '').trim();
      const qty = Math.max(1, Number(i.quantity || 1));

      let showVariation = Boolean(vName && vName.toLowerCase() !== pName.toLowerCase());
      if (showVariation) {
        if (pId <= 0) {
          showVariation = false;
        } else {
          try {
            const row = db
              .prepare('SELECT COUNT(*) AS cnt FROM product_variations WHERE product_id = ? AND is_active = 1')
              .get(pId);
            if (Number(row?.cnt || 0) <= 1) {
              showVariation = false;
            }
          } catch {}
        }
      }

      const fullName = showVariation ? `${pName} (${vName})` : pName;
      return qty > 1 ? `${qty}x ${fullName}` : fullName;
    })
    .join(', ');

  return `**${productsSummary.toUpperCase()}** • \`${theme.formatCurrency(order.amount_net_cents)}\``;
}

function createDeliveryApprovedContainer({
  order,
  deliveryText,
  deliveredAt = new Date().toISOString(),
  serverName = null,
  bannerUrl = null,
  fallbackThumbnailUrl = null,
  isCartThread = false,
  dmOk = true,
}) {
  const productHeadline = formatDeliveryProductHeadline(order);
  const dateStr = theme.formatDateBR(deliveredAt).replace(/,\s*/, ' - ');
  const resolvedServerName = String(serverName || getSetting('store_name', 'WW SENSI')).trim();

  const primaryBanner = String(bannerUrl || order.product_banner_url || order.product_preview_url || '').trim();
  const fallbackThumb = String(fallbackThumbnailUrl || '').trim();
  const resolvedThumb = /^https?:\/\//i.test(primaryBanner)
    ? primaryBanner
    : /^https?:\/\//i.test(fallbackThumb)
      ? fallbackThumb
      : '';

  const productInfoContent = [
    `**${DELIVERY_EMOJI.pkg} Produto Adquirido**`,
    `-# ${productHeadline}`,
    `-# ID do pedido \`${order.order_id}\``,
    `-# ${dateStr}`,
  ].join('\n');

  const container = new ContainerBuilder();
  const deliveryAccent = customizerService.getAccentColor('delivery', theme.colors?.success || 0x22c55e);
  if (deliveryAccent !== null) {
    container.setAccentColor(deliveryAccent);
  }

  container
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `### ${DELIVERY_EMOJI.done} Entrega Realizada\n\nSeu produto foi liberado nesta mensagem\n-# Confira as informações abaixo`
      )
    )
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));

  if (resolvedThumb) {
    container.addSectionComponents(
      new SectionBuilder()
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(productInfoContent))
        .setThumbnailAccessory(new ThumbnailBuilder().setURL(resolvedThumb))
    );
  } else {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(productInfoContent));
  }

  const footerContent = isCartThread
    ? `-# ${resolvedServerName} • ${dmOk ? 'Cópia na sua DM' : 'DM bloqueada — entregue aqui'}`
    : `-# ${resolvedServerName}`;

  container
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `${DELIVERY_EMOJI.productBelowGrid}\n${theme.truncate(deliveryText, 1800)}`
      )
    )
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(footerContent));

  return container;
}

function buildDeliveryApprovedContainer(options) {
  const container = createDeliveryApprovedContainer(options);
  const rows = buildDeliveryActionRows({
    order: options?.order,
    deliveryText: options?.deliveryText,
    includeClose: Boolean(options?.isCartThread),
  });
  return withOutsideRows(container, rows);
}

function buildDeliveryCartComponents({
  order,
  deliveryText,
  deliveredAt = new Date().toISOString(),
  serverName = null,
  bannerUrl = null,
  fallbackThumbnailUrl = null,
  dmOk = true,
}) {
  const container = createDeliveryApprovedContainer({
    order,
    deliveryText,
    deliveredAt,
    serverName,
    bannerUrl,
    fallbackThumbnailUrl,
    isCartThread: true,
    dmOk,
  });

  const rows = buildDeliveryActionRows({
    order,
    deliveryText,
    includeClose: true,
  });

  return withOutsideRows(container, rows);
}

// -------------------- LOGS DE VENDA E ESTOQUE --------------------

async function sendSalesLog(client, order, deliverySummary) {
  try {
    const channelId = getSetting('log_sales_channel_id', '');
    if (!channelId || !client) return;
    const channel = await client.channels.fetch(channelId).catch(() => null);
    if (!channel || !channel.isTextBased()) return;

    const items = getOrderItems(order);
    const itemsDesc = items
      .map((i) => {
        const pName = String(i.product_name || i.productName || 'Produto').trim();
        const vName = String(i.variation_name || i.variationName || '').trim();
        const qty = Math.max(1, Number(i.quantity || 1));
        const showVar = Boolean(vName && vName.toLowerCase() !== pName.toLowerCase());
        return showVar ? `**${qty}x ${pName}** (${vName})` : `**${qty}x ${pName}**`;
      })
      .join(', ');

    const guildIconUrl = channel.guild?.iconURL?.({ extension: 'png', size: 256 }) || null;
    const rawBanner = String(order.product_banner_url || order.product_preview_url || '').trim();
    const productThumb = /^https?:\/\/\S+$/i.test(rawBanner) ? rawBanner : guildIconUrl;
    const proofShort = order.delivery_proof_hash
      ? `${String(order.delivery_proof_hash).slice(0, 24)}...`
      : 'N/A';

    const saleDetails = [
      '**Detalhes da Venda:**',
      `-# Pedido: \`#${order.order_id}\``,
      `-# Cliente: <@${order.discord_id}> (\`${order.discord_id}\`)`,
      `-# Produto: ${itemsDesc}`,
      `-# Valor pago: \`${theme.formatCurrency(order.amount_net_cents)}\`${order.coupon_code ? ` • Cupom: \`${order.coupon_code}\`` : ''}`,
    ].join('\n');

    const paymentDetails = [
      '**Pagamento e Entrega:**',
      `-# Gateway: ${gatewayManager.getGatewayLabel(order.gateway)} • TxID: \`${order.txid || 'N/A'}\``,
      `-# EndToEnd: \`${order.end_to_end_id || 'N/A'}\``,
      `-# Pagador: ${order.payer_name || 'N/A'} • Doc: \`${order.payer_document || 'N/A'}\` • Banco: ${order.payer_bank || 'N/A'}`,
      `-# Entrega: ${deliverySummary.manual ? 'MANUAL (aguardando equipe)' : `DM ${deliverySummary.dmOk ? 'Enviada' : 'Falhou'} • Tópico ${deliverySummary.channelOk ? 'Enviada' : 'Falhou'}`} • Cargo: ${deliverySummary.roleStatus}`,
      `-# Hash SHA-256: \`${proofShort}\``,
    ].join('\n');

    const container = createContainer({
      color: customizerService.getAccentColor('logs_sales', deliverySummary.manual ? theme.colors.warning : theme.colors.success),
      title: deliverySummary.manual
        ? `${getEmoji('warn', '<:warn:1539069654922952774>')} Venda Aprovada (Entrega Manual)`
        : `${getEmoji('delivered', '<:pedidoentregue:1582187978262843422>')} Venda Aprovada e Entregue`,
      subtitle: deliverySummary.manual
        ? 'Pagamento confirmado automaticamente. Aguardando liberação manual da equipe no carrinho.'
        : 'Pagamento confirmado automaticamente e produto entregue ao comprador.',
      sections: [saleDetails, paymentDetails],
      thumbnailUrl: productThumb,
      footer: getOfficialFooter(`Confirmado em ${formatDotDateBR(order.paid_at || new Date())}`),
    });

    await channel.send(buildV2Payload(container));
  } catch (err) {
    console.error('[SALES] Erro ao enviar log de venda:', err.message);
  }
}

async function sendStockAlertIfNeeded(client, variationId) {
  try {
    const variation = getVariationById(variationId);
    if (!variation) return;
    const mode = getEffectiveDeliveryMode(variation);
    if (mode !== 'UNITARIO' && !variation.max_sales) return;

    if (variation.stock.available > variation.low_stock_alert) return;

    const channelId = getSetting('log_stock_channel_id', '');
    if (!channelId || !client) return;
    const channel = await client.channels.fetch(channelId).catch(() => null);
    if (!channel || !channel.isTextBased()) return;

    const db = getDb();
    const product = db.prepare('SELECT name, banner_url, preview_url FROM products WHERE id = ?').get(variation.product_id);
    const productName = product?.name || `Produto #${variation.product_id}`;
    const showVar =
      variation.name &&
      String(variation.name).trim().toLowerCase() !== String(productName).trim().toLowerCase();

    const guildIconUrl = channel.guild?.iconURL?.({ extension: 'png', size: 256 }) || null;
    const rawBanner = String(product?.banner_url || product?.preview_url || '').trim();
    const productThumb = /^https?:\/\/\S+$/i.test(rawBanner) ? rawBanner : guildIconUrl;
    const isZero = variation.stock.available === 0;

    const container = createContainer({
      color: customizerService.getAccentColor('logs_sales', isZero ? theme.colors.danger : theme.colors.warning),
      title: isZero
        ? `${getEmoji('error', '<:negative:1539069715413078106>')} Estoque Esgotado`
        : `${getEmoji('warn', '<:warn:1539069654922952774>')} Alerta de Estoque Baixo`,
      subtitle: isZero
        ? 'Um item da loja zerou completamente o estoque.'
        : 'Um item da loja atingiu o limite mínimo configurado.',
      sections: [
        [
          '**Detalhes do Estoque:**',
          `-# Produto: **${productName}**`,
          ...(showVar ? [`-# Variação: **${variation.name}**`] : []),
          `-# Modo: \`${getDeliveryModeLabel(mode)}\` • Restante: \`${variation.stock.available} unidade(s)\``,
        ].join('\n'),
      ],
      thumbnailUrl: productThumb,
      footer: getOfficialFooter(`Reponha pelo /painel • ${formatDotDateBR(new Date())}`),
    });

    await channel.send(buildV2Payload(container));
  } catch (err) {
    console.error('[STOCK] Erro ao enviar alerta de estoque:', err.message);
  }
}

// -------------------- APROVAÇÃO IDEMPOTENTE E ENTREGA --------------------

async function processConfirmedPayment(client, paymentInfo, source = 'WEBHOOK', onCartDeliveredCallback = null) {
  ensureExtraSchemaColumns();
  const db = getDb();

  const txResult = db.transaction(() => {
    const extId = String(paymentInfo.external_id || '').trim();
    const txId = String(paymentInfo.txid || paymentInfo.external_id || '').trim();

    const order = db
      .prepare(
        `SELECT o.*, p.name AS product_name, p.auto_delivery AS product_auto_delivery,
                v.name AS variation_name, v.stock_type, v.delivery_mode, v.fixed_content, v.max_sales, v.sold_count, v.role_id, v.telegram_group_id
         FROM orders o
         JOIN products p ON p.id = o.product_id
         JOIN product_variations v ON v.id = o.variation_id
         WHERE (o.external_id = ? COLLATE NOCASE OR o.txid = ? COLLATE NOCASE)
         ORDER BY o.created_at DESC
         LIMIT 1`
      )
      .get(extId, txId);

    if (!order) {
      return { status: 'NOT_FOUND' };
    }

    if (['PAID', 'DELIVERED', 'MED'].includes(order.status)) {
      return { status: 'ALREADY_PROCESSED', orderId: order.order_id };
    }

    const orderItems = getOrderItems(order);
    const deliveredBlocks = [];
    const pendingTelegramItems = [];
    const manualNotes = [];
    const roleIds = new Set();
    const touchedVariationIds = [];
    let stockInsufficient = false;
    let hasManualDelivery = false;

    for (const cartItem of orderItems) {
      const pRow = db.prepare('SELECT auto_delivery FROM products WHERE id = ?').get(cartItem.product_id);
      const vRow = db.prepare('SELECT * FROM product_variations WHERE id = ?').get(cartItem.variation_id);
      if (!vRow) {
        stockInsufficient = true;
        continue;
      }

      touchedVariationIds.push(vRow.id);
      if (vRow.role_id) roleIds.add(vRow.role_id);

      const mode = getEffectiveDeliveryMode(vRow);
      const forceManual = mode === 'MANUAL' || Number(pRow?.auto_delivery ?? 1) === 0;
      const qty = supportsMultiQuantity(vRow) ? Math.max(1, Number(cartItem.quantity || 1)) : 1;

      if (forceManual) {
        if (vRow.max_sales && Number(vRow.sold_count || 0) + qty > Number(vRow.max_sales)) {
          stockInsufficient = true;
        } else {
          hasManualDelivery = true;
          db.prepare('UPDATE product_variations SET sold_count = sold_count + ? WHERE id = ?').run(qty, vRow.id);
          if (vRow.fixed_content) {
            manualNotes.push(vRow.fixed_content);
          }
        }
      } else if (mode === 'TELEGRAM_AUTO') {
        if (!vRow.telegram_group_id || (vRow.max_sales && Number(vRow.sold_count || 0) + qty > Number(vRow.max_sales))) {
          stockInsufficient = true;
        } else {
          db.prepare('UPDATE product_variations SET sold_count = sold_count + ? WHERE id = ?').run(qty, vRow.id);
          pendingTelegramItems.push({
            groupId: String(vRow.telegram_group_id),
            productId: Number(cartItem.product_id),
            variationId: Number(vRow.id),
            productName: cartItem.product_name,
            variationName: cartItem.variation_name,
            quantity: qty,
            multiItem: orderItems.length > 1,
          });
        }
      } else if (mode === 'UNITARIO') {
        const stockRows = db
          .prepare(
            `SELECT id, content FROM stock_items
             WHERE variation_id = ? AND status = 'AVAILABLE'
             ORDER BY id ASC LIMIT ?`
          )
          .all(vRow.id, qty);

        if (stockRows.length < qty) {
          stockInsufficient = true;
        } else {
          const markSold = db.prepare(
            `UPDATE stock_items SET status = 'SOLD', order_id = ?, sold_at = datetime('now') WHERE id = ?`
          );
          const itemContents = [];
          for (const s of stockRows) {
            markSold.run(order.order_id, s.id);
            itemContents.push(s.content);
          }
          db.prepare('UPDATE product_variations SET sold_count = sold_count + ? WHERE id = ?').run(qty, vRow.id);
          if (orderItems.length > 1) {
            deliveredBlocks.push(`[${cartItem.product_name} - ${cartItem.variation_name}]\n${itemContents.join('\n')}`);
          } else {
            deliveredBlocks.push(itemContents.join('\n'));
          }
        }
      } else {
        if (vRow.max_sales && Number(vRow.sold_count || 0) >= Number(vRow.max_sales)) {
          stockInsufficient = true;
        } else {
          const content = vRow.fixed_content || 'Acesso liberado automaticamente.';
          db.prepare('UPDATE product_variations SET sold_count = sold_count + 1 WHERE id = ?').run(vRow.id);
          if (orderItems.length > 1) {
            deliveredBlocks.push(`[${cartItem.product_name} - ${cartItem.variation_name}]\n${content}`);
          } else {
            deliveredBlocks.push(content);
          }
        }
      }
    }

    const paidAt = paymentInfo.paid_at || new Date().toISOString();

    db.prepare(
      `UPDATE orders
       SET status = 'PAID',
           txid = COALESCE(?, txid),
           end_to_end_id = COALESCE(?, end_to_end_id),
           payer_name = COALESCE(?, payer_name),
           payer_document = COALESCE(?, payer_document),
           payer_bank = COALESCE(?, payer_bank),
           paid_at = ?
       WHERE order_id = ?`
    ).run(
      paymentInfo.txid || null,
      paymentInfo.end_to_end_id || null,
      paymentInfo.payer_name || null,
      paymentInfo.payer_document || null,
      paymentInfo.payer_bank || null,
      paidAt,
      order.order_id
    );

    db.prepare(
      `UPDATE users
       SET total_spent_cents = total_spent_cents + ?,
           total_orders = total_orders + 1,
           last_seen_at = datetime('now')
       WHERE discord_id = ?`
    ).run(order.amount_net_cents, order.discord_id);

    if (order.coupon_code) {
      db.prepare('UPDATE coupons SET uses_count = uses_count + 1 WHERE code = ?').run(order.coupon_code);
      db.prepare('INSERT INTO coupon_usages (coupon_code, discord_id, order_id) VALUES (?, ?, ?)').run(
        order.coupon_code,
        order.discord_id,
        order.order_id
      );
    }

    return {
      status: 'APPROVED',
      orderId: order.order_id,
      stockInsufficient,
      hasManualDelivery,
      manualNotes,
      deliveredBlocks,
      pendingTelegramItems,
      roleIds: [...roleIds],
      touchedVariationIds: [...new Set(touchedVariationIds)],
    };
  }).immediate();

  if (txResult.status !== 'APPROVED') {
    return txResult;
  }

  const order = getOrderById(txResult.orderId);

  logEvent({
    eventType: 'PAYMENT_CONFIRMED',
    discordId: order.discord_id,
    orderId: order.order_id,
    details: {
      source,
      gateway: order.gateway,
      txid: order.txid,
      endToEndId: order.end_to_end_id,
      payerName: order.payer_name,
      payerDocument: order.payer_document,
      payerBank: order.payer_bank,
      amountNetCents: order.amount_net_cents,
    },
  });

  if (order.payer_document) dataCross.recordIdentifier(order.discord_id, 'DOCUMENT', order.payer_document);
  if (order.payer_name) dataCross.recordIdentifier(order.discord_id, 'PAYER_NAME', order.payer_name);
  if (order.customer_email) dataCross.recordIdentifier(order.discord_id, 'EMAIL', order.customer_email);

  const risk = dataCross.evaluateUserRisk({
    discordId: order.discord_id,
    document: order.payer_document,
    email: order.customer_email,
  });

  if (risk.flags.length > 0) {
    await dataCross.sendSecurityAlert(client, {
      title: `Pagamento com Sinal de Risco (${order.order_id})`,
      severity: risk.riskScore >= 70 ? 'danger' : 'warning',
      details: [
        `**Pedido:** ${order.order_id} • **Valor:** \`${theme.formatCurrency(order.amount_net_cents)}\``,
        `**Comprador:** <@${order.discord_id}> (${order.discord_id})`,
        `**Pagador Pix:** ${order.payer_name || 'N/A'} • **Doc:** ${order.payer_document || 'N/A'}`,
        `**Score:** ${risk.riskScore}/100`,
        `**Flags:** ${risk.flags.join(' | ')}`,
      ].join('\n'),
    });
  }

  let deliveryPending = Boolean(txResult.stockInsufficient);
  const isManualOrder = Boolean(txResult.hasManualDelivery);
  const finalDeliveredBlocks = [...txResult.deliveredBlocks];

  if (!deliveryPending && Array.isArray(txResult.pendingTelegramItems) && txResult.pendingTelegramItems.length > 0) {
    for (const tgItem of txResult.pendingTelegramItems) {
      const generatedLinks = [];
      for (let i = 0; i < tgItem.quantity; i++) {
        const created = await telegramService
          .createOrderInviteLink({
            groupId: tgItem.groupId,
            orderId: order.order_id,
            discordId: order.discord_id,
            productId: tgItem.productId,
            variationId: tgItem.variationId,
            productName: tgItem.productName,
          })
          .catch(() => null);

        if (!created?.inviteLink) {
          deliveryPending = true;
          break;
        }
        generatedLinks.push(created.inviteLink);
      }

      if (deliveryPending) break;

      if (tgItem.multiItem) {
        finalDeliveredBlocks.push(`[${tgItem.productName} - ${tgItem.variationName}]\n${generatedLinks.join('\n')}`);
      } else {
        finalDeliveredBlocks.push(generatedLinks.join('\n'));
      }
    }
  }

  const manualInstruction =
    txResult.manualNotes.length > 0
      ? txResult.manualNotes.join('\n')
      : 'Pagamento confirmado com sucesso! Este item possui entrega manual. Aguarde neste tópico que nossa equipe já foi notificada para realizar a liberação.';

  const needsManualAttention = deliveryPending || isManualOrder;
  const deliveryText = deliveryPending
    ? 'Pagamento confirmado, mas não foi possível liberar o estoque/convite de um ou mais itens no instante exato da aprovação. A equipe foi notificada para realizar sua entrega manualmente.'
    : isManualOrder
      ? [manualInstruction, ...finalDeliveredBlocks].filter(Boolean).join('\n\n')
      : finalDeliveredBlocks.join('\n\n');

  const deliveredAt = new Date().toISOString();
  const proofHash = sha256({
    order_id: order.order_id,
    discord_id: order.discord_id,
    txid: order.txid,
    end_to_end_id: order.end_to_end_id,
    amount_net_cents: order.amount_net_cents,
    delivery_payload: deliveryText,
    delivered_at: deliveredAt,
  });

  const firstGuild = client?.guilds?.cache?.first() || null;
  const guild = firstGuild ? await client.guilds.fetch(firstGuild.id).catch(() => firstGuild) : null;
  const serverName = guild?.name || getSetting('store_name', 'WW SENSI');
  const guildIconUrl = guild?.iconURL?.({ extension: 'png', size: 512 }) || null;

  const orderItems = getOrderItems(order);
  const productsSummary = orderItems
    .map((i) => `${i.quantity}x ${i.product_name}${i.variation_name ? ` (${i.variation_name})` : ''}`)
    .join(', ');

  const dmDeliveryPayload = needsManualAttention
    ? createContainer({
        color: theme.colors.warning,
        title: isManualOrder
          ? `${emojis.warn} Pagamento Aprovado — Entrega Manual`
          : `${emojis.warn} Pagamento Aprovado — Entrega Pendente`,
        sections: [
          [
            `${emojis.order} **Pedido:** ${order.order_id}`,
            `${emojis.products} **Produtos:** ${productsSummary}`,
            `${emojis.price} **Valor:** \`${theme.formatCurrency(order.amount_net_cents)}\``,
          ].join('\n'),
          `${emojis.stock} **Instruções:**\n${FENCE}\n${theme.truncate(deliveryText, 1500)}\n${FENCE}`,
          `${emojis.audit} **Recibo Criptográfico (SHA-256):** ${proofHash}`,
        ],
        footer: `Guarde seu protocolo com segurança | ${theme.formatDateBR(deliveredAt)}`,
      })
    : buildDeliveryApprovedContainer({
        order,
        deliveryText,
        deliveredAt,
        serverName,
        bannerUrl: order.product_banner_url || order.product_preview_url,
        fallbackThumbnailUrl: guildIconUrl,
        isCartThread: false,
      });

  const buyerUser = await client.users.fetch(order.discord_id).catch(() => null);

  let dmOk = false;
  let dmMsgId = null;
  if (buyerUser) {
    try {
      const dmMsg = await buyerUser.send(buildV2Payload(dmDeliveryPayload));
      dmOk = true;
      dmMsgId = dmMsg.id;
    } catch (err) {
      console.warn(`[DELIVERY] DM falhou para ${order.discord_id}:`, err.message);
    }
  }

  let channelOk = false;
  let channelMsgId = null;
  let cartChannelRef = null;
  if (order.cart_channel_id) {
    try {
      const cartChannel = await client.channels.fetch(order.cart_channel_id).catch(() => null);
      if (cartChannel && cartChannel.isTextBased()) {
        cartChannelRef = cartChannel;
        const cartServerName = cartChannel.guild?.name || serverName;
        const cartGuildIconUrl = cartChannel.guild?.iconURL?.({ extension: 'png', size: 512 }) || guildIconUrl;
        let cartPayloadComponents;

        if (needsManualAttention) {
          const closeBtn = new ButtonBuilder()
            .setCustomId(`cart_close_delivered:${order.order_id}`)
            .setLabel('Fechar carrinho')
            .setStyle(ButtonStyle.Secondary);
          const verifyEmoji = parseCustomEmoji(DELIVERY_EMOJI.verify);
          if (verifyEmoji) closeBtn.setEmoji(verifyEmoji);
          const closeRow = new ActionRowBuilder().addComponents(closeBtn);

          const teamRoleIds = [
            ...new Set([
              ...(getSettingJson('staff_role_ids', []) || []),
              ...(getSettingJson('admin_role_ids', []) || []),
            ].filter(Boolean)),
          ];
          const staffPingLine = teamRoleIds.length ? `${teamRoleIds.map((id) => `<@&${id}>`).join(' ')}\n` : '';

          const pendingCartContainer = createContainer({
            color: theme.colors.warning,
            title: isManualOrder
              ? `${emojis.warn} Pagamento Confirmado — Entrega Manual`
              : `${emojis.warn} Pagamento Confirmado — Entrega Pendente`,
            sections: [
              [
                `${staffPingLine}${emojis.arrow} **Comprador:** <@${order.discord_id}>`,
                `${emojis.order} **Pedido:** ${order.order_id}`,
                `${emojis.notify} **Status DM:** ${dmOk ? 'Aviso enviado na DM' : 'DM bloqueada — acompanhando aqui'}`,
              ].join('\n'),
              `${emojis.stock} **Detalhes:**\n${FENCE}\n${theme.truncate(deliveryText, 1500)}\n${FENCE}`,
              `${emojis.audit} **Protocolo SHA-256:** ${proofHash}`,
            ],
            footer: isManualOrder
              ? 'Este tópico permanece aberto até a entrega manual ser concluída pela equipe.'
              : `Este tópico será encerrado automaticamente em ${getSettingNumber('cart_close_after_delivery_minutes', 10)} minuto(s).`,
          });

          cartPayloadComponents = withOutsideRows(pendingCartContainer, [closeRow]);
        } else {
          cartPayloadComponents = buildDeliveryCartComponents({
            order,
            deliveryText,
            deliveredAt,
            serverName: cartServerName,
            bannerUrl: order.product_banner_url || order.product_preview_url,
            fallbackThumbnailUrl: cartGuildIconUrl,
            dmOk,
          });
        }

        await clearCartChannelMessages(cartChannel, order.cart_message_id);

        const msg = await cartChannel.send(buildV2Payload(cartPayloadComponents));
        channelOk = true;
        channelMsgId = msg.id;
      }
    } catch (err) {
      console.warn(`[DELIVERY] Falha ao enviar no tópico do carrinho ${order.cart_channel_id}:`, err.message);
    }
  }

  let roleOk = false;
  let roleStatus = 'Não configurado';
  if (txResult.roleIds.length > 0 && !deliveryPending) {
    try {
      const member = guild ? await guild.members.fetch(order.discord_id).catch(() => null) : null;
      if (member) {
        const addedRoles = [];
        for (const roleId of txResult.roleIds) {
          await member.roles.add(roleId, `Entrega automática pedido ${order.order_id}`).catch(() => {});
          addedRoles.push(`<@&${roleId}>`);
        }
        roleOk = addedRoles.length > 0;
        roleStatus = `Atribuído (${addedRoles.join(', ')})`;
      } else {
        roleStatus = 'Membro fora do servidor';
      }
    } catch (err) {
      roleStatus = `Erro: ${err.message}`;
    }
  }

  db.prepare(
    `UPDATE orders
     SET status = ?,
         delivery_dm_ok = ?,
         delivery_dm_msg_id = ?,
         delivery_channel_ok = ?,
         delivery_channel_msg_id = ?,
         delivery_role_ok = ?,
         delivery_payload_snapshot = ?,
         delivery_proof_hash = ?,
         delivered_at = ?
     WHERE order_id = ?`
  ).run(
    needsManualAttention ? 'PAID' : 'DELIVERED',
    dmOk ? 1 : 0,
    dmMsgId,
    channelOk ? 1 : 0,
    channelMsgId,
    roleOk ? 1 : 0,
    deliveryText,
    proofHash,
    deliveredAt,
    order.order_id
  );

  if (cartChannelRef && !needsManualAttention && typeof cartChannelRef.setName === 'function') {
    const deliveredThreadName = buildCartThreadName(
      CART_STATUS_EMOJI.DELIVERED,
      buyerUser || order.payer_name || order.discord_id,
      order.order_id
    );
    cartChannelRef
      .setName(deliveredThreadName, `Pedido ${order.order_id} entregue`)
      .catch((err) => console.warn(`[CART] Falha ao renomear tópico ${order.cart_channel_id}:`, err.message));
  }

  logEvent({
    eventType: 'ORDER_DELIVERED',
    discordId: order.discord_id,
    orderId: order.order_id,
    details: {
      dmOk,
      dmMsgId,
      channelOk,
      channelMsgId,
      roleOk,
      manualDelivery: isManualOrder,
      stockInsufficient: deliveryPending,
      proofHash,
    },
  });

  const updatedOrder = getOrderById(order.order_id);
  await sendSalesLog(client, updatedOrder, { dmOk, channelOk, roleStatus, manual: isManualOrder });
  await customizerService.sendPublicPurchaseLog(client, updatedOrder).catch(() => {});
  for (const vId of txResult.touchedVariationIds) {
    await sendStockAlertIfNeeded(client, vId);
  }

  if (typeof onCartDeliveredCallback === 'function') {
    await onCartDeliveredCallback(updatedOrder).catch(() => {});
  }

  return { status: needsManualAttention ? 'PAID' : 'DELIVERED', order: updatedOrder };
}

module.exports = {
  CART_STATUS_EMOJI,
  DELIVERY_MODES,
  DELIVERY_MODE_LABELS,
  getEffectiveDeliveryMode,
  getDeliveryModeLabel,
  supportsMultiQuantity,
  buildCartThreadName,
  createProduct,
  updateProduct,
  deleteProduct,
  listProducts,
  getVariationStockInfo,
  getProductWithVariations,
  createVariation,
  updateVariation,
  deleteVariation,
  getVariationById,
  addUnitStock,
  clearAvailableUnitStock,
  peekAvailableUnitStock,
  createCoupon,
  listCoupons,
  deleteCoupon,
  toggleCoupon,
  validateCoupon,
  getOrderItems,
  getOrderById,
  getActiveCartForUserProduct,
  createCartOrder,
  recalculateOrderTotals,
  adjustOrderQuantity,
  addItemToCartOrder,
  generatePixForOrder,
  cancelOrder,
  buildDeliveryApprovedContainer,
  buildDeliveryCartComponents,
  processConfirmedPayment,
};