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
const { getDb, getSetting, getSettingBool, getSettingJson, setSetting } = require('../database/db');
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

const refreshedCdnCache = new Map();
const REFRESHED_CDN_TTL_MS = 10 * 60 * 1000;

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
  { key: 'public_purchase', label: 'Log Pública de Entregas', desc: 'Anúncio público quando uma venda é aprovada' },
  { key: 'feedback_dm', label: 'Feedback na DM', desc: 'Card de avaliação de 1 a 5 estrelas na DM' },
];

const COLOR_PRESETS = [
  { value: 'DEFAULT', label: 'Padrão (Herdar Global)', desc: 'Usa a cor global ou padrão da função' },
  { value: 'NONE', label: 'Sem Cor Lateral (Neutro)', desc: 'Remove a barra colorida lateral' },
  { value: '#050506', label: 'All Black (#050506)', desc: 'Preto absoluto minimalista' },
  { value: '#D4AF37', label: 'Ouro 24K (#D4AF37)', desc: 'Dourado metálico' },
  { value: '#22C55E', label: 'Verde Sucesso (#22C55E)', desc: 'Verde vivo de aprovação' },
  { value: '#EF4444', label: 'Vermelho Alerta (#EF4444)', desc: 'Vermelho forte de destaque' },
  { value: '#3B82F6', label: 'Azul Destaque (#3B82F6)', desc: 'Azul limpo para painéis' },
  { value: '#F59E0B', label: 'Âmbar (#F59E0B)', desc: 'Laranja/amarelo para avisos' },
  { value: '#A855F7', label: 'Roxo Premium (#A855F7)', desc: 'Roxo vibrante' },
  { value: '#FFFFFF', label: 'Branco (#FFFFFF)', desc: 'Faixa branca limpa' },
];

const DASH_COLOR_AREAS = [
  { key: 'bgColor', label: 'Fundo Geral (Cor 1)', desc: 'Cor principal do plano de fundo da dashboard' },
  { key: 'bgColor2', label: 'Fundo Geral (Cor 2 / Gradiente)', desc: 'Segunda cor para criar gradiente no fundo' },
  { key: 'sidebarColor', label: 'Barra Lateral (Sidebar)', desc: 'Coluna esquerda com os ícones das abas' },
  { key: 'cardColor', label: 'Cards Internos', desc: 'Fundo dos cards, gráfico e tabela (adapta o texto)' },
  { key: 'accentColor', label: 'Cor de Destaque', desc: 'Curvas, aba ativa, ícones, glow e arte 3D' },
];

const DASH_EFFECT_LABELS = {
  clean: 'Limpo (Flat)',
  glow: 'Gradiente Suave (Padrão)',
  glass: 'Vidro Leve',
  liquid_glass: 'Liquid Glass (iPhone)',
};

const PUBLIC_CARD_THEMES = {
  DARK: {
    label: 'All Black (Padrão)',
    bg1: '#050506',
    bg2: '#050506',
    boxTop: '#0E0E11',
    boxBot: '#09090B',
    accent: '#F4F4F5',
    text: '#FFFFFF',
    muted: '#8A8A93',
  },
  OBSIDIAN: {
    label: 'Black Obsidian (Grafite)',
    bg1: '#09090B',
    bg2: '#09090B',
    boxTop: '#141418',
    boxBot: '#0E0E11',
    accent: '#D4D4D8',
    text: '#FAFAFA',
    muted: '#9CA3AF',
  },
  GOLD: {
    label: 'Black Ouro 24K',
    bg1: '#060504',
    bg2: '#060504',
    boxTop: '#14110B',
    boxBot: '#0D0B07',
    accent: '#D4AF37',
    text: '#F8FAFC',
    muted: '#C8B98B',
  },
  CRIMSON: {
    label: 'Black Carmesim',
    bg1: '#060405',
    bg2: '#060405',
    boxTop: '#150B0E',
    boxBot: '#0E0709',
    accent: '#F43F5E',
    text: '#FFF1F2',
    muted: '#FDA4AF',
  },
  GREEN: {
    label: 'Black Esmeralda',
    bg1: '#040605',
    bg2: '#040605',
    boxTop: '#0B1410',
    boxBot: '#070E0B',
    accent: '#10B981',
    text: '#F0FDF4',
    muted: '#86EFAC',
  },
  BLUE: {
    label: 'Black Safira',
    bg1: '#040609',
    bg2: '#040609',
    boxTop: '#0C121D',
    boxBot: '#080C14',
    accent: '#38BDF8',
    text: '#EFF6FF',
    muted: '#93C5FD',
  },
  PURPLE: {
    label: 'Black Violeta',
    bg1: '#060408',
    bg2: '#060408',
    boxTop: '#130D1C',
    boxBot: '#0C0812',
    accent: '#A855F7',
    text: '#FAF5FF',
    muted: '#D8B4FE',
  },
};

const PUBLIC_MODES = [
  { value: 'RECEIPT_RAW', label: 'Recibo PNG (Sem Container)', desc: 'Imagem crua do recibo All Black com banner + botões' },
  { value: 'RECEIPT_V2', label: 'Recibo PNG (Container V2)', desc: 'Recibo com banner do produto dentro de Container V2' },
  { value: 'IMAGE_RAW', label: 'Card Básico PNG (Sem Container)', desc: 'Imagem crua do card básico + botões fixos' },
  { value: 'IMAGE', label: 'Card Básico PNG (Container V2)', desc: 'Card básico PNG dentro de Container V2 + texto' },
  { value: 'CONTAINER', label: 'Container V2 (Sem Imagem)', desc: 'Card V2 limpo com miniatura lateral + botões' },
  { value: 'EMBED', label: 'Embed Clássico', desc: 'Embed tradicional do Discord + botões' },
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

function getPanelDashboard() {
  return require('../ui/panelDashboard');
}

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
  get add() {
    return getEmoji('plus', '<:mais:1582405252563603526>');
  },
  get back() {
    return getEmoji('back', '<:voltar:1582733673378218055>');
  },
  get error() {
    return getEmoji('cancel', getEmoji('error', '<:x_:1582929244214792396>'));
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

function safeText(str, maxLen = 3500) {
  const s = String(str ?? '').trim();
  return theme.truncate(s || '\u200b', maxLen);
}

function makeTextInput({
  customId,
  label,
  style = TextInputStyle.Short,
  placeholder = '',
  value = '',
  required = false,
  maxLength = null,
}) {
  const input = new TextInputBuilder()
    .setCustomId(customId)
    .setLabel(theme.truncate(String(label || 'Campo'), 45))
    .setStyle(style)
    .setRequired(Boolean(required));

  const cleanPlaceholder = String(placeholder || '').trim();
  if (cleanPlaceholder.length > 0) {
    input.setPlaceholder(theme.truncate(cleanPlaceholder, 98));
  }

  const cleanValue = String(value ?? '').trim();
  if (cleanValue.length > 0) {
    input.setValue(theme.truncate(cleanValue, maxLength || 3900));
  }

  if (maxLength && Number.isFinite(maxLength)) {
    input.setMaxLength(maxLength);
  }

  return new ActionRowBuilder().addComponents(input);
}

function makeButton({ customId = null, url = null, label = null, style = ButtonStyle.Secondary, emoji = null, disabled = false }) {
  const btn = new ButtonBuilder().setStyle(style);
  if (url) btn.setURL(url);
  else if (customId) btn.setCustomId(customId);
  if (label) btn.setLabel(theme.truncate(String(label), 78));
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
    .setLabel(theme.truncate(String(label || 'Opção'), 95))
    .setValue(theme.truncate(String(value || 'opt'), 95))
    .setDefault(Boolean(isDefault));
  const cleanDesc = String(description || '').trim();
  if (cleanDesc) opt.setDescription(theme.truncate(cleanDesc, 95));
  const parsed = emoji ? safeEmoji(emoji) : undefined;
  if (parsed) opt.setEmoji(parsed);
  return opt;
}

function escapeXml(str) {
  return String(str || '')
    .replace(/<a?:[a-zA-Z0-9_]+:\d+>/g, '')
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '')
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

function isInteractionMessageV2(interaction) {
  return Boolean(interaction.message?.flags?.has(MessageFlags.IsComponentsV2));
}

async function respondLiveView(interaction, { isV2 = true, payload, files = null, alreadyDeferred = false }) {
  const msgIsV2 = isInteractionMessageV2(interaction);
  const hadAttachments = Boolean(interaction.message?.attachments?.size > 0);
  const canUpdateInPlace =
    typeof interaction.update === 'function' &&
    Boolean(interaction.message) &&
    (interaction.isMessageComponent?.() || interaction.isFromMessage?.());

  if (canUpdateInPlace && msgIsV2 === isV2) {
    const finalPayload = isV2
      ? buildV2UpdatePayload(payload, files !== null ? { files } : {})
      : { ...payload };

    if (!isV2 && files !== null) {
      finalPayload.files = files;
    }
    if (hadAttachments || (files !== null && files.length >= 0)) {
      finalPayload.attachments = [];
    }

    if (alreadyDeferred) {
      await interaction.editReply(stripFlags(finalPayload));
    } else {
      await interaction.update(finalPayload);
    }
    return;
  }

  if (!isV2 && msgIsV2) {
    const classicReply = { ...payload, flags: MessageFlags.Ephemeral };
    if (files !== null) classicReply.files = files;
    if (alreadyDeferred) {
      await interaction.followUp(classicReply);
    } else {
      await interaction.reply(classicReply);
    }
    return;
  }

  if (isV2 && !msgIsV2) {
    const v2Reply = buildV2Payload(payload, { ephemeral: true, files: files || [] });
    if (canUpdateInPlace && !alreadyDeferred) {
      const doneEmbed = new EmbedBuilder()
        .setDescription('Modo atualizado. Painel aberto abaixo.')
        .setColor(0x22c55e);
      await interaction.update({ embeds: [doneEmbed], components: [], attachments: [] });
      await interaction.followUp(v2Reply);
    } else if (alreadyDeferred) {
      await interaction.followUp(v2Reply);
    } else {
      await interaction.reply(v2Reply);
    }
    return;
  }

  const fallbackPayload = isV2
    ? buildV2Payload(payload, { ephemeral: true, files: files || [] })
    : { ...payload, flags: MessageFlags.Ephemeral, ...(files ? { files } : {}) };

  if (alreadyDeferred) {
    await interaction.editReply(stripFlags(fallbackPayload));
  } else {
    await interaction.reply(fallbackPayload);
  }
}

// -------------------- DOWNLOAD RESILIENTE + AUTO-REFRESH DISCORD CDN --------------------

function resolveValidImageUrl(raw) {
  const clean = String(raw || '').trim().replace(/^<+|>+$/g, '').trim();
  const match = clean.match(/https?:\/\/[^\s<>"'`]+/i);
  return match ? match[0] : null;
}

function isDiscordCdnUrl(url) {
  return /^https?:\/\/(cdn\.discordapp\.com|media\.discordapp\.net)\//i.test(String(url || '').trim());
}

function isDiscordCdnExpired(url) {
  try {
    const parsed = new URL(url);
    const ex = parsed.searchParams.get('ex');
    if (!ex) return true;
    const expMs = parseInt(ex, 16) * 1000;
    if (!Number.isFinite(expMs)) return true;
    return Date.now() >= expMs - 60_000;
  } catch {
    return false;
  }
}

async function refreshDiscordAttachmentUrl(client, url) {
  if (!client?.rest || !isDiscordCdnUrl(url)) return url;

  const cached = refreshedCdnCache.get(url);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.refreshed;
  }

  try {
    const res = await client.rest.post('/attachments/refresh-urls', {
      body: { attachment_urls: [url] },
    });
    const refreshed = res?.refreshed_urls?.[0]?.refreshed;
    if (refreshed) {
      refreshedCdnCache.set(url, { refreshed, expiresAt: Date.now() + REFRESHED_CDN_TTL_MS });
      if (refreshedCdnCache.size > 40) {
        const firstKey = refreshedCdnCache.keys().next().value;
        if (firstKey) refreshedCdnCache.delete(firstKey);
      }
      return refreshed;
    }
  } catch (err) {
    console.warn('[CUSTOMIZER] Falha ao renovar link Discord CDN:', err.message);
  }

  return url;
}

async function downloadImageRaw(url, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      redirect: 'follow',
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
      },
    });
    clearTimeout(timer);

    if (!res.ok) {
      return { buffer: null, status: res.status, error: `HTTP ${res.status}` };
    }

    const contentType = String(res.headers.get('content-type') || '').toLowerCase();

    // Se for link de página (ex: postimg.cc/xxxx), extrai og:image automaticamente
    if (contentType.includes('text/html')) {
      const html = await res.text();
      const ogMatch =
        html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i) ||
        html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i);
      const directUrl = ogMatch?.[1] ? resolveValidImageUrl(ogMatch[1]) : null;
      if (directUrl && directUrl !== url) {
        return downloadImageRaw(directUrl, timeoutMs);
      }
      return { buffer: null, status: res.status, error: 'Link aponta para página HTML, não imagem direta' };
    }

    const arr = await res.arrayBuffer();
    if (!arr || arr.byteLength === 0) {
      return { buffer: null, status: res.status, error: 'Resposta vazia' };
    }
    if (arr.byteLength > 15 * 1024 * 1024) {
      return { buffer: null, status: res.status, error: 'Imagem maior que 15MB' };
    }

    return { buffer: Buffer.from(arr), status: res.status, error: null };
  } catch (err) {
    clearTimeout(timer);
    return { buffer: null, status: 0, error: err?.name === 'AbortError' ? 'Timeout' : err.message || 'Erro de rede' };
  }
}

async function fetchImageWithDiagnostics(url, client = null) {
  const cleanUrl = resolveValidImageUrl(url);
  if (!cleanUrl) return { buffer: null, error: 'URL inválida' };

  let targetUrl = cleanUrl;
  let triedRefresh = false;

  if (isDiscordCdnUrl(cleanUrl) && isDiscordCdnExpired(cleanUrl) && client?.rest) {
    targetUrl = await refreshDiscordAttachmentUrl(client, cleanUrl);
    triedRefresh = true;
  }

  let attempt = await downloadImageRaw(targetUrl);

  if (!attempt.buffer && !triedRefresh && isDiscordCdnUrl(cleanUrl) && client?.rest) {
    const refreshed = await refreshDiscordAttachmentUrl(client, cleanUrl);
    if (refreshed && refreshed !== targetUrl) {
      attempt = await downloadImageRaw(refreshed);
    }
  }

  if (!attempt.buffer) {
    console.warn(`[CUSTOMIZER] Falha ao baixar imagem (${attempt.error}): ${cleanUrl.slice(0, 120)}`);
  }

  return attempt;
}

