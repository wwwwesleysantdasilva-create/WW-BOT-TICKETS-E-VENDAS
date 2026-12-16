const {
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  ChannelType,
  MessageType,
  PermissionFlagsBits,
  AttachmentBuilder,
} = require('discord.js');
const QRCode = require('qrcode');
const { getDb, getSetting, getSettingBool, getSettingJson, getSettingNumber } = require('../database/db');
const { generateId } = require('../utils/crypto');
const theme = require('../ui/theme');
const emojis = require('../ui/emojis');
const brandAssets = require('../ui/brandAssets');
const {
  createContainer,
  withOutsideRows,
  makeRedirectRow,
  stripFlags,
  buildV2Payload,
  buildV2UpdatePayload,
  buildLoadingPayload,
  buildStatusPayload,
} = require('../ui/containerHelper');
const { translateError } = require('../utils/errorTranslator');
const salesService = require('./salesService');
const dataCross = require('./dataCross');
const { logEvent } = require('./auditService');
const { generateChannelTranscript } = require('../utils/transcriptGenerator');

const FENCE = '`'.repeat(3);
const TERMS_URL = 'https://discord.com/channels/1457783825353412812/1557691177019506748';
const FEEDBACK_CHANNEL_ID = '1465774134989689084';
const FEEDBACK_URL = 'https://discord.com/channels/1457783825353412812/1465774134989689084';
const SUPPORT_CHANNEL_ID = '1458842555071336541';
const SUPPORT_URL = 'https://discord.com/channels/1457783825353412812/1458842555071336541';
const COMPANY_NAME = brandAssets.COMPANY_NAME || 'WW SENSI';

function getEmoji(key, fallback = '') {
  return (typeof emojis.get === 'function' ? emojis.get(key) : emojis[key]) || fallback;
}

function getStoreName() {
  return getSetting('store_name', COMPANY_NAME) || COMPANY_NAME;
}

function getOfficialFooter(extra = '') {
  const shield = getEmoji('shield', '<:escudo:1473536744954662965>');
  const storeName = getStoreName();
  return extra ? `${shield} ${storeName} • ${extra}` : `${shield} Atendimento oficial ${storeName}.`;
}

const UI_EMOJI = {
  get loading() {
    return getEmoji('loading', '<a:loading:1562856824267472906>');
  },
  get plus() {
    return getEmoji('plus', '<:mais:1582405252563603526>');
  },
  get minus() {
    return getEmoji('minus', '<:menos:1582405310323236905>');
  },
  get verify() {
    return getEmoji('verified', '<:v_:1543470056304807938>');
  },
  get safe() {
    return getEmoji('safe', getEmoji('shield', '<:emoji_86:1582404090015776808>'));
  },
  get qrcode() {
    return getEmoji('qrcode', '<:imp_qrcode:1539084258805551194>');
  },
  get copy() {
    return getEmoji('copy', '<:copiar:1582434671739015299>');
  },
  get waiting() {
    return getEmoji('awaiting', '<a:greenfallens:1582383559342161940>');
  },
  get pixWhite() {
    return getEmoji('pixWhite', getEmoji('gateways', '<:pixbranco:1582192664453976244>'));
  },
  get coupon() {
    return getEmoji('coupons', '<:cupom:1582193252205858989>');
  },
  get delivered() {
    return getEmoji('delivered', '<:pedidoentregue:1582187978262843422>');
  },
  get store() {
    return getEmoji('store', '<:1398472286310367282:1530944535876862165>');
  },
  get pkg() {
    return getEmoji('stock', '<:package1:1571125254733041725>');
  },
  get cart() {
    return getEmoji('cart', '<:carrinho:1571124624417095740>');
  },
  get preview() {
    return getEmoji('preview', '<:globe:1571125026738937916>');
  },
  get error() {
    return getEmoji('error', '<:negative:1539069715413078106>');
  },
  get cancel() {
    return getEmoji('error', '<:negative:1539069715413078106>');
  },
  get back() {
    return getEmoji('back', '<:voltar:1582733673378218055>');
  },
  get feedback() {
    return getEmoji('likeAlt', '<:like_StorM:1530945533214982214>');
  },
  get support() {
    return getEmoji('tickets', '<:suporte_emoji:1558760623582478437>');
  },
};

const scheduledCartClosures = new Map();
let cartSchemaChecked = false;

function ensureCartSchemaExtensions() {
  if (cartSchemaChecked) return;
  const db = getDb();
  const orderCols = db.prepare('PRAGMA table_info(orders)').all().map((c) => c.name);
  if (!orderCols.includes('cart_items_json')) {
    db.exec('ALTER TABLE orders ADD COLUMN cart_items_json TEXT');
  }
  const prodCols = db.prepare('PRAGMA table_info(products)').all().map((c) => c.name);
  if (!prodCols.includes('cart_description')) {
    db.exec('ALTER TABLE products ADD COLUMN cart_description TEXT');
  }
  cartSchemaChecked = true;
}

function safeEmoji(input) {
  if (!input) return undefined;
  if (typeof emojis.toComponent === 'function') {
    const parsed = emojis.toComponent(input);
    if (parsed) return parsed;
  }
  const raw = typeof emojis[input] === 'string' ? emojis[input] : String(input || '');
  const trimmed = raw.trim();
  const match = trimmed.match(/^<(a?):([a-zA-Z0-9_]+):(\d+)>$/);
  if (match) {
    return {
      animated: match[1] === 'a',
      name: match[2],
      id: match[3],
    };
  }
  if (trimmed.length <= 8 && /[^\x00-\x7F]/.test(trimmed)) {
    return { name: trimmed };
  }
  return undefined;
}

function makeButton({ customId = null, url = null, label = null, style = ButtonStyle.Secondary, emoji = null, disabled = false }) {
  const btn = new ButtonBuilder().setStyle(style);
  if (url) btn.setURL(url);
  else if (customId) btn.setCustomId(customId);
  if (label) btn.setLabel(label);
  const parsed = emoji ? safeEmoji(emoji) : undefined;
  if (parsed) btn.setEmoji(parsed);
  if (disabled) btn.setDisabled(true);
  return btn;
}

function resolveEmojiText(text) {
  if (typeof text !== 'string') return '';
  return typeof emojis.resolveText === 'function' ? emojis.resolveText(text) : text;
}

function cleanupThreadSystemMessages(channel, delayMs = 700) {
  if (!channel || !channel.isTextBased()) return;
  setTimeout(async () => {
    try {
      const msgs = await channel.messages.fetch({ limit: 15 }).catch(() => null);
      if (!msgs) return;
      for (const msg of msgs.values()) {
        if (
          msg.type === MessageType.ChannelNameChange ||
          msg.type === MessageType.RecipientAdd ||
          msg.type === MessageType.RecipientRemove
        ) {
          if (msg.deletable) {
            await msg.delete().catch(() => {});
          }
        }
      }
    } catch {
      // silencioso
    }
  }, delayMs);
}

