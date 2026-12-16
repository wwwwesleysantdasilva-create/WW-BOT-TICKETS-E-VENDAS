const {
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  SectionBuilder,
  ThumbnailBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  ChannelSelectMenuBuilder,
  ChannelType,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  AttachmentBuilder,
  ActivityType,
  MessageFlags,
  Routes,
} = require('discord.js');
const QRCode = require('qrcode');
const { getSetting, getSettingBool, getSettingJson, setSetting } = require('../database/db');
const theme = require('../ui/theme');
const emojis = require('../ui/emojis');
const brandAssets = require('../ui/brandAssets');
const {
  createContainer,
  withOutsideRows,
  stripFlags,
  buildV2Payload,
  buildV2UpdatePayload,
  buildLoadingPayload,
  buildStatusPayload,
} = require('../ui/containerHelper');
const { translateError } = require('../utils/errorTranslator');

const SAMPLE_QR_TEXT =
  '00020126580014BR.GOV.BCB.PIX0114+5548999999999520400005303986540519.905802BR5908WW SENSI6008CRICIUMA62150511PREVIEW00016304E9D0';

const COLOR_AREAS = [
  { key: 'global', label: 'Cor Padrão Global', desc: 'Herdada por todas as áreas definidas como Padrão' },
  { key: 'product_panel', label: 'Vitrine de Produtos', desc: 'Faixa lateral dos cards públicos de produtos' },
  { key: 'cart', label: 'Carrinho e Pagamento', desc: 'Revisão do pedido, métodos de pagamento e tela Pix' },
  { key: 'delivery', label: 'Entrega de Produtos', desc: 'Card de produto entregue na DM e no tópico' },
  { key: 'ticket_panel', label: 'Painel de Tickets', desc: 'Embed pública de abertura de atendimento' },
  { key: 'ticket_open', label: 'Ticket Aberto', desc: 'Card interno de atendimento dentro do tópico' },
  { key: 'logs_sales', label: 'Logs de Vendas e Estoque', desc: 'Registros enviados em log-vendas e log-estoque' },
  { key: 'logs_tickets', label: 'Logs de Tickets e Avaliações', desc: 'Registros de encerramento e notas de clientes' },
  { key: 'logs_mod', label: 'Logs de Moderação', desc: 'Entradas, saídas, bans, lock e mensagens apagadas' },
  { key: 'public_purchase', label: 'Log Pública de Compras', desc: 'Anúncio público quando uma venda é aprovada' },
  { key: 'feedback_dm', label: 'Feedback na DM', desc: 'Card de avaliação de 1 a 5 estrelas na DM' },
];

const COLOR_PRESETS = [
  { value: 'DEFAULT', label: 'Padrão (Herdar Global)', desc: 'Usa a cor global ou padrão da função' },
  { value: 'NONE', label: 'Sem Cor Lateral (Neutro)', desc: 'Remove a barra colorida lateral' },
  { value: '#D4AF37', label: 'Ouro 24K (#D4AF37)', desc: 'Dourado metálico WW Sensi' },
  { value: '#22C55E', label: 'Verde Sucesso (#22C55E)', desc: 'Verde vivo de aprovação' },
  { value: '#EF4444', label: 'Vermelho Alerta (#EF4444)', desc: 'Vermelho forte de destaque/aviso' },
  { value: '#3B82F6', label: 'Azul Destaque (#3B82F6)', desc: 'Azul limpo para painéis' },
  { value: '#F59E0B', label: 'Âmbar (#F59E0B)', desc: 'Laranja/amarelo para avisos' },
  { value: '#A855F7', label: 'Roxo Premium (#A855F7)', desc: 'Roxo vibrante' },
  { value: '#FFFFFF', label: 'Branco (#FFFFFF)', desc: 'Faixa branca limpa' },
  { value: '#141414', label: 'Preto Fosco (#141414)', desc: 'Escuro minimalista' },
];

const PUBLIC_CARD_THEMES = {
  GOLD: { label: 'Ouro 24K (Preto + Dourado)', bg1: '#0B0B0D', bg2: '#17130A', accent: '#D4AF37', text: '#F8FAFC', muted: '#C8B98B' },
  DARK: { label: 'Dark Minimal (Grafite)', bg1: '#0F1115', bg2: '#1A1D24', accent: '#E2E8F0', text: '#FFFFFF', muted: '#94A3B8' },
  GREEN: { label: 'Emerald (Verde Aprovado)', bg1: '#09130E', bg2: '#0E2419', accent: '#22C55E', text: '#F0FDF4', muted: '#86EFAC' },
  BLUE: { label: 'Cyber Blue (Azul)', bg1: '#09101D', bg2: '#0F1F3A', accent: '#3B82F6', text: '#EFF6FF', muted: '#93C5FD' },
  PURPLE: { label: 'Violet (Roxo)', bg1: '#120B1D', bg2: '#211238', accent: '#A855F7', text: '#FAF5FF', muted: '#D8B4FE' },
};

const PUBLIC_MODES = [
  { value: 'CONTAINER', label: 'Container V2', desc: 'Card moderno com miniatura lateral do produto' },
  { value: 'EMBED', label: 'Embed Clássico', desc: 'Embed tradicional do Discord' },
  { value: 'IMAGE', label: 'Imagem (Card PNG)', desc: 'Gera um card visual em imagem personalizada' },
];

const STATUS_LABELS = {
  online: 'Online (Verde)',
  idle: 'Ausente (Amarelo)',
  dnd: 'Não Perturbe (Vermelho)',
  invisible: 'Invisível',
};

const ACTIVITY_LABELS = {
  PLAYING: 'Jogando',
  WATCHING: 'Assistindo',
  LISTENING: 'Ouvindo',
  COMPETING: 'Competindo em',
  CUSTOM: 'Personalizado',
};

const ACTIVITY_TYPE_MAP = {
  PLAYING: ActivityType.Playing,
  WATCHING: ActivityType.Watching,
  LISTENING: ActivityType.Listening,
  COMPETING: ActivityType.Competing,
  CUSTOM: ActivityType.Custom,
};

function getEmoji(key, fallback = '') {
  return (typeof emojis.get === 'function' ? emojis.get(key) : emojis[key]) || fallback;
}

const UI_EMOJI = {
  get ok() {
    return getEmoji('publish', getEmoji('check', '<:v_:1543470056304807938>'));
  },
  get edit() {
    return getEmoji('edit', '<:lapis:1582899627244523620>');
  },
  get back() {
    return getEmoji('back', '<:voltar:1582733673378218055>');
  },
  get error() {
    return getEmoji('error', '<:negative:1539069715413078106>');
  },
  get loading() {
    return getEmoji('loading', '<a:loading:1562856824267472906>');
  },
  get star() {
    return getEmoji('star', '<:75645star:1530945292667715666>');
  },
};