async function fetchImageBufferFromUrl(url, client = null) {
  const res = await fetchImageWithDiagnostics(url, client);
  return res.buffer || null;
}

// -------------------- CORES LATERAIS --------------------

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
  if (!norm) throw new Error('Cor inválida. Informe um HEX válido (ex: `#050506`), `OFF` ou `DEFAULT`.');
  const map = getCustomColorMap();
  if (norm === 'DEFAULT') {
    delete map[areaKey];
  } else {
    map[areaKey] = norm;
  }
  setSetting('custom_embed_colors', map);
  getPanelDashboard().invalidateDashboardCache('customizar');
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

// -------------------- QR CODE HD --------------------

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

async function generateBrandedQrBuffer(pixText, client = null) {
  const cfg = getQrBrandConfig();
  const qrSize = 1024;
  const fg = /^#[0-9A-F]{6}$/i.test(cfg.fgColor) ? cfg.fgColor : '#000000';
  const bg = /^#[0-9A-F]{6}$/i.test(cfg.bgColor) ? cfg.bgColor : '#FFFFFF';

  const baseQrBuffer = await QRCode.toBuffer(String(pixText || SAMPLE_QR_TEXT), {
    type: 'png',
    width: qrSize,
    margin: 3,
    errorCorrectionLevel: 'H',
    color: { dark: fg, light: bg },
  });

  if (!cfg.logoEnabled) return baseQrBuffer;

  let logoBuffer = null;
  if (cfg.logoUrl) {
    logoBuffer = await fetchImageBufferFromUrl(cfg.logoUrl, client);
  }
  if (!logoBuffer) {
    logoBuffer = getDefaultBrandLogoBuffer();
  }
  if (!logoBuffer) return baseQrBuffer;

  try {
    const sharp = require('sharp');
    const badgeSize = 248;
    const logoSize = 204;

    const badgeSvg = Buffer.from(
      `<svg width="${badgeSize}" height="${badgeSize}" xmlns="http://www.w3.org/2000/svg">` +
        `<rect x="0" y="0" width="${badgeSize}" height="${badgeSize}" rx="42" ry="42" fill="${bg}"/>` +
        `<rect x="4" y="4" width="${badgeSize - 8}" height="${badgeSize - 8}" rx="38" ry="38" fill="none" stroke="${fg}" stroke-opacity="0.14" stroke-width="4"/>` +
        `</svg>`
    );

    const logoMaskSvg = Buffer.from(
      `<svg width="${logoSize}" height="${logoSize}" xmlns="http://www.w3.org/2000/svg">` +
        `<rect x="0" y="0" width="${logoSize}" height="${logoSize}" rx="28" ry="28" fill="#FFFFFF"/>` +
        `</svg>`
    );

    const resizedLogoRaw = await sharp(logoBuffer, { failOn: 'none', pages: 1 })
      .resize(logoSize, logoSize, { fit: 'cover', position: 'center', kernel: sharp.kernel.lanczos3 })
      .png({ compressionLevel: 2 })
      .toBuffer();

    const roundedLogo = await sharp(resizedLogoRaw)
      .composite([{ input: logoMaskSvg, blend: 'dest-in' }])
      .png({ compressionLevel: 2 })
      .toBuffer();

    return await sharp(baseQrBuffer)
      .composite([
        { input: badgeSvg, gravity: 'center' },
        { input: roundedLogo, gravity: 'center' },
      ])
      .png({ compressionLevel: 4, adaptiveFiltering: true })
      .toBuffer();
  } catch {
    return baseQrBuffer;
  }
}

// -------------------- PRODUTOS / FEEDBACK / PRESENÇA --------------------

function getProductDisplayMode() {
  const raw = String(getSetting('custom_product_display_mode', 'V2') || 'V2').trim().toUpperCase();
  return raw === 'CLASSIC' ? 'CLASSIC' : 'V2';
}

function getSampleProductForPreview({ clearIndividualColor = false } = {}) {
  const salesService = require('./salesService');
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
      accent_color: null,
      variations: [
        { id: 0, name: 'Acesso Completo', price_cents: 1690, stock_type: 'UNITARIO', stock: { available: 12, label: '12 unidade(s)' } },
      ],
    };
  }
  if (clearIndividualColor) {
    return { ...sampleProd, accent_color: null };
  }
  return sampleProd;
}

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

    client.user.setPresence({ status: validStatus, activities });
  } catch (err) {
    console.warn('[CUSTOMIZER] Falha ao aplicar presença do bot:', err.message);
  }
}

// -------------------- LOG PÚBLICA DE ENTREGAS / RECIBO ALL BLACK + BOTÕES FIXOS --------------------

function getPublicPurchaseLogConfig() {
  return {
    enabled: getSettingBool('custom_public_purchase_enabled', false),
    channelId: String(getSetting('custom_public_purchase_channel_id', '') || '').trim(),
    mode: String(getSetting('custom_public_purchase_mode', 'RECEIPT_RAW') || 'RECEIPT_RAW').toUpperCase(),
    themeKey: String(getSetting('custom_public_purchase_theme', 'DARK') || 'DARK').toUpperCase(),
    useProductImage: getSettingBool('custom_public_purchase_use_product_image', true),
    fallbackBannerUrl: String(getSetting('custom_public_purchase_fallback_banner_url', '') || '').trim(),
    title: getSetting('custom_public_purchase_title', 'Compra Realizada') || 'Compra Realizada',
    description:
      getSetting(
        'custom_public_purchase_description',
        '{user} adquiriu **{product}** por `{price}` com entrega automática imediata!'
      ) || '',
    footer: getSetting('custom_public_purchase_footer', 'Entrega Automática • {store}') || '',
    buttonsEnabled: getSettingBool('custom_public_purchase_buttons_enabled', true),
    buyBtnLabel: String(getSetting('custom_public_purchase_buy_label', 'Comprar') || 'Comprar').trim(),
    buyChannelId: String(getSetting('custom_public_purchase_buy_channel_id', '') || '').trim(),
    buyCustomUrl: String(getSetting('custom_public_purchase_buy_url', '') || '').trim(),
    fbBtnLabel: String(getSetting('custom_public_purchase_fb_label', 'Feedbacks') || 'Feedbacks').trim(),
    fbChannelId: String(getSetting('custom_public_purchase_fb_channel_id', '') || '').trim(),
    fbCustomUrl: String(getSetting('custom_public_purchase_fb_url', '') || '').trim(),
  };
}

function extractImageUrlFromDiscordMessage(msg) {
  if (!msg) return null;

  if (msg.attachments?.size > 0) {
    for (const att of msg.attachments.values()) {
      const u = resolveValidImageUrl(att?.url);
      if (u) return u;
    }
  }

  if (Array.isArray(msg.embeds)) {
    for (const emb of msg.embeds) {
      const u = resolveValidImageUrl(emb?.image?.url || emb?.thumbnail?.url);
      if (u) return u;
    }
  }

  // Varre componentes V2 (MediaGallery type 12 / Section thumbnail type 11)
  const walk = (nodes) => {
    if (!Array.isArray(nodes)) return null;
    for (const node of nodes) {
      const raw = typeof node?.toJSON === 'function' ? node.toJSON() : node;
      if (!raw || typeof raw !== 'object') continue;
      if (raw.type === 12 && Array.isArray(raw.items)) {
        for (const item of raw.items) {
          const u = resolveValidImageUrl(item?.media?.url);
          if (u) return u;
        }
      }
      if (raw.accessory?.media?.url) {
        const u = resolveValidImageUrl(raw.accessory.media.url);
        if (u) return u;
      }
      if (Array.isArray(raw.components)) {
        const found = walk(raw.components);
        if (found) return found;
      }
    }
    return null;
  };

  return walk(msg.components);
}

async function resolveOrderProductImage(order, cfg, client = null) {
  const useProductImage = cfg?.useProductImage !== false;
  const fallbackBanner = resolveValidImageUrl(cfg?.fallbackBannerUrl);

  if (!useProductImage) {
    return { url: fallbackBanner, source: fallbackBanner ? 'reserva' : 'off' };
  }

  if (order) {
    const direct =
      resolveValidImageUrl(order.product_banner_url) ||
      resolveValidImageUrl(order.product_preview_url) ||
      resolveValidImageUrl(order.banner_url) ||
      resolveValidImageUrl(order.preview_url);
    if (direct) return { url: direct, source: 'produto' };

    const panelTargets = [];
    if (order.panel_channel_id && order.panel_message_id) {
      panelTargets.push({ ch: order.panel_channel_id, msg: order.panel_message_id });
    }

    try {
      const db = getDb();
      const candidateIds = [];
      if (order.product_id) candidateIds.push(Number(order.product_id));
      if (Array.isArray(order.items)) {
        for (const it of order.items) {
          const pid = Number(it.product_id || it.productId || 0);
          if (pid > 0 && !candidateIds.includes(pid)) candidateIds.push(pid);
        }
      }

      for (const pid of candidateIds) {
        const row = db
          .prepare('SELECT banner_url, preview_url, panel_channel_id, panel_message_id FROM products WHERE id = ?')
          .get(pid);
        if (!row) continue;

        const fromDb = resolveValidImageUrl(row.banner_url) || resolveValidImageUrl(row.preview_url);
        if (fromDb) return { url: fromDb, source: 'produto' };

        if (row.panel_channel_id && row.panel_message_id) {
          panelTargets.push({ ch: row.panel_channel_id, msg: row.panel_message_id });
        }
      }
    } catch {}

    // Fallback: se o banner não estiver salvo no banco mas existir na vitrine publicada no Discord
    if (client && panelTargets.length > 0) {
      for (const target of panelTargets) {
        try {
          const ch = await client.channels.fetch(target.ch).catch(() => null);
          const msg = ch?.isTextBased?.() ? await ch.messages.fetch(target.msg).catch(() => null) : null;
          const extracted = extractImageUrlFromDiscordMessage(msg);
          if (extracted) return { url: extracted, source: 'vitrine' };
        } catch {}
      }
    }
  }

  if (fallbackBanner) {
    return { url: fallbackBanner, source: 'reserva' };
  }

  return { url: null, source: 'sem_imagem' };
}

function resolvePurchasePlaceholders(template, data) {
  return String(template || '')
    .replace(/\{user\}/gi, data.userMention || '@Cliente')
    .replace(/\{username\}/gi, data.username || 'Cliente')
    .replace(/\{product\}/gi, data.productName || 'PACK 24K')
    .replace(/\{price\}/gi, data.priceText || 'R$ 16,90')
    .replace(/\{order_id\}/gi, data.orderId || 'PED-0001')
    .replace(/\{store\}/gi, data.storeName || 'WW SENSI');
}

function buildPublicPurchaseLinkRow(cfg, guildId = null) {
  if (!cfg.buttonsEnabled) return null;

  const resolveUrl = (customUrl, channelId) => {
    const clean = resolveValidImageUrl(customUrl);
    if (clean) return clean;
    if (guildId && channelId) return `https://discord.com/channels/${guildId}/${channelId}`;
    return null;
  };

  const buyUrl = resolveUrl(cfg.buyCustomUrl, cfg.buyChannelId);
  const fbUrl = resolveUrl(cfg.fbCustomUrl, cfg.fbChannelId);

  const buttons = [];
  if (buyUrl && cfg.buyBtnLabel) {
    buttons.push(
      makeButton({
        url: buyUrl,
        label: cfg.buyBtnLabel,
        emoji: getEmoji('store', '🛒'),
        style: ButtonStyle.Link,
      })
    );
  }
  if (fbUrl && cfg.fbBtnLabel) {
    buttons.push(
      makeButton({
        url: fbUrl,
        label: cfg.fbBtnLabel,
        emoji: UI_EMOJI.star || '🏆',
        style: ButtonStyle.Link,
      })
    );
  }

  return buttons.length > 0 ? new ActionRowBuilder().addComponents(buttons) : null;
}