function formatInlineCode(raw) {
  const clean = String(raw || '').replace(/`/g, '').trim();
  return clean ? `\`${clean}\`` : 'Código indisponível';
}

function formatShortStock(v) {
  if (!v || !v.stock) return '0';
  if (v.stock_type === 'UNITARIO') return String(v.stock.available);
  if (v.max_sales && v.max_sales > 0) return `${v.stock.available}/${v.max_sales}`;
  return 'Ilimitado';
}

function formatItemDisplayName(item) {
  const pName = String(item.productName || item.product_name || 'Produto').trim();
  const vName = String(item.variationName || item.variation_name || '').trim();
  if (!vName || vName.toLowerCase() === pName.toLowerCase()) return pName;
  return `${pName} — ${vName}`;
}

// -------------------- QR CODE COM LOGO EM BASE64 (BRAND ASSETS) --------------------

function getBrandLogoBuffer() {
  const candidates = [
    brandAssets.LOGO_BASE64,
    brandAssets.COMPANY_LOGO_BASE64,
    brandAssets.LOGO_DATA_URI,
    brandAssets.COMPANY_LOGO_DATA_URI,
    brandAssets.logoBase64,
    ...Object.values(brandAssets),
  ];

  for (const val of candidates) {
    if (typeof val !== 'string') continue;
    const trimmed = val.trim();
    if (trimmed.startsWith('data:image/')) {
      const part = trimmed.split(',')[1];
      if (part) return Buffer.from(part, 'base64');
    }
    if (trimmed.length > 200 && /^(iVBOR|\/9j\/|R0lGOD|UklGR)/.test(trimmed)) {
      return Buffer.from(trimmed, 'base64');
    }
  }
  return null;
}

async function generateQrCodeWithLogoBuffer(pixText) {
  const qrSize = 420;
  const baseQrBuffer = await QRCode.toBuffer(pixText, {
    type: 'png',
    width: qrSize,
    margin: 2,
    errorCorrectionLevel: 'H',
  });

  const logoBuffer = getBrandLogoBuffer();
  if (!logoBuffer) return baseQrBuffer;

  try {
    const sharp = require('sharp');
    const badgeSize = 104;
    const logoSize = 86;

    const badgeSvg = Buffer.from(
      `<svg width="${badgeSize}" height="${badgeSize}" xmlns="http://www.w3.org/2000/svg">` +
        `<rect x="0" y="0" width="${badgeSize}" height="${badgeSize}" rx="18" ry="18" fill="#FFFFFF" stroke="#FFFFFF" stroke-width="4"/>` +
        `</svg>`
    );

    const resizedLogo = await sharp(logoBuffer)
      .resize(logoSize, logoSize, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .png()
      .toBuffer();

    return await sharp(baseQrBuffer)
      .composite([
        { input: badgeSvg, gravity: 'center' },
        { input: resizedLogo, gravity: 'center' },
      ])
      .png()
      .toBuffer();
  } catch {
    // fallback silencioso se sharp nao estiver disponivel
  }

  try {
    const Jimp = require('jimp');
    const qrImg = await Jimp.read(baseQrBuffer);
    const logoImg = await Jimp.read(logoBuffer);
    const logoSize = 84;
    logoImg.contain(logoSize, logoSize);
    const x = Math.floor((qrImg.bitmap.width - logoSize) / 2);
    const y = Math.floor((qrImg.bitmap.height - logoSize) / 2);
    qrImg.composite(logoImg, x, y);
    return await qrImg.getBufferAsync(Jimp.MIME_PNG);
  } catch {
    console.warn('[QR] Adicione "sharp" no package.json para embutir a logo no centro do QR Code.');
    return baseQrBuffer;
  }
}

// -------------------- GESTAO DE ITENS DO CARRINHO (COMPATIVEL CAMEL + SNAKE) --------------------

function normalizeCartItem(raw, order) {
  const varIdCandidate = Number(raw?.variationId ?? raw?.variation_id ?? order?.variation_id);
  const variationId = Number.isFinite(varIdCandidate) && varIdCandidate > 0 ? varIdCandidate : Number(order?.variation_id || 0);
  const variation = variationId ? salesService.getVariationById(variationId) : null;

  const prodIdCandidate = Number(raw?.productId ?? raw?.product_id ?? variation?.product_id ?? order?.product_id);
  const productId = Number.isFinite(prodIdCandidate) && prodIdCandidate > 0 ? prodIdCandidate : Number(order?.product_id || 0);
  const product = productId ? salesService.getProductWithVariations(productId) : null;

  const qtyCandidate = Number(raw?.quantity ?? raw?.qty ?? order?.quantity ?? 1);
  const quantity = Number.isFinite(qtyCandidate) && qtyCandidate > 0 ? Math.round(qtyCandidate) : 1;

  const rawPrice = Number(raw?.priceCents ?? raw?.price_cents ?? raw?.unitPriceCents ?? raw?.unit_price_cents);
  const priceCents =
    Number.isFinite(rawPrice) && rawPrice > 0
      ? Math.round(rawPrice)
      : variation
        ? Number(variation.price_cents)
        : Math.round(Number(order?.amount_gross_cents || 0) / Math.max(1, quantity));

  const productName =
    raw?.productName ||
    raw?.product_name ||
    product?.name ||
    order?.product_name ||
    'Produto';

  const variationName =
    raw?.variationName ||
    raw?.variation_name ||
    variation?.name ||
    order?.variation_name ||
    '';

  const stockType =
    raw?.stockType ||
    raw?.stock_type ||
    variation?.stock_type ||
    order?.stock_type ||
    'UNITARIO';

  return {
    productId,
    product_id: productId,
    productName,
    product_name: productName,
    variationId,
    variation_id: variationId,
    variationName,
    variation_name: variationName,
    priceCents,
    price_cents: priceCents,
    quantity,
    stockType,
    stock_type: stockType,
  };
}

function getOrderItems(order) {
  ensureCartSchemaExtensions();
  if (order?.cart_items_json) {
    try {
      const parsed = JSON.parse(order.cart_items_json);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed.map((raw) => normalizeCartItem(raw, order));
      }
    } catch {
      // ignora JSON invalido e reconstroi pelo pedido principal
    }
  }

  return [normalizeCartItem({}, order)];
}

function saveCartItemsAndRecalculate(orderId, items, couponOverride = undefined) {
  ensureCartSchemaExtensions();
  const db = getDb();
  const order = salesService.getOrderById(orderId);
  if (!order || order.status !== 'CART') {
    throw new Error('Este pedido não está mais editável.');
  }

  if (!Array.isArray(items) || items.length === 0) {
    throw new Error('O carrinho precisa ter pelo menos 1 item.');
  }

  let grossCents = 0;
  const normalized = [];

  for (const rawItem of items) {
    const item = normalizeCartItem(rawItem, order);
    const v = salesService.getVariationById(item.variationId);
    if (!v || !v.is_active) continue;
    const p = salesService.getProductWithVariations(v.product_id);
    const qty = v.stock_type === 'FIXO' ? 1 : Math.max(1, Math.min(25, Number(item.quantity || 1)));
    if (v.stock.available < qty) {
      throw new Error(`Estoque insuficiente para **${p?.name || item.productName}** (${v.name}). Disponível: ${v.stock.available}.`);
    }
    grossCents += v.price_cents * qty;
    normalized.push(
      normalizeCartItem(
        {
          productId: Number(v.product_id),
          productName: p?.name || item.productName || 'Produto',
          variationId: Number(v.id),
          variationName: v.name,
          priceCents: Number(v.price_cents),
          quantity: qty,
          stockType: v.stock_type,
        },
        order
      )
    );
  }

  if (normalized.length === 0) {
    throw new Error('Nenhum produto válido no carrinho.');
  }

  const targetCoupon = couponOverride === undefined ? order.coupon_code : couponOverride;
  let discountCents = 0;
  let finalCoupon = null;

  if (targetCoupon) {
    const productIds = normalized.map((i) => i.productId);
    const check = salesService.validateCoupon(targetCoupon, order.discord_id, productIds, grossCents);
    if (!check.valid) {
      if (couponOverride !== undefined) {
        throw new Error(check.reason);
      }
    } else {
      discountCents = check.discountCents;
      finalCoupon = check.coupon.code;
    }
  }

  const netCents = Math.max(100, grossCents - discountCents);
  const primary = normalized[0];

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
    primary.productId,
    primary.variationId,
    primary.quantity,
    finalCoupon,
    grossCents,
    discountCents,
    netCents,
    JSON.stringify(normalized),
    orderId
  );

  return salesService.getOrderById(orderId);
}

// -------------------- VITRINE PUBLICA DE PRODUTO (BOTOES DENTRO DO CONTAINER) --------------------