function safeEmoji(input) {
  if (!input) return undefined;
  return typeof emojis.toComponent === 'function' ? emojis.toComponent(input) : undefined;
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

function makeBackButton(customId = 'panel_nav:customizar', label = 'Voltar') {
  return makeButton({ customId, label, emoji: UI_EMOJI.back, style: ButtonStyle.Secondary });
}

function pairRows(buttons) {
  const list = buttons.filter(Boolean);
  const rows = [];
  for (let i = 0; i < list.length; i += 2) {
    rows.push(new ActionRowBuilder().addComponents(list.slice(i, i + 2)));
  }
  return rows;
}

function makeOption({ label, description = '', value, emoji = null, isDefault = false }) {
  const opt = new StringSelectMenuOptionBuilder()
    .setLabel(theme.truncate(label, 95))
    .setValue(String(value))
    .setDefault(Boolean(isDefault));
  if (description) opt.setDescription(theme.truncate(description, 95));
  const parsed = emoji ? safeEmoji(emoji) : undefined;
  if (parsed) opt.setEmoji(parsed);
  return opt;
}

function escapeXml(str) {
  return String(str || '')
    .replace(/<a?:[a-zA-Z0-9_]+:\d+>/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
    .trim();
}

function getOfficialFooter(extra = '') {
  const shield = getEmoji('shield', '<:escudo:1473536744954662965>');
  const storeName = getSetting('store_name', 'WW SENSI') || 'WW SENSI';
  return extra ? `${shield} ${storeName} • ${extra}` : `${shield} ${storeName}`;
}

// -------------------- SISTEMA DE CORES LATERAIS (QUALQUER EMBED) --------------------

function normalizeHexColor(input) {
  if (input === null || input === undefined) return null;
  const raw = String(input).trim().toUpperCase();
  if (!raw || ['OFF', 'NONE', 'NENHUMA', 'SEM', 'NEUTRO'].includes(raw)) return 'NONE';
  if (['DEFAULT', 'PADRAO', 'PADRÃO', 'RESET'].includes(raw)) return 'DEFAULT';
  const clean = raw.replace(/^#/, '');
  if (/^[0-9A-F]{6}$/.test(clean)) return `#${clean}`;
  return null;
}

function parseHexColor(input) {
  if (typeof input === 'number' && Number.isFinite(input)) return input;
  const norm = normalizeHexColor(input);
  if (!norm || norm === 'NONE' || norm === 'DEFAULT') return null;
  return parseInt(norm.slice(1), 16);
}

function getCustomColorMap() {
  const saved = getSettingJson('custom_embed_colors', {});
  return saved && typeof saved === 'object' ? { ...saved } : {};
}

function setAreaAccentColor(areaKey, rawValue) {
  const norm = normalizeHexColor(rawValue);
  if (!norm) throw new Error('Cor inválida. Informe um HEX válido (ex: `#D4AF37`), `OFF` ou `DEFAULT`.');
  const map = getCustomColorMap();
  if (norm === 'DEFAULT') {
    delete map[areaKey];
  } else {
    map[areaKey] = norm;
  }
  setSetting('custom_embed_colors', map);
  return norm;
}

function getAccentColor(areaKey, fallbackColor = null) {
  const map = getCustomColorMap();
  const specific = map[areaKey];

  if (specific === 'NONE') return null;
  if (specific) {
    const parsed = parseHexColor(specific);
    if (parsed !== null) return parsed;
  }

  if (areaKey !== 'global') {
    const globalVal = map.global;
    if (globalVal === 'NONE') return fallbackColor !== null ? parseHexColor(fallbackColor) : null;
    if (globalVal) {
      const parsedGlobal = parseHexColor(globalVal);
      if (parsedGlobal !== null) return parsedGlobal;
    }
  }

  return fallbackColor !== null && fallbackColor !== undefined ? parseHexColor(fallbackColor) : null;
}

function describeAreaColor(areaKey) {
  const map = getCustomColorMap();
  const specific = map[areaKey];
  if (specific === 'NONE') return 'Sem barra lateral (Neutro)';
  if (specific) return `\`${specific}\``;
  if (areaKey !== 'global' && map.global && map.global !== 'NONE') {
    return `Padrão (herdando Global \`${map.global}\`)`;
  }
  return 'Padrão do sistema';
}

// -------------------- CONFIGURAÇÕES DE MARCA / QR CODE --------------------

function getQrBrandConfig() {
  return {
    fgColor: getSetting('custom_qr_fg_color', '#000000') || '#000000',
    bgColor: getSetting('custom_qr_bg_color', '#FFFFFF') || '#FFFFFF',
    logoEnabled: getSettingBool('custom_qr_logo_enabled', true),
    logoUrl: String(getSetting('custom_qr_logo_url', '') || '').trim(),
  };
}

function getDefaultBrandLogoBuffer() {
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

async function fetchImageBufferFromUrl(url) {
  if (!url || !/^https?:\/\/\S+$/i.test(url.trim())) return null;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const res = await fetch(url.trim(), { signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) return null;
    const arr = await res.arrayBuffer();
    if (!arr || arr.byteLength === 0 || arr.byteLength > 8 * 1024 * 1024) return null;
    return Buffer.from(arr);
  } catch {
    return null;
  }
}

async function generateBrandedQrBuffer(pixText) {
  const cfg = getQrBrandConfig();
  const qrSize = 420;
  const fg = /^#[0-9A-F]{6}$/i.test(cfg.fgColor) ? cfg.fgColor : '#000000';
  const bg = /^#[0-9A-F]{6}$/i.test(cfg.bgColor) ? cfg.bgColor : '#FFFFFF';

  const baseQrBuffer = await QRCode.toBuffer(String(pixText || SAMPLE_QR_TEXT), {
    type: 'png',
    width: qrSize,
    margin: 2,
    errorCorrectionLevel: 'H',
    color: { dark: fg, light: bg },
  });

  if (!cfg.logoEnabled) return baseQrBuffer;

  let logoBuffer = null;
  if (cfg.logoUrl) {
    logoBuffer = await fetchImageBufferFromUrl(cfg.logoUrl);
  }
  if (!logoBuffer) {
    logoBuffer = getDefaultBrandLogoBuffer();
  }
  if (!logoBuffer) return baseQrBuffer;

  try {
    const sharp = require('sharp');
    const badgeSize = 104;
    const logoSize = 86;

    const badgeSvg = Buffer.from(
      `<svg width="${badgeSize}" height="${badgeSize}" xmlns="http://www.w3.org/2000/svg">` +
        `<rect x="0" y="0" width="${badgeSize}" height="${badgeSize}" rx="18" ry="18" fill="${bg}" stroke="${bg}" stroke-width="4"/>` +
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
    return baseQrBuffer;
  }
}

// -------------------- MODO DE PRODUTOS (V2 OU EMBED CLÁSSICO) --------------------

function getProductDisplayMode() {
  const raw = String(getSetting('custom_product_display_mode', 'V2') || 'V2').trim().toUpperCase();
  return raw === 'CLASSIC' ? 'CLASSIC' : 'V2';
}

// -------------------- FEEDBACK NA DM --------------------

function getFeedbackDmConfig() {
  const storeName = getSetting('store_name', 'WW SENSI') || 'WW SENSI';
  return {
    enabled: getSettingBool('custom_feedback_dm_enabled', true),
    title: getSetting('custom_feedback_dm_title', '⭐ Avalie seu atendimento') || '⭐ Avalie seu atendimento',
    body:
      getSetting(
        'custom_feedback_dm_body',
        'Seu ticket de **{category}** em **{server}** foi encerrado.\nComo foi o atendimento? Escolha uma nota de **1 a 5 estrelas.**'
      ) || '',
    footer:
      getSetting(
        'custom_feedback_dm_footer',
        'Depois de escolher a nota você pode deixar um comentário (opcional).'
      ) || '',
    starEmoji: getSetting('custom_feedback_dm_star_emoji', UI_EMOJI.star) || UI_EMOJI.star,
    storeName,
  };
}

// -------------------- PRESENÇA / PERFIL DO BOT --------------------

function getBotPresenceConfig() {
  return {
    status: String(getSetting('custom_bot_status', 'online') || 'online').toLowerCase(),
    activityType: String(getSetting('custom_bot_activity_type', 'WATCHING') || 'WATCHING').toUpperCase(),
    activityText: String(getSetting('custom_bot_activity_text', `${getSetting('store_name', 'WW SENSI')} • Loja Automática`) || '').trim(),
  };
}

function applySavedBotPresence(client) {
  if (!client?.user) return;
  try {
    const cfg = getBotPresenceConfig();
    const validStatus = ['online', 'idle', 'dnd', 'invisible'].includes(cfg.status) ? cfg.status : 'online';
    const actType = ACTIVITY_TYPE_MAP[cfg.activityType] ?? ActivityType.Watching;
    const activities = cfg.activityText
      ? [{ name: cfg.activityText, type: actType, ...(actType === ActivityType.Custom ? { state: cfg.activityText } : {}) }]
      : [];

    client.user.setPresence({
      status: validStatus,
      activities,
    });
  } catch (err) {
    console.warn('[CUSTOMIZER] Falha ao aplicar presença do bot:', err.message);
  }
}

// -------------------- LOG PÚBLICA DE COMPRA --------------------

function getPublicPurchaseLogConfig() {
  return {
    enabled: getSettingBool('custom_public_purchase_enabled', false),
    channelId: String(getSetting('custom_public_purchase_channel_id', '') || '').trim(),
    mode: String(getSetting('custom_public_purchase_mode', 'CONTAINER') || 'CONTAINER').toUpperCase(),
    themeKey: String(getSetting('custom_public_purchase_theme', 'GOLD') || 'GOLD').toUpperCase(),
    title:
      getSetting('custom_public_purchase_title', 'Nova Compra Aprovada') || 'Nova Compra Aprovada',
    description:
      getSetting(
        'custom_public_purchase_description',
        '{user} adquiriu **{product}** por `{price}` com entrega automática imediata!'
      ) || '',
    footer:
      getSetting('custom_public_purchase_footer', 'Obrigado pela preferência • {store}') || '',
  };
}

function resolvePurchasePlaceholders(template, data) {
  return String(template || '')
    .replace(/\{user\}/gi, data.userMention || '@Cliente')
    .replace(/\{username\}/gi, data.username || 'Cliente')
    .replace(/\{product\}/gi, data.productName || 'PACK 24K')
    .replace(/\{price\}/gi, data.priceText || 'R$ 19,90')
    .replace(/\{order_id\}/gi, data.orderId || 'PED-0001')
    .replace(/\{store\}/gi, data.storeName || 'WW SENSI');
}

async function generatePublicPurchaseCardBuffer(data, themeKey = 'GOLD') {
  const palette = PUBLIC_CARD_THEMES[themeKey] || PUBLIC_CARD_THEMES.GOLD;
  const storeText = escapeXml(data.storeName || 'WW SENSI').toUpperCase();
  const titleText = escapeXml(theme.truncate(data.title || 'NOVA COMPRA APROVADA', 34)).toUpperCase();
  const productText = escapeXml(theme.truncate(data.productName || 'PACK 24K', 36));
  const buyerText = escapeXml(theme.truncate(`Comprador: ${data.username || 'Cliente'}`, 40));
  const priceText = escapeXml(data.priceText || 'R$ 19,90');
  const footerText = escapeXml(theme.truncate(`Entrega Automática • #${data.orderId || 'PED-0001'}`, 46));

  const svg = `
<svg width="900" height="330" viewBox="0 0 900 330" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="bgGrad" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="${palette.bg1}"/>
      <stop offset="100%" stop-color="${palette.bg2}"/>
    </linearGradient>
  </defs>
  <rect x="0" y="0" width="900" height="330" rx="26" fill="url(#bgGrad)"/>
  <rect x="2" y="2" width="896" height="326" rx="25" fill="none" stroke="${palette.accent}" stroke-opacity="0.35" stroke-width="2"/>
  <rect x="0" y="28" width="10" height="274" rx="5" fill="${palette.accent}"/>

  <rect x="44" y="34" width="210" height="34" rx="17" fill="${palette.accent}" fill-opacity="0.16"/>
  <text x="64" y="56" font-family="DejaVu Sans, Arial, sans-serif" font-size="14" font-weight="700" fill="${palette.accent}" letter-spacing="1.5">${storeText}</text>

  <text x="44" y="114" font-family="DejaVu Sans, Arial, sans-serif" font-size="22" font-weight="700" fill="${palette.muted}">${titleText}</text>
  <text x="44" y="168" font-family="DejaVu Sans, Arial, sans-serif" font-size="38" font-weight="800" fill="${palette.text}">${productText}</text>
  <text x="44" y="216" font-family="DejaVu Sans, Arial, sans-serif" font-size="20" fill="${palette.muted}">${buyerText}</text>

  <rect x="44" y="246" width="220" height="50" rx="14" fill="${palette.accent}"/>
  <text x="154" y="279" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-size="24" font-weight="800" fill="#0B0B0D">${priceText}</text>

  <text x="286" y="278" font-family="DejaVu Sans, Arial, sans-serif" font-size="17" fill="${palette.muted}">${footerText}</text>
</svg>`.trim();

  try {
    const sharp = require('sharp');
    return await sharp(Buffer.from(svg)).png().toBuffer();
  } catch {
    return null;
  }
}

async function buildPublicPurchasePayload(data, { forceV2Preview = false } = {}) {
  const cfg = getPublicPurchaseLogConfig();
  const palette = PUBLIC_CARD_THEMES[cfg.themeKey] || PUBLIC_CARD_THEMES.GOLD;
  const resolvedTitle = emojis.resolveText(resolvePurchasePlaceholders(cfg.title, data));
  const resolvedDesc = emojis.resolveText(resolvePurchasePlaceholders(cfg.description, data));
  const resolvedFooter = emojis.resolveText(resolvePurchasePlaceholders(cfg.footer, data));
  const accent = getAccentColor('public_purchase', palette.accent);

  if (cfg.mode === 'IMAGE') {
    const imgBuf = await generatePublicPurchaseCardBuffer({ ...data, title: resolvedTitle }, cfg.themeKey);
    if (imgBuf) {
      const fileName = `compra_${Date.now()}.png`;
      const attachment = new AttachmentBuilder(imgBuf, { name: fileName });
      const container = new ContainerBuilder()
        .addMediaGalleryComponents(
          new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(`attachment://${fileName}`))
        )
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(resolvedDesc));

      if (accent !== null) container.setAccentColor(accent);
      if (resolvedFooter) {
        container
          .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
          .addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# ${resolvedFooter}`));
      }

      return {
        isV2: true,
        container,
        files: [attachment],
        payload: buildV2Payload(container, { files: [attachment] }),
      };
    }
  }

  if (cfg.mode === 'EMBED' && !forceV2Preview) {
    const embed = new EmbedBuilder()
      .setTitle(theme.truncate(resolvedTitle, 250))
      .setDescription(theme.truncate(resolvedDesc, 3500))
      .addFields(
        { name: 'Produto', value: data.productName || 'Produto', inline: true },
        { name: 'Valor', value: data.priceText || 'R$ 0,00', inline: true }
      )
      .setFooter({ text: theme.truncate(resolvedFooter || data.storeName || 'WW SENSI', 200) })
      .setTimestamp();

    if (accent !== null) embed.setColor(accent);
    if (data.thumbnailUrl) embed.setThumbnail(data.thumbnailUrl);

    return {
      isV2: false,
      embed,
      files: [],
      payload: { embeds: [embed] },
    };
  }

  const container = createContainer({
    color: accent,
    title: `${getEmoji('delivered', '<:pedidoentregue:1582187978262843422>')} ${resolvedTitle}`,
    subtitle: resolvedDesc,
    sections: [
      [
        '**Resumo da Compra:**',
        `-# Produto: **${data.productName}**`,
        `-# Valor: \`${data.priceText}\``,
        `-# Pedido: \`#${data.orderId}\``,
      ].join('\n'),
    ],
    thumbnailUrl: data.thumbnailUrl || null,
    footer: resolvedFooter || getOfficialFooter(),
  });

  return {
    isV2: true,
    container,
    files: [],
    payload: buildV2Payload(container),
  };
}

async function sendPublicPurchaseLog(client, order) {
  try {
    const cfg = getPublicPurchaseLogConfig();
    if (!cfg.enabled || !cfg.channelId || !client) return false;

    const channel = await client.channels.fetch(cfg.channelId).catch(() => null);
    if (!channel || !channel.isTextBased()) return false;

    const buyer = await client.users.fetch(order.discord_id).catch(() => null);
    const guildIcon = channel.guild?.iconURL?.({ extension: 'png', size: 256 }) || null;
    const rawBanner = String(order.product_banner_url || '').trim();
    const thumb = /^https?:\/\/\S+$/i.test(rawBanner) ? rawBanner : guildIcon;

    const built = await buildPublicPurchasePayload({
      userMention: `<@${order.discord_id}>`,
      username: buyer?.username || order.payer_name || 'Cliente',
      productName: order.product_name || 'Produto',
      priceText: theme.formatCurrency(order.amount_net_cents || 0),
      orderId: order.order_id,
      storeName: getSetting('store_name', 'WW SENSI'),
      thumbnailUrl: thumb,
    });

    await channel.send(built.payload);
    return true;
  } catch (err) {
    console.warn('[CUSTOMIZER] Falha ao enviar log pública de compra:', err.message);
    return false;
  }
}

// -------------------- VIEWS DA ABA CUSTOMIZAR --------------------

function buildCustomizerHomeView() {
  const storeName = getSetting('store_name', 'WW SENSI');
  const qrCfg = getQrBrandConfig();
  const pubCfg = getPublicPurchaseLogConfig();
  const prodMode = getProductDisplayMode();
  const fbCfg = getFeedbackDmConfig();
  const botCfg = getBotPresenceConfig();
  const colorMap = getCustomColorMap();
  const customColorsCount = Object.keys(colorMap).length;

  const summary = [
    '**Resumo Atual:**',
    `-# Cores personalizadas: **${customColorsCount}** área(s) • Global: ${describeAreaColor('global')}`,
    `-# Status do Bot: **${STATUS_LABELS[botCfg.status] || botCfg.status}** (${botCfg.activityText || 'Sem atividade'})`,
    `-# QR Code: \`${qrCfg.fgColor}\` / \`${qrCfg.bgColor}\` • Logo: **${qrCfg.logoEnabled ? 'ON' : 'OFF'}**`,
    `-# Log Pública de Compra: **${pubCfg.enabled ? 'ON' : 'OFF'}** (${pubCfg.mode} • ${pubCfg.channelId ? `<#${pubCfg.channelId}>` : 'Sem canal'})`,
    `-# Vitrine de Produtos: **${prodMode === 'CLASSIC' ? 'Embed Clássico' : 'Container V2'}**`,
    `-# Feedback na DM: **${fbCfg.enabled ? 'ON' : 'OFF'}**`,
  ].join('\n');

  const menu = new StringSelectMenuBuilder()
    .setCustomId('panel_cust_menu')
    .setPlaceholder('Selecione o que deseja personalizar')
    .addOptions([
      makeOption({ label: 'Editar Cores das Embeds', description: 'Altere as cores utilizadas nas embeds do bot', value: 'cores', emoji: UI_EMOJI.edit }),
      makeOption({ label: 'Personalizar Bot', description: 'Nickname, avatar, banner e status do bot', value: 'bot', emoji: getEmoji('ai') }),
      makeOption({ label: 'Marca', description: 'Customize o QR Code da sua marca', value: 'marca', emoji: getEmoji('qrcode') }),
      makeOption({ label: 'Mensagem de Compra (Log Pública)', description: 'Embed, Container ou Imagem + tema do card', value: 'public_purchase', emoji: getEmoji('notify') }),
      makeOption({ label: 'Mensagens de Produtos (V2)', description: 'Alternar entre Container V2 e Embed clássico para produtos', value: 'product_mode', emoji: getEmoji('products') }),
      makeOption({ label: 'Mensagem de Feedback (DM)', description: 'Customize a mensagem de feedback enviada na DM', value: 'feedback_dm', emoji: getEmoji('chats') }),
    ]);

  const container = createContainer({
    color: getAccentColor('global', null),
    title: `${getEmoji('config')} Customizar — ${storeName}`,
    subtitle: 'Selecione abaixo a área que deseja personalizar com prévia ao vivo.',
    sections: [summary],
    footer: getOfficialFooter('Alterações salvas imediatamente no banco'),
  });

  return withOutsideRows(container, [
    new ActionRowBuilder().addComponents(menu),
    new ActionRowBuilder().addComponents(makeBackButton('panel_nav:home')),
  ]);
}

function buildColorsView(selectedArea = 'global') {
  const areaObj = COLOR_AREAS.find((a) => a.key === selectedArea) || COLOR_AREAS[0];
  const liveColor = getAccentColor(areaObj.key, null);
  const currentMap = getCustomColorMap();
  const currentRaw = currentMap[areaObj.key] || 'DEFAULT';

  const previewContainer = createContainer({
    color: liveColor,
    title: `${UI_EMOJI.edit} Prévia — ${areaObj.label}`,
    subtitle: areaObj.desc,
    sections: [
      [
        '**Configuração da Faixa Lateral:**',
        `-# Área selecionada: **${areaObj.label}**`,
        `-# Cor atual: ${describeAreaColor(areaObj.key)}`,
        '-# A barra lateral esquerda deste card já mostra exatamente a cor aplicada.',
      ].join('\n'),
    ],
    footer: getOfficialFooter('Escolha uma cor pronta abaixo ou digite qualquer #HEX'),
  });

  const areaSelect = new StringSelectMenuBuilder()
    .setCustomId('panel_cust_color_area')
    .setPlaceholder(`Área: ${areaObj.label}`)
    .addOptions(
      COLOR_AREAS.map((a) =>
        makeOption({
          label: a.label,
          description: `${a.desc.slice(0, 60)}`,
          value: a.key,
          emoji: UI_EMOJI.edit,
          isDefault: a.key === areaObj.key,
        })
      )
    );

  const presetSelect = new StringSelectMenuBuilder()
    .setCustomId(`panel_cust_color_preset:${areaObj.key}`)
    .setPlaceholder('Escolher cor pronta para esta área')
    .addOptions(
      COLOR_PRESETS.map((p) =>
        makeOption({
          label: p.label,
          description: p.desc,
          value: p.value,
          isDefault: currentRaw === p.value,
        })
      )
    );

  return withOutsideRows(previewContainer, [
    new ActionRowBuilder().addComponents(areaSelect),
    new ActionRowBuilder().addComponents(presetSelect),
    ...pairRows([
      makeButton({ customId: `panel_cust_color_hex:${areaObj.key}`, label: 'Cor Personalizada (HEX)', emoji: UI_EMOJI.edit, style: ButtonStyle.Primary }),
      makeButton({ customId: 'panel_cust_color_reset_all', label: 'Resetar Cores', emoji: UI_EMOJI.error, style: ButtonStyle.Danger }),
      makeBackButton('panel_nav:customizar'),
    ]),
  ]);
}

function buildBotProfileView(interaction) {
  const cfg = getBotPresenceConfig();
  const botUser = interaction.client.user;
  const me = interaction.guild?.members?.me;
  const avatarUrl = botUser?.displayAvatarURL?.({ extension: 'png', size: 256 }) || null;
  const currentNick = me?.nickname || botUser?.username || 'Bot';

  const container = createContainer({
    color: getAccentColor('global', null),
    title: `${getEmoji('ai')} Personalizar Bot`,
    subtitle: 'Prévia do perfil e presença atual do bot neste servidor.',
    sections: [
      [
        '**Perfil Atual:**',
        `-# Apelido no servidor: **${currentNick}**`,
        `-# Tag global: \`${botUser?.tag || 'Bot'}\``,
        `-# Status: **${STATUS_LABELS[cfg.status] || cfg.status}**`,
        `-# Atividade: **${ACTIVITY_LABELS[cfg.activityType] || cfg.activityType}** ${cfg.activityText ? `\`${cfg.activityText}\`` : '*(vazia)*'}`,
      ].join('\n'),
    ],
    thumbnailUrl: avatarUrl,
    footer: getOfficialFooter('Avatar e banner seguem o limite de taxa do Discord'),
  });

  return withOutsideRows(
    container,
    pairRows([
      makeButton({ customId: 'panel_cust_bot_profile_modal', label: 'Editar Perfil', emoji: UI_EMOJI.edit, style: ButtonStyle.Primary }),
      makeButton({ customId: 'panel_cust_bot_status_modal', label: 'Editar Status', emoji: UI_EMOJI.edit, style: ButtonStyle.Primary }),
      makeButton({ customId: 'panel_cust_bot_clear_banner', label: 'Remover Banner', emoji: UI_EMOJI.error, style: ButtonStyle.Secondary }),
      makeBackButton('panel_nav:customizar'),
    ])
  );
}

async function buildBrandQrViewPayload() {
  const cfg = getQrBrandConfig();
  const qrBuffer = await generateBrandedQrBuffer(SAMPLE_QR_TEXT);
  const fileName = `qr_preview_${Date.now()}.png`;
  const attachment = new AttachmentBuilder(qrBuffer, { name: fileName });

  const container = new ContainerBuilder()
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `### ${getEmoji('qrcode')} Marca — QR Code Pix\nPrévia em tempo real do QR Code gerado nos carrinhos.`
      )
    )
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        [
          '**Configuração Atual:**',
          `-# Cor dos módulos: \`${cfg.fgColor}\` • Fundo: \`${cfg.bgColor}\``,
          `-# Logo no centro: **${cfg.logoEnabled ? 'Ativada' : 'Desativada'}**`,
          `-# Origem da logo: ${cfg.logoUrl ? 'URL personalizada' : 'Logo padrão da loja (brandAssets)'}`,
        ].join('\n')
      )
    )
    .addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(`attachment://${fileName}`))
    )
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# ${getOfficialFooter()}`));

  const accent = getAccentColor('cart', null);
  if (accent !== null) container.setAccentColor(accent);

  const rows = pairRows([
    makeButton({ customId: 'panel_cust_qr_modal', label: 'Editar Cores e Logo', emoji: UI_EMOJI.edit, style: ButtonStyle.Primary }),
    makeButton({
      customId: 'panel_cust_qr_toggle_logo',
      label: `Logo Centro: ${cfg.logoEnabled ? 'ON' : 'OFF'}`,
      emoji: cfg.logoEnabled ? UI_EMOJI.ok : UI_EMOJI.error,
      style: cfg.logoEnabled ? ButtonStyle.Success : ButtonStyle.Secondary,
    }),
    makeButton({ customId: 'panel_cust_qr_reset', label: 'Restaurar Padrão', emoji: UI_EMOJI.error, style: ButtonStyle.Secondary }),
    makeBackButton('panel_nav:customizar'),
  ]);

  return buildV2UpdatePayload(withOutsideRows(container, rows), { files: [attachment] });
}