function formatBrasiliaDateTime(date = new Date()) {
  try {
    const parts = new Intl.DateTimeFormat('pt-BR', {
      timeZone: 'America/Sao_Paulo',
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(date);
    const get = (t) => parts.find((p) => p.type === t)?.value || '00';
    return `${get('day')}/${get('month')} • ${get('hour')}:${get('minute')}`;
  } catch {
    return 'Agora';
  }
}

async function generatePublicPurchaseCardBuffer(data, themeKey = 'DARK') {
  const palette = PUBLIC_CARD_THEMES[themeKey] || PUBLIC_CARD_THEMES.DARK;
  const storeText = escapeXml(data.guildName || data.storeName || 'WW SENSI').toUpperCase();
  const titleText = escapeXml(theme.truncate(data.title || 'COMPRA REALIZADA', 34)).toUpperCase();
  const productText = escapeXml(theme.truncate(data.productName || 'PACK 24K', 36));
  const buyerText = escapeXml(theme.truncate(`Comprador: ${data.username || 'Cliente'}`, 40));
  const priceText = escapeXml(data.priceText || 'R$ 16,90');
  const footerText = escapeXml(theme.truncate(`Entrega Automática • #${data.orderId || 'PED-0001'}`, 46));

  const svg = `
<svg width="1080" height="396" viewBox="0 0 900 330" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="bgGrad" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="${palette.bg1}"/>
      <stop offset="100%" stop-color="${palette.boxTop}"/>
    </linearGradient>
  </defs>
  <rect x="0" y="0" width="900" height="330" rx="26" fill="url(#bgGrad)"/>
  <rect x="0" y="28" width="10" height="274" rx="5" fill="${palette.accent}"/>
  <rect x="44" y="34" width="230" height="34" rx="17" fill="${palette.accent}" fill-opacity="0.14"/>
  <text x="64" y="56" font-family="DejaVu Sans, Arial, sans-serif" font-size="14" font-weight="700" fill="${palette.accent}" letter-spacing="1.4">${storeText}</text>
  <text x="44" y="114" font-family="DejaVu Sans, Arial, sans-serif" font-size="22" font-weight="700" fill="${palette.muted}">${titleText}</text>
  <text x="44" y="168" font-family="DejaVu Sans, Arial, sans-serif" font-size="38" font-weight="800" fill="${palette.text}">${productText}</text>
  <text x="44" y="216" font-family="DejaVu Sans, Arial, sans-serif" font-size="20" fill="${palette.muted}">${buyerText}</text>
  <rect x="44" y="246" width="220" height="50" rx="14" fill="${palette.accent}"/>
  <text x="154" y="279" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-size="24" font-weight="800" fill="#050506">${priceText}</text>
  <text x="286" y="278" font-family="DejaVu Sans, Arial, sans-serif" font-size="17" fill="${palette.muted}">${footerText}</text>
</svg>`.trim();

  try {
    const sharp = require('sharp');
    return await sharp(Buffer.from(svg)).png({ compressionLevel: 2 }).toBuffer();
  } catch {
    return null;
  }
}

async function generateReceiptPurchaseCardBuffer(data, themeKey = 'DARK', client = null, diagOut = null) {
  try {
    const sharp = require('sharp');
    const palette = PUBLIC_CARD_THEMES[themeKey] || PUBLIC_CARD_THEMES.DARK;
    const W = 960;
    const H = 710;
    const BANNER_H = 470;

    const roundMask = (w, h, r) =>
      Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect x="0" y="0" width="${w}" height="${h}" rx="${r}" ry="${r}" fill="#FFFFFF"/></svg>`
      );

    const makeRounded = async (buf, w, h, r) =>
      sharp(buf, { failOn: 'none', pages: 1 })
        .resize(w, h, { fit: 'cover', position: 'center' })
        .ensureAlpha()
        .composite([{ input: roundMask(w, h, r), blend: 'dest-in' }])
        .png({ compressionLevel: 1 })
        .toBuffer();

    const activeBannerUrl = data.bannerUrl || null;

    const [bannerFetch, rawAvatar, rawGuildLogo] = await Promise.all([
      activeBannerUrl ? fetchImageWithDiagnostics(activeBannerUrl, client) : Promise.resolve({ buffer: null, error: null }),
      data.buyerAvatarUrl ? fetchImageBufferFromUrl(data.buyerAvatarUrl, client) : Promise.resolve(null),
      data.guildIconUrl ? fetchImageBufferFromUrl(data.guildIconUrl, client) : Promise.resolve(null),
    ]);

    const rawBanner = bannerFetch?.buffer || null;
    if (diagOut) {
      diagOut.bannerAttempted = Boolean(activeBannerUrl);
      diagOut.bannerError = bannerFetch?.error || null;
    }

    const fallbackLogoBuf = !rawGuildLogo ? getDefaultBrandLogoBuffer() : null;

    const [bannerBuf, avatarBuf, serverLogoBuf] = await Promise.all([
      rawBanner
        ? sharp(rawBanner, { failOn: 'none', pages: 1 })
            .resize(W, BANNER_H, { fit: 'cover', position: 'center' })
            .png({ compressionLevel: 1 })
            .toBuffer()
            .catch((err) => {
              console.warn('[CUSTOMIZER] Falha ao processar banner no Sharp:', err.message);
              if (diagOut) diagOut.bannerError = 'Formato de imagem inválido';
              return null;
            })
        : Promise.resolve(null),
      rawAvatar ? makeRounded(rawAvatar, 96, 96, 22).catch(() => null) : Promise.resolve(null),
      rawGuildLogo || fallbackLogoBuf ? makeRounded(rawGuildLogo || fallbackLogoBuf, 36, 36, 9).catch(() => null) : Promise.resolve(null),
    ]);

    if (diagOut) {
      diagOut.bannerLoaded = Boolean(bannerBuf);
    }

    const displayName = escapeXml(theme.truncate(data.buyerDisplayName || data.username || 'Cliente', 22));
    const handle = escapeXml(`@${theme.truncate(String(data.username || 'cliente').replace(/^@/, ''), 24)}`);
    const dateTimeStr = escapeXml(data.dateTimeStr || formatBrasiliaDateTime());
    const headline = escapeXml(theme.truncate(data.title || 'Compra Realizada', 28));
    const qty = Number(data.quantity || 1);
    const prodLabel =
      data.variationName && data.variationName.toLowerCase() !== String(data.productName || '').toLowerCase()
        ? `${qty}x ${data.productName} - ${data.variationName}`
        : `${qty}x ${data.productName || 'PACK 24K'}`;
    const itemLine = escapeXml(theme.truncate(prodLabel, 42));
    const priceText = escapeXml(data.priceText || 'R$ 16,90');
    const serverName = escapeXml(theme.truncate(data.guildName || data.storeName || 'WW SENSI', 30)).toUpperCase();
    const orderIdText = escapeXml(`#${data.orderId || 'PED-0001'}`);
    const initialLetter = escapeXml((data.username || 'C').slice(0, 1).toUpperCase());

    const baseSvg = `
<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <radialGradient id="topAccent" cx="80%" cy="18%" r="58%">
      <stop offset="0%" stop-color="${palette.accent}" stop-opacity="0.16"/>
      <stop offset="100%" stop-color="${palette.bg1}" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect x="0" y="0" width="${W}" height="${H}" fill="${palette.bg1}"/>
  ${bannerBuf ? '' : `<rect x="0" y="0" width="${W}" height="420" fill="url(#topAccent)"/>`}
</svg>`.trim();

    const overlaySvg = `
<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"
     shape-rendering="geometricPrecision" text-rendering="geometricPrecision">
  <defs>
    <linearGradient id="bannerFadeV" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="${palette.bg1}" stop-opacity="0.34"/>
      <stop offset="22%" stop-color="${palette.bg1}" stop-opacity="0.22"/>
      <stop offset="46%" stop-color="${palette.bg1}" stop-opacity="0.54"/>
      <stop offset="68%" stop-color="${palette.bg1}" stop-opacity="0.84"/>
      <stop offset="86%" stop-color="${palette.bg1}" stop-opacity="0.97"/>
      <stop offset="100%" stop-color="${palette.bg1}" stop-opacity="1"/>
    </linearGradient>

    <linearGradient id="bannerFadeH" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="${palette.bg1}" stop-opacity="0.72"/>
      <stop offset="38%" stop-color="${palette.bg1}" stop-opacity="0.30"/>
      <stop offset="72%" stop-color="${palette.bg1}" stop-opacity="0.14"/>
      <stop offset="100%" stop-color="${palette.bg1}" stop-opacity="0.26"/>
    </linearGradient>

    <linearGradient id="paidBoxGrad" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="${palette.boxTop}"/>
      <stop offset="100%" stop-color="${palette.boxBot}"/>
    </linearGradient>
  </defs>

  ${
    bannerBuf
      ? `
        <rect x="0" y="0" width="${W}" height="${BANNER_H + 2}" fill="url(#bannerFadeH)"/>
        <rect x="0" y="0" width="${W}" height="${BANNER_H + 2}" fill="url(#bannerFadeV)"/>
      `
      : ''
  }

  <rect x="44" y="34" width="24" height="24" rx="6" fill="rgba(255,255,255,0.14)"/>
  <path d="M51 42h10M51 46h10M51 50h6" stroke="#FFFFFF" stroke-width="2" stroke-linecap="round"/>
  <text x="80" y="52" fill="#A1A1AA" font-size="16" font-weight="700" letter-spacing="3.5"
        font-family="Inter, DejaVu Sans, Arial, sans-serif">RECIBO</text>

  <rect x="784" y="28" width="132" height="38" rx="19" fill="rgba(5,5,6,0.72)" stroke="rgba(255,255,255,0.08)" stroke-width="1"/>
  <circle cx="808" cy="47" r="4.2" fill="#E4E4E7"/>
  <text x="824" y="53" fill="#F4F4F5" font-size="15" font-weight="700" letter-spacing="1.6"
        font-family="Inter, DejaVu Sans, Arial, sans-serif">PAGO</text>

  ${
    avatarBuf
      ? ''
      : `
        <rect x="44" y="102" width="96" height="96" rx="22" fill="rgba(255,255,255,0.10)"/>
        <text x="92" y="164" text-anchor="middle" fill="#FFFFFF" font-size="40" font-weight="800"
              font-family="Inter, DejaVu Sans, Arial, sans-serif">${initialLetter}</text>
      `
  }

  <text x="162" y="146" fill="#FFFFFF" font-size="31" font-weight="800"
        font-family="Inter, DejaVu Sans, Arial, sans-serif">${displayName}</text>
  <text x="162" y="178" fill="#A1A1AA" font-size="19" font-weight="600"
        font-family="Inter, DejaVu Sans, Arial, sans-serif">${handle}</text>

  <text x="914" y="156" text-anchor="end" fill="#D4D4D8" font-size="17" font-weight="600"
        font-family="Inter, DejaVu Sans, Arial, sans-serif">${dateTimeStr}</text>

  <text x="44" y="274" fill="#FFFFFF" font-size="46" font-weight="800"
        font-family="Inter, DejaVu Sans, Arial, sans-serif">${headline}</text>

  <line x1="44" y1="316" x2="916" y2="316" stroke="rgba(255,255,255,0.05)" stroke-width="1"/>

  <text x="44" y="362" fill="#71717A" font-size="15" font-weight="700" letter-spacing="2.4"
        font-family="Inter, DejaVu Sans, Arial, sans-serif">CARRINHO</text>

  <text x="44" y="404" fill="#F4F4F5" font-size="22" font-weight="700"
        font-family="Inter, DejaVu Sans, Arial, sans-serif">${itemLine}</text>
  <text x="916" y="404" text-anchor="end" fill="#F4F4F5" font-size="22" font-weight="700"
        font-family="Inter, DejaVu Sans, Arial, sans-serif">${priceText}</text>

  <text x="44" y="444" fill="#71717A" font-size="15.5" font-weight="700" letter-spacing="2.2"
        font-family="Inter, DejaVu Sans, Arial, sans-serif">SUBTOTAL</text>
  <text x="916" y="444" text-anchor="end" fill="#A1A1AA" font-size="19" font-weight="600"
        font-family="Inter, DejaVu Sans, Arial, sans-serif">${priceText}</text>

  <rect x="44" y="482" width="872" height="122" rx="20" fill="url(#paidBoxGrad)" stroke="rgba(255,255,255,0.05)" stroke-width="1"/>
  <text x="78" y="550" fill="#71717A" font-size="17" font-weight="700" letter-spacing="2.6"
        font-family="Inter, DejaVu Sans, Arial, sans-serif">VALOR PAGO</text>
  <text x="882" y="561" text-anchor="end" fill="${palette.text}" font-size="52" font-weight="800"
        font-family="Inter, DejaVu Sans, Arial, sans-serif">${priceText}</text>

  ${
    serverLogoBuf
      ? ''
      : `<rect x="44" y="638" width="36" height="36" rx="9" fill="${palette.accent}" fill-opacity="0.18"/>`
  }
  <text x="94" y="662" fill="#71717A" font-size="16.5" font-weight="700" letter-spacing="1.2"
        font-family="Inter, DejaVu Sans, Arial, sans-serif">${serverName}</text>
  <text x="916" y="662" text-anchor="end" fill="#3F3F46" font-size="14.5" font-weight="700"
        font-family="Inter, DejaVu Sans, Arial, sans-serif">${orderIdText}</text>
</svg>`.trim();

    const composites = [];
    if (bannerBuf) composites.push({ input: bannerBuf, left: 0, top: 0 });
    composites.push({ input: Buffer.from(overlaySvg), left: 0, top: 0 });
    if (avatarBuf) composites.push({ input: avatarBuf, left: 44, top: 102 });
    if (serverLogoBuf) composites.push({ input: serverLogoBuf, left: 44, top: 638 });

    const composed = await sharp(Buffer.from(baseSvg))
      .composite(composites)
      .png({ compressionLevel: 2 })
      .toBuffer();

    return await makeRounded(composed, W, H, 28);
  } catch (err) {
    console.warn('[CUSTOMIZER] Erro ao gerar recibo PNG:', err.message);
    return generatePublicPurchaseCardBuffer(data, themeKey);
  }
}

async function buildPublicPurchasePayload(data, { forceV2Preview = false, client = null } = {}) {
  const cfg = getPublicPurchaseLogConfig();
  const palette = PUBLIC_CARD_THEMES[cfg.themeKey] || PUBLIC_CARD_THEMES.DARK;
  const resolvedTitle = emojis.resolveText(resolvePurchasePlaceholders(cfg.title, data)) || 'Compra Realizada';
  const resolvedDesc = emojis.resolveText(resolvePurchasePlaceholders(cfg.description, data)) || 'Nova compra realizada na loja!';
  const resolvedFooter = emojis.resolveText(resolvePurchasePlaceholders(cfg.footer, data)).trim();
  const accent = getAccentColor('public_purchase', palette.accent);
  const linkRow = buildPublicPurchaseLinkRow(cfg, data.guildId || null);
  const linkRows = linkRow ? [linkRow] : [];

  const isReceipt = cfg.mode === 'RECEIPT_RAW' || cfg.mode === 'RECEIPT_V2';
  const isRawImage = cfg.mode === 'RECEIPT_RAW' || cfg.mode === 'IMAGE_RAW';
  const isImageV2 = cfg.mode === 'RECEIPT_V2' || cfg.mode === 'IMAGE';

  const cardData = {
    ...data,
    useProductImage: data.useProductImage !== undefined ? data.useProductImage : cfg.useProductImage,
  };

  const diag = { bannerLoaded: false, bannerAttempted: false, bannerError: null };

  if (isRawImage || isImageV2) {
    const imgBuf = isReceipt
      ? await generateReceiptPurchaseCardBuffer({ ...cardData, title: resolvedTitle }, cfg.themeKey, client, diag)
      : await generatePublicPurchaseCardBuffer({ ...cardData, title: resolvedTitle }, cfg.themeKey);

    if (imgBuf) {
      const fileName = `${isReceipt ? 'recibo' : 'compra'}_${Date.now()}.png`;
      const attachment = new AttachmentBuilder(imgBuf, { name: fileName });

      if (isRawImage) {
        const gallery = new MediaGalleryBuilder().addItems(
          new MediaGalleryItemBuilder().setURL(`attachment://${fileName}`)
        );
        return {
          isV2: true,
          isRawGallery: true,
          gallery,
          linkRows,
          diag,
          files: [attachment],
          payload: { files: [attachment], components: linkRows },
        };
      }

      const container = new ContainerBuilder()
        .addMediaGalleryComponents(
          new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(`attachment://${fileName}`))
        )
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(safeText(resolvedDesc, 2000)));

      if (accent !== null) container.setAccentColor(accent);
      if (resolvedFooter) {
        container
          .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
          .addTextDisplayComponents(new TextDisplayBuilder().setContent(safeText(`-# ${resolvedFooter}`, 500)));
      }

      return {
        isV2: true,
        container,
        linkRows,
        diag,
        files: [attachment],
        payload: buildV2Payload(linkRows.length ? withOutsideRows(container, linkRows) : container, { files: [attachment] }),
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
      .setFooter({ text: theme.truncate(resolvedFooter || data.guildName || data.storeName || 'WW SENSI', 200) })
      .setTimestamp();

    if (accent !== null) embed.setColor(accent);
    if (cardData.useProductImage && data.thumbnailUrl) embed.setThumbnail(data.thumbnailUrl);
    if (cardData.useProductImage && data.bannerUrl) embed.setImage(data.bannerUrl);

    return {
      isV2: false,
      embed,
      linkRows,
      diag,
      files: [],
      payload: { embeds: [embed], components: linkRows },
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
    thumbnailUrl: cardData.useProductImage ? data.thumbnailUrl || null : null,
    footer: resolvedFooter || getOfficialFooter(),
  });

  return {
    isV2: true,
    container,
    linkRows,
    diag,
    files: [],
    payload: buildV2Payload(linkRows.length ? withOutsideRows(container, linkRows) : container),
  };
}

async function sendPublicPurchaseLog(client, order) {
  try {
    const cfg = getPublicPurchaseLogConfig();
    if (!cfg.enabled || !cfg.channelId || !client) return false;

    const channel = await client.channels.fetch(cfg.channelId).catch(() => null);
    if (!channel || !channel.isTextBased()) return false;

    const buyer = await client.users.fetch(order.discord_id).catch(() => null);
    const guildIcon = channel.guild?.iconURL?.({ extension: 'png', size: 256, forceStatic: true }) || null;
    const imgInfo = await resolveOrderProductImage(order, cfg, client);

    const items = Array.isArray(order.items) ? order.items : [];
    const firstItem = items[0] || null;
    const totalQty =
      items.length > 0
        ? items.reduce((acc, i) => acc + Math.max(1, Number(i.quantity || 1)), 0)
        : Math.max(1, Number(order.quantity || 1));

    const built = await buildPublicPurchasePayload(
      {
        userMention: `<@${order.discord_id}>`,
        buyerDisplayName: buyer?.globalName || buyer?.username || order.payer_name || 'Cliente',
        username: buyer?.username || order.payer_name || 'cliente',
        buyerAvatarUrl: buyer?.displayAvatarURL?.({ extension: 'png', size: 256, forceStatic: true }) || null,
        productName: order.product_name || firstItem?.product_name || 'Produto',
        variationName: order.variation_name || firstItem?.variation_name || '',
        quantity: totalQty,
        priceText: theme.formatCurrency(order.amount_net_cents || 0),
        orderId: order.order_id,
        storeName: getSetting('store_name', 'WW SENSI'),
        guildName: channel.guild?.name || getSetting('store_name', 'WW SENSI'),
        guildId: channel.guildId || channel.guild?.id || null,
        guildIconUrl: guildIcon,
        bannerUrl: imgInfo.url,
        thumbnailUrl: imgInfo.url || guildIcon,
        useProductImage: cfg.useProductImage,
      },
      { client }
    );

    await channel.send(built.payload);
    return true;
  } catch (err) {
    console.warn('[CUSTOMIZER] Falha ao enviar log pública de entrega:', err.message);
    return false;
  }
}

// -------------------- EDITOR COMPLETO DA DASHBOARD --------------------

async function buildDashboardEditorViewData(interaction, previewTab = 'customizar') {
  const dashMod = getPanelDashboard();
  const cfg = dashMod.getDashboardTheme();
  const safeTab = previewTab === 'home' ? 'home' : 'customizar';
  const nextTab = safeTab === 'home' ? 'customizar' : 'home';

  const dash = await dashMod.renderDashboardAttachment(safeTab, {
    guild: interaction.guild,
    headerTitle: safeTab === 'home' ? 'Prévia — Visão Geral' : 'Editor da Dashboard',
  });

  const currentPresetLabel = dashMod.DASHBOARD_THEME_PRESETS[cfg.preset]?.label || 'Tema Personalizado';
  const currentEffectLabel = DASH_EFFECT_LABELS[cfg.effect] || cfg.effect;

  const presetSelect = new StringSelectMenuBuilder()
    .setCustomId(`panel_cust_dash_preset:${safeTab}`)
    .setPlaceholder(`Tema: ${currentPresetLabel}`)
    .addOptions(
      Object.entries(dashMod.DASHBOARD_THEME_PRESETS).map(([key, item]) =>
        makeOption({
          label: item.label,
          description: item.desc,
          value: key,
          emoji: UI_EMOJI.edit,
          isDefault: cfg.preset === key,
        })
      )
    );

  const opacitySelect = new StringSelectMenuBuilder()
    .setCustomId(`panel_cust_dash_opacity:${safeTab}`)
    .setPlaceholder(`Transparência dos Cards: ${Math.round(cfg.cardOpacity * 100)}%`)
    .addOptions(
      dashMod.DASHBOARD_OPACITY_OPTIONS.map((opt) =>
        makeOption({
          label: opt.label,
          description: opt.desc,
          value: opt.value,
          isDefault: Math.abs(cfg.cardOpacity - Number(opt.value)) < 0.04,
        })
      )
    );

  const effectSelect = new StringSelectMenuBuilder()
    .setCustomId(`panel_cust_dash_effect:${safeTab}`)
    .setPlaceholder(`Efeito: ${currentEffectLabel}`)
    .addOptions(
      dashMod.DASHBOARD_EFFECT_OPTIONS.map((opt) =>
        makeOption({
          label: opt.label,
          description: opt.desc,
          value: opt.value,
          isDefault: cfg.effect === opt.value,
        })
      )
    );

  const row4 = new ActionRowBuilder().addComponents(
    makeButton({
      customId: `panel_cust_dash_colors:${safeTab}`,
      label: 'Cores & Gradiente',
      emoji: UI_EMOJI.edit,
      style: ButtonStyle.Primary,
    }),
    makeButton({
      customId: `panel_cust_dash_images_modal:${safeTab}`,
      label: 'Alterar Plano de Fundo',
      emoji: UI_EMOJI.add,
      style: ButtonStyle.Success,
    })
  );

  const row5 = new ActionRowBuilder().addComponents(
    makeButton({
      customId: `panel_cust_dash_preview:${nextTab}`,
      label: safeTab === 'home' ? 'Ver Paleta' : 'Ver na Home',
      emoji: getEmoji('ranking'),
      style: ButtonStyle.Secondary,
    }),
    makeButton({
      customId: `panel_cust_dash_reset:${safeTab}`,
      label: 'Resetar (All Black)',
      emoji: UI_EMOJI.error,
      style: ButtonStyle.Danger,
    }),
    makeBackButton('panel_nav:customizar')
  );

  const gallery = new MediaGalleryBuilder().addItems(
    new MediaGalleryItemBuilder().setURL(dash.url)
  );

  return {
    isV2: true,
    payload: [
      gallery,
      new ActionRowBuilder().addComponents(presetSelect),
      new ActionRowBuilder().addComponents(opacitySelect),
      new ActionRowBuilder().addComponents(effectSelect),
      row4,
      row5,
    ],
    files: dash.attachment ? [dash.attachment] : [],
  };
}

async function buildDashboardAreaColorsViewData(interaction, selectedArea = 'bgColor', previewTab = 'customizar') {
  const dashMod = getPanelDashboard();
  const cfg = dashMod.getDashboardTheme();
  const areaObj = DASH_COLOR_AREAS.find((a) => a.key === selectedArea) || DASH_COLOR_AREAS[0];
  const safeTab = previewTab === 'home' ? 'home' : 'customizar';
  const nextTab = safeTab === 'home' ? 'customizar' : 'home';
  const currentHex = cfg[areaObj.key] || '#050506';

  const dash = await dashMod.renderDashboardAttachment(safeTab, {
    guild: interaction.guild,
    headerTitle: `Cor — ${areaObj.label}`,
  });

  const areaSelect = new StringSelectMenuBuilder()
    .setCustomId(`panel_cust_dash_area_pick:${safeTab}`)
    .setPlaceholder(`Área: ${areaObj.label} (${currentHex})`)
    .addOptions(
      DASH_COLOR_AREAS.map((a) =>
        makeOption({
          label: `${a.label} (${cfg[a.key] || ''})`,
          description: a.desc,
          value: a.key,
          emoji: UI_EMOJI.edit,
          isDefault: a.key === areaObj.key,
        })
      )
    );

  const swatchSelect = new StringSelectMenuBuilder()
    .setCustomId(`panel_cust_dash_area_swatch:${areaObj.key}:${safeTab}`)
    .setPlaceholder(`Escolher cor pronta para ${areaObj.label}`)
    .addOptions(
      dashMod.DASHBOARD_COLOR_SWATCHES.map((s) =>
        makeOption({
          label: s.label,
          value: s.value,
          isDefault: currentHex.toUpperCase() === s.value.toUpperCase(),
        })
      )
    );

  const row3 = new ActionRowBuilder().addComponents(
    makeButton({
      customId: `panel_cust_dash_area_hex:${areaObj.key}:${safeTab}`,
      label: 'HEX da Área',
      emoji: UI_EMOJI.edit,
      style: ButtonStyle.Primary,
    }),
    makeButton({
      customId: `panel_cust_dash_all_hex:${areaObj.key}:${safeTab}`,
      label: 'Editar Todas (HEX)',
      emoji: UI_EMOJI.edit,
      style: ButtonStyle.Secondary,
    })
  );

  const row4 = new ActionRowBuilder().addComponents(
    makeButton({
      customId: `panel_cust_dash_colors_preview:${areaObj.key}:${nextTab}`,
      label: safeTab === 'home' ? 'Ver Paleta' : 'Ver na Home',
      emoji: getEmoji('ranking'),
      style: ButtonStyle.Secondary,
    }),
    makeBackButton(`panel_cust_dash_open:${safeTab}`, 'Voltar ao Editor')
  );

  const gallery = new MediaGalleryBuilder().addItems(
    new MediaGalleryItemBuilder().setURL(dash.url)
  );

  return {
    isV2: true,
    payload: [
      gallery,
      new ActionRowBuilder().addComponents(areaSelect),
      new ActionRowBuilder().addComponents(swatchSelect),
      row3,
      row4,
    ],
    files: dash.attachment ? [dash.attachment] : [],
  };
}

// -------------------- PRÉVIA REAL DAS CORES DAS EMBEDS --------------------

function buildRealAreaPreviewContainer(areaKey, interaction = null) {
  const storeName = getSetting('store_name', 'WW SENSI');
  const guildName = interaction?.guild?.name || storeName;
  const guildIcon = interaction?.guild?.iconURL?.({ extension: 'png', size: 256 }) || null;
  const userAvatar = interaction?.user?.displayAvatarURL?.({ extension: 'png', size: 256 }) || guildIcon;
  const userId = interaction?.user?.id || '0';
  const username = interaction?.user?.username || 'Cliente';

  const cartHandler = require('./cartHandler');
  const ticketService = require('./ticketService');

  if (areaKey === 'product_panel') {
    const sampleProd = getSampleProductForPreview({ clearIndividualColor: true });
    return cartHandler.buildProductPanelContainer(sampleProd, { preview: true });
  }

  if (areaKey === 'cart') {
    const accent = getAccentColor('cart', null);
    const container = new ContainerBuilder()
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(`### ${getEmoji('delivered')} Revisão do Pedido`))
      .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent('Revise os detalhes do seu pedido abaixo antes de ir para o pagamento.')
      )
      .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          [
            `${getEmoji('stock')} **1x PACK 24K** — \`R$ 16,90\``,
            '',
            '**Quantidade:** 1 • **Subtotal:** `R$ 16,90`',
            '**Total:** `R$ 16,90`',
          ].join('\n')
        )
      )
      .addSeparatorComponents(new SeparatorBuilder().setDivider(false).setSpacing(SeparatorSpacingSize.Small))
      .addTextDisplayComponents(new TextDisplayBuilder().setContent('-# ID do Pedido `PED-PREVIEW`'));
    if (accent !== null) container.setAccentColor(accent);
    return container;
  }

  if (areaKey === 'delivery') {
    const accent = getAccentColor('delivery', theme.colors.success);
    const container = new ContainerBuilder();
    if (accent !== null) container.setAccentColor(accent);
    container
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `### ${getEmoji('delivered')} Entrega Realizada\n\nSeu produto foi liberado nesta mensagem\n-# Confira as informações abaixo`
        )
      )
      .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));

    const info = [
      `**${getEmoji('stock')} Produto Adquirido**`,
      '-# **PACK 24K** • `R$ 16,90`',
      '-# ID do pedido `PED-PREVIEW`',
    ].join('\n');

    if (guildIcon) {
      container.addSectionComponents(
        new SectionBuilder()
          .addTextDisplayComponents(new TextDisplayBuilder().setContent(info))
          .setThumbnailAccessory(new ThumbnailBuilder().setURL(guildIcon))
      );
    } else {
      container.addTextDisplayComponents(new TextDisplayBuilder().setContent(info));
    }

    container
      .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# ${guildName} • Cópia na sua DM`));
    return container;
  }

  if (areaKey === 'ticket_panel') {
    return ticketService.buildTicketPanelContainer({ preview: true });
  }

  if (areaKey === 'ticket_open') {
    const parts = ticketService.buildTicketOpenPreviewComponents();
    const found = Array.isArray(parts)
      ? parts.find((c) => c && typeof c.addSeparatorComponents === 'function')
      : parts;
    if (found) return found;
  }

  if (areaKey === 'logs_sales') {
    return createContainer({
      color: getAccentColor('logs_sales', theme.colors.success),
      title: `${getEmoji('delivered')} Venda Aprovada e Entregue`,
      subtitle: 'Pagamento confirmado automaticamente e produto entregue ao comprador.',
      sections: [
        [
          '**Detalhes da Venda:**',
          '-# Pedido: `#PED-PREVIEW`',
          `-# Cliente: <@${userId}>`,
          '-# Produto: **1x PACK 24K**',
          '-# Valor pago: `R$ 16,90`',
        ].join('\n'),
      ],
      thumbnailUrl: guildIcon,
      footer: getOfficialFooter('Prévia Log de Vendas'),
    });
  }

  if (areaKey === 'logs_tickets') {
    return createContainer({
      color: getAccentColor('logs_tickets', null),
      title: `${getEmoji('tickets')} Ticket Encerrado`,
      subtitle: 'Registro completo e transcript visual anexado em HTML.',
      sections: [
        [
          '**Detalhes do Chamado:**',
          '-# Protocolo: `#TKT-0001`',
          `-# Cliente: <@${userId}>`,
          '-# Categoria: Suporte Técnico',
          '-# Motivo: Atendimento concluído',
        ].join('\n'),
      ],
      thumbnailUrl: userAvatar,
      footer: getOfficialFooter('Prévia Log de Tickets'),
    });
  }

  if (areaKey === 'logs_mod') {
    return createContainer({
      color: getAccentColor('logs_mod', theme.colors.success),
      title: `${getEmoji('welcome')} Novo Membro Entrou`,
      subtitle: `Um usuário ingressou em **${guildName}**.`,
      sections: [
        [
          '**Perfil do Membro:**',
          `-# Usuário: <@${userId}> (\`${username}\`)`,
          '-# Conta criada: 01/01/2025 (`714 dia(s)`)',
          '-# Membros no servidor: `2.050`',
        ].join('\n'),
      ],
      thumbnailUrl: userAvatar,
      footer: getOfficialFooter('Prévia Log de Moderação'),
    });
  }

  if (areaKey === 'public_purchase') {
    const pubCfg = getPublicPurchaseLogConfig();
    const palette = PUBLIC_CARD_THEMES[pubCfg.themeKey] || PUBLIC_CARD_THEMES.DARK;
    const sample = {
      userMention: `<@${userId}>`,
      username,
      productName: 'PACK 24K',
      priceText: 'R$ 16,90',
      orderId: 'PED-0001',
      storeName,
    };
    return createContainer({
      color: getAccentColor('public_purchase', palette.accent),
      title: `${getEmoji('delivered')} ${emojis.resolveText(resolvePurchasePlaceholders(pubCfg.title, sample))}`,
      subtitle: emojis.resolveText(resolvePurchasePlaceholders(pubCfg.description, sample)),
      sections: [
        '**Resumo da Compra:**\n-# Produto: **PACK 24K**\n-# Valor: `R$ 16,90`\n-# Pedido: `#PED-0001`',
      ],
      thumbnailUrl: guildIcon,
      footer: emojis.resolveText(resolvePurchasePlaceholders(pubCfg.footer, sample)) || getOfficialFooter(),
    });
  }

  if (areaKey === 'feedback_dm') {
    return ticketService.buildTicketRatingDmContainer({
      ticket: { ticket_id: 'TKT-0001', category_label: 'Suporte Técnico' },
      serverName: guildName,
      preview: true,
    });
  }

  return createContainer({
    color: getAccentColor('global', null),
    title: `${getEmoji('store')} Painel — ${storeName}`,
    subtitle: 'Cor Padrão Global aplicada nos menus e herdada pelas demais áreas.',
    sections: [
      [
        `**Loja:** ${storeName}`,
        '**Banco Ativo:** Woovi Pix',
        '**Vendas Hoje:** `R$ 199,00` (10 pedidos)',
      ].join('\n'),
    ],
    footer: getOfficialFooter('Prévia Global'),
  });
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
    `-# Log de Entregas: **${pubCfg.enabled ? 'ON' : 'OFF'}** (${pubCfg.mode} • Img: ${pubCfg.useProductImage ? 'ON' : 'OFF'})`,
    `-# Vitrine de Produtos: **${prodMode === 'CLASSIC' ? 'Embed Clássico' : 'Container V2'}**`,
    `-# Feedback na DM: **${fbCfg.enabled ? 'ON' : 'OFF'}**`,
  ].join('\n');

  const menu = new StringSelectMenuBuilder()
    .setCustomId('panel_cust_menu')
    .setPlaceholder('Selecione o que deseja personalizar')
    .addOptions([
      makeOption({
        label: 'Dashboard (Visual & Tema)',
        description: 'All Black, gradientes, claro/escuro, Liquid Glass iOS e plano de fundo',
        value: 'dashboard_theme',
        emoji: UI_EMOJI.edit,
      }),
      makeOption({
        label: 'Logs de Entrega / Compras Públicas',
        description: 'Recibo PNG All Black com banner do produto, com/sem container e botões fixos',
        value: 'public_purchase',
        emoji: getEmoji('notify'),
      }),
      makeOption({ label: 'Editar Cores das Embeds', description: 'Altere as cores utilizadas nas embeds do bot', value: 'cores', emoji: UI_EMOJI.edit }),
      makeOption({ label: 'Personalizar Bot', description: 'Nickname, avatar, banner e status do bot', value: 'bot', emoji: getEmoji('ai') }),
      makeOption({ label: 'Marca', description: 'Customize o QR Code da sua marca', value: 'marca', emoji: getEmoji('qrcode') }),
      makeOption({ label: 'Mensagens de Produtos (V2)', description: 'Alternar entre Container V2 e Embed clássico para produtos', value: 'product_mode', emoji: getEmoji('products') }),
      makeOption({ label: 'Mensagem de Feedback (DM)', description: 'Customize a mensagem de feedback enviada na DM', value: 'feedback_dm', emoji: getEmoji('chats') }),
    ]);

  const container = createContainer({
    color: getAccentColor('global', null),
    title: `${UI_EMOJI.edit} Customizar — ${storeName}`,
    subtitle: 'Selecione abaixo a área que deseja personalizar com prévia ao vivo.',
    sections: [summary],
    footer: getOfficialFooter('Alterações salvas em tempo real'),
  });

  return withOutsideRows(container, [
    new ActionRowBuilder().addComponents(menu),
    new ActionRowBuilder().addComponents(makeBackButton('panel_nav:home')),
  ]);
}