function buildProductPanelContainer(product) {
  const container = new ContainerBuilder();

  if (product.banner_url && /^https?:\/\//i.test(product.banner_url.trim())) {
    container.addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(product.banner_url.trim()))
    );
  }

  const autoDeliveryOn =
    product.auto_delivery === undefined || product.auto_delivery === null
      ? true
      : Boolean(product.auto_delivery);

  const resolvedDescription = resolveEmojiText(product.description);
  const descContent = autoDeliveryOn
    ? `${emojis.deliveryStatusGrid}\n\n${resolvedDescription}`
    : resolvedDescription;

  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(theme.truncate(descContent, 3500)));

  container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));

  const hidePreview = String(product.preview_url || '').trim().toUpperCase() === 'OFF';
  const actionRows = [];
  let priceStockContent = '';

  if (product.variations.length === 1) {
    const v = product.variations[0];
    priceStockContent = `**${emojis.price} Valor** \`${theme.formatCurrency(v.price_cents)}\` | **${UI_EMOJI.delivered}  Restam** ${formatShortStock(v)}\n-# Clique em Comprar`;

    const rowButtons = [
      makeButton({
        customId: `buy_open:${product.id}:${v.id}`,
        label: 'Comprar',
        style: ButtonStyle.Secondary,
        disabled: v.stock.available <= 0,
      }),
    ];

    if (!hidePreview) {
      rowButtons.push(
        makeButton({
          customId: `buy_preview:${product.id}`,
          label: 'Preview',
          style: ButtonStyle.Primary,
        })
      );
    }

    actionRows.push(new ActionRowBuilder().addComponents(rowButtons));
  } else if (product.variations.length > 1) {
    const lines = product.variations.map(
      (v) =>
        `**${v.name}** — **${emojis.price} Valor** \`${theme.formatCurrency(v.price_cents)}\` | **${UI_EMOJI.delivered} Restam** ${formatShortStock(v)}`
    );
    priceStockContent = `${lines.join('\n')}\n-# Selecione uma opção abaixo para comprar`;

    const select = new StringSelectMenuBuilder()
      .setCustomId(`buy_select:${product.id}`)
      .setPlaceholder('Selecione a opção desejada para comprar')
      .addOptions(
        product.variations.slice(0, 25).map((v) =>
          new StringSelectMenuOptionBuilder()
            .setLabel(theme.truncate(`${v.name} — ${theme.formatCurrency(v.price_cents)}`, 95))
            .setDescription(theme.truncate(`Restam: ${formatShortStock(v)}`, 95))
            .setValue(String(v.id))
        )
      );
    actionRows.push(new ActionRowBuilder().addComponents(select));

    if (!hidePreview) {
      actionRows.push(
        new ActionRowBuilder().addComponents(
          makeButton({
            customId: `buy_preview:${product.id}`,
            label: 'Preview',
            style: ButtonStyle.Primary,
          })
        )
      );
    }
  } else {
    priceStockContent = `**${emojis.price} Valor** Em breve | **${UI_EMOJI.delivered}  Restam** 0\n-# Em breve disponível`;
  }

  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(theme.truncate(priceStockContent, 1800)));

  for (const row of actionRows) {
    container.addActionRowComponents(row);
  }

  container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));

  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(`-# Leia Nossos **[Termos](${TERMS_URL})** - ${getStoreName()}`)
  );

  return container;
}

// -------------------- PREVIEW DO PRODUTO & AVISO SEM ESTOQUE (PADRAO V2) --------------------

function buildProductPreviewPayload(product, { guildIconUrl = null, ephemeral = true } = {}) {
  const preview = String(product?.preview_url || '').trim();
  const hasRealPreview = Boolean(preview && preview.toUpperCase() !== 'OFF');
  const isImage = hasRealPreview && /^https?:\/\/\S+\.(png|jpe?g|gif|webp)(\?\S*)?$/i.test(preview);
  const isLink = hasRealPreview && /^https?:\/\/\S+$/i.test(preview);
  const productThumb =
    product?.banner_url && /^https?:\/\/\S+$/i.test(String(product.banner_url).trim())
      ? String(product.banner_url).trim()
      : guildIconUrl;

  if (!hasRealPreview) {
    return buildStatusPayload({
      type: 'neutral',
      title: `${UI_EMOJI.preview} Preview — ${product?.name || 'Produto'}`,
      subtitle: 'Nenhuma prévia visual foi cadastrada para este produto ainda.',
      sections: [
        `**Informações:**\n-# Produto: **${product?.name || 'Produto'}**\n-# Caso tenha dúvidas antes da compra, chame nossa equipe no suporte.`,
      ],
      thumbnailUrl: productThumb,
      footer: getOfficialFooter(),
      actionRows: makeRedirectRow(SUPPORT_URL, 'Ir para o suporte', 'tickets'),
      ephemeral,
    });
  }

  const previewContainer = createContainer({
    color: null,
    title: `${UI_EMOJI.preview} Preview — ${product.name}`,
    subtitle: isImage
      ? 'Confira a prévia oficial do produto abaixo.'
      : 'Acesse a demonstração do produto clicando no link ou botão abaixo.',
    sections: isImage
      ? [`**Detalhes:**\n-# Produto: **${product.name}**`]
      : [`**Prévia Disponível:**\n${preview}`],
    thumbnailUrl: isImage ? null : productThumb,
    imageUrl: isImage ? preview : null,
    footer: getOfficialFooter(),
  });

  const actionRows = isLink ? makeRedirectRow(preview, 'Abrir Preview', 'preview') : [];
  return buildV2Payload(withOutsideRows(previewContainer, actionRows), { ephemeral });
}

function buildOutOfStockContainer(product = null, variation = null, guildIconUrl = null) {
  const prodName = product?.name || 'Produto selecionado';
  const varName =
    variation?.name && String(variation.name).toLowerCase() !== String(prodName).toLowerCase()
      ? variation.name
      : null;
  const thumb =
    product?.banner_url && /^https?:\/\/\S+$/i.test(String(product.banner_url).trim())
      ? String(product.banner_url).trim()
      : guildIconUrl;

  const details = [
    '**Status do Estoque:**',
    `-# Produto: **${prodName}**`,
    ...(varName ? [`-# Opção: **${varName}**`] : []),
    '-# Disponível: `0 unidade(s)`',
  ].join('\n');

  return createContainer({
    color: theme.colors.warning,
    title: `${getEmoji('warn')} Produto Sem Estoque`,
    subtitle: 'Esta opção esgotou no momento. Reabastecemos frequentemente — tente novamente em breve.',
    sections: [details],
    thumbnailUrl: thumb,
    footer: getOfficialFooter('Precisa de previsão? Chame no suporte.'),
  });
}

async function publishProductPanel(client, productId, channelId) {
  const product = salesService.getProductWithVariations(productId);
  if (!product) throw new Error('Produto não encontrado.');

  const channel = await client.channels.fetch(channelId);
  if (!channel || !channel.isTextBased()) throw new Error('Canal inválido.');

  const container = buildProductPanelContainer(product);
  const msg = await channel.send(buildV2Payload(container));

  salesService.updateProduct(productId, {
    panel_channel_id: channelId,
    panel_message_id: msg.id,
  });

  return msg;
}

async function refreshProductPanel(client, productId, { strict = false } = {}) {
  try {
    const product = salesService.getProductWithVariations(productId);
    if (!product || !product.panel_channel_id || !product.panel_message_id) {
      if (strict) throw new Error('Este produto ainda não possui uma vitrine publicada. Clique em Publicar primeiro.');
      return null;
    }
    const channel = await client.channels.fetch(product.panel_channel_id).catch(() => null);
    if (!channel || !channel.isTextBased()) {
      if (strict) throw new Error('O canal onde a vitrine estava publicada não foi encontrado.');
      return null;
    }
    const msg = await channel.messages.fetch(product.panel_message_id).catch(() => null);
    if (!msg) {
      if (strict) throw new Error('A mensagem da vitrine foi apagada no Discord. Clique em Publicar para reenviar.');
      return null;
    }

    const container = buildProductPanelContainer(product);
    await msg.edit(buildV2Payload(container));
    return { channelId: product.panel_channel_id, messageId: product.panel_message_id };
  } catch (err) {
    if (strict) throw err;
    console.warn(`[PANEL] Não foi possível atualizar painel do produto ${productId}:`, err.message);
    return null;
  }
}