async function buildPublicPurchaseViewPayload(interaction) {
  const cfg = getPublicPurchaseLogConfig();
  const guildIcon = interaction.guild?.iconURL?.({ extension: 'png', size: 256 }) || null;
  const sampleData = {
    userMention: `<@${interaction.user.id}>`,
    username: interaction.user.username,
    productName: 'PACK 24K',
    priceText: 'R$ 19,90',
    orderId: 'PED-TESTE-01',
    storeName: getSetting('store_name', 'WW SENSI'),
    thumbnailUrl: guildIcon,
  };

  const built = await buildPublicPurchasePayload(sampleData, { forceV2Preview: true });

  const statusLine = [
    `**Status:** ${cfg.enabled ? 'Ativado' : 'Desativado'} • **Canal:** ${cfg.channelId ? `<#${cfg.channelId}>` : 'Não definido'}`,
    `**Formato:** ${cfg.mode} • **Tema do Card:** ${PUBLIC_CARD_THEMES[cfg.themeKey]?.label || cfg.themeKey}`,
    cfg.mode === 'EMBED' ? '-# Prévia acima em V2. Clique em **Enviar Teste** para ver o Embed Clássico real.' : '',
  ]
    .filter(Boolean)
    .join('\n');

  built.container
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(statusLine));

  const chSelect = new ChannelSelectMenuBuilder()
    .setCustomId('panel_cust_pub_channel')
    .setPlaceholder('Selecionar canal da Log Pública de Compras')
    .setChannelTypes([ChannelType.GuildText, ChannelType.GuildAnnouncement]);

  const modeSelect = new StringSelectMenuBuilder()
    .setCustomId('panel_cust_pub_mode')
    .setPlaceholder(`Formato: ${cfg.mode}`)
    .addOptions(
      PUBLIC_MODES.map((m) =>
        makeOption({
          label: `Formato: ${m.label}`,
          description: m.desc,
          value: m.value,
          isDefault: cfg.mode === m.value,
        })
      )
    );

  const themeSelect = new StringSelectMenuBuilder()
    .setCustomId('panel_cust_pub_theme')
    .setPlaceholder(`Tema do Card: ${PUBLIC_CARD_THEMES[cfg.themeKey]?.label || cfg.themeKey}`)
    .addOptions(
      Object.entries(PUBLIC_CARD_THEMES).map(([k, v]) =>
        makeOption({
          label: `Tema: ${v.label}`,
          description: `Destaque ${v.accent}`,
          value: k,
          isDefault: cfg.themeKey === k,
        })
      )
    );

  const rows = [
    new ActionRowBuilder().addComponents(chSelect),
    new ActionRowBuilder().addComponents(modeSelect),
    new ActionRowBuilder().addComponents(themeSelect),
    ...pairRows([
      makeButton({
        customId: 'panel_cust_pub_toggle',
        label: `Log Pública: ${cfg.enabled ? 'ON' : 'OFF'}`,
        emoji: cfg.enabled ? UI_EMOJI.ok : UI_EMOJI.error,
        style: cfg.enabled ? ButtonStyle.Success : ButtonStyle.Secondary,
      }),
      makeButton({ customId: 'panel_cust_pub_modal', label: 'Editar Textos', emoji: UI_EMOJI.edit, style: ButtonStyle.Primary }),
      makeButton({ customId: 'panel_cust_pub_test', label: 'Enviar Teste', emoji: UI_EMOJI.ok, style: ButtonStyle.Success }),
      makeBackButton('panel_nav:customizar'),
    ]),
  ];

  return buildV2UpdatePayload(withOutsideRows(built.container, rows), { files: built.files || [] });
}