function buildColorsView(selectedArea = 'global', interaction = null) {
  const areaObj = COLOR_AREAS.find((a) => a.key === selectedArea) || COLOR_AREAS[0];
  const currentMap = getCustomColorMap();
  const currentRaw = currentMap[areaObj.key] || 'DEFAULT';

  const previewContainer = buildRealAreaPreviewContainer(areaObj.key, interaction);
  previewContainer
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `-# ${UI_EMOJI.edit} **Editando:** ${areaObj.label} • **Cor atual:** ${describeAreaColor(areaObj.key)}`
      )
    );

  const areaSelect = new StringSelectMenuBuilder()
    .setCustomId('panel_cust_color_area')
    .setPlaceholder(`Área: ${areaObj.label}`)
    .addOptions(
      COLOR_AREAS.map((a) =>
        makeOption({
          label: a.label,
          description: a.desc,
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
    subtitle: 'Prévia em tempo real do perfil e status atual do bot neste servidor.',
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

async function buildBrandQrViewData(client = null) {
  const cfg = getQrBrandConfig();
  const qrBuffer = await generateBrandedQrBuffer(SAMPLE_QR_TEXT, client);
  const fileName = `qr_preview_${Date.now()}.png`;
  const attachment = new AttachmentBuilder(qrBuffer, { name: fileName });

  const container = new ContainerBuilder()
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `### ${getEmoji('qrcode')} Marca — QR Code Pix (HD)\nPrévia em alta definição (1024×1024) do QR Code gerado nos carrinhos.`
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

  return {
    isV2: true,
    payload: withOutsideRows(container, rows),
    files: [attachment],
  };
}

async function buildSamplePurchaseData(interaction) {
  const cfg = getPublicPurchaseLogConfig();
  const sampleProd = getSampleProductForPreview();
  const guildIcon = interaction.guild?.iconURL?.({ extension: 'png', size: 256, forceStatic: true }) || null;
  const imgInfo = await resolveOrderProductImage(
    {
      product_id: sampleProd?.id,
      product_banner_url: sampleProd?.banner_url,
      product_preview_url: sampleProd?.preview_url,
      panel_channel_id: sampleProd?.panel_channel_id,
      panel_message_id: sampleProd?.panel_message_id,
    },
    cfg,
    interaction.client
  );
  const firstVar = sampleProd?.variations?.[0];
  const priceCents = firstVar?.price_cents || 1690;

  return {
    userMention: `<@${interaction.user.id}>`,
    buyerDisplayName: interaction.user.globalName || interaction.user.username,
    username: interaction.user.username,
    buyerAvatarUrl: interaction.user.displayAvatarURL({ extension: 'png', size: 256, forceStatic: true }),
    productName: sampleProd?.name || 'PACK 24K',
    variationName: firstVar?.name || '',
    quantity: 1,
    priceText: theme.formatCurrency(priceCents),
    orderId: 'PED-TESTE-01',
    storeName: getSetting('store_name', 'WW SENSI'),
    guildName: interaction.guild?.name || getSetting('store_name', 'WW SENSI'),
    guildId: interaction.guildId || interaction.guild?.id || null,
    guildIconUrl: guildIcon,
    bannerUrl: imgInfo.url,
    bannerSource: imgInfo.source,
    thumbnailUrl: imgInfo.url || guildIcon,
    useProductImage: cfg.useProductImage,
  };
}

function formatImgDiagnostic(cfg, sampleData, diag) {
  if (!cfg.useProductImage) {
    return sampleData.bannerUrl ? 'OFF (usando reserva)' : 'OFF';
  }
  if (!sampleData.bannerUrl) {
    return 'ON (produto sem imagem no editar)';
  }
  if (diag?.bannerAttempted) {
    if (diag.bannerLoaded) {
      return sampleData.bannerSource === 'reserva'
        ? 'ON (banner reserva)'
        : sampleData.bannerSource === 'vitrine'
          ? 'ON (puxada da vitrine)'
          : 'ON (banner do produto)';
    }
    return `ON (falha ao baixar: ${diag.bannerError || 'erro'})`;
  }
  return 'ON (banner do produto)';
}

async function buildPublicPurchaseViewData(interaction) {
  const cfg = getPublicPurchaseLogConfig();
  const sampleData = await buildSamplePurchaseData(interaction);
  const modeInfo = PUBLIC_MODES.find((m) => m.value === cfg.mode) || PUBLIC_MODES[0];

  const chSelect = new ChannelSelectMenuBuilder()
    .setCustomId('panel_cust_pub_channel')
    .setPlaceholder(cfg.channelId ? 'Alterar canal de entregas/compras' : 'Selecionar canal de entregas/compras')
    .setChannelTypes([ChannelType.GuildText, ChannelType.GuildAnnouncement]);

  const modeSelect = new StringSelectMenuBuilder()
    .setCustomId('panel_cust_pub_mode')
    .setPlaceholder(`Formato: ${modeInfo.label}`)
    .addOptions(
      PUBLIC_MODES.map((m) =>
        makeOption({
          label: m.label,
          description: m.desc,
          value: m.value,
          isDefault: cfg.mode === m.value,
        })
      )
    );

  const themeSelect = new StringSelectMenuBuilder()
    .setCustomId('panel_cust_pub_theme')
    .setPlaceholder(`Tema: ${PUBLIC_CARD_THEMES[cfg.themeKey]?.label || cfg.themeKey}`)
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

  const btnRow1 = new ActionRowBuilder().addComponents(
    makeButton({
      customId: 'panel_cust_pub_toggle',
      label: `Entregas: ${cfg.enabled ? 'ON' : 'OFF'}`,
      emoji: cfg.enabled ? UI_EMOJI.ok : UI_EMOJI.error,
      style: cfg.enabled ? ButtonStyle.Success : ButtonStyle.Secondary,
    }),
    makeButton({
      customId: 'panel_cust_pub_toggle_img',
      label: `Img Produto: ${cfg.useProductImage ? 'ON' : 'OFF'}`,
      emoji: cfg.useProductImage ? UI_EMOJI.ok : UI_EMOJI.error,
      style: cfg.useProductImage ? ButtonStyle.Success : ButtonStyle.Secondary,
    }),
    makeButton({ customId: 'panel_cust_pub_modal', label: 'Textos / Img', emoji: UI_EMOJI.edit, style: ButtonStyle.Primary })
  );

  const btnRow2 = new ActionRowBuilder().addComponents(
    makeButton({ customId: 'panel_cust_pub_buttons_menu', label: 'Botões Fixos', emoji: UI_EMOJI.add, style: ButtonStyle.Primary }),
    makeButton({ customId: 'panel_cust_pub_test', label: 'Enviar Teste', emoji: UI_EMOJI.ok, style: ButtonStyle.Success }),
    makeBackButton('panel_nav:customizar')
  );

  const controlRows = [
    new ActionRowBuilder().addComponents(chSelect),
    new ActionRowBuilder().addComponents(modeSelect),
    new ActionRowBuilder().addComponents(themeSelect),
    btnRow1,
    btnRow2,
  ];

  if (cfg.mode === 'EMBED') {
    const built = await buildPublicPurchasePayload(sampleData, { forceV2Preview: false, client: interaction.client });
    const imgStatus = formatImgDiagnostic(cfg, sampleData, built.diag);
    const embed = built.embed;
    embed.addFields({
      name: 'Configuração Atual',
      value: `Status: **${cfg.enabled ? 'ON' : 'OFF'}** • Img: **${imgStatus}** • Canal: ${cfg.channelId ? `<#${cfg.channelId}>` : 'Não definido'} • Botões Fixos: **${cfg.buttonsEnabled ? 'ON' : 'OFF'}**`,
      inline: false,
    });
    return {
      isV2: false,
      payload: { embeds: [embed], components: controlRows },
      files: [],
    };
  }

  const built = await buildPublicPurchasePayload(sampleData, { forceV2Preview: true, client: interaction.client });
  const imgStatus = formatImgDiagnostic(cfg, sampleData, built.diag);

  if (built.isRawGallery && built.gallery) {
    const infoLine = new TextDisplayBuilder().setContent(
      `-# **Status:** ${cfg.enabled ? 'ON' : 'OFF'} • **Img:** ${imgStatus} • **Canal:** ${cfg.channelId ? `<#${cfg.channelId}>` : 'Não definido'} • **Botões:** ${cfg.buttonsEnabled ? 'ON' : 'OFF'}`
    );
    return {
      isV2: true,
      payload: [built.gallery, infoLine, ...controlRows],
      files: built.files || [],
    };
  }

  const statusLine = [
    `**Status:** ${cfg.enabled ? 'Ativado' : 'Desativado'} • **Img Produto:** ${imgStatus} • **Canal:** ${cfg.channelId ? `<#${cfg.channelId}>` : 'Não definido'}`,
    `**Formato:** ${modeInfo.label} • **Botões Fixos:** ${cfg.buttonsEnabled ? 'ON' : 'OFF'}`,
  ].join('\n');

  built.container
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(statusLine));

  return {
    isV2: true,
    payload: withOutsideRows(built.container, controlRows),
    files: built.files || [],
  };
}

function buildPublicPurchaseButtonsView() {
  const cfg = getPublicPurchaseLogConfig();
  const buyTarget = cfg.buyCustomUrl
    ? `Link: ${cfg.buyCustomUrl}`
    : cfg.buyChannelId
      ? `<#${cfg.buyChannelId}>`
      : 'Não definido';
  const fbTarget = cfg.fbCustomUrl
    ? `Link: ${cfg.fbCustomUrl}`
    : cfg.fbChannelId
      ? `<#${cfg.fbChannelId}>`
      : 'Não definido';

  const container = createContainer({
    color: getAccentColor('public_purchase', null),
    title: `${UI_EMOJI.add} Botões Fixos — Log de Entregas`,
    subtitle: 'Os botões aparecem abaixo do recibo/card para redirecionar clientes às compras e feedbacks.',
    sections: [
      [
        `**Status dos Botões:** ${cfg.buttonsEnabled ? 'Ativado (ON)' : 'Desativado (OFF)'}`,
        `-# **Botão 1 (${cfg.buyBtnLabel}):** ${buyTarget}`,
        `-# **Botão 2 (${cfg.fbBtnLabel}):** ${fbTarget}`,
      ].join('\n'),
    ],
    footer: getOfficialFooter('Selecione os canais abaixo ou use Editar Nomes/Links'),
  });

  const buyChSelect = new ChannelSelectMenuBuilder()
    .setCustomId('panel_cust_pub_btn_ch:buy')
    .setPlaceholder(`1. Canal do botão "${cfg.buyBtnLabel}" (ex: vitrine/compras)`)
    .setChannelTypes([ChannelType.GuildText, ChannelType.GuildAnnouncement]);

  const fbChSelect = new ChannelSelectMenuBuilder()
    .setCustomId('panel_cust_pub_btn_ch:fb')
    .setPlaceholder(`2. Canal do botão "${cfg.fbBtnLabel}" (ex: feedbacks)`)
    .setChannelTypes([ChannelType.GuildText, ChannelType.GuildAnnouncement]);

  const row1 = new ActionRowBuilder().addComponents(
    makeButton({
      customId: 'panel_cust_pub_btn_toggle',
      label: `Botões: ${cfg.buttonsEnabled ? 'ON' : 'OFF'}`,
      emoji: cfg.buttonsEnabled ? UI_EMOJI.ok : UI_EMOJI.error,
      style: cfg.buttonsEnabled ? ButtonStyle.Success : ButtonStyle.Secondary,
    }),
    makeButton({
      customId: 'panel_cust_pub_btn_modal',
      label: 'Editar Nomes / Links',
      emoji: UI_EMOJI.edit,
      style: ButtonStyle.Primary,
    })
  );

  const row2 = new ActionRowBuilder().addComponents(
    makeButton({
      customId: 'panel_cust_pub_btn_clear',
      label: 'Limpar Links',
      emoji: UI_EMOJI.error,
      style: ButtonStyle.Danger,
    }),
    makeBackButton('panel_cust_pub_back', 'Voltar p/ Entregas')
  );

  return {
    isV2: true,
    payload: withOutsideRows(container, [
      new ActionRowBuilder().addComponents(buyChSelect),
      new ActionRowBuilder().addComponents(fbChSelect),
      row1,
      row2,
    ]),
    files: [],
  };
}

function buildProductModeViewData() {
  const mode = getProductDisplayMode();
  const isV2 = mode === 'V2';
  const cartHandler = require('./cartHandler');
  const sampleProd = getSampleProductForPreview({ clearIndividualColor: false });
  const currentColorRaw = getCustomColorMap().product_panel || 'DEFAULT';

  const presetColorSelect = new StringSelectMenuBuilder()
    .setCustomId('panel_cust_prod_mode_color')
    .setPlaceholder('Cor lateral da vitrine (prévia em tempo real)')
    .addOptions(
      COLOR_PRESETS.map((p) =>
        makeOption({
          label: p.label,
          description: p.desc,
          value: p.value,
          isDefault: currentColorRaw === p.value,
        })
      )
    );

  const buttons = pairRows([
    makeButton({
      customId: 'panel_cust_prod_mode_toggle',
      label: isV2 ? 'Usar Embed Clássico' : 'Usar Container V2',
      emoji: UI_EMOJI.edit,
      style: ButtonStyle.Primary,
    }),
    makeButton({
      customId: 'panel_cust_color_hex:product_panel',
      label: 'Cor Personalizada (HEX)',
      emoji: UI_EMOJI.edit,
      style: ButtonStyle.Secondary,
    }),
    makeBackButton('panel_nav:customizar'),
  ]);

  if (!isV2) {
    const classicPayload = cartHandler.buildProductPanelPayload(sampleProd, { preview: true });
    const classicEmbed = classicPayload.embeds?.[0]
      ? EmbedBuilder.from(classicPayload.embeds[0])
      : new EmbedBuilder().setTitle(sampleProd.name || 'Produto').setDescription(sampleProd.description || 'Prévia');

    classicEmbed.addFields({
      name: 'Modo Atual',
      value: '**Embed Clássico** — prévia real acima em tempo real.',
      inline: false,
    });

    return {
      isV2: false,
      payload: {
        embeds: [classicEmbed],
        components: [new ActionRowBuilder().addComponents(presetColorSelect), ...buttons],
      },
      files: [],
    };
  }

  const previewContainer = cartHandler.buildProductPanelContainer(sampleProd, { preview: true });
  previewContainer
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        '-# **Modo Atual: Container V2** (prévia real acima em tempo real).'
      )
    );

  return {
    isV2: true,
    payload: withOutsideRows(previewContainer, [new ActionRowBuilder().addComponents(presetColorSelect), ...buttons]),
    files: [],
  };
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
        `-# **Status na DM:** ${cfg.enabled ? 'Ativado' : 'Desativado'} • Placeholders: \`{category}\`, \`{server}\`, \`{ticket_id}\``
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

  const dashMod = getPanelDashboard();

  if (interaction.isStringSelectMenu() && customId === 'panel_cust_menu') {
    const selected = interaction.values[0];
    if (selected === 'dashboard_theme') {
      await interaction.deferUpdate();
      const view = await buildDashboardEditorViewData(interaction, 'customizar');
      await respondLiveView(interaction, { ...view, alreadyDeferred: true });
      return true;
    }
    if (selected === 'cores') {
      await respondLiveView(interaction, { isV2: true, payload: buildColorsView('global', interaction), files: [] });
      return true;
    }
    if (selected === 'bot') {
      await respondLiveView(interaction, { isV2: true, payload: buildBotProfileView(interaction), files: [] });
      return true;
    }
    if (selected === 'marca') {
      await interaction.deferUpdate();
      const view = await buildBrandQrViewData(interaction.client);
      await respondLiveView(interaction, { ...view, alreadyDeferred: true });
      return true;
    }
    if (selected === 'public_purchase') {
      const pubCfg = getPublicPurchaseLogConfig();
      const targetIsV2 = pubCfg.mode !== 'EMBED';
      if (isInteractionMessageV2(interaction) === targetIsV2) {
        await interaction.deferUpdate();
        const view = await buildPublicPurchaseViewData(interaction);
        await respondLiveView(interaction, { ...view, alreadyDeferred: true });
      } else {
        const view = await buildPublicPurchaseViewData(interaction);
        await respondLiveView(interaction, view);
      }
      return true;
    }
    if (selected === 'product_mode') {
      const view = buildProductModeViewData();
      await respondLiveView(interaction, view);
      return true;
    }
    if (selected === 'feedback_dm') {
      await respondLiveView(interaction, { isV2: true, payload: buildFeedbackDmView(interaction), files: [] });
      return true;
    }
  }

  // ---- 0. EDITOR VISUAL DA DASHBOARD ----
  if (interaction.isButton() && customId.startsWith('panel_cust_dash_open:')) {
    const tab = customId.split(':')[1] || 'customizar';
    await interaction.deferUpdate();
    const view = await buildDashboardEditorViewData(interaction, tab);
    await respondLiveView(interaction, { ...view, alreadyDeferred: true });
    return true;
  }

  if (interaction.isStringSelectMenu() && customId.startsWith('panel_cust_dash_preset:')) {
    const tab = customId.split(':')[1] || 'customizar';
    const key = interaction.values[0];
    const preset = dashMod.DASHBOARD_THEME_PRESETS[key];
    if (preset) {
      dashMod.saveDashboardTheme({
        preset: key,
        bgColor: preset.bgColor,
        bgColor2: preset.bgColor2 || preset.bgColor,
        sidebarColor: preset.sidebarColor,
        cardColor: preset.cardColor,
        accentColor: preset.accentColor,
        cardOpacity: preset.cardOpacity,
        effect: preset.effect,
      });
    }
    await interaction.deferUpdate();
    const view = await buildDashboardEditorViewData(interaction, tab);
    await respondLiveView(interaction, { ...view, alreadyDeferred: true });
    return true;
  }

  if (interaction.isStringSelectMenu() && customId.startsWith('panel_cust_dash_opacity:')) {
    const tab = customId.split(':')[1] || 'customizar';
    const val = Number(interaction.values[0]);
    if (Number.isFinite(val)) {
      dashMod.saveDashboardTheme({ cardOpacity: val, preset: 'custom' });
    }
    await interaction.deferUpdate();
    const view = await buildDashboardEditorViewData(interaction, tab);
    await respondLiveView(interaction, { ...view, alreadyDeferred: true });
    return true;
  }

  if (interaction.isStringSelectMenu() && customId.startsWith('panel_cust_dash_effect:')) {
    const tab = customId.split(':')[1] || 'customizar';
    const eff = interaction.values[0];
    const patch = { effect: eff, preset: 'custom' };
    if (eff === 'liquid_glass' && dashMod.getDashboardTheme().cardOpacity > 0.65) {
      patch.cardOpacity = 0.48;
    }
    dashMod.saveDashboardTheme(patch);
    await interaction.deferUpdate();
    const view = await buildDashboardEditorViewData(interaction, tab);
    await respondLiveView(interaction, { ...view, alreadyDeferred: true });
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_cust_dash_preview:')) {
    const nextTab = customId.split(':')[1] || 'home';
    await interaction.deferUpdate();
    const view = await buildDashboardEditorViewData(interaction, nextTab);
    await respondLiveView(interaction, { ...view, alreadyDeferred: true });
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_cust_dash_reset:')) {
    const tab = customId.split(':')[1] || 'customizar';
    dashMod.resetDashboardTheme();
    await interaction.deferUpdate();
    const view = await buildDashboardEditorViewData(interaction, tab);
    await respondLiveView(interaction, { ...view, alreadyDeferred: true });
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_cust_dash_images_modal:')) {
    const tab = customId.split(':')[1] || 'customizar';
    const cfg = dashMod.getDashboardTheme();
    const modal = new ModalBuilder()
      .setCustomId(`panel_cust_dash_images_submit:${tab}`)
      .setTitle('Alterar Plano de Fundo');

    modal.addComponents(
      makeTextInput({
        customId: 'bg_image_url',
        label: 'Fundo Geral URL (vazio = All Black/gradiente)',
        placeholder: 'https://.../fundo.png',
        value: cfg.bgImageUrl || '',
        required: false,
      }),
      makeTextInput({
        customId: 'hero_image_url',
        label: 'Fundo Card Hero URL (vazio = arte padrão)',
        placeholder: 'https://.../hero.png',
        value: cfg.heroImageUrl || '',
        required: false,
      }),
      makeTextInput({
        customId: 'revenue_image_url',
        label: 'Card 3D Faturamento (URL, OFF ou vazio)',
        placeholder: 'Vazio = adapta cor do tema | OFF = ocultar',
        value: cfg.revenueImageUrl || '',
        required: false,
      })
    );
    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && customId.startsWith('panel_cust_dash_images_submit:')) {
    const tab = customId.split(':')[1] || 'customizar';
    const bgUrl = interaction.fields.getTextInputValue('bg_image_url').trim();
    const heroUrl = interaction.fields.getTextInputValue('hero_image_url').trim();
    const revUrl = interaction.fields.getTextInputValue('revenue_image_url').trim();

    const isValidUrlOrEmpty = (u) => !u || Boolean(resolveValidImageUrl(u));
    const isValidRev = !revUrl || revUrl.toUpperCase() === 'OFF' || Boolean(resolveValidImageUrl(revUrl));

    if (!isValidUrlOrEmpty(bgUrl) || !isValidUrlOrEmpty(heroUrl) || !isValidRev) {
      await interaction.reply(
        buildStatusPayload({
          type: 'danger',
          title: `${UI_EMOJI.error} Link Inválido`,
          message: 'Use links começando com `https://`, `OFF` (no card 3D) ou deixe vazio para usar o padrão.',
          ephemeral: true,
        })
      );
      return true;
    }

    dashMod.saveDashboardTheme({
      bgImageUrl: bgUrl ? resolveValidImageUrl(bgUrl) : '',
      heroImageUrl: heroUrl ? resolveValidImageUrl(heroUrl) : '',
      revenueImageUrl: revUrl.toUpperCase() === 'OFF' ? 'OFF' : revUrl ? resolveValidImageUrl(revUrl) : '',
    });

    if (interaction.isFromMessage?.()) {
      await interaction.deferUpdate();
      const view = await buildDashboardEditorViewData(interaction, tab);
      await respondLiveView(interaction, { ...view, alreadyDeferred: true });
    } else {
      const view = await buildDashboardEditorViewData(interaction, tab);
      await interaction.reply(buildV2Payload(view.payload, { ephemeral: true, files: view.files }));
    }
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_cust_dash_colors:')) {
    const tab = customId.split(':')[1] || 'customizar';
    await interaction.deferUpdate();
    const view = await buildDashboardAreaColorsViewData(interaction, 'bgColor', tab);
    await respondLiveView(interaction, { ...view, alreadyDeferred: true });
    return true;
  }

  if (interaction.isStringSelectMenu() && customId.startsWith('panel_cust_dash_area_pick:')) {
    const tab = customId.split(':')[1] || 'customizar';
    const areaKey = interaction.values[0];
    await interaction.deferUpdate();
    const view = await buildDashboardAreaColorsViewData(interaction, areaKey, tab);
    await respondLiveView(interaction, { ...view, alreadyDeferred: true });
    return true;
  }

  if (interaction.isStringSelectMenu() && customId.startsWith('panel_cust_dash_area_swatch:')) {
    const [, areaKey, tab] = customId.split(':');
    dashMod.saveDashboardTheme({ [areaKey]: interaction.values[0], preset: 'custom' });
    await interaction.deferUpdate();
    const view = await buildDashboardAreaColorsViewData(interaction, areaKey, tab || 'customizar');
    await respondLiveView(interaction, { ...view, alreadyDeferred: true });
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_cust_dash_colors_preview:')) {
    const [, areaKey, nextTab] = customId.split(':');
    await interaction.deferUpdate();
    const view = await buildDashboardAreaColorsViewData(interaction, areaKey || 'bgColor', nextTab || 'home');
    await respondLiveView(interaction, { ...view, alreadyDeferred: true });
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_cust_dash_area_hex:')) {
    const [, areaKey, tab] = customId.split(':');
    const areaObj = DASH_COLOR_AREAS.find((a) => a.key === areaKey) || DASH_COLOR_AREAS[0];
    const cfg = dashMod.getDashboardTheme();
    const modal = new ModalBuilder()
      .setCustomId(`panel_cust_dash_area_hex_submit:${areaObj.key}:${tab || 'customizar'}`)
      .setTitle(theme.truncate(`Cor — ${areaObj.label}`, 45));

    modal.addComponents(
      makeTextInput({
        customId: 'hex',
        label: 'Código HEX (ex: #050506)',
        placeholder: '#050506',
        value: cfg[areaObj.key] || '',
        required: true,
        maxLength: 10,
      })
    );
    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && customId.startsWith('panel_cust_dash_area_hex_submit:')) {
    const [, areaKey, tab] = customId.split(':');
    const norm = normalizeHexColor(interaction.fields.getTextInputValue('hex'));
    if (!norm || !norm.startsWith('#')) {
      await interaction.reply(
        buildStatusPayload({
          type: 'danger',
          title: `${UI_EMOJI.error} Cor Inválida`,
          message: 'Informe um código HEX completo de 6 dígitos (ex: `#050506` ou `#FFFFFF`).',
          ephemeral: true,
        })
      );
      return true;
    }

    dashMod.saveDashboardTheme({ [areaKey]: norm, preset: 'custom' });

    if (interaction.isFromMessage?.()) {
      await interaction.deferUpdate();
      const view = await buildDashboardAreaColorsViewData(interaction, areaKey, tab || 'customizar');
      await respondLiveView(interaction, { ...view, alreadyDeferred: true });
    } else {
      const view = await buildDashboardAreaColorsViewData(interaction, areaKey, tab || 'customizar');
      await interaction.reply(buildV2Payload(view.payload, { ephemeral: true, files: view.files }));
    }
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_cust_dash_all_hex:')) {
    const [, areaKey, tab] = customId.split(':');
    const cfg = dashMod.getDashboardTheme();
    const modal = new ModalBuilder()
      .setCustomId(`panel_cust_dash_all_hex_submit:${areaKey || 'bgColor'}:${tab || 'customizar'}`)
      .setTitle('Cores & Gradiente (HEX)');

    modal.addComponents(
      makeTextInput({ customId: 'bgColor', label: 'Fundo Cor 1 (HEX)', value: cfg.bgColor, required: true, maxLength: 10 }),
      makeTextInput({ customId: 'bgColor2', label: 'Fundo Cor 2 / Gradiente (HEX)', value: cfg.bgColor2 || cfg.bgColor, required: true, maxLength: 10 }),
      makeTextInput({ customId: 'sidebarColor', label: 'Barra Lateral / Sidebar (HEX)', value: cfg.sidebarColor, required: true, maxLength: 10 }),
      makeTextInput({ customId: 'cardColor', label: 'Cards Internos (HEX)', value: cfg.cardColor, required: true, maxLength: 10 }),
      makeTextInput({ customId: 'accentColor', label: 'Cor de Destaque (HEX)', value: cfg.accentColor, required: true, maxLength: 10 })
    );
    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && customId.startsWith('panel_cust_dash_all_hex_submit:')) {
    const [, areaKey, tab] = customId.split(':');
    const bgColor = normalizeHexColor(interaction.fields.getTextInputValue('bgColor'));
    const bgColor2 = normalizeHexColor(interaction.fields.getTextInputValue('bgColor2'));
    const sidebarColor = normalizeHexColor(interaction.fields.getTextInputValue('sidebarColor'));
    const cardColor = normalizeHexColor(interaction.fields.getTextInputValue('cardColor'));
    const accentColor = normalizeHexColor(interaction.fields.getTextInputValue('accentColor'));

    if (![bgColor, bgColor2, sidebarColor, cardColor, accentColor].every((c) => c && c.startsWith('#'))) {
      await interaction.reply(
        buildStatusPayload({
          type: 'danger',
          title: `${UI_EMOJI.error} HEX Inválido`,
          message: 'Todos os 5 campos precisam de códigos HEX válidos de 6 dígitos (ex: `#050506`).',
          ephemeral: true,
        })
      );
      return true;
    }

    dashMod.saveDashboardTheme({ bgColor, bgColor2, sidebarColor, cardColor, accentColor, preset: 'custom' });

    if (interaction.isFromMessage?.()) {
      await interaction.deferUpdate();
      const view = await buildDashboardAreaColorsViewData(interaction, areaKey || 'bgColor', tab || 'customizar');
      await respondLiveView(interaction, { ...view, alreadyDeferred: true });
    } else {
      const view = await buildDashboardAreaColorsViewData(interaction, areaKey || 'bgColor', tab || 'customizar');
      await interaction.reply(buildV2Payload(view.payload, { ephemeral: true, files: view.files }));
    }
    return true;
  }

  // ---- 1. CORES DAS EMBEDS ----
  if (interaction.isStringSelectMenu() && customId === 'panel_cust_color_area') {
    await respondLiveView(interaction, { isV2: true, payload: buildColorsView(interaction.values[0], interaction), files: [] });
    return true;
  }

  if (interaction.isStringSelectMenu() && customId.startsWith('panel_cust_color_preset:')) {
    const areaKey = customId.split(':')[1];
    setAreaAccentColor(areaKey, interaction.values[0]);
    await respondLiveView(interaction, { isV2: true, payload: buildColorsView(areaKey, interaction), files: [] });
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_cust_color_hex:')) {
    const areaKey = customId.split(':')[1];
    const current = getCustomColorMap()[areaKey] || '';
    const modal = new ModalBuilder()
      .setCustomId(`panel_cust_color_modal:${areaKey}`)
      .setTitle('Cor Personalizada (HEX)');
    modal.addComponents(
      makeTextInput({
        customId: 'hex',
        label: 'HEX (#050506), OFF ou DEFAULT',
        placeholder: '#050506',
        value: current,
        required: true,
        maxLength: 20,
      })
    );
    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && customId.startsWith('panel_cust_color_modal:')) {
    const areaKey = customId.split(':')[1];
    try {
      setAreaAccentColor(areaKey, interaction.fields.getTextInputValue('hex'));
      if (areaKey === 'product_panel' && !isInteractionMessageV2(interaction)) {
        await respondLiveView(interaction, buildProductModeViewData());
      } else {
        await respondLiveView(interaction, { isV2: true, payload: buildColorsView(areaKey, interaction), files: [] });
      }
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

  if (interaction.isButton() && customId === 'panel_cust_color_reset_all') {
    setSetting('custom_embed_colors', {});
    dashMod.invalidateDashboardCache('customizar');
    await respondLiveView(interaction, { isV2: true, payload: buildColorsView('global', interaction), files: [] });
    return true;
  }

  // ---- 2. PERSONALIZAR BOT ----
  if (interaction.isButton() && customId === 'panel_cust_bot_profile_modal') {
    const me = interaction.guild?.members?.me;
    const modal = new ModalBuilder().setCustomId('panel_cust_bot_profile_submit').setTitle('Personalizar Perfil do Bot');
    modal.addComponents(
      makeTextInput({
        customId: 'nickname',
        label: 'Apelido no servidor (opcional)',
        placeholder: 'Deixe vazio para manter o atual',
        value: me?.nickname || '',
        required: false,
        maxLength: 32,
      }),
      makeTextInput({
        customId: 'avatar_url',
        label: 'URL do novo Avatar (opcional)',
        placeholder: 'https://.../avatar.png',
        required: false,
      }),
      makeTextInput({
        customId: 'banner_url',
        label: 'URL do novo Banner (opcional)',
        placeholder: 'https://.../banner.png',
        required: false,
      })
    );
    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && customId === 'panel_cust_bot_profile_submit') {
    const fromMsg = Boolean(interaction.isFromMessage?.());
    if (fromMsg) await interaction.deferUpdate();
    else await interaction.reply(buildLoadingPayload('Aplicando alterações no perfil do bot...'));

    const nickname = interaction.fields.getTextInputValue('nickname').trim();
    const avatarUrl = interaction.fields.getTextInputValue('avatar_url').trim();
    const bannerUrl = interaction.fields.getTextInputValue('banner_url').trim();

    try {
      if (nickname && interaction.guild?.members?.me) {
        await interaction.guild.members.me.setNickname(nickname);
      }
      if (avatarUrl) {
        const buf = await fetchImageBufferFromUrl(avatarUrl, interaction.client);
        if (!buf) throw new Error('Não foi possível baixar a imagem do Avatar.');
        await interaction.client.user.setAvatar(buf);
      }
      if (bannerUrl) {
        const buf = await fetchImageBufferFromUrl(bannerUrl, interaction.client);
        if (!buf) throw new Error('Não foi possível baixar a imagem do Banner.');
        if (typeof interaction.client.user.setBanner === 'function') {
          await interaction.client.user.setBanner(buf);
        } else {
          const dataUri = `data:image/png;base64,${buf.toString('base64')}`;
          await interaction.client.rest.patch(Routes.user('@me'), { body: { banner: dataUri } });
        }
      }

      if (fromMsg) {
        await respondLiveView(interaction, { isV2: true, payload: buildBotProfileView(interaction), files: [], alreadyDeferred: true });
      } else {
        await interaction.editReply(stripFlags(buildV2Payload(buildBotProfileView(interaction), { ephemeral: true })));
      }
    } catch (err) {
      const errPayload = buildStatusPayload({
        type: 'danger',
        title: `${UI_EMOJI.error} Erro ao Atualizar Perfil`,
        message: translateError(err),
        ephemeral: true,
      });
      if (fromMsg) await interaction.followUp(errPayload);
      else await interaction.editReply(stripFlags(errPayload));
    }
    return true;
  }

  if (interaction.isButton() && customId === 'panel_cust_bot_status_modal') {
    const cfg = getBotPresenceConfig();
    const modal = new ModalBuilder().setCustomId('panel_cust_bot_status_submit').setTitle('Editar Status do Bot');
    modal.addComponents(
      makeTextInput({ customId: 'status', label: 'Status: online, idle, dnd, invisible', value: cfg.status, required: true, maxLength: 20 }),
      makeTextInput({ customId: 'activity_type', label: 'Tipo: PLAYING, WATCHING, LISTENING, CUSTOM', value: cfg.activityType, required: true, maxLength: 20 }),
      makeTextInput({ customId: 'activity_text', label: 'Texto do status (opcional)', placeholder: 'Ex: WW SENSI • Loja Automática', value: cfg.activityText, required: false, maxLength: 120 })
    );
    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && customId === 'panel_cust_bot_status_submit') {
    const status = interaction.fields.getTextInputValue('status').trim().toLowerCase();
    const activityType = interaction.fields.getTextInputValue('activity_type').trim().toUpperCase();
    const activityText = interaction.fields.getTextInputValue('activity_text').trim();

    if (!['online', 'idle', 'dnd', 'invisible'].includes(status) || !ACTIVITY_TYPE_MAP[activityType]) {
      await interaction.reply(
        buildStatusPayload({
          type: 'danger',
          title: `${UI_EMOJI.error} Valores Inválidos`,
          message: 'Use status (`online`, `idle`, `dnd`, `invisible`) e tipo (`PLAYING`, `WATCHING`, `LISTENING`, `COMPETING`, `CUSTOM`).',
          ephemeral: true,
        })
      );
      return true;
    }

    setSetting('custom_bot_status', status);
    setSetting('custom_bot_activity_type', activityType);
    setSetting('custom_bot_activity_text', activityText);
    applySavedBotPresence(interaction.client);

    await respondLiveView(interaction, { isV2: true, payload: buildBotProfileView(interaction), files: [] });
    return true;
  }

  if (interaction.isButton() && customId === 'panel_cust_bot_clear_banner') {
    await interaction.deferUpdate();
    try {
      if (typeof interaction.client.user.setBanner === 'function') {
        await interaction.client.user.setBanner(null);
      } else {
        await interaction.client.rest.patch(Routes.user('@me'), { body: { banner: null } });
      }
      await respondLiveView(interaction, { isV2: true, payload: buildBotProfileView(interaction), files: [], alreadyDeferred: true });
    } catch (err) {
      await interaction.followUp(
        buildStatusPayload({ type: 'danger', title: `${UI_EMOJI.error} Erro`, message: translateError(err), ephemeral: true })
      );
    }
    return true;
  }

  // ---- 3. MARCA / QR CODE HD ----
  if (interaction.isButton() && customId === 'panel_cust_qr_toggle_logo') {
    const next = !getQrBrandConfig().logoEnabled;
    setSetting('custom_qr_logo_enabled', next ? 'true' : 'false');
    dashMod.invalidateDashboardCache('customizar');
    await interaction.deferUpdate();
    await respondLiveView(interaction, { ...(await buildBrandQrViewData(interaction.client)), alreadyDeferred: true });
    return true;
  }

  if (interaction.isButton() && customId === 'panel_cust_qr_reset') {
    setSetting('custom_qr_fg_color', '#000000');
    setSetting('custom_qr_bg_color', '#FFFFFF');
    setSetting('custom_qr_logo_enabled', 'true');
    setSetting('custom_qr_logo_url', '');
    dashMod.invalidateDashboardCache('customizar');
    await interaction.deferUpdate();
    await respondLiveView(interaction, { ...(await buildBrandQrViewData(interaction.client)), alreadyDeferred: true });
    return true;
  }

  if (interaction.isButton() && customId === 'panel_cust_qr_modal') {
    const cfg = getQrBrandConfig();
    const modal = new ModalBuilder().setCustomId('panel_cust_qr_submit').setTitle('Customizar QR Code');
    modal.addComponents(
      makeTextInput({ customId: 'fg_color', label: 'Cor do QR em HEX (ex: #000000)', value: cfg.fgColor, required: true, maxLength: 10 }),
      makeTextInput({ customId: 'bg_color', label: 'Cor do fundo em HEX (ex: #FFFFFF)', value: cfg.bgColor, required: true, maxLength: 10 }),
      makeTextInput({ customId: 'logo_url', label: 'URL da logo central (opcional)', placeholder: 'Deixe vazio para usar a logo padrão', value: cfg.logoUrl, required: false })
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
    setSetting('custom_qr_logo_url', logoUrl ? resolveValidImageUrl(logoUrl) || '' : '');
    dashMod.invalidateDashboardCache('customizar');

    if (interaction.isFromMessage?.()) {
      await interaction.deferUpdate();
      await respondLiveView(interaction, { ...(await buildBrandQrViewData(interaction.client)), alreadyDeferred: true });
    } else {
      const view = await buildBrandQrViewData(interaction.client);
      await interaction.reply(buildV2Payload(view.payload, { ephemeral: true, files: view.files }));
    }
    return true;
  }

  // ---- 4. LOGS DE ENTREGA / COMPRAS PÚBLICAS + BOTÕES FIXOS ----
  if (interaction.isButton() && customId === 'panel_cust_pub_back') {
    const targetIsV2 = getPublicPurchaseLogConfig().mode !== 'EMBED';
    if (isInteractionMessageV2(interaction) === targetIsV2) {
      await interaction.deferUpdate();
      await respondLiveView(interaction, { ...(await buildPublicPurchaseViewData(interaction)), alreadyDeferred: true });
    } else {
      await respondLiveView(interaction, await buildPublicPurchaseViewData(interaction));
    }
    return true;
  }

  if (interaction.isButton() && customId === 'panel_cust_pub_toggle_img') {
    const next = !getPublicPurchaseLogConfig().useProductImage;
    setSetting('custom_public_purchase_use_product_image', next ? 'true' : 'false');
    const targetIsV2 = getPublicPurchaseLogConfig().mode !== 'EMBED';
    if (isInteractionMessageV2(interaction) === targetIsV2) {
      await interaction.deferUpdate();
      await respondLiveView(interaction, { ...(await buildPublicPurchaseViewData(interaction)), alreadyDeferred: true });
    } else {
      await respondLiveView(interaction, await buildPublicPurchaseViewData(interaction));
    }
    return true;
  }

  if (interaction.isButton() && customId === 'panel_cust_pub_buttons_menu') {
    await respondLiveView(interaction, buildPublicPurchaseButtonsView());
    return true;
  }

  if (interaction.isChannelSelectMenu() && customId.startsWith('panel_cust_pub_btn_ch:')) {
    const slot = customId.split(':')[1];
    const chId = interaction.values[0];
    if (slot === 'buy') {
      setSetting('custom_public_purchase_buy_channel_id', chId);
      setSetting('custom_public_purchase_buy_url', '');
    } else if (slot === 'fb') {
      setSetting('custom_public_purchase_fb_channel_id', chId);
      setSetting('custom_public_purchase_fb_url', '');
    }
    await respondLiveView(interaction, buildPublicPurchaseButtonsView());
    return true;
  }

  if (interaction.isButton() && customId === 'panel_cust_pub_btn_toggle') {
    const next = !getPublicPurchaseLogConfig().buttonsEnabled;
    setSetting('custom_public_purchase_buttons_enabled', next ? 'true' : 'false');
    await respondLiveView(interaction, buildPublicPurchaseButtonsView());
    return true;
  }

  if (interaction.isButton() && customId === 'panel_cust_pub_btn_clear') {
    setSetting('custom_public_purchase_buy_channel_id', '');
    setSetting('custom_public_purchase_buy_url', '');
    setSetting('custom_public_purchase_fb_channel_id', '');
    setSetting('custom_public_purchase_fb_url', '');
    await respondLiveView(interaction, buildPublicPurchaseButtonsView());
    return true;
  }

  if (interaction.isButton() && customId === 'panel_cust_pub_btn_modal') {
    const cfg = getPublicPurchaseLogConfig();
    const modal = new ModalBuilder().setCustomId('panel_cust_pub_btn_submit').setTitle('Botões Fixos — Entregas');
    modal.addComponents(
      makeTextInput({ customId: 'buy_label', label: 'Nome do Botão 1 (ex: Comprar)', value: cfg.buyBtnLabel, required: false, maxLength: 40 }),
      makeTextInput({ customId: 'buy_url', label: 'URL externa Botão 1 (opcional)', placeholder: 'Vazio = usa o canal selecionado', value: cfg.buyCustomUrl, required: false }),
      makeTextInput({ customId: 'fb_label', label: 'Nome do Botão 2 (ex: Feedbacks)', value: cfg.fbBtnLabel, required: false, maxLength: 40 }),
      makeTextInput({ customId: 'fb_url', label: 'URL externa Botão 2 (opcional)', placeholder: 'Vazio = usa o canal selecionado', value: cfg.fbCustomUrl, required: false })
    );
    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && customId === 'panel_cust_pub_btn_submit') {
    const buyLabel = interaction.fields.getTextInputValue('buy_label').trim() || 'Comprar';
    const buyUrl = interaction.fields.getTextInputValue('buy_url').trim();
    const fbLabel = interaction.fields.getTextInputValue('fb_label').trim() || 'Feedbacks';
    const fbUrl = interaction.fields.getTextInputValue('fb_url').trim();

    const okUrl = (u) => !u || Boolean(resolveValidImageUrl(u));
    if (!okUrl(buyUrl) || !okUrl(fbUrl)) {
      await interaction.reply(
        buildStatusPayload({
          type: 'danger',
          title: `${UI_EMOJI.error} Link Inválido`,
          message: 'Os links dos botões precisam começar com `https://` (ou deixe vazio para usar os canais selecionados).',
          ephemeral: true,
        })
      );
      return true;
    }

    setSetting('custom_public_purchase_buy_label', buyLabel);
    setSetting('custom_public_purchase_buy_url', buyUrl ? resolveValidImageUrl(buyUrl) : '');
    setSetting('custom_public_purchase_fb_label', fbLabel);
    setSetting('custom_public_purchase_fb_url', fbUrl ? resolveValidImageUrl(fbUrl) : '');

    await respondLiveView(interaction, buildPublicPurchaseButtonsView());
    return true;
  }

  if (interaction.isChannelSelectMenu() && customId === 'panel_cust_pub_channel') {
    setSetting('custom_public_purchase_channel_id', interaction.values[0]);
    dashMod.invalidateDashboardCache('customizar');
    const targetIsV2 = getPublicPurchaseLogConfig().mode !== 'EMBED';
    if (isInteractionMessageV2(interaction) === targetIsV2) {
      await interaction.deferUpdate();
      await respondLiveView(interaction, { ...(await buildPublicPurchaseViewData(interaction)), alreadyDeferred: true });
    } else {
      await respondLiveView(interaction, await buildPublicPurchaseViewData(interaction));
    }
    return true;
  }

  if (interaction.isStringSelectMenu() && customId === 'panel_cust_pub_mode') {
    const nextMode = interaction.values[0];
    setSetting('custom_public_purchase_mode', nextMode);
    dashMod.invalidateDashboardCache('customizar');
    const targetIsV2 = nextMode !== 'EMBED';
    if (isInteractionMessageV2(interaction) === targetIsV2) {
      await interaction.deferUpdate();
      await respondLiveView(interaction, { ...(await buildPublicPurchaseViewData(interaction)), alreadyDeferred: true });
    } else {
      await respondLiveView(interaction, await buildPublicPurchaseViewData(interaction));
    }
    return true;
  }

  if (interaction.isStringSelectMenu() && customId === 'panel_cust_pub_theme') {
    setSetting('custom_public_purchase_theme', interaction.values[0]);
    const targetIsV2 = getPublicPurchaseLogConfig().mode !== 'EMBED';
    if (isInteractionMessageV2(interaction) === targetIsV2) {
      await interaction.deferUpdate();
      await respondLiveView(interaction, { ...(await buildPublicPurchaseViewData(interaction)), alreadyDeferred: true });
    } else {
      await respondLiveView(interaction, await buildPublicPurchaseViewData(interaction));
    }
    return true;
  }

  if (interaction.isButton() && customId === 'panel_cust_pub_toggle') {
    const next = !getPublicPurchaseLogConfig().enabled;
    setSetting('custom_public_purchase_enabled', next ? 'true' : 'false');
    dashMod.invalidateDashboardCache('customizar');
    const targetIsV2 = getPublicPurchaseLogConfig().mode !== 'EMBED';
    if (isInteractionMessageV2(interaction) === targetIsV2) {
      await interaction.deferUpdate();
      await respondLiveView(interaction, { ...(await buildPublicPurchaseViewData(interaction)), alreadyDeferred: true });
    } else {
      await respondLiveView(interaction, await buildPublicPurchaseViewData(interaction));
    }
    return true;
  }

  if (interaction.isButton() && customId === 'panel_cust_pub_modal') {
    const cfg = getPublicPurchaseLogConfig();
    const modal = new ModalBuilder().setCustomId('panel_cust_pub_submit').setTitle('Editar Log de Entregas');
    modal.addComponents(
      makeTextInput({ customId: 'title', label: 'Título (ex: Compra Realizada)', value: cfg.title, required: true, maxLength: 120 }),
      makeTextInput({
        customId: 'description',
        label: 'Mensagem ({user}, {product}, {price})',
        style: TextInputStyle.Paragraph,
        value: cfg.description,
        required: true,
        maxLength: 1000,
      }),
      makeTextInput({ customId: 'footer', label: 'Rodapé (use {store})', placeholder: 'Entrega Automática • {store}', value: cfg.footer, required: false, maxLength: 180 }),
      makeTextInput({
        customId: 'fallback_banner_url',
        label: 'Banner Reserva URL (se produto sem imagem)',
        placeholder: 'Opcional — vazio usa só imagem do produto',
        value: cfg.fallbackBannerUrl || '',
        required: false,
      })
    );
    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && customId === 'panel_cust_pub_submit') {
    const title = interaction.fields.getTextInputValue('title').trim();
    const desc = interaction.fields.getTextInputValue('description').trim();
    const footer = interaction.fields.getTextInputValue('footer').trim();
    const fallbackBannerRaw = interaction.fields.getTextInputValue('fallback_banner_url').trim();

    if (fallbackBannerRaw && !resolveValidImageUrl(fallbackBannerRaw)) {
      await interaction.reply(
        buildStatusPayload({
          type: 'danger',
          title: `${UI_EMOJI.error} Link Inválido`,
          message: 'O link do Banner Reserva precisa começar com `https://` (ou deixe vazio).',
          ephemeral: true,
        })
      );
      return true;
    }

    if (typeof emojis.learnFromText === 'function') {
      emojis.learnFromText(`${title} ${desc} ${footer}`);
    }
    setSetting('custom_public_purchase_title', title);
    setSetting('custom_public_purchase_description', desc);
    setSetting('custom_public_purchase_footer', footer);
    setSetting('custom_public_purchase_fallback_banner_url', fallbackBannerRaw ? resolveValidImageUrl(fallbackBannerRaw) : '');

    const targetIsV2 = getPublicPurchaseLogConfig().mode !== 'EMBED';
    if (interaction.isFromMessage?.() && isInteractionMessageV2(interaction) === targetIsV2) {
      await interaction.deferUpdate();
      await respondLiveView(interaction, { ...(await buildPublicPurchaseViewData(interaction)), alreadyDeferred: true });
    } else {
      await respondLiveView(interaction, await buildPublicPurchaseViewData(interaction));
    }
    return true;
  }

  if (interaction.isButton() && customId === 'panel_cust_pub_test') {
    await interaction.reply(buildLoadingPayload('Gerando teste da Log de Entregas...'));
    const cfg = getPublicPurchaseLogConfig();
    const targetChannel = cfg.channelId
      ? await interaction.client.channels.fetch(cfg.channelId).catch(() => null)
      : interaction.channel;

    const sampleData = await buildSamplePurchaseData(interaction);
    const built = await buildPublicPurchasePayload(sampleData, { client: interaction.client });

    if (targetChannel && targetChannel.isTextBased()) {
      const sent = await targetChannel.send(built.payload);
      const url = `https://discord.com/channels/${interaction.guildId}/${targetChannel.id}/${sent.id}`;
      const imgDiag = formatImgDiagnostic(cfg, sampleData, built.diag);
      await interaction.editReply(
        stripFlags(
          buildStatusPayload({
            type: 'success',
            title: `${UI_EMOJI.ok} Teste Enviado`,
            message: `Prévia enviada em <#${targetChannel.id}> no formato **${cfg.mode}**.\n-# Imagem: **${imgDiag}**`,
            actionRows: [
              new ActionRowBuilder().addComponents(
                makeButton({ url, label: 'Ir para a mensagem', style: ButtonStyle.Link })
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

  // ---- 5. MENSAGENS DE PRODUTOS ----
  if (interaction.isButton() && customId === 'panel_cust_prod_mode_toggle') {
    const next = getProductDisplayMode() === 'V2' ? 'CLASSIC' : 'V2';
    setSetting('custom_product_display_mode', next);
    dashMod.invalidateDashboardCache('customizar');
    await respondLiveView(interaction, buildProductModeViewData());
    return true;
  }

  if (interaction.isStringSelectMenu() && customId === 'panel_cust_prod_mode_color') {
    setAreaAccentColor('product_panel', interaction.values[0]);
    await respondLiveView(interaction, buildProductModeViewData());
    return true;
  }

  // ---- 6. MENSAGEM DE FEEDBACK (DM) ----
  if (interaction.isButton() && customId === 'panel_cust_fb_toggle') {
    const next = !getFeedbackDmConfig().enabled;
    setSetting('custom_feedback_dm_enabled', next ? 'true' : 'false');
    dashMod.invalidateDashboardCache('customizar');
    await respondLiveView(interaction, { isV2: true, payload: buildFeedbackDmView(interaction), files: [] });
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
    dashMod.invalidateDashboardCache('customizar');
    await respondLiveView(interaction, { isV2: true, payload: buildFeedbackDmView(interaction), files: [] });
    return true;
  }

  if (interaction.isButton() && customId === 'panel_cust_fb_modal') {
    const cfg = getFeedbackDmConfig();
    const modal = new ModalBuilder().setCustomId('panel_cust_fb_submit').setTitle('Customizar Feedback (DM)');
    modal.addComponents(
      makeTextInput({ customId: 'title', label: 'Título', value: cfg.title, required: true, maxLength: 120 }),
      makeTextInput({
        customId: 'body',
        label: 'Mensagem ({category}, {server})',
        style: TextInputStyle.Paragraph,
        value: cfg.body,
        required: true,
        maxLength: 1000,
      }),
      makeTextInput({ customId: 'footer', label: 'Rodapé abaixo dos botões', placeholder: 'Opcional', value: cfg.footer, required: false, maxLength: 180 }),
      makeTextInput({ customId: 'star_emoji', label: 'Emoji dos botões de 1 a 5', value: cfg.starEmoji, required: false, maxLength: 60 })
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

    await respondLiveView(interaction, { isV2: true, payload: buildFeedbackDmView(interaction), files: [] });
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
  describeAreaColor,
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