// -------------------- RESPOSTA AO CRIAR CARRINHO --------------------

function buildOrderCreatedComponents({ guildId, channelId, orderId }) {
  const cartUrl = `https://discord.com/channels/${guildId}/${channelId}`;
  const createdContainer = createContainer({
    color: theme.colors.success,
    title: `${UI_EMOJI.verify} Pedido Criado com Sucesso`,
    subtitle: `Seu carrinho privado foi aberto em <#${channelId}>.`,
    sections: [`**Resumo:**\n-# Protocolo: \`#${orderId}\`\n-# Clique no botão abaixo para revisar e finalizar o pagamento.`],
    footer: getOfficialFooter(),
  });

  return withOutsideRows(createdContainer, makeRedirectRow(cartUrl, 'Ir para o carrinho', 'cart'));
}

// -------------------- ETAPA 1: REVISAO DO PEDIDO --------------------

function buildCartReviewComponents(order) {
  ensureCartSchemaExtensions();
  const product = salesService.getProductWithVariations(order.product_id);
  const items = getOrderItems(order);
  const primaryItem = items[0];
  const primaryVariation = salesService.getVariationById(primaryItem.variationId);
  const totalQty = items.reduce((acc, it) => acc + Number(it.quantity || 1), 0);

  const reviewDesc = resolveEmojiText(
    (product?.cart_description && product.cart_description.trim()) ||
      product?.description ||
      'Revise os detalhes do seu pedido abaixo.'
  );

  const itemsSummaryLines = items.map(
    (it) =>
      `${UI_EMOJI.pkg} **${it.quantity}x ${formatItemDisplayName(it)}** — \`${theme.formatCurrency(it.priceCents * it.quantity)}\``
  );

  const infoLines = [
    ...itemsSummaryLines,
    '',
    `**Quantidade:** ${totalQty} • **Subtotal:** \`${theme.formatCurrency(order.amount_gross_cents)}\``,
  ];

  if (order.coupon_code) {
    infoLines.push(
      `**Cupom:** ${order.coupon_code} (-\`${theme.formatCurrency(order.amount_discount_cents)}\`)`
    );
  }

  infoLines.push(`**Total:** \`${theme.formatCurrency(order.amount_net_cents)}\``);

  const canChangeQty = primaryVariation?.stock_type === 'UNITARIO';
  const canIncrease =
    canChangeQty &&
    primaryItem.quantity < 25 &&
    primaryVariation &&
    primaryVariation.stock.available > primaryItem.quantity;
  const canDecrease = canChangeQty && primaryItem.quantity > 1;

  const qtyRowInside = new ActionRowBuilder().addComponents(
    makeButton({
      customId: `cart_qty_inc:${order.order_id}`,
      emoji: UI_EMOJI.plus,
      style: ButtonStyle.Secondary,
      disabled: !canIncrease,
    }),
    makeButton({
      customId: `cart_qty_dec:${order.order_id}`,
      emoji: UI_EMOJI.minus,
      style: ButtonStyle.Secondary,
      disabled: !canDecrease,
    })
  );

  const container = new ContainerBuilder()
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`### ${UI_EMOJI.delivered} Revisão do Pedido`))
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(theme.truncate(reviewDesc, 1800)))
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(theme.truncate(infoLines.join('\n'), 1800)))
    .addActionRowComponents(qtyRowInside)
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# ID do Pedido \`${order.order_id}\``));

  const outsideRows = [];

  if (product && product.variations.length > 1 && items.length === 1) {
    const varSelect = new StringSelectMenuBuilder()
      .setCustomId(`cart_change_var:${order.order_id}`)
      .setPlaceholder('Alterar variação do produto')
      .addOptions(
        product.variations.slice(0, 25).map((v) =>
          new StringSelectMenuOptionBuilder()
            .setLabel(theme.truncate(`${v.name} — ${theme.formatCurrency(v.price_cents)}`, 95))
            .setDescription(theme.truncate(`Restam: ${formatShortStock(v)}`, 95))
            .setValue(String(v.id))
            .setDefault(Number(v.id) === Number(primaryItem.variationId))
        )
      );
    outsideRows.push(new ActionRowBuilder().addComponents(varSelect));
  }

  outsideRows.push(
    new ActionRowBuilder().addComponents(
      makeButton({
        customId: `cart_goto_payment:${order.order_id}`,
        label: 'Ir para pagamento',
        emoji: UI_EMOJI.pixWhite,
        style: ButtonStyle.Success,
      }),
      makeButton({
        customId: `cart_coupon:${order.order_id}`,
        label: order.coupon_code ? 'Trocar cupom' : 'Aplicar cupom',
        emoji: UI_EMOJI.coupon,
        style: ButtonStyle.Success,
      })
    ),
    new ActionRowBuilder().addComponents(
      makeButton({
        customId: `cart_add_product:${order.order_id}`,
        label: 'Adicionar produtos',
        emoji: UI_EMOJI.plus,
        style: ButtonStyle.Primary,
      }),
      makeButton({
        customId: `cart_cancel:${order.order_id}`,
        label: 'Cancelar',
        emoji: UI_EMOJI.cancel,
        style: ButtonStyle.Danger,
      })
    )
  );

  return withOutsideRows(container, outsideRows);
}

// -------------------- ETAPA 2: FORMAS DE PAGAMENTO --------------------

function buildPaymentMethodsComponents(order) {
  const items = getOrderItems(order);
  const totalQty = items.reduce((acc, it) => acc + Number(it.quantity || 1), 0);

  const productsLines = items
    .map((it) => `${UI_EMOJI.pkg} **${it.quantity}x ${formatItemDisplayName(it)}**`)
    .join('\n');

  const container = new ContainerBuilder()
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `### ${UI_EMOJI.verify} Forma de Pagamento\n-# Selecione abaixo como deseja pagar`
      )
    )
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**Itens** \`${totalQty}\`  |  **Total** \`${theme.formatCurrency(order.amount_net_cents)}\`\n### Produtos Selecionados\n${theme.truncate(productsLines, 1500)}`
      )
    );

  const outsideRows = [
    new ActionRowBuilder().addComponents(
      makeButton({
        customId: `cart_pay_method:pix:${order.order_id}`,
        label: 'Pix',
        emoji: emojis.pix,
        style: ButtonStyle.Secondary,
      }),
      makeButton({
        customId: `cart_pay_method:paypal:${order.order_id}`,
        label: 'PayPal',
        emoji: emojis.paypal,
        style: ButtonStyle.Secondary,
      })
    ),
    new ActionRowBuilder().addComponents(
      makeButton({
        customId: `cart_pay_method:card:${order.order_id}`,
        label: 'Débito e Crédito',
        emoji: emojis.card,
        style: ButtonStyle.Secondary,
      })
    ),
    new ActionRowBuilder().addComponents(
      makeButton({
        customId: `cart_pay_method:binance:${order.order_id}`,
        label: 'Binance (Cripto)',
        emoji: emojis.binance,
        style: ButtonStyle.Secondary,
      })
    ),
    new ActionRowBuilder().addComponents(
      makeButton({
        customId: `cart_back_review:${order.order_id}`,
        label: 'Voltar',
        emoji: UI_EMOJI.back,
        style: ButtonStyle.Secondary,
      }),
      makeButton({
        customId: `cart_cancel:${order.order_id}`,
        label: 'Cancelar',
        emoji: UI_EMOJI.cancel,
        style: ButtonStyle.Secondary,
      })
    ),
  ];

  return withOutsideRows(container, outsideRows);
}