function buildProductModeView() {
  const mode = getProductDisplayMode();
  const isV2 = mode === 'V2';
  const salesService = require('./salesService');
  const cartHandler = require('./cartHandler');

  const activeProducts = salesService.listProducts(true);
  let sampleProd = null;
  if (activeProducts.length > 0) {
    sampleProd = salesService.getProductWithVariations(activeProducts[0].id);
  }
  if (!sampleProd) {
    sampleProd = {
      id: 0,
      name: 'PACK 24K',
      description: 'Configuração completa com entrega automática imediata após a confirmação do pagamento.',
      banner_url: null,
      preview_url: null,
      auto_delivery: 1,
      variations: [{ id: 0, name: 'Acesso Completo', price_cents: 1990, stock_type: 'UNITARIO', stock: { available: 12, label: '12 unidade(s)' } }],
    };
  }

  let previewContainer;
  if (isV2 && typeof cartHandler.buildProductPanelContainer === 'function') {
    previewContainer = cartHandler.buildProductPanelContainer(sampleProd, { preview: true });
    previewContainer
      .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          '-# **Modo Atual: Container V2** (botões integrados ao card com visual moderno).'
        )
      );
  } else {
    previewContainer = createContainer({
      color: getAccentColor('product_panel', theme.colors.primary),
      title: `${getEmoji('products')} Modo Atual: Embed Clássico`,
      subtitle: 'As vitrines publicadas usarão o Embed tradicional do Discord com botões abaixo do card.',
      sections: [
        [
          '**Prévia do Formato Clássico:**',
          `-# Produto exemplo: **${sampleProd.name}**`,
          `-# Preço: \`${theme.formatCurrency(sampleProd.variations?.[0]?.price_cents || 1990)}\``,
          '-# Clique em **Ver Prévia Real** abaixo para renderizar o Embed Clássico exato.',
        ].join('\n'),
      ],
      footer: getOfficialFooter('Nota: ao trocar entre V2 e Clássico, republique vitrines já postadas'),
    });
  }

  return withOutsideRows(
    previewContainer,
    pairRows([
      makeButton({
        customId: 'panel_cust_prod_mode_toggle',
        label: isV2 ? 'Usar Embed Clássico' : 'Usar Container V2',
        emoji: UI_EMOJI.edit,
        style: ButtonStyle.Primary,
      }),
      makeButton({
        customId: 'panel_cust_prod_mode_preview',
        label: 'Ver Prévia Real',
        emoji: UI_EMOJI.ok,
        style: ButtonStyle.Success,
      }),
      makeBackButton('panel_nav:customizar'),
    ])
  );
}

function buildFeedbackDmView(interaction) {
  const cfg = getFeedbackDmConfig();
  const ticketService = require('./ticketService');
  const serverName = interaction.guild?.name || cfg.storeName;

  const sampleTicket = {
    ticket_id: 'TKT-0001',
    category_label: 'Suporte Técnico',
  };

  const previewContainer =
    typeof ticketService.buildTicketRatingDmContainer === 'function'
      ? ticketService.buildTicketRatingDmContainer({ ticket: sampleTicket, serverName, preview: true })
      : createContainer({ title: cfg.title, sections: [cfg.body], footer: cfg.footer });

  previewContainer
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `-# **Status do envio na DM:** ${cfg.enabled ? 'Ativado' : 'Desativado'} • Placeholders: \`{category}\`, \`{server}\`, \`{ticket_id}\``
      )
    );

  return withOutsideRows(
    previewContainer,
    pairRows([
      makeButton({
        customId: 'panel_cust_fb_toggle',
        label: `DM Feedback: ${cfg.enabled ? 'ON' : 'OFF'}`,
        emoji: cfg.enabled ? UI_EMOJI.ok : UI_EMOJI.error,
        style: cfg.enabled ? ButtonStyle.Success : ButtonStyle.Secondary,
      }),
      makeButton({ customId: 'panel_cust_fb_modal', label: 'Editar Mensagem', emoji: UI_EMOJI.edit, style: ButtonStyle.Primary }),
      makeButton({ customId: 'panel_cust_fb_reset', label: 'Restaurar Padrão', emoji: UI_EMOJI.error, style: ButtonStyle.Secondary }),
      makeBackButton('panel_nav:customizar'),
    ])
  );
}