// -------------------- ETAPA 3: AGUARDANDO PAGAMENTO (PIX + QR COM LOGO) --------------------

async function buildPixPaymentPayload(order) {
  const qrBuffer = await generateQrCodeWithLogoBuffer(order.pix_copy_paste);
  const fileName = `pix_${order.order_id}.png`;
  const attachment = new AttachmentBuilder(qrBuffer, { name: fileName });

  const cleanPixCode = String(order.pix_copy_paste || '').split(FENCE).join('').trim();

  const securityAndInfoLines = [
    `-# **${UI_EMOJI.safe} Ambiente Seguro**`,
    '-# Seu pagamento será processado em um ambiente 100% Seguro e protegido.',
    '',
    `${UI_EMOJI.copy} Pague usando o Pix **Copia e cola.**`,
    '-# Ou escaneie o **Qr Code** Abaixo.',
    '-# Ao pagar, você concorda com os ',
    `-# [Termos e condições ](${TERMS_URL})`,
  ].join('\n');

  const pixCodeSection = `**${UI_EMOJI.copy} Pix Copia e cola abaixo**\n${FENCE}\n${cleanPixCode}\n${FENCE}`;

  const container = new ContainerBuilder()
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`### ${UI_EMOJI.store}    Pedido De <@${order.discord_id}>`)
    )
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(securityAndInfoLines))
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(pixCodeSection))
    .addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(`attachment://${fileName}`))
    )
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `-# ${UI_EMOJI.waiting} **Aguardando pagamento** Não se preocupe a confirmação é automática.`
      )
    );

  const row = new ActionRowBuilder().addComponents(
    makeButton({
      customId: `cart_copy_pix:${order.order_id}`,
      label: 'Pix Copia e Cola',
      emoji: UI_EMOJI.pixWhite,
      style: ButtonStyle.Secondary,
    }),
    makeButton({
      customId: `cart_cancel:${order.order_id}`,
      label: 'Cancelar',
      emoji: UI_EMOJI.cancel,
      style: ButtonStyle.Danger,
    })
  );

  return buildV2Payload(withOutsideRows(container, [row]), { files: [attachment] });
}

// -------------------- ABERTURA E INTERACOES DO CARRINHO --------------------

async function openCartChannel(interaction, productId, variationId) {
  ensureCartSchemaExtensions();
  await interaction.reply(buildLoadingPayload('Criando seu carrinho...'));

  const member = interaction.member;
  const user = interaction.user;
  const guildIconUrl = interaction.guild?.iconURL?.({ extension: 'png', size: 256 }) || null;
  dataCross.upsertDiscordUser(user, member);

  const risk = dataCross.evaluateUserRisk({
    discordId: user.id,
    accountCreatedAt: user.createdAt?.toISOString(),
  });

  if (risk.isBlacklisted) {
    await dataCross.sendSecurityAlert(interaction.client, {
      title: 'Tentativa de Compra Bloqueada (Blacklist)',
      severity: 'danger',
      details: `**Usuário:** <@${user.id}> (${user.id})\n**Flags:** ${risk.flags.join(' | ')}`,
    });
    return interaction.editReply(
      stripFlags(
        buildStatusPayload({
          type: 'danger',
          title: `${UI_EMOJI.error} Compra Não Autorizada`,
          subtitle: 'Sua conta não está autorizada a realizar compras neste servidor.',
          sections: ['-# Caso acredite ser um engano, entre em contato com a equipe pelo suporte abaixo.'],
          thumbnailUrl: guildIconUrl,
          footer: getOfficialFooter(),
          actionRows: makeRedirectRow(SUPPORT_URL, 'Ir para o suporte', 'tickets'),
          ephemeral: true,
        })
      )
    );
  }

  const existing = salesService.getActiveCartForUserProduct(user.id, productId);
  if (existing && existing.cart_channel_id) {
    const ch = await interaction.guild.channels.fetch(existing.cart_channel_id).catch(() => null);
    if (ch && !ch.archived) {
      const cartUrl = `https://discord.com/channels/${interaction.guildId}/${ch.id}`;
      return interaction.editReply(
        stripFlags(
          buildStatusPayload({
            type: 'warning',
            title: `${getEmoji('warn')} Carrinho Já Aberto`,
            subtitle: 'Você já possui um carrinho ativo para este produto.',
            sections: [`**Carrinho em andamento:**\n-# Canal: <#${ch.id}>\n-# Protocolo: \`#${existing.order_id}\``],
            footer: getOfficialFooter(),
            actionRows: makeRedirectRow(cartUrl, 'Ir para o carrinho', 'cart'),
            ephemeral: true,
          })
        )
      );
    }
    salesService.cancelOrder(existing.order_id, 'Tópico de carrinho anterior encerrado');
  }

  const product = salesService.getProductWithVariations(productId);
  const variation = salesService.getVariationById(variationId);
  if (!variation || variation.stock.available <= 0) {
    const outContainer = buildOutOfStockContainer(product, variation, guildIconUrl);
    return interaction.editReply(
      stripFlags(
        buildV2Payload(
          withOutsideRows(outContainer, makeRedirectRow(SUPPORT_URL, 'Ir para o suporte', 'tickets')),
          { ephemeral: true }
        )
      )
    );
  }

  let parentChannel = interaction.channel;
  if (parentChannel?.isThread()) {
    parentChannel = parentChannel.parent;
  }

  if (!parentChannel || !parentChannel.isTextBased()) {
    return interaction.editReply(
      stripFlags(
        buildStatusPayload({
          type: 'danger',
          title: `${UI_EMOJI.error} Canal Inválido`,
          subtitle: 'Não foi possível identificar o canal da vitrine para abrir o carrinho.',
          ephemeral: true,
        })
      )
    );
  }

  const me = interaction.guild.members.me || (await interaction.guild.members.fetchMe());
  const perms = parentChannel.permissionsFor(me);
  if (!perms?.has([PermissionFlagsBits.CreatePrivateThreads, PermissionFlagsBits.SendMessagesInThreads])) {
    return interaction.editReply(
      stripFlags(
        buildStatusPayload({
          type: 'danger',
          title: `${UI_EMOJI.error} Permissão Insuficiente`,
          subtitle: 'O bot precisa das permissões **Criar Tópicos Privados** e **Enviar Mensagens em Tópicos** neste canal.',
          ephemeral: true,
        })
      )
    );
  }

  const preOrderId = generateId('PED');
  const threadName = salesService.buildCartThreadName(
    salesService.CART_STATUS_EMOJI.CREATED,
    user,
    preOrderId
  );
  const threadType =
    parentChannel.type === ChannelType.GuildText ? ChannelType.PrivateThread : ChannelType.PublicThread;

  const thread = await parentChannel.threads.create({
    name: threadName,
    autoArchiveDuration: 1440,
    type: threadType,
    invitable: false,
    reason: `Carrinho de compra de ${user.tag} (${user.id}) — ${preOrderId}`,
  });

  await thread.members.add(user.id).catch(() => {});

  const staffRoleIds = getSettingJson('staff_role_ids', []);
  const adminRoleIds = getSettingJson('admin_role_ids', []);
  const teamRoleSet = new Set([...staffRoleIds, ...adminRoleIds]);
  if (teamRoleSet.size > 0) {
    for (const [, guildMember] of interaction.guild.members.cache) {
      if (!guildMember.user.bot && guildMember.roles.cache.some((r) => teamRoleSet.has(r.id))) {
        await thread.members.add(guildMember.id).catch(() => {});
      }
    }
  }

  cleanupThreadSystemMessages(thread, 600);

  const order = salesService.createCartOrder({
    orderId: preOrderId,
    discordId: user.id,
    productId: Number(productId),
    variationId: Number(variationId),
    quantity: 1,
    cartChannelId: thread.id,
  });

  const initialItems = getOrderItems(order);
  getDb()
    .prepare('UPDATE orders SET cart_items_json = ? WHERE order_id = ?')
    .run(JSON.stringify(initialItems), order.order_id);

  const hydratedOrder = salesService.getOrderById(order.order_id);
  const cartMsg = await thread.send(buildV2Payload(buildCartReviewComponents(hydratedOrder)));
  getDb().prepare('UPDATE orders SET cart_message_id = ? WHERE order_id = ?').run(cartMsg.id, order.order_id);

  if (risk.flags.length > 0) {
    await dataCross.sendSecurityAlert(interaction.client, {
      title: `Abertura de Carrinho com Sinal de Risco (${order.order_id})`,
      severity: risk.riskScore >= 70 ? 'danger' : 'warning',
      details: [
        `**Usuário:** <@${user.id}> (${user.id})`,
        `**Carrinho:** <#${thread.id}> • **Pedido:** \`#${order.order_id}\``,
        `**Score:** \`${risk.riskScore}/100\``,
        `**Flags:** ${risk.flags.join(' | ')}`,
      ].join('\n'),
    });
  }

  return interaction.editReply(
    stripFlags(
      buildV2Payload(
        buildOrderCreatedComponents({
          guildId: interaction.guildId,
          channelId: thread.id,
          orderId: order.order_id,
        }),
        { ephemeral: true }
      )
    )
  );
}

async function finalizeAndCloseCartChannel(client, orderId, reason = 'Encerrado') {
  if (scheduledCartClosures.has(orderId)) {
    clearTimeout(scheduledCartClosures.get(orderId));
    scheduledCartClosures.delete(orderId);
  }

  const order = salesService.getOrderById(orderId);
  if (!order || !order.cart_channel_id) return;

  const channel = await client.channels.fetch(order.cart_channel_id).catch(() => null);
  if (!channel) return;

  try {
    const transcriptPath = await generateChannelTranscript(channel, {
      prefix: 'cart',
      referenceId: order.order_id,
      title: `Carrinho ${order.order_id}`,
      metadata: {
        Pedido: order.order_id,
        Cliente: order.discord_id,
        Produto: `${order.product_name} - ${order.variation_name}`,
        Status: order.status,
        Motivo: reason,
      },
    });

    getDb()
      .prepare('UPDATE orders SET cart_transcript_path = ? WHERE order_id = ?')
      .run(transcriptPath, order.order_id);

    logEvent({
      eventType: 'CART_TRANSCRIPT_SAVED',
      discordId: order.discord_id,
      orderId: order.order_id,
      details: { transcriptPath, reason },
    });
  } catch (err) {
    console.error(`[CART] Falha ao salvar transcript do carrinho ${orderId}:`, err.message);
  }

  await channel.delete(`Carrinho ${orderId}: ${reason}`).catch(async () => {
    await channel.setLocked(true).catch(() => {});
    await channel.setArchived(true).catch(() => {});
  });
}

function scheduleCartAutoClose(client, orderId) {
  const minutes = Math.max(1, getSettingNumber('cart_close_after_delivery_minutes', 10));
  if (scheduledCartClosures.has(orderId)) {
    clearTimeout(scheduledCartClosures.get(orderId));
  }
  const timer = setTimeout(() => {
    finalizeAndCloseCartChannel(client, orderId, 'Fechamento automático pós-entrega').catch(() => {});
  }, minutes * 60 * 1000);
  scheduledCartClosures.set(orderId, timer);
}

async function executePixGeneration(interaction, orderId, customerEmail = null) {
  if (!interaction.deferred && !interaction.replied) {
    await interaction.reply(buildLoadingPayload('Gerando pagamento Pix e QR Code...'));
  }

  try {
    const currentOrder = salesService.getOrderById(orderId);
    if (!currentOrder) throw new Error('Pedido não encontrado.');
    const items = getOrderItems(currentOrder);
    for (const it of items) {
      const v = salesService.getVariationById(it.variationId);
      if (!v || v.stock.available < it.quantity) {
        throw new Error(`Estoque insuficiente para **${formatItemDisplayName(it)}**.`);
      }
    }

    const { order } = await salesService.generatePixForOrder({ orderId, customerEmail });
    const pixPayload = await buildPixPaymentPayload(order);

    const channel = interaction.channel;
    if (channel && typeof channel.setName === 'function') {
      const paymentThreadName = salesService.buildCartThreadName(
        salesService.CART_STATUS_EMOJI.PAYMENT,
        interaction.user,
        order.order_id
      );
      channel
        .setName(paymentThreadName, `Pagamento gerado para ${order.order_id}`)
        .then(() => cleanupThreadSystemMessages(channel, 600))
        .catch((err) => console.warn(`[CART] Falha ao renomear tópico ${channel.id}:`, err.message));
    }

    if (order.cart_message_id && channel) {
      const oldMsg = await channel.messages.fetch(order.cart_message_id).catch(() => null);
      if (oldMsg) {
        await oldMsg.edit(stripFlags(pixPayload)).catch(async () => {
          const newMsg = await channel.send(pixPayload);
          getDb().prepare('UPDATE orders SET cart_message_id = ? WHERE order_id = ?').run(newMsg.id, order.order_id);
        });
      } else {
        const newMsg = await channel.send(pixPayload);
        getDb().prepare('UPDATE orders SET cart_message_id = ? WHERE order_id = ?').run(newMsg.id, order.order_id);
      }
    }

    await interaction.editReply(
      stripFlags(
        buildStatusPayload({
          type: 'success',
          title: `${emojis.pix} Pix Gerado`,
          subtitle: 'QR Code e código Copia e Cola atualizados no carrinho acima.',
          sections: [`**Detalhes:**\n-# Pedido: \`#${order.order_id}\`\n-# Total: \`${theme.formatCurrency(order.amount_net_cents)}\``],
          footer: getOfficialFooter('Confirmação automática.'),
          ephemeral: true,
        })
      )
    );
  } catch (err) {
    await interaction.editReply(
      stripFlags(
        buildStatusPayload({
          type: 'danger',
          title: `${UI_EMOJI.error} Erro ao Gerar Pix`,
          subtitle: 'Não foi possível gerar a cobrança Pix no momento.',
          sections: [`-# ${translateError(err)}`],
          footer: getOfficialFooter(),
          ephemeral: true,
        })
      )
    );
  }
}