// -------------------- ROTEADOR DE INTERAÇÕES (panel_cust_*) --------------------

async function handleCustomizerInteraction(interaction) {
  const customId = interaction.customId || '';
  if (!customId.startsWith('panel_cust_')) return false;

  // Menu principal da aba Customizar
  if (interaction.isStringSelectMenu() && customId === 'panel_cust_menu') {
    const selected = interaction.values[0];
    if (selected === 'cores') {
      await interaction.update(buildV2UpdatePayload(buildColorsView('global')));
      return true;
    }
    if (selected === 'bot') {
      await interaction.update(buildV2UpdatePayload(buildBotProfileView(interaction)));
      return true;
    }
    if (selected === 'marca') {
      await interaction.deferUpdate();
      const payload = await buildBrandQrViewPayload();
      await interaction.editReply(stripFlags(payload));
      return true;
    }
    if (selected === 'public_purchase') {
      await interaction.deferUpdate();
      const payload = await buildPublicPurchaseViewPayload(interaction);
      await interaction.editReply(stripFlags(payload));
      return true;
    }
    if (selected === 'product_mode') {
      await interaction.update(buildV2UpdatePayload(buildProductModeView()));
      return true;
    }
    if (selected === 'feedback_dm') {
      await interaction.update(buildV2UpdatePayload(buildFeedbackDmView(interaction)));
      return true;
    }
  }

  // ---- 1. CORES DAS EMBEDS ----
  if (interaction.isStringSelectMenu() && customId === 'panel_cust_color_area') {
    await interaction.update(buildV2UpdatePayload(buildColorsView(interaction.values[0])));
    return true;
  }

  if (interaction.isStringSelectMenu() && customId.startsWith('panel_cust_color_preset:')) {
    const areaKey = customId.split(':')[1];
    setAreaAccentColor(areaKey, interaction.values[0]);
    await interaction.update(buildV2UpdatePayload(buildColorsView(areaKey)));
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_cust_color_hex:')) {
    const areaKey = customId.split(':')[1];
    const current = getCustomColorMap()[areaKey] || '';
    const modal = new ModalBuilder()
      .setCustomId(`panel_cust_color_modal:${areaKey}`)
      .setTitle('Cor Personalizada (HEX)');
    modal.addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('hex')
          .setLabel('Código HEX, OFF (sem cor) ou DEFAULT')
          .setPlaceholder('#D4AF37')
          .setValue(current)
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
      )
    );
    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && customId.startsWith('panel_cust_color_modal:')) {
    const areaKey = customId.split(':')[1];
    try {
      const saved = setAreaAccentColor(areaKey, interaction.fields.getTextInputValue('hex'));
      await interaction.reply(
        buildStatusPayload({
          type: 'success',
          title: `${UI_EMOJI.ok} Cor Atualizada`,
          message: `Área **${areaKey}** definida para \`${saved}\`.`,
          actionRows: [new ActionRowBuilder().addComponents(makeBackButton(`panel_cust_go_color:${areaKey}`))],
          ephemeral: true,
        })
      );
    } catch (err) {
      await interaction.reply(
        buildStatusPayload({
          type: 'danger',
          title: `${UI_EMOJI.error} Cor Inválida`,
          message: translateError(err),
          ephemeral: true,
        })
      );
    }
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_cust_go_color:')) {
    const areaKey = customId.split(':')[1];
    await interaction.update(buildV2UpdatePayload(buildColorsView(areaKey)));
    return true;
  }

  if (interaction.isButton() && customId === 'panel_cust_color_reset_all') {
    setSetting('custom_embed_colors', {});
    await interaction.update(buildV2UpdatePayload(buildColorsView('global')));
    return true;
  }

  // ---- 2. PERSONALIZAR BOT ----
  if (interaction.isButton() && customId === 'panel_cust_bot_profile_modal') {
    const me = interaction.guild?.members?.me;
    const modal = new ModalBuilder().setCustomId('panel_cust_bot_profile_submit').setTitle('Personalizar Perfil do Bot');
    modal.addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('nickname')
          .setLabel('Apelido no servidor (deixe vazio p/ manter)')
          .setValue(me?.nickname || '')
          .setStyle(TextInputStyle.Short)
          .setRequired(false)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('avatar_url')
          .setLabel('URL do novo Avatar (opcional)')
          .setPlaceholder('https://.../avatar.png')
          .setStyle(TextInputStyle.Short)
          .setRequired(false)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('banner_url')
          .setLabel('URL do novo Banner (opcional)')
          .setPlaceholder('https://.../banner.png')
          .setStyle(TextInputStyle.Short)
          .setRequired(false)
      )
    );
    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && customId === 'panel_cust_bot_profile_submit') {
    await interaction.reply(buildLoadingPayload('Aplicando alterações no perfil do bot...'));
    const nickname = interaction.fields.getTextInputValue('nickname').trim();
    const avatarUrl = interaction.fields.getTextInputValue('avatar_url').trim();
    const bannerUrl = interaction.fields.getTextInputValue('banner_url').trim();
    const results = [];

    try {
      if (nickname && interaction.guild?.members?.me) {
        await interaction.guild.members.me.setNickname(nickname);
        results.push(`-# Apelido alterado para **${nickname}**`);
      }

      if (avatarUrl) {
        const buf = await fetchImageBufferFromUrl(avatarUrl);
        if (!buf) throw new Error('Não foi possível baixar a imagem do Avatar.');
        await interaction.client.user.setAvatar(buf);
        results.push('-# Avatar atualizado com sucesso');
      }

      if (bannerUrl) {
        const buf = await fetchImageBufferFromUrl(bannerUrl);
        if (!buf) throw new Error('Não foi possível baixar a imagem do Banner.');
        if (typeof interaction.client.user.setBanner === 'function') {
          await interaction.client.user.setBanner(buf);
        } else {
          const dataUri = `data:image/png;base64,${buf.toString('base64')}`;
          await interaction.client.rest.patch(Routes.user('@me'), { body: { banner: dataUri } });
        }
        results.push('-# Banner atualizado com sucesso');
      }

      await interaction.editReply(
        stripFlags(
          buildStatusPayload({
            type: 'success',
            title: `${UI_EMOJI.ok} Perfil do Bot Atualizado`,
            message: results.length ? results.join('\n') : 'Nenhum campo foi preenchido para alteração.',
            actionRows: [new ActionRowBuilder().addComponents(makeBackButton('panel_cust_go_bot'))],
            ephemeral: true,
          })
        )
      );
    } catch (err) {
      await interaction.editReply(
        stripFlags(
          buildStatusPayload({
            type: 'danger',
            title: `${UI_EMOJI.error} Erro ao Atualizar Perfil`,
            message: translateError(err),
            actionRows: [new ActionRowBuilder().addComponents(makeBackButton('panel_cust_go_bot'))],
            ephemeral: true,
          })
        )
      );
    }
    return true;
  }

  if (interaction.isButton() && customId === 'panel_cust_bot_status_modal') {
    const cfg = getBotPresenceConfig();
    const modal = new ModalBuilder().setCustomId('panel_cust_bot_status_submit').setTitle('Editar Status do Bot');
    modal.addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('status')
          .setLabel('Status: online, idle, dnd ou invisible')
          .setValue(cfg.status)
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('activity_type')
          .setLabel('Tipo: PLAYING, WATCHING, LISTENING, CUSTOM')
          .setValue(cfg.activityType)
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('activity_text')
          .setLabel('Texto do status (vazio = nenhum)')
          .setValue(cfg.activityText)
          .setStyle(TextInputStyle.Short)
          .setRequired(false)
      )
    );
    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && customId === 'panel_cust_bot_status_submit') {
    const status = interaction.fields.getTextInputValue('status').trim().toLowerCase();
    const activityType = interaction.fields.getTextInputValue('activity_type').trim().toUpperCase();
    const activityText = interaction.fields.getTextInputValue('activity_text').trim();

    if (!['online', 'idle', 'dnd', 'invisible'].includes(status)) {
      await interaction.reply(
        buildStatusPayload({
          type: 'danger',
          title: `${UI_EMOJI.error} Status Inválido`,
          message: 'Use exatamente: `online`, `idle`, `dnd` ou `invisible`.',
          ephemeral: true,
        })
      );
      return true;
    }

    if (!ACTIVITY_TYPE_MAP[activityType]) {
      await interaction.reply(
        buildStatusPayload({
          type: 'danger',
          title: `${UI_EMOJI.error} Tipo Inválido`,
          message: 'Use: `PLAYING`, `WATCHING`, `LISTENING`, `COMPETING` ou `CUSTOM`.',
          ephemeral: true,
        })
      );
      return true;
    }

    setSetting('custom_bot_status', status);
    setSetting('custom_bot_activity_type', activityType);
    setSetting('custom_bot_activity_text', activityText);
    applySavedBotPresence(interaction.client);

    await interaction.reply(
      buildStatusPayload({
        type: 'success',
        title: `${UI_EMOJI.ok} Status Aplicado`,
        message: `Presença alterada para **${STATUS_LABELS[status]}** (${activityText || 'Sem texto'}).`,
        actionRows: [new ActionRowBuilder().addComponents(makeBackButton('panel_cust_go_bot'))],
        ephemeral: true,
      })
    );
    return true;
  }

  if (interaction.isButton() && customId === 'panel_cust_bot_clear_banner') {
    await interaction.reply(buildLoadingPayload('Removendo banner do bot...'));
    try {
      if (typeof interaction.client.user.setBanner === 'function') {
        await interaction.client.user.setBanner(null);
      } else {
        await interaction.client.rest.patch(Routes.user('@me'), { body: { banner: null } });
      }
      await interaction.editReply(
        stripFlags(
          buildStatusPayload({
            type: 'success',
            title: `${UI_EMOJI.ok} Banner Removido`,
            message: 'O banner do bot foi removido com sucesso.',
            actionRows: [new ActionRowBuilder().addComponents(makeBackButton('panel_cust_go_bot'))],
            ephemeral: true,
          })
        )
      );
    } catch (err) {
      await interaction.editReply(
        stripFlags(
          buildStatusPayload({
            type: 'danger',
            title: `${UI_EMOJI.error} Erro`,
            message: translateError(err),
            ephemeral: true,
          })
        )
      );
    }
    return true;
  }

  if (interaction.isButton() && customId === 'panel_cust_go_bot') {
    await interaction.update(buildV2UpdatePayload(buildBotProfileView(interaction)));
    return true;
  }

  // ---- 3. MARCA / QR CODE ----
  if (interaction.isButton() && customId === 'panel_cust_qr_toggle_logo') {
    const next = !getQrBrandConfig().logoEnabled;
    setSetting('custom_qr_logo_enabled', next ? 'true' : 'false');
    await interaction.deferUpdate();
    await interaction.editReply(stripFlags(await buildBrandQrViewPayload()));
    return true;
  }

  if (interaction.isButton() && customId === 'panel_cust_qr_reset') {
    setSetting('custom_qr_fg_color', '#000000');
    setSetting('custom_qr_bg_color', '#FFFFFF');
    setSetting('custom_qr_logo_enabled', 'true');
    setSetting('custom_qr_logo_url', '');
    await interaction.deferUpdate();
    await interaction.editReply(stripFlags(await buildBrandQrViewPayload()));
    return true;
  }

  if (interaction.isButton() && customId === 'panel_cust_qr_modal') {
    const cfg = getQrBrandConfig();
    const modal = new ModalBuilder().setCustomId('panel_cust_qr_submit').setTitle('Customizar QR Code');
    modal.addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('fg_color')
          .setLabel('Cor do QR Code em HEX (ex: #000000)')
          .setValue(cfg.fgColor)
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('bg_color')
          .setLabel('Cor do fundo em HEX (ex: #FFFFFF)')
          .setValue(cfg.bgColor)
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('logo_url')
          .setLabel('URL da logo central (vazio = padrão)')
          .setPlaceholder('https://.../logo.png')
          .setValue(cfg.logoUrl)
          .setStyle(TextInputStyle.Short)
          .setRequired(false)
      )
    );
    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && customId === 'panel_cust_qr_submit') {
    const fg = normalizeHexColor(interaction.fields.getTextInputValue('fg_color'));
    const bg = normalizeHexColor(interaction.fields.getTextInputValue('bg_color'));
    const logoUrl = interaction.fields.getTextInputValue('logo_url').trim();

    if (!fg || !fg.startsWith('#') || !bg || !bg.startsWith('#')) {
      await interaction.reply(
        buildStatusPayload({
          type: 'danger',
          title: `${UI_EMOJI.error} Cor Inválida`,
          message: 'Use códigos HEX completos de 6 dígitos (ex: `#000000` e `#FFFFFF`).',
          ephemeral: true,
        })
      );
      return true;
    }

    setSetting('custom_qr_fg_color', fg);
    setSetting('custom_qr_bg_color', bg);
    setSetting('custom_qr_logo_url', logoUrl);

    await interaction.reply(
      buildStatusPayload({
        type: 'success',
        title: `${UI_EMOJI.ok} QR Code Atualizado`,
        message: `Cores salvas: \`${fg}\` sobre \`${bg}\`.`,
        actionRows: [new ActionRowBuilder().addComponents(makeBackButton('panel_cust_go_qr'))],
        ephemeral: true,
      })
    );
    return true;
  }

  if (interaction.isButton() && customId === 'panel_cust_go_qr') {
    await interaction.deferUpdate();
    await interaction.editReply(stripFlags(await buildBrandQrViewPayload()));
    return true;
  }

  // ---- 4. MENSAGEM DE COMPRA (LOG PÚBLICA) ----
  if (interaction.isChannelSelectMenu() && customId === 'panel_cust_pub_channel') {
    setSetting('custom_public_purchase_channel_id', interaction.values[0]);
    await interaction.deferUpdate();
    await interaction.editReply(stripFlags(await buildPublicPurchaseViewPayload(interaction)));
    return true;
  }

  if (interaction.isStringSelectMenu() && customId === 'panel_cust_pub_mode') {
    setSetting('custom_public_purchase_mode', interaction.values[0]);
    await interaction.deferUpdate();
    await interaction.editReply(stripFlags(await buildPublicPurchaseViewPayload(interaction)));
    return true;
  }

  if (interaction.isStringSelectMenu() && customId === 'panel_cust_pub_theme') {
    setSetting('custom_public_purchase_theme', interaction.values[0]);
    await interaction.deferUpdate();
    await interaction.editReply(stripFlags(await buildPublicPurchaseViewPayload(interaction)));
    return true;
  }

  if (interaction.isButton() && customId === 'panel_cust_pub_toggle') {
    const next = !getPublicPurchaseLogConfig().enabled;
    setSetting('custom_public_purchase_enabled', next ? 'true' : 'false');
    await interaction.deferUpdate();
    await interaction.editReply(stripFlags(await buildPublicPurchaseViewPayload(interaction)));
    return true;
  }

  if (interaction.isButton() && customId === 'panel_cust_pub_modal') {
    const cfg = getPublicPurchaseLogConfig();
    const modal = new ModalBuilder().setCustomId('panel_cust_pub_submit').setTitle('Editar Log Pública de Compra');
    modal.addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('title')
          .setLabel('Título do Card')
          .setValue(cfg.title)
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('description')
          .setLabel('Texto ({user}, {product}, {price}, {order_id})')
          .setValue(cfg.description)
          .setStyle(TextInputStyle.Paragraph)
          .setRequired(true)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('footer')
          .setLabel('Rodapé (use {store})')
          .setValue(cfg.footer)
          .setStyle(TextInputStyle.Short)
          .setRequired(false)
      )
    );
    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && customId === 'panel_cust_pub_submit') {
    const title = interaction.fields.getTextInputValue('title').trim();
    const desc = interaction.fields.getTextInputValue('description').trim();
    const footer = interaction.fields.getTextInputValue('footer').trim();
    if (typeof emojis.learnFromText === 'function') {
      emojis.learnFromText(`${title} ${desc} ${footer}`);
    }
    setSetting('custom_public_purchase_title', title);
    setSetting('custom_public_purchase_description', desc);
    setSetting('custom_public_purchase_footer', footer);

    await interaction.reply(
      buildStatusPayload({
        type: 'success',
        title: `${UI_EMOJI.ok} Log Pública Atualizada`,
        message: 'Textos salvos com sucesso.',
        actionRows: [new ActionRowBuilder().addComponents(makeBackButton('panel_cust_go_pub'))],
        ephemeral: true,
      })
    );
    return true;
  }

  if (interaction.isButton() && customId === 'panel_cust_go_pub') {
    await interaction.deferUpdate();
    await interaction.editReply(stripFlags(await buildPublicPurchaseViewPayload(interaction)));
    return true;
  }

  if (interaction.isButton() && customId === 'panel_cust_pub_test') {
    await interaction.reply(buildLoadingPayload('Gerando teste da Log Pública...'));
    const cfg = getPublicPurchaseLogConfig();
    const targetChannel = cfg.channelId
      ? await interaction.client.channels.fetch(cfg.channelId).catch(() => null)
      : interaction.channel;

    const built = await buildPublicPurchasePayload({
      userMention: `<@${interaction.user.id}>`,
      username: interaction.user.username,
      productName: 'PACK 24K',
      priceText: 'R$ 19,90',
      orderId: 'PED-TESTE-01',
      storeName: getSetting('store_name', 'WW SENSI'),
      thumbnailUrl: interaction.guild?.iconURL?.({ extension: 'png', size: 256 }) || null,
    });

    if (targetChannel && targetChannel.isTextBased()) {
      const sent = await targetChannel.send(built.payload);
      const url = `https://discord.com/channels/${interaction.guildId}/${targetChannel.id}/${sent.id}`;
      await interaction.editReply(
        stripFlags(
          buildStatusPayload({
            type: 'success',
            title: `${UI_EMOJI.ok} Teste Enviado`,
            message: `Prévia enviada em <#${targetChannel.id}> no formato **${cfg.mode}**.`,
            actionRows: [
              new ActionRowBuilder().addComponents(
                makeButton({ url, label: 'Ir para a mensagem', style: ButtonStyle.Link }),
                makeBackButton('panel_cust_go_pub')
              ),
            ],
            ephemeral: true,
          })
        )
      );
    } else {
      await interaction.editReply(
        stripFlags(
          buildStatusPayload({
            type: 'warning',
            title: `${getEmoji('warn')} Canal Inválido`,
            message: 'Selecione um canal válido antes de enviar o teste.',
            ephemeral: true,
          })
        )
      );
    }
    return true;
  }

  // ---- 5. MENSAGENS DE PRODUTOS (V2 / CLÁSSICO) ----
  if (interaction.isButton() && customId === 'panel_cust_prod_mode_toggle') {
    const next = getProductDisplayMode() === 'V2' ? 'CLASSIC' : 'V2';
    setSetting('custom_product_display_mode', next);
    await interaction.update(buildV2UpdatePayload(buildProductModeView()));
    return true;
  }

  if (interaction.isButton() && customId === 'panel_cust_prod_mode_preview') {
    const salesService = require('./salesService');
    const cartHandler = require('./cartHandler');
    const active = salesService.listProducts(true);
    const prod = active.length
      ? salesService.getProductWithVariations(active[0].id)
      : {
          id: 0,
          name: 'PACK 24K',
          description: 'Configuração completa com entrega automática imediata.',
          banner_url: null,
          preview_url: null,
          auto_delivery: 1,
          variations: [{ id: 0, name: 'Acesso Completo', price_cents: 1990, stock_type: 'UNITARIO', stock: { available: 12, label: '12 unidade(s)' } }],
        };

    const payload =
      typeof cartHandler.buildProductPanelPayload === 'function'
        ? cartHandler.buildProductPanelPayload(prod, { preview: true, ephemeral: true })
        : buildV2Payload(cartHandler.buildProductPanelContainer(prod, { preview: true }), { ephemeral: true });

    await interaction.reply(payload);
    return true;
  }

  // ---- 6. MENSAGEM DE FEEDBACK (DM) ----
  if (interaction.isButton() && customId === 'panel_cust_fb_toggle') {
    const next = !getFeedbackDmConfig().enabled;
    setSetting('custom_feedback_dm_enabled', next ? 'true' : 'false');
    await interaction.update(buildV2UpdatePayload(buildFeedbackDmView(interaction)));
    return true;
  }

  if (interaction.isButton() && customId === 'panel_cust_fb_reset') {
    setSetting('custom_feedback_dm_enabled', 'true');
    setSetting('custom_feedback_dm_title', '⭐ Avalie seu atendimento');
    setSetting(
      'custom_feedback_dm_body',
      'Seu ticket de **{category}** em **{server}** foi encerrado.\nComo foi o atendimento? Escolha uma nota de **1 a 5 estrelas.**'
    );
    setSetting('custom_feedback_dm_footer', 'Depois de escolher a nota você pode deixar um comentário (opcional).');
    setSetting('custom_feedback_dm_star_emoji', UI_EMOJI.star);
    await interaction.update(buildV2UpdatePayload(buildFeedbackDmView(interaction)));
    return true;
  }

  if (interaction.isButton() && customId === 'panel_cust_fb_modal') {
    const cfg = getFeedbackDmConfig();
    const modal = new ModalBuilder().setCustomId('panel_cust_fb_submit').setTitle('Customizar Feedback (DM)');
    modal.addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('title')
          .setLabel('Título')
          .setValue(cfg.title)
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('body')
          .setLabel('Mensagem ({category}, {server}, {ticket_id})')
          .setValue(cfg.body)
          .setStyle(TextInputStyle.Paragraph)
          .setRequired(true)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('footer')
          .setLabel('Rodapé abaixo dos botões')
          .setValue(cfg.footer)
          .setStyle(TextInputStyle.Short)
          .setRequired(false)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('star_emoji')
          .setLabel('Emoji dos botões de 1 a 5')
          .setValue(cfg.starEmoji)
          .setStyle(TextInputStyle.Short)
          .setRequired(false)
      )
    );
    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && customId === 'panel_cust_fb_submit') {
    const title = interaction.fields.getTextInputValue('title').trim();
    const body = interaction.fields.getTextInputValue('body').trim();
    const footer = interaction.fields.getTextInputValue('footer').trim();
    const starEmoji = interaction.fields.getTextInputValue('star_emoji').trim() || UI_EMOJI.star;

    if (typeof emojis.learnFromText === 'function') {
      emojis.learnFromText(`${title} ${body} ${footer} ${starEmoji}`);
    }

    setSetting('custom_feedback_dm_title', title);
    setSetting('custom_feedback_dm_body', body);
    setSetting('custom_feedback_dm_footer', footer);
    setSetting('custom_feedback_dm_star_emoji', starEmoji);

    await interaction.reply(
      buildStatusPayload({
        type: 'success',
        title: `${UI_EMOJI.ok} Feedback DM Atualizado`,
        message: 'Os próximos tickets encerrados usarão esta mensagem na DM.',
        actionRows: [new ActionRowBuilder().addComponents(makeBackButton('panel_cust_go_fb'))],
        ephemeral: true,
      })
    );
    return true;
  }

  if (interaction.isButton() && customId === 'panel_cust_go_fb') {
    await interaction.update(buildV2UpdatePayload(buildFeedbackDmView(interaction)));
    return true;
  }

  return false;
}

module.exports = {
  COLOR_AREAS,
  COLOR_PRESETS,
  normalizeHexColor,
  parseHexColor,
  getCustomColorMap,
  setAreaAccentColor,
  getAccentColor,
  getQrBrandConfig,
  generateBrandedQrBuffer,
  getProductDisplayMode,
  getFeedbackDmConfig,
  getBotPresenceConfig,
  applySavedBotPresence,
  getPublicPurchaseLogConfig,
  sendPublicPurchaseLog,
  buildCustomizerHomeView,
  handleCustomizerInteraction,
};