async function handleCartInteraction(interaction) {
  ensureCartSchemaExtensions();
  const customId = interaction.customId || '';
  const guildIconUrl = interaction.guild?.iconURL?.({ extension: 'png', size: 256 }) || null;

  if (interaction.isButton() && customId.startsWith('buy_preview:')) {
    const productId = Number(customId.split(':')[1]);
    const product = salesService.getProductWithVariations(productId);
    if (!product) {
      await interaction.reply(
        buildStatusPayload({
          type: 'danger',
          title: `${UI_EMOJI.error} Produto Não Encontrado`,
          subtitle: 'Este produto não está mais disponível.',
          ephemeral: true,
        })
      );
      return true;
    }

    await interaction.reply(buildProductPreviewPayload(product, { guildIconUrl, ephemeral: true }));
    return true;
  }

  if (interaction.isButton() && customId.startsWith('buy_open:')) {
    const [, productId, variationId] = customId.split(':');
    return openCartChannel(interaction, Number(productId), Number(variationId));
  }

  if (interaction.isStringSelectMenu() && customId.startsWith('buy_select:')) {
    const [, productId] = customId.split(':');
    const variationId = Number(interaction.values[0]);
    return openCartChannel(interaction, Number(productId), variationId);
  }

  if (interaction.isStringSelectMenu() && customId.startsWith('cart_change_var:')) {
    const [, orderId] = customId.split(':');
    const variationId = Number(interaction.values[0]);
    try {
      const v = salesService.getVariationById(variationId);
      const p = v ? salesService.getProductWithVariations(v.product_id) : null;
      if (!v || !p) throw new Error('Variação não encontrada.');
      const updated = saveCartItemsAndRecalculate(orderId, [
        {
          productId: Number(p.id),
          productName: p.name,
          variationId: Number(v.id),
          variationName: v.name,
          priceCents: Number(v.price_cents),
          quantity: 1,
          stockType: v.stock_type,
        },
      ]);
      await interaction.update(buildV2UpdatePayload(buildCartReviewComponents(updated)));
    } catch (err) {
      await interaction.reply(
        buildStatusPayload({
          type: 'danger',
          title: `${UI_EMOJI.error} Erro`,
          subtitle: translateError(err),
          ephemeral: true,
        })
      );
    }
    return true;
  }

  if (interaction.isStringSelectMenu() && customId.startsWith('cart_add_prod_select:')) {
    const [, orderId] = customId.split(':');
    const variationId = Number(interaction.values[0]);
    const order = salesService.getOrderById(orderId);
    if (!order || order.status !== 'CART') {
      await interaction.reply(
        buildStatusPayload({
          type: 'warning',
          title: `${getEmoji('warn')} Carrinho Indisponível`,
          subtitle: 'Este pedido não pode mais ser editado.',
          ephemeral: true,
        })
      );
      return true;
    }

    try {
      const v = salesService.getVariationById(variationId);
      const p = v ? salesService.getProductWithVariations(v.product_id) : null;
      if (!v || !p) throw new Error('Produto não encontrado.');

      const items = getOrderItems(order);
      const existingItem = items.find((it) => Number(it.variationId) === Number(v.id));
      if (existingItem) {
        if (v.stock_type === 'FIXO') {
          throw new Error('Este item já está no seu carrinho (entrega fixa permite 1 unidade).');
        }
        existingItem.quantity += 1;
      } else {
        items.push({
          productId: Number(p.id),
          productName: p.name,
          variationId: Number(v.id),
          variationName: v.name,
          priceCents: Number(v.price_cents),
          quantity: 1,
          stockType: v.stock_type,
        });
      }

      const updated = saveCartItemsAndRecalculate(orderId, items);

      if (updated.cart_message_id && interaction.channel) {
        const msg = await interaction.channel.messages.fetch(updated.cart_message_id).catch(() => null);
        if (msg) await msg.edit(buildV2UpdatePayload(buildCartReviewComponents(updated)));
      }

      await interaction.update(
        stripFlags(
          buildStatusPayload({
            type: 'success',
            title: `${getEmoji('check')} Produto Adicionado`,
            subtitle: `**${formatItemDisplayName({ productName: p.name, variationName: v.name })}** foi incluído no seu carrinho.`,
            sections: [`**Resumo Atualizado:**\n-# Total do pedido: \`${theme.formatCurrency(updated.amount_net_cents)}\``],
            thumbnailUrl: p.banner_url || guildIconUrl,
            footer: getOfficialFooter(),
            ephemeral: true,
          })
        )
      );
    } catch (err) {
      await interaction.reply(
        buildStatusPayload({
          type: 'danger',
          title: `${UI_EMOJI.error} Erro`,
          subtitle: translateError(err),
          ephemeral: true,
        })
      );
    }
    return true;
  }

  if (interaction.isButton() && customId.startsWith('cart_')) {
    const parts = customId.split(':');
    const action = parts[0];

    if (action === 'cart_delivery_feedback') {
      const container = createContainer({
        color: theme.colors.success,
        title: `${UI_EMOJI.feedback} Deixe seu Feedback`,
        subtitle: 'Curtiu o atendimento e a entrega automática?',
        sections: [`**Avalie sua Compra:**\n-# Compartilhe sua experiência em <#${FEEDBACK_CHANNEL_ID}> clicando no botão abaixo.`],
        thumbnailUrl: guildIconUrl,
        footer: getOfficialFooter(),
      });
      await interaction.reply(
        buildV2Payload(withOutsideRows(container, makeRedirectRow(FEEDBACK_URL, 'Ir para o Feedback', 'likeAlt')), {
          ephemeral: true,
        })
      );
      return true;
    }

    if (action === 'cart_delivery_help') {
      const container = createContainer({
        color: null,
        title: `${UI_EMOJI.support} Precisa de Ajuda?`,
        subtitle: 'Nossa equipe está pronta para auxiliar com seu produto.',
        sections: [`**Central de Suporte:**\n-# Acesse <#${SUPPORT_CHANNEL_ID}> clicando no botão abaixo para abrir um atendimento.`],
        thumbnailUrl: guildIconUrl,
        footer: getOfficialFooter(),
      });
      await interaction.reply(
        buildV2Payload(withOutsideRows(container, makeRedirectRow(SUPPORT_URL, 'Ir para o Suporte', 'tickets')), {
          ephemeral: true,
        })
      );
      return true;
    }

    if (action === 'cart_pay_method') {
      const method = parts[1];
      const orderId = parts[2];
      const order = salesService.getOrderById(orderId);
      if (!order) {
        await interaction.reply(
          buildStatusPayload({
            type: 'danger',
            title: `${UI_EMOJI.error} Pedido Não Encontrado`,
            subtitle: 'Este carrinho já foi encerrado.',
            ephemeral: true,
          })
        );
        return true;
      }

      if (method === 'pix') {
        const requireEmail = getSettingBool('require_email', false);
        if (requireEmail && !order.customer_email) {
          const modal = new ModalBuilder().setCustomId(`cart_modal_email:${orderId}`).setTitle('Informe seu E-mail');
          modal.addComponents(
            new ActionRowBuilder().addComponents(
              new TextInputBuilder()
                .setCustomId('email')
                .setLabel('E-mail válido para recibo e garantia')
                .setPlaceholder('exemplo@email.com')
                .setStyle(TextInputStyle.Short)
                .setRequired(true)
            )
          );
          await interaction.showModal(modal);
          return true;
        }
        await executePixGeneration(interaction, orderId, order.customer_email || null);
        return true;
      }

      const methodMeta = {
        paypal: { label: 'PayPal', emoji: emojis.paypal },
        binance: { label: 'Binance (Cripto)', emoji: emojis.binance },
        card: { label: 'Débito e Crédito', emoji: emojis.card },
      };
      const chosen = methodMeta[method] || { label: 'Pagamento', emoji: emojis.price };

      await interaction.reply(
        buildStatusPayload({
          type: 'neutral',
          title: `${chosen.emoji || ''} ${chosen.label}`.trim(),
          subtitle: `O checkout automático via **${chosen.label}** está em finalização pela loja.`,
          sections: [
            '**Opções Disponíveis Agora:**\n-# Para entrega imediata, selecione **Pix** no menu anterior.\n-# Se preferir pagar por este método manualmente, fale com nossa equipe no suporte.',
          ],
          thumbnailUrl: guildIconUrl,
          footer: getOfficialFooter(),
          actionRows: makeRedirectRow(SUPPORT_URL, 'Ir para o suporte', 'tickets'),
          ephemeral: true,
        })
      );
      return true;
    }

    const orderId = parts[1];
    const order = salesService.getOrderById(orderId);

    if (!order) {
      await interaction.reply(
        buildStatusPayload({
          type: 'danger',
          title: `${UI_EMOJI.error} Pedido Não Encontrado`,
          subtitle: 'Este carrinho já foi encerrado.',
          ephemeral: true,
        })
      );
      return true;
    }

    if (action === 'cart_qty_inc' || action === 'cart_qty_dec') {
      try {
        const items = getOrderItems(order);
        const delta = action === 'cart_qty_inc' ? 1 : -1;
        items[0].quantity = Math.max(1, Number(items[0].quantity || 1) + delta);
        const updated = saveCartItemsAndRecalculate(orderId, items);
        await interaction.update(buildV2UpdatePayload(buildCartReviewComponents(updated)));
      } catch (err) {
        await interaction.reply(
          buildStatusPayload({
            type: 'warning',
            title: `${getEmoji('warn')} Limite de Quantidade`,
            subtitle: translateError(err),
            ephemeral: true,
          })
        );
      }
      return true;
    }

    if (action === 'cart_goto_payment') {
      if (order.status !== 'CART') {
        await interaction.reply(
          buildStatusPayload({
            type: 'warning',
            title: `${getEmoji('warn')} Pagamento Já Iniciado`,
            subtitle: 'Este pedido já avançou para a etapa de pagamento.',
            ephemeral: true,
          })
        );
        return true;
      }
      await interaction.update(buildV2UpdatePayload(buildPaymentMethodsComponents(order)));
      return true;
    }

    if (action === 'cart_back_review') {
      if (order.status !== 'CART') return true;
      await interaction.update(buildV2UpdatePayload(buildCartReviewComponents(order)));
      return true;
    }

    if (action === 'cart_add_product') {
      if (order.status !== 'CART') {
        await interaction.reply(
          buildStatusPayload({
            type: 'warning',
            title: `${getEmoji('warn')} Pedido Bloqueado`,
            subtitle: 'Não é possível adicionar produtos após gerar o pagamento.',
            ephemeral: true,
          })
        );
        return true;
      }

      const allProducts = salesService.listProducts(true);
      const pkgEmoji = safeEmoji(UI_EMOJI.pkg);
      const options = [];
      for (const p of allProducts) {
        const full = salesService.getProductWithVariations(p.id);
        for (const v of full?.variations || []) {
          if (v.stock.available <= 0) continue;
          const opt = new StringSelectMenuOptionBuilder()
            .setLabel(theme.truncate(`${p.name} — ${v.name} (${theme.formatCurrency(v.price_cents)})`, 95))
            .setDescription(theme.truncate(`Restam: ${formatShortStock(v)}`, 95))
            .setValue(String(v.id));
          if (pkgEmoji) opt.setEmoji(pkgEmoji);
          options.push(opt);
          if (options.length >= 25) break;
        }
        if (options.length >= 25) break;
      }

      if (options.length === 0) {
        await interaction.reply(
          buildStatusPayload({
            type: 'warning',
            title: `${getEmoji('warn')} Sem Produtos Disponíveis`,
            subtitle: 'Nenhum outro produto com estoque disponível no momento.',
            ephemeral: true,
          })
        );
        return true;
      }

      const select = new StringSelectMenuBuilder()
        .setCustomId(`cart_add_prod_select:${orderId}`)
        .setPlaceholder('Selecione um produto para adicionar ao carrinho')
        .addOptions(options);

      const container = createContainer({
        color: null,
        title: `${UI_EMOJI.pkg} Adicionar Produtos`,
        subtitle: 'Escolha abaixo outro item para incluir neste mesmo pedido.',
        sections: [`**Pedido Atual:**\n-# Protocolo: \`#${order.order_id}\`\n-# Total atual: \`${theme.formatCurrency(order.amount_net_cents)}\``],
        footer: getOfficialFooter(),
      });

      await interaction.reply(
        buildV2Payload(withOutsideRows(container, [new ActionRowBuilder().addComponents(select)]), { ephemeral: true })
      );
      return true;
    }

    if (action === 'cart_coupon') {
      const modal = new ModalBuilder().setCustomId(`cart_modal_coupon:${orderId}`).setTitle('Aplicar Cupom de Desconto');
      modal.addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('code')
            .setLabel('Código do cupom (deixe vazio para remover)')
            .setStyle(TextInputStyle.Short)
            .setValue(order.coupon_code || '')
            .setRequired(false)
        )
      );
      await interaction.showModal(modal);
      return true;
    }

    if (action === 'cart_copy_pix') {
      await interaction.reply(
        buildStatusPayload({
          type: 'neutral',
          title: `${UI_EMOJI.copy} Pix Copia e Cola`,
          subtitle: 'Toque no código abaixo para copiar no seu aplicativo do banco.',
          sections: [formatInlineCode(order.pix_copy_paste)],
          footer: getOfficialFooter(`Valor: ${theme.formatCurrency(order.amount_net_cents)}`),
          ephemeral: true,
        })
      );
      return true;
    }

    if (action === 'cart_cancel') {
      if (['PAID', 'DELIVERED', 'MED'].includes(order.status)) {
        await interaction.reply(
          buildStatusPayload({
            type: 'warning',
            title: `${getEmoji('warn')} Pedido Já Pago`,
            subtitle: 'Este pedido já foi pago e não pode ser cancelado.',
            ephemeral: true,
          })
        );
        return true;
      }
      salesService.cancelOrder(orderId, 'Cancelado pelo cliente', interaction.user.id);
      await interaction.reply(buildLoadingPayload('Cancelando pedido e fechando o carrinho...'));
      setTimeout(() => {
        finalizeAndCloseCartChannel(interaction.client, orderId, 'Cancelado pelo cliente').catch(() => {});
      }, 2500);
      return true;
    }

    if (action === 'cart_close_delivered') {
      await interaction.reply(buildLoadingPayload('Salvando comprovante e encerrando carrinho...'));
      setTimeout(() => {
        finalizeAndCloseCartChannel(interaction.client, orderId, 'Fechado pelo cliente após entrega').catch(() => {});
      }, 2500);
      return true;
    }
  }

  if (interaction.isModalSubmit() && customId.startsWith('cart_modal_')) {
    const [action, orderId] = customId.split(':');

    if (action === 'cart_modal_coupon') {
      const code = interaction.fields.getTextInputValue('code').trim();
      try {
        const order = salesService.getOrderById(orderId);
        const items = getOrderItems(order);
        const updated = saveCartItemsAndRecalculate(orderId, items, code || null);
        const msg = updated.cart_message_id
          ? await interaction.channel.messages.fetch(updated.cart_message_id).catch(() => null)
          : null;
        if (msg) await msg.edit(buildV2UpdatePayload(buildCartReviewComponents(updated)));
        await interaction.reply(
          buildStatusPayload({
            type: 'success',
            title: code ? `${UI_EMOJI.coupon} Cupom Aplicado` : `${UI_EMOJI.coupon} Cupom Removido`,
            subtitle: code
              ? `Cupom **${updated.coupon_code}** aplicado com sucesso.`
              : 'O cupom foi removido do seu carrinho.',
            sections: code
              ? [
                  `**Resumo do Desconto:**\n-# Desconto: -\`${theme.formatCurrency(updated.amount_discount_cents)}\`\n-# Novo total: \`${theme.formatCurrency(updated.amount_net_cents)}\``,
                ]
              : [`**Resumo:**\n-# Novo total: \`${theme.formatCurrency(updated.amount_net_cents)}\``],
            footer: getOfficialFooter(),
            ephemeral: true,
          })
        );
      } catch (err) {
        await interaction.reply(
          buildStatusPayload({
            type: 'danger',
            title: `${UI_EMOJI.error} Cupom Inválido`,
            subtitle: translateError(err),
            ephemeral: true,
          })
        );
      }
      return true;
    }

    if (action === 'cart_modal_email') {
      const email = interaction.fields.getTextInputValue('email').trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        await interaction.reply(
          buildStatusPayload({
            type: 'danger',
            title: `${UI_EMOJI.error} E-mail Inválido`,
            subtitle: 'Digite um endereço de e-mail válido.',
            ephemeral: true,
          })
        );
        return true;
      }
      await executePixGeneration(interaction, orderId, email);
      return true;
    }
  }

  return false;
}

module.exports = {
  getOrderItems,
  buildProductPanelContainer,
  buildProductPreviewPayload,
  buildOutOfStockContainer,
  buildOrderCreatedComponents,
  buildCartReviewComponents,
  buildPaymentMethodsComponents,
  buildPixPaymentPayload,
  publishProductPanel,
  refreshProductPanel,
  finalizeAndCloseCartChannel,
  scheduleCartAutoClose,
  handleCartInteraction,
};