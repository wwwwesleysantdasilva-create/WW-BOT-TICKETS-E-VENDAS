const path = require('path');
const {
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  SectionBuilder,
  ThumbnailBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  UserSelectMenuBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  ChannelType,
  MessageType,
  PermissionFlagsBits,
  AttachmentBuilder,
  MessageFlags,
} = require('discord.js');
const { getDb, getSetting, getSettingBool, getSettingJson, setSetting } = require('../database/db');
const theme = require('../ui/theme');
const emojis = require('../ui/emojis');
const {
  withOutsideRows,
  buildV2Payload,
  buildV2UpdatePayload,
} = require('../ui/containerHelper');
const { isStaff, ensureStaff } = require('../utils/permissions');
const dataCross = require('./dataCross');
const { logEvent } = require('./auditService');
const { generateChannelTranscript } = require('../utils/transcriptGenerator');
const customizerService = require('./customizerService');

const DEFAULT_TICKET_CATEGORIES = [
  { key: 'suporte', label: 'Suporte Técnico', description: 'Ajuda com produtos adquiridos e configuração.', emoji: '' },
  { key: 'pre_venda', label: 'Dúvidas Pré-Venda', description: 'Informações antes de realizar sua compra.', emoji: '' },
  { key: 'financeiro', label: 'Financeiro / MED', description: 'Pagamentos, comprovantes e questões financeiras.', emoji: '' },
  { key: 'parcerias', label: 'Parcerias', description: 'Propostas comerciais e divulgação.', emoji: '' },
];

const BANNER_POSITIONS = ['top', 'middle', 'bottom'];
const SCHEDULE_LINK = 'https://discord.com/channels/14577838';
const RATING_STAR_FALLBACK = '<:75645star:1530945292667715666>';

let scheduleWatcherStarted = false;
let scheduleCheckRunning = false;
let ticketSchemaChecked = false;

const lifecycleHooks = {
  onClaimed: null,
  onClosed: null,
};

function setTicketLifecycleHooks(hooks = {}) {
  if (typeof hooks.onClaimed === 'function') lifecycleHooks.onClaimed = hooks.onClaimed;
  if (typeof hooks.onClosed === 'function') lifecycleHooks.onClosed = hooks.onClosed;
}

function ensureTicketExtraColumns() {
  if (ticketSchemaChecked) return;
  const db = getDb();
  const cols = db.prepare('PRAGMA table_info(tickets)').all().map((c) => c.name);
  if (!cols.includes('control_message_id')) {
    db.exec('ALTER TABLE tickets ADD COLUMN control_message_id TEXT');
  }
  if (!cols.includes('linked_order_id')) {
    db.exec('ALTER TABLE tickets ADD COLUMN linked_order_id TEXT');
  }
  ticketSchemaChecked = true;
}

function getTicketByChannelId(channelId) {
  if (!channelId) return null;
  ensureTicketExtraColumns();
  return getDb()
    .prepare('SELECT * FROM tickets WHERE channel_id = ? ORDER BY created_at DESC LIMIT 1')
    .get(String(channelId));
}

function getEmoji(key, fallback = '') {
  return emojis.get(key) || fallback;
}

function safeComponentEmoji(raw) {
  if (!raw) return undefined;
  return emojis.toComponent(raw);
}

function resolveAccentColor(color, fallback = 0x22c55e) {
  if (typeof color === 'number' && Number.isFinite(color)) return color;
  if (typeof color === 'string') {
    const hex = color.trim().replace(/^#/, '');
    if (/^[0-9a-f]{6}$/i.test(hex)) return parseInt(hex, 16);
  }
  return fallback;
}

function buildStandardContainer({
  accentColor = null,
  header = '',
  sections = [],
  thumbnailUrl = null,
  footer = null,
} = {}) {
  const container = new ContainerBuilder();
  if (accentColor !== null && accentColor !== undefined) {
    container.setAccentColor(resolveAccentColor(accentColor));
  }

  const validThumb = /^https?:\/\/\S+$/i.test(String(thumbnailUrl || '').trim())
    ? String(thumbnailUrl).trim()
    : null;

  let hasBlock = false;
  if (header) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(header));
    hasBlock = true;
  }

  const cleanSections = sections.filter((s) => typeof s === 'string' && s.trim().length > 0);
  cleanSections.forEach((sec, idx) => {
    if (hasBlock) {
      container.addSeparatorComponents(
        new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small)
      );
    }
    if (idx === 0 && validThumb) {
      container.addSectionComponents(
        new SectionBuilder()
          .addTextDisplayComponents(new TextDisplayBuilder().setContent(theme.truncate(sec, 2200)))
          .setThumbnailAccessory(new ThumbnailBuilder().setURL(validThumb))
      );
    } else {
      container.addTextDisplayComponents(new TextDisplayBuilder().setContent(theme.truncate(sec, 2200)));
    }
    hasBlock = true;
  });

  if (footer) {
    if (hasBlock) {
      container.addSeparatorComponents(
        new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small)
      );
    }
    const cleanFooter = String(footer).trim();
    const formatted = cleanFooter.startsWith('-#') ? cleanFooter : `-# ${cleanFooter}`;
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(theme.truncate(formatted, 500)));
  }

  return container;
}

function buildNoticeContainer({
  type = 'neutral',
  emojiKey = null,
  title = '',
  subtitle = '',
  details = [],
  thumbnailUrl = null,
  footer = null,
} = {}) {
  const accentMap = {
    success: theme.colors.success,
    warning: theme.colors.warning,
    danger: theme.colors.danger,
    neutral: null,
  };
  const defaultEmojiMap = {
    success: 'check',
    warning: 'warn',
    danger: 'error',
    neutral: 'tickets',
  };

  const icon = getEmoji(emojiKey || defaultEmojiMap[type] || 'tickets');
  const headerLines = [`### ${icon ? `${icon} ` : ''}${title}`];
  if (subtitle) headerLines.push(subtitle);

  return buildStandardContainer({
    accentColor: accentMap[type] ?? null,
    header: headerLines.join('\n'),
    sections: details,
    thumbnailUrl,
    footer,
  });
}

function buildNoticePayload(options = {}) {
  const { actionRows = [], files = [], ephemeral = true } = options;
  const container = buildNoticeContainer(options);
  const content = actionRows.length ? withOutsideRows(container, actionRows) : container;
  return buildV2Payload(content, { ephemeral, files });
}

function buildLoadingPayload(text = 'Carregando...', ephemeral = true) {
  const container = new ContainerBuilder().addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      `${getEmoji('loading', '<a:loading:1562856824267472906>')} **${text}**`
    )
  );
  return buildV2Payload(container, { ephemeral });
}

function stripFlags(payload) {
  if (!payload || typeof payload !== 'object') return payload;
  const { flags: _ignored, ...rest } = payload;
  return rest;
}

function makeRedirectRow(url, label = 'Ir para o ticket', emojiKey = 'tickets') {
  const btn = new ButtonBuilder().setLabel(label).setStyle(ButtonStyle.Link).setURL(url);
  const em = emojiKey ? safeComponentEmoji(emojiKey) : undefined;
  if (em) btn.setEmoji(em);
  return [new ActionRowBuilder().addComponents(btn)];
}

function getCustomerSlug(user) {
  const raw = user?.username || user?.tag || 'cliente';
  return raw.toLowerCase().replace(/[^a-z0-9._-]/g, '').slice(0, 22) || 'cliente';
}

function stripEmojis(str) {
  return String(str || '')
    .replace(/<a?:[a-zA-Z0-9_]+:\d+>/g, '')
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{200D}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildTicketThreadName(label, user) {
  const cleanLabel = stripEmojis(label) || 'Atendimento';
  const slug = getCustomerSlug(user);
  return `• ${cleanLabel} - ${slug}`.slice(0, 100);
}

function generateSequentialTicketId() {
  const db = getDb();
  const rows = db.prepare('SELECT ticket_id FROM tickets').all();
  let maxNum = 0;

  for (const row of rows) {
    const match = String(row?.ticket_id || '').match(/^TKT-(\d+)$/i);
    if (match) {
      const n = Number(match[1]);
      if (Number.isFinite(n) && n > maxNum) maxNum = n;
    }
  }

  let next = maxNum + 1;
  while (true) {
    const candidate = `TKT-${String(next).padStart(4, '0')}`;
    const exists = db.prepare('SELECT 1 FROM tickets WHERE ticket_id = ? LIMIT 1').get(candidate);
    if (!exists) return candidate;
    next += 1;
  }
}

function formatTicketDateBR(input = new Date()) {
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

function formatShortDateBR(input) {
  if (!input) return 'N/A';
  const raw =
    input instanceof Date
      ? input
      : new Date(typeof input === 'string' && !input.includes('T') ? `${input.replace(' ', 'T')}Z` : input);
  const d = Number.isNaN(raw.getTime()) ? new Date() : raw;
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(d);
}

function cleanProductSummary(rawDesc) {
  const text = String(rawDesc || '')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/^-#\s*/gm, '')
    .replace(/\r?\n+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return theme.truncate(text || 'Produto digital adquirido na loja.', 135);
}

function getTeamRoleIds() {
  const staffRoleIds = getSettingJson('staff_role_ids', []);
  const adminRoleIds = getSettingJson('admin_role_ids', []);
  return [...new Set([...staffRoleIds, ...adminRoleIds].filter(Boolean).map(String))];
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

function getUserConfirmedOrders(discordId, limit = 10) {
  if (!discordId) return [];
  try {
    const db = getDb();
    return db
      .prepare(
        `SELECT o.order_id, o.amount_net_cents, o.status, o.gateway, o.paid_at, o.delivered_at, o.created_at,
                p.name AS product_name, p.description AS product_description,
                COALESCE(p.banner_url, p.preview_url) AS product_banner_url,
                p.panel_channel_id AS product_panel_channel_id, p.panel_message_id AS product_panel_message_id,
                v.name AS variation_name
         FROM orders o
         LEFT JOIN products p ON p.id = o.product_id
         LEFT JOIN product_variations v ON v.id = o.variation_id
         WHERE o.discord_id = ? AND o.status IN ('PAID', 'DELIVERED')
         ORDER BY COALESCE(o.delivered_at, o.paid_at, o.created_at) DESC
         LIMIT ?`
      )
      .all(discordId, limit);
  } catch {
    return [];
  }
}

function getOrderSummaryById(orderId) {
  if (!orderId) return null;
  try {
    const db = getDb();
    return db
      .prepare(
        `SELECT o.order_id, o.discord_id, o.amount_net_cents, o.status, o.gateway, o.paid_at, o.delivered_at, o.created_at,
                p.name AS product_name, p.description AS product_description,
                COALESCE(p.banner_url, p.preview_url) AS product_banner_url,
                v.name AS variation_name
         FROM orders o
         LEFT JOIN products p ON p.id = o.product_id
         LEFT JOIN product_variations v ON v.id = o.variation_id
         WHERE o.order_id = ?
         LIMIT 1`
      )
      .get(orderId);
  } catch {
    return null;
  }
}

// -------------------- CATEGORIAS --------------------

function getTicketCategories() {
  const raw = getSettingJson('ticket_categories', DEFAULT_TICKET_CATEGORIES);
  if (!Array.isArray(raw)) return [...DEFAULT_TICKET_CATEGORIES];
  return raw
    .filter((c) => c && typeof c === 'object' && c.key && c.label)
    .map((c) => ({
      key: String(c.key).trim().toLowerCase(),
      label: String(c.label).trim(),
      description: String(c.description || '').trim(),
      emoji: String(c.emoji || '').trim(),
    }));
}

function buildCategoryKeyFromLabel(label, existingCategories = []) {
  const base =
    String(label || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 24) || 'categoria';

  const existingKeys = new Set(existingCategories.map((c) => c.key));
  if (!existingKeys.has(base)) return base;

  let suffix = 2;
  while (existingKeys.has(`${base}_${suffix}`)) {
    suffix += 1;
  }
  return `${base}_${suffix}`;
}

function upsertTicketCategory({ key = null, label, description = '', emoji = '' }) {
  const cleanLabel = String(label || '').trim();
  if (!cleanLabel) throw new Error('Informe o nome da categoria.');
  const cleanDesc = String(description || '').trim() || 'Atendimento especializado.';
  const cleanEmoji = String(emoji || '').trim();

  if (cleanEmoji && typeof emojis.learnFromText === 'function') {
    emojis.learnFromText(cleanEmoji);
  }

  const current = getTicketCategories();
  const normalizedKey = key
    ? String(key).trim().toLowerCase().replace(/[^a-z0-9_]/g, '')
    : buildCategoryKeyFromLabel(cleanLabel, current);

  if (!normalizedKey) throw new Error('Chave da categoria inválida.');

  const idx = current.findIndex((c) => c.key === normalizedKey);
  const entry = {
    key: normalizedKey,
    label: cleanLabel,
    description: cleanDesc,
    emoji: cleanEmoji,
  };

  if (idx >= 0) {
    current[idx] = entry;
  } else {
    current.push(entry);
  }

  setSetting('ticket_categories', current);
  return entry;
}

function removeTicketCategoryByKey(key) {
  const cleanKey = String(key || '').trim().toLowerCase();
  const current = getTicketCategories();
  const next = current.filter((c) => c.key !== cleanKey);
  setSetting('ticket_categories', next);
  return next.length !== current.length;
}

// -------------------- HORÁRIOS E EXPEDIENTE --------------------

function getTicketHoursConfig() {
  return {
    enabled: getSettingBool('ticket_hours_enabled', false),
    start: String(getSetting('ticket_hours_start', '10:00') || '10:00').trim(),
    end: String(getSetting('ticket_hours_end', '20:00') || '20:00').trim(),
    weekend: String(getSetting('ticket_hours_weekend', 'Horario Indefinido') || 'Horario Indefinido').trim(),
    blockOutside: getSettingBool('ticket_hours_block_outside', false),
    announceEnabled: getSettingBool('ticket_hours_announce_enabled', false),
    announceChannelId: String(getSetting('ticket_hours_announce_channel_id', '') || '').trim(),
  };
}

function buildTicketHoursBlock() {
  const cfg = getTicketHoursConfig();
  return [
    `**${getEmoji('clock', '<:n_relogio:1571124790289244231>')} Horario de atendimento:**`,
    `${getEmoji('arrow', '<:setinha:1549112833642336286>')} Segunda a sexta Das : [${cfg.start}](${SCHEDULE_LINK}) ~ [ ${cfg.end}](${SCHEDULE_LINK})`,
    `${getEmoji('arrow', '<:setinha:1549112833642336286>')} Finais de semana : [${cfg.weekend} ](${SCHEDULE_LINK})`,
  ].join('\n');
}

function parseMinutesFromClock(raw) {
  const match = String(raw || '').trim().match(/^(\d{1,2})(?:[:h](\d{2}))?$/i);
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2] || 0);
  if (!Number.isFinite(h) || !Number.isFinite(m) || h < 0 || h > 23 || m < 0 || m > 59) return null;
  return h * 60 + m;
}

function isMinuteInsideRange(nowMin, startMin, endMin) {
  if (startMin === null || endMin === null) return true;
  if (startMin === endMin) return true;
  if (startMin < endMin) {
    return nowMin >= startMin && nowMin < endMin;
  }
  return nowMin >= startMin || nowMin < endMin;
}

function getSaoPauloNowParts() {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Sao_Paulo',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date());

  const map = {};
  for (const p of parts) map[p.type] = p.value;
  const weekdayMap = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  const dayOfWeek = weekdayMap[map.weekday] ?? new Date().getDay();
  const rawHour = Number(map.hour || 0);
  const hour = rawHour === 24 ? 0 : rawHour;
  const minute = Number(map.minute || 0);

  return {
    dayOfWeek,
    isWeekend: dayOfWeek === 0 || dayOfWeek === 6,
    minutesOfDay: hour * 60 + minute,
  };
}

function evaluateTicketBusinessHours() {
  const cfg = getTicketHoursConfig();
  if (!cfg.enabled) {
    return { enabled: false, isOpen: true, config: cfg };
  }

  const now = getSaoPauloNowParts();
  if (now.isWeekend) {
    const weekendRange = cfg.weekend.match(/(\d{1,2}[:h]\d{2})\D+(\d{1,2}[:h]\d{2})/i);
    if (!weekendRange) {
      return { enabled: true, isOpen: false, config: cfg };
    }
    const wStart = parseMinutesFromClock(weekendRange[1]);
    const wEnd = parseMinutesFromClock(weekendRange[2]);
    return {
      enabled: true,
      isOpen: isMinuteInsideRange(now.minutesOfDay, wStart, wEnd),
      config: cfg,
    };
  }

  const startMin = parseMinutesFromClock(cfg.start);
  const endMin = parseMinutesFromClock(cfg.end);
  return {
    enabled: true,
    isOpen: isMinuteInsideRange(now.minutesOfDay, startMin, endMin),
    config: cfg,
  };
}

function isWithinTicketHours() {
  return evaluateTicketBusinessHours().isOpen;
}

async function syncTicketScheduleAnnouncement(client, { force = false } = {}) {
  if (!client) return null;
  await emojis.syncFromClient(client).catch(() => {});
  const cfg = getTicketHoursConfig();

  if (!cfg.announceChannelId) return null;
  if (!force && (!cfg.enabled || !cfg.announceEnabled)) return null;

  const { isOpen } = evaluateTicketBusinessHours();
  const currentState = isOpen ? 'ONLINE' : 'OFFLINE';
  const lastState = String(getSetting('ticket_hours_last_announced_state', '') || '').trim();

  if (!force && currentState === lastState) {
    return { skipped: true, state: currentState };
  }

  const channel = await client.channels.fetch(cfg.announceChannelId).catch(() => null);
  if (!channel || !channel.isTextBased()) {
    if (force) throw new Error('O canal de avisos configurado não foi encontrado.');
    return null;
  }

  const oldMsgId = String(getSetting('ticket_hours_last_announce_msg_id', '') || '').trim();
  if (oldMsgId) {
    const oldMsg = await channel.messages.fetch(oldMsgId).catch(() => null);
    if (oldMsg && oldMsg.deletable) {
      await oldMsg.delete().catch(() => {});
    }
  }

  const storeName = getSetting('store_name', 'WW SENSI');
  const panelChId = getSetting('ticket_panel_channel_id', '');
  const shieldEmoji = getEmoji('shield', '<:escudo:1473536744954662965>');
  const clockEmoji = getEmoji('clock', '<:n_relogio:1571124790289244231>');
  const guildIconUrl = channel.guild?.iconURL?.({ extension: 'png', size: 256 }) || null;

  const header = isOpen
    ? `### ${clockEmoji} Atendimento Online\nNosso suporte está disponível agora.${panelChId ? ` Abra seu chamado em <#${panelChId}>.` : ''}`
    : `### ${clockEmoji} Atendimento Indisponível\n${
        cfg.blockOutside
          ? 'Nosso expediente foi encerrado. A abertura de novos tickets retorna no próximo horário.'
          : 'Nosso expediente foi encerrado. Você ainda pode abrir seu ticket e responderemos assim que retornarmos.'
      }`;

  const container = buildStandardContainer({
    accentColor: customizerService.getAccentColor('ticket_panel', isOpen ? theme.colors.success : theme.colors.danger),
    header,
    sections: [buildTicketHoursBlock()],
    thumbnailUrl: guildIconUrl,
    footer: `${shieldEmoji} Atendimento oficial ${storeName}.`,
  });

  const actionRows =
    isOpen && panelChId && channel.guildId
      ? makeRedirectRow(`https://discord.com/channels/${channel.guildId}/${panelChId}`, 'Abrir atendimento', 'tickets')
      : [];

  const payload = actionRows.length ? withOutsideRows(container, actionRows) : container;
  const sentMsg = await channel.send(buildV2Payload(payload));
  setSetting('ticket_hours_last_announce_msg_id', sentMsg.id);
  setSetting('ticket_hours_last_announced_state', currentState);

  return { posted: true, state: currentState, channelId: channel.id, messageId: sentMsg.id };
}

function startTicketScheduleWatcher(client) {
  if (!client) return;
  emojis.syncFromClient(client).catch(() => {});
  if (scheduleWatcherStarted) return;
  scheduleWatcherStarted = true;

  const timer = setInterval(async () => {
    if (scheduleCheckRunning) return;
    scheduleCheckRunning = true;
    try {
      await syncTicketScheduleAnnouncement(client, { force: false });
    } catch (err) {
      console.warn('[TICKET-HOURS] Erro na checagem de expediente:', err.message);
    } finally {
      scheduleCheckRunning = false;
    }
  }, 60 * 1000);

  if (typeof timer.unref === 'function') {
    timer.unref();
  }
}

// -------------------- CONFIGURAÇÕES VISUAIS DAS EMBEDS --------------------

function getTicketPanelShowCategories() {
  return getSettingBool('ticket_panel_show_categories', true);
}

function getTicketPanelBannerPosition() {
  const raw = String(getSetting('ticket_panel_banner_position', 'middle') || 'middle')
    .trim()
    .toLowerCase();
  if (raw === 'topo') return 'top';
  if (raw === 'meio') return 'middle';
  if (raw === 'base' || raw === 'baixo' || raw === 'fim') return 'bottom';
  return BANNER_POSITIONS.includes(raw) ? raw : 'middle';
}

function getTicketOpenShowHowItWorks() {
  return getSettingBool('ticket_open_show_how_it_works', true);
}

function getTicketOpenDetectPurchase() {
  return getSettingBool('ticket_open_detect_purchase', true);
}

function buildBannerGalleryBlock(bannerUrl) {
  return new MediaGalleryBuilder().addItems(
    new MediaGalleryItemBuilder().setURL(bannerUrl)
  );
}

// -------------------- PAINEL PUBLICO DE TICKETS (MENU DENTRO DO CONTAINER) --------------------

function buildTicketPanelContainer({ preview = false } = {}) {
  const storeName = getSetting('store_name', 'WW SENSI');
  const title = emojis.resolveText(getSetting('ticket_panel_title', `Central de Atendimento — ${storeName}`));
  const description = emojis.resolveText(
    getSetting(
      'ticket_panel_description',
      'Selecione abaixo a categoria correspondente ao seu assunto para abrir um tópico privado com a equipe.'
    )
  );
  const bannerRaw = getSetting('ticket_panel_banner_url', '').trim();
  const bannerUrl = /^https?:\/\//i.test(bannerRaw) ? bannerRaw : null;
  const bannerPos = getTicketPanelBannerPosition();
  const showCategories = getTicketPanelShowCategories();
  const showHours = getTicketHoursConfig().enabled;
  const footer = emojis.resolveText(
    getSetting(
      'ticket_panel_footer',
      'Todos os atendimentos são registrados e possuem transcript automático.'
    )
  );

  const supportEmoji = getEmoji('tickets', '<:suporte_emoji:1558760623582478437>');
  const arrowEmoji = getEmoji('arrow', '<:setinha:1549112833642336286>');

  const categories = getTicketCategories();
  const container = new ContainerBuilder();
  const panelAccent = customizerService.getAccentColor('ticket_panel', null);
  if (panelAccent !== null) {
    container.setAccentColor(panelAccent);
  }

  if (bannerUrl && bannerPos === 'top') {
    container.addMediaGalleryComponents(buildBannerGalleryBlock(bannerUrl));
    container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
  }

  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(`### ${supportEmoji} ${title}\n\n${theme.truncate(description, 2200)}`)
  );

  if (showHours) {
    container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(buildTicketHoursBlock())
    );
  }

  if (showCategories) {
    container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
    const catLines = categories.length
      ? categories
          .map((c) => {
            const resolvedCustom = c.emoji ? emojis.resolveText(c.emoji).trim() : '';
            const prefix = resolvedCustom || arrowEmoji;
            return `${prefix} **${c.label}** — ${c.description || 'Atendimento especializado.'}`;
          })
          .join('\n')
      : 'Nenhuma categoria disponível no momento.';

    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(theme.truncate(`**Categorias Disponíveis**\n${catLines}`, 2200))
    );
  }

  if (bannerUrl && bannerPos === 'middle') {
    container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
    container.addMediaGalleryComponents(buildBannerGalleryBlock(bannerUrl));
  }

  if (categories.length > 0) {
    const ticketOptEmoji = safeComponentEmoji(supportEmoji);
    const select = new StringSelectMenuBuilder()
      .setCustomId(preview ? 'ticket_open_select_preview' : 'ticket_open_select')
      .setPlaceholder('Selecione a categoria do seu atendimento')
      .addOptions(
        categories.slice(0, 25).map((c) => {
          const opt = new StringSelectMenuOptionBuilder()
            .setLabel(theme.truncate(c.label, 95))
            .setDescription(theme.truncate(c.description || 'Abrir atendimento', 95))
            .setValue(c.key);
          const customOptEmoji = c.emoji ? safeComponentEmoji(c.emoji) : undefined;
          const finalEmoji = customOptEmoji || ticketOptEmoji;
          if (finalEmoji) opt.setEmoji(finalEmoji);
          return opt;
        })
      );

    container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
    container.addActionRowComponents(new ActionRowBuilder().addComponents(select));
  }

  if (bannerUrl && bannerPos === 'bottom') {
    container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
    container.addMediaGalleryComponents(buildBannerGalleryBlock(bannerUrl));
  }

  if (footer) {
    const formattedFooter = footer.startsWith('-#') ? footer : `-# ${footer}`;
    container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(theme.truncate(formattedFooter, 500))
    );
  }

  return container;
}

async function publishTicketPanel(client, channelId) {
  startTicketScheduleWatcher(client);
  await emojis.syncFromClient(client).catch(() => {});
  const channel = await client.channels.fetch(channelId);
  if (!channel || !channel.isTextBased()) throw new Error('Canal inválido para painel de tickets.');

  const msg = await channel.send(buildV2Payload(buildTicketPanelContainer()));
  setSetting('ticket_panel_channel_id', channelId);
  setSetting('ticket_panel_message_id', msg.id);
  return msg;
}

async function refreshTicketPanel(client, { strict = false } = {}) {
  startTicketScheduleWatcher(client);
  await emojis.syncFromClient(client).catch(() => {});
  try {
    const channelId = getSetting('ticket_panel_channel_id', '');
    const messageId = getSetting('ticket_panel_message_id', '');
    if (!channelId || !messageId) {
      if (strict) throw new Error('O painel de tickets ainda não foi publicado. Clique em Publicar primeiro.');
      return null;
    }

    const channel = await client.channels.fetch(channelId).catch(() => null);
    if (!channel || !channel.isTextBased()) {
      if (strict) throw new Error('O canal onde o painel de tickets estava publicado não foi encontrado.');
      return null;
    }

    const msg = await channel.messages.fetch(messageId).catch(() => null);
    if (!msg) {
      if (strict) throw new Error('A mensagem do painel de tickets foi apagada no Discord. Clique em Publicar para reenviar.');
      return null;
    }

    await msg.edit(buildV2Payload(buildTicketPanelContainer()));
    return { channelId, messageId };
  } catch (err) {
    if (strict) throw err;
    console.warn('[TICKET] Não foi possível sincronizar painel de tickets:', err.message);
    return null;
  }
}

// -------------------- FEEDBACK DE AVALIAÇÃO NA DM --------------------

function buildTicketRatingDmContainer({ ticket, serverName = null, preview = false } = {}) {
  const cfg = customizerService.getFeedbackDmConfig();
  const resolvedServerName = String(serverName || cfg.storeName || 'WW SENSI').trim();

  const replaceVars = (str) =>
    emojis.resolveText(
      String(str || '')
        .replace(/\{category\}/gi, ticket.category_label || 'Suporte')
        .replace(/\{server\}/gi, resolvedServerName)
        .replace(/\{ticket_id\}/gi, ticket.ticket_id || 'TKT-0001')
    );

  const rawTitle = replaceVars(cfg.title || '⭐ Avalie seu atendimento').trim();
  const formattedTitle = rawTitle.startsWith('###') ? rawTitle : `### ${rawTitle}`;
  const resolvedBody = replaceVars(cfg.body);
  const resolvedFooter = replaceVars(cfg.footer).trim();

  const starEmojiRaw = String(cfg.starEmoji || getEmoji('star', RATING_STAR_FALLBACK)).trim();
  if (typeof emojis.learnFromText === 'function') {
    emojis.learnFromText(starEmojiRaw);
  }
  const starComponentEmoji = safeComponentEmoji(starEmojiRaw) || safeComponentEmoji(RATING_STAR_FALLBACK);

  const rateRow = new ActionRowBuilder().addComponents(
    [1, 2, 3, 4, 5].map((star) => {
      const btn = new ButtonBuilder()
        .setCustomId(
          preview
            ? `ticket_rate_preview:${ticket.ticket_id}:${star}`
            : `ticket_rate:${ticket.ticket_id}:${star}`
        )
        .setLabel(String(star))
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(Boolean(preview));
      if (starComponentEmoji) btn.setEmoji(starComponentEmoji);
      return btn;
    })
  );

  const container = new ContainerBuilder();
  const feedbackAccent = customizerService.getAccentColor('feedback_dm', null);
  if (feedbackAccent !== null) {
    container.setAccentColor(feedbackAccent);
  }

  container
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        resolvedBody ? `${formattedTitle}\n\n${resolvedBody}` : formattedTitle
      )
    )
    .addSeparatorComponents(
      new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small)
    )
    .addActionRowComponents(rateRow);

  if (resolvedFooter) {
    const formattedFooter = resolvedFooter.startsWith('-#') ? resolvedFooter : `-# ${resolvedFooter}`;
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(formattedFooter));
  }

  return container;
}

// -------------------- PAINEL VISUAL DE DETECÇÃO DE COMPRAS --------------------

function buildPurchaseDetectionComponents(ticket, orders, { guildId = null, guildIconUrl = null, isThreadPanel = true } = {}) {
  const storeName = getSetting('store_name', 'WW SENSI');
  const stockEmojiStr = getEmoji('stock', '<:package1:1571125254733041725>');
  const displayOrders = orders.slice(0, 4);

  const container = new ContainerBuilder();
  const accent = customizerService.getAccentColor('ticket_open', null);
  if (accent !== null) container.setAccentColor(accent);

  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      `### ${stockEmojiStr} Compras Detectadas\n-# Encontramos produto(s) adquirido(s) na sua conta. Se o atendimento for sobre algum deles, selecione abaixo:`
    )
  );

  for (const o of displayOrders) {
    const baseName = o.product_name || 'Produto';
    const label =
      o.variation_name && o.variation_name.toLowerCase() !== baseName.toLowerCase()
        ? `${baseName} (${o.variation_name})`
        : baseName;

    const panelLink =
      guildId && o.product_panel_channel_id && o.product_panel_message_id
        ? `https://discord.com/channels/${guildId}/${o.product_panel_channel_id}/${o.product_panel_message_id}`
        : null;

    const titleLine = panelLink ? `**[${label}](${panelLink})**` : `**${label}**`;
    const descLine = cleanProductSummary(o.product_description);
    const statusLabel = o.status === 'DELIVERED' ? 'Entregue' : 'Pago';
    const dateLine = formatTicketDateBR(o.delivered_at || o.paid_at || o.created_at);

    const cardContent = [
      titleLine,
      `-# ${descLine}`,
      `-# Pedido \`#${o.order_id}\` • \`${theme.formatCurrency(o.amount_net_cents)}\` • ${statusLabel}`,
      `-# Comprado em ${dateLine}`,
    ].join('\n');

    const rawThumb = String(o.product_banner_url || '').trim();
    const fallbackThumb = String(guildIconUrl || '').trim();
    const validThumb = /^https?:\/\/\S+$/i.test(rawThumb)
      ? rawThumb
      : /^https?:\/\/\S+$/i.test(fallbackThumb)
        ? fallbackThumb
        : null;

    container.addSeparatorComponents(
      new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small)
    );

    if (validThumb) {
      container.addSectionComponents(
        new SectionBuilder()
          .addTextDisplayComponents(new TextDisplayBuilder().setContent(cardContent))
          .setThumbnailAccessory(new ThumbnailBuilder().setURL(validThumb))
      );
    } else {
      container.addTextDisplayComponents(new TextDisplayBuilder().setContent(cardContent));
    }
  }

  const footerText =
    orders.length > displayOrders.length
      ? `-# Mostrando as ${displayOrders.length} compras mais recentes (${orders.length} no menu abaixo) • ${storeName}`
      : `-# Selecione o produto abaixo para vincular ao atendimento • ${storeName}`;

  container
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(footerText));

  const stockEmoji = safeComponentEmoji(stockEmojiStr);
  const orderSelect = new StringSelectMenuBuilder()
    .setCustomId(`ticket_pick_order:${ticket.ticket_id}`)
    .setPlaceholder('Selecione o produto referente à sua dúvida')
    .addOptions(
      orders.slice(0, 25).map((o) => {
        const baseName = o.product_name || 'Produto';
        const label =
          o.variation_name && o.variation_name.toLowerCase() !== baseName.toLowerCase()
            ? `${baseName} (${o.variation_name})`
            : baseName;
        const opt = new StringSelectMenuOptionBuilder()
          .setLabel(theme.truncate(`${label} — #${o.order_id}`, 95))
          .setDescription(
            theme.truncate(
              `${theme.formatCurrency(o.amount_net_cents)} • ${formatShortDateBR(o.delivered_at || o.paid_at || o.created_at)}`,
              95
            )
          )
          .setValue(o.order_id);
        if (stockEmoji) opt.setEmoji(stockEmoji);
        return opt;
      })
    );

  const outsideRows = [new ActionRowBuilder().addComponents(orderSelect)];

  if (isThreadPanel) {
    const dismissBtn = new ButtonBuilder()
      .setCustomId(`ticket_dismiss_purchase:${ticket.ticket_id}`)
      .setLabel('Não é sobre uma compra')
      .setStyle(ButtonStyle.Secondary);
    const errEmoji = safeComponentEmoji('error');
    if (errEmoji) dismissBtn.setEmoji(errEmoji);
    outsideRows.push(new ActionRowBuilder().addComponents(dismissBtn));
  }

  return withOutsideRows(container, outsideRows);
}

// -------------------- CONTROLES INTERNOS DO TICKET --------------------

function applyOpenTicketPlaceholders(template, { ticket, storeName, dateStr }) {
  return String(template || '')
    .replace(/\{ticket_id\}/gi, ticket.ticket_id || '')
    .replace(/\{category\}/gi, ticket.category_label || '')
    .replace(/\{user\}/gi, ticket.discord_id ? `<@${ticket.discord_id}>` : '@Cliente')
    .replace(/\{store\}/gi, storeName)
    .replace(/\{date\}/gi, dateStr);
}

function buildHowItWorksText() {
  return [
    '**Como funciona:**',
    `${getEmoji('chats', '<:chats:1582772657420771370>')} 1. Descreva seu problema`,
    '-# Explique detalhadamente o que aconteceu.',
    `${getEmoji('image', '<:image:1582772819555524688>')} 2. Envie evidências`,
    '-# Se necessário, envie prints ou vídeos aqui mesmo.',
    `${getEmoji('members', '<:gratian_membros:1582748448258523167>')} 3. Aguarde o atendimento`,
    '-# Nossa equipe analisará sua solicitação.',
  ].join('\n');
}

function buildTicketControlComponents(ticket, { preview = false, outsideHours = false } = {}) {
  const storeName = getSetting('store_name', 'WW SENSI');
  const dateDotStr = formatTicketDateBR(ticket.created_at);
  const shieldEmoji = getEmoji('shield', '<:escudo:1473536744954662965>');
  const supportEmoji = getEmoji('tickets', '<:suporte_emoji:1558760623582478437>');
  const stockEmojiStr = getEmoji('stock', '<:package1:1571125254733041725>');

  const rawTitle = getSetting('ticket_open_title', 'Central de Atendimento');
  const rawDesc = getSetting('ticket_open_description', 'Seu atendimento foi iniciado com sucesso.');
  const bannerRaw = getSetting('ticket_open_banner_url', '').trim();
  const bannerUrl = /^https?:\/\//i.test(bannerRaw) ? bannerRaw : null;
  const showHowItWorks = getTicketOpenShowHowItWorks();
  const detectPurchase = getTicketOpenDetectPurchase();
  const rawFooter = getSetting(
    'ticket_open_footer',
    `${shieldEmoji} Atendimento oficial {store}. Não compartilhe senhas ou códigos.`
  );

  const resolvedTitle = emojis.resolveText(
    applyOpenTicketPlaceholders(rawTitle, { ticket, storeName, dateStr: dateDotStr })
  );
  const resolvedDesc = rawDesc
    ? emojis.resolveText(applyOpenTicketPlaceholders(rawDesc, { ticket, storeName, dateStr: dateDotStr }))
    : '';
  const resolvedFooter = emojis.resolveText(
    applyOpenTicketPlaceholders(rawFooter, { ticket, storeName, dateStr: dateDotStr })
  );

  const statusColorMap = {
    OPEN: null,
    WAITING_STAFF: null,
    CLAIMED: theme.colors.success,
    WAITING_CUSTOMER: theme.colors.warning,
    CLOSED: null,
  };

  const customerDisplay = ticket.discord_id ? `<@${ticket.discord_id}>` : '@Cliente';
  const attendantDisplay = ticket.claimed_by ? `<@${ticket.claimed_by}>` : 'Aguardando atendimento';

  const infoLines = [
    '**Informações do Ticket:**',
    `-# Protocolo: #${ticket.ticket_id}`,
    `-# Categoria: ${ticket.category_label}`,
    `-# Cliente: ${customerDisplay}`,
    `-# Atendente: ${attendantDisplay}`,
    `-# Aberto em ${dateDotStr}`,
  ];

  const linkedOrder = ticket.linked_order_id ? getOrderSummaryById(ticket.linked_order_id) : null;
  if (linkedOrder) {
    const prodLabel =
      linkedOrder.variation_name &&
      linkedOrder.variation_name.toLowerCase() !== String(linkedOrder.product_name || '').toLowerCase()
        ? `${linkedOrder.product_name} (${linkedOrder.variation_name})`
        : linkedOrder.product_name || 'Produto';
    infoLines.push(`-# Produto vinculado: **${prodLabel}** (\`#${linkedOrder.order_id}\`)`);
  }

  if (outsideHours) {
    infoLines.push(`-# ${getEmoji('warn')} Aberto fora do horário de expediente.`);
  }

  if (preview && detectPurchase) {
    infoLines.push(`-# ${stockEmojiStr} Detecção de compra ativa (painel de produtos abre ao iniciar).`);
  }

  const container = new ContainerBuilder();
  const accent = customizerService.getAccentColor('ticket_open', statusColorMap[ticket.status] ?? null);
  if (accent !== null && accent !== undefined) {
    container.setAccentColor(resolveAccentColor(accent));
  }

  if (bannerUrl) {
    container.addMediaGalleryComponents(buildBannerGalleryBlock(bannerUrl));
    container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
  }

  const headerText = resolvedDesc
    ? `### ${supportEmoji} ${resolvedTitle}\n${theme.truncate(resolvedDesc, 1500)}`
    : `### ${supportEmoji} ${resolvedTitle}`;

  container
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(headerText))
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(infoLines.join('\n')));

  if (showHowItWorks) {
    container
      .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(buildHowItWorksText()));
  }

  if (resolvedFooter) {
    const formattedFooter = resolvedFooter.startsWith('-#') ? resolvedFooter : `-# ${resolvedFooter}`;
    container
      .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(theme.truncate(formattedFooter, 500)));
  }

  const teamRoleIds = getTeamRoleIds();
  const topComponents = [];
  if (teamRoleIds.length > 0) {
    topComponents.push(
      new TextDisplayBuilder().setContent(teamRoleIds.map((id) => `<@&${id}>`).join(' '))
    );
  } else if (preview) {
    topComponents.push(
      new TextDisplayBuilder().setContent('-# *(Cargos de Staff/Admin configurados aparecerão mencionados aqui)*')
    );
  }
  topComponents.push(container);

  if (preview) {
    return topComponents;
  }

  const opt = (label, description, value, emojiKey) => {
    const o = new StringSelectMenuOptionBuilder()
      .setLabel(label)
      .setDescription(description)
      .setValue(value);
    const em = safeComponentEmoji(emojiKey);
    if (em) o.setEmoji(em);
    return o;
  };

  const moreSelect = new StringSelectMenuBuilder()
    .setCustomId(`ticket_more_options:${ticket.ticket_id}`)
    .setPlaceholder('Ver mais opções')
    .addOptions(
      opt('Scan do Cliente (Staff)', 'Consultar compras, cargos, score de risco e MEDs', 'SCAN_USER', 'scan'),
      opt('Vincular Compra / Produto', 'Abrir painel com produtos comprados e vincular ao ticket', 'LINK_ORDER', 'stock'),
      opt('Status: Aguardando Staff', 'Alterar status do atendimento para aguardando equipe', 'STATUS:WAITING_STAFF', 'clock'),
      opt('Status: Em Atendimento', 'Alterar status do atendimento para em andamento', 'STATUS:CLAIMED', 'check'),
      opt('Status: Aguardando Cliente', 'Alterar status do atendimento para aguardando resposta', 'STATUS:WAITING_CUSTOMER', 'chats'),
      opt('Renomear Tópico (Staff)', 'Definir um nome personalizado para este canal', 'RENAME_THREAD', 'edit'),
      opt('Transferir Atendimento (Staff)', 'Passar este ticket para outro membro da equipe', 'TRANSFER_CLAIM', 'members'),
      opt('Prévia do Transcript (Staff)', 'Baixar histórico atual em HTML sem fechar o ticket', 'SEND_TRANSCRIPT', 'link')
    );

  const rowSelect = new ActionRowBuilder().addComponents(moreSelect);

  const claimBtn = new ButtonBuilder()
    .setCustomId(`ticket_claim:${ticket.ticket_id}`)
    .setLabel(ticket.claimed_by ? 'Assumido' : 'Assumir')
    .setStyle(ButtonStyle.Success)
    .setDisabled(Boolean(ticket.claimed_by));
  const claimEmoji = safeComponentEmoji('welcome');
  if (claimEmoji) claimBtn.setEmoji(claimEmoji);

  const notifyBtn = new ButtonBuilder()
    .setCustomId(`ticket_notify:${ticket.ticket_id}`)
    .setLabel('Notificar DM')
    .setStyle(ButtonStyle.Primary);
  const notifyEmoji = safeComponentEmoji('notify');
  if (notifyEmoji) notifyBtn.setEmoji(notifyEmoji);

  const membersBtn = new ButtonBuilder()
    .setCustomId(`ticket_members:${ticket.ticket_id}`)
    .setLabel('Membros')
    .setStyle(ButtonStyle.Secondary);
  const membersEmoji = safeComponentEmoji('members');
  if (membersEmoji) membersBtn.setEmoji(membersEmoji);

  const closeBtn = new ButtonBuilder()
    .setCustomId(`ticket_close:${ticket.ticket_id}`)
    .setLabel('Fechar')
    .setStyle(ButtonStyle.Danger);
  const closeEmoji = safeComponentEmoji('error');
  if (closeEmoji) closeBtn.setEmoji(closeEmoji);

  const rowButtons1 = new ActionRowBuilder().addComponents(claimBtn, notifyBtn);
  const rowButtons2 = new ActionRowBuilder().addComponents(membersBtn, closeBtn);

  return [...topComponents, rowSelect, rowButtons1, rowButtons2];
}

function buildTicketOpenPreviewComponents() {
  const sampleTicket = {
    ticket_id: 'TKT-0001',
    category_label: 'Suporte Técnico',
    discord_id: null,
    status: 'OPEN',
    claimed_by: null,
    linked_order_id: null,
    created_at: new Date().toISOString(),
  };

  return buildTicketControlComponents(sampleTicket, { preview: true });
}

function buildTicketControlSendPayload(ticket, { pingRoles = false, outsideHours = false } = {}) {
  const components = buildTicketControlComponents(ticket, { preview: false, outsideHours });
  const teamRoleIds = getTeamRoleIds();
  return {
    flags: MessageFlags.IsComponentsV2,
    components,
    allowedMentions: pingRoles
      ? { roles: teamRoleIds, users: ticket.discord_id ? [ticket.discord_id] : [] }
      : { parse: [] },
  };
}

function buildTicketControlUpdatePayload(ticket) {
  const components = buildTicketControlComponents(ticket, { preview: false });
  return {
    flags: MessageFlags.IsComponentsV2,
    components,
    allowedMentions: { parse: [] },
  };
}

async function refreshTicketControlMessage(client, ticket) {
  if (!ticket?.channel_id || !ticket?.control_message_id) return;
  const ch = await client.channels.fetch(ticket.channel_id).catch(() => null);
  if (!ch || !ch.isTextBased()) return;
  const msg = await ch.messages.fetch(ticket.control_message_id).catch(() => null);
  if (!msg) return;
  await msg.edit(buildTicketControlUpdatePayload(ticket)).catch(() => {});
}

// -------------------- SCAN DO CLIENTE (STAFF ONLY — COM AVATAR + ACESSOS TELEGRAM) --------------------

async function buildCustomerScanContainer(interaction, ticket) {
  const db = getDb();
  const discordId = ticket.discord_id;
  const dossier = dataCross.buildDossierData(discordId);
  const orders = getUserConfirmedOrders(discordId, 5);
  const tgAccesses = Array.isArray(dossier?.telegramAccesses) ? dossier.telegramAccesses : [];
  const member = await interaction.guild.members.fetch(discordId).catch(() => null);
  const userObj = member?.user || (await interaction.client.users.fetch(discordId).catch(() => null));
  const avatarUrl =
    member?.displayAvatarURL?.({ extension: 'png', size: 256 }) ||
    userObj?.displayAvatarURL?.({ extension: 'png', size: 256 }) ||
    null;

  const ticketStats = db
    .prepare(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN status != 'CLOSED' THEN 1 ELSE 0 END) AS open_cnt,
              AVG(rating) AS avg_rating,
              COUNT(rating) AS rated_cnt
       FROM tickets WHERE discord_id = ?`
    )
    .get(discordId);

  const accountAgeDays = userObj?.createdTimestamp
    ? Math.floor((Date.now() - userObj.createdTimestamp) / (1000 * 60 * 60 * 24))
    : null;

  const rolesList = member
    ? member.roles.cache
        .filter((r) => r.id !== interaction.guild.id)
        .sort((a, b) => b.position - a.position)
        .map((r) => `<@&${r.id}>`)
    : [];
  const rolesDisplay = rolesList.length
    ? `${rolesList.slice(0, 10).join(' ')}${rolesList.length > 10 ? ` (+${rolesList.length - 10})` : ''}`
    : 'Sem cargos no servidor';

  const riskScore = dossier?.risk?.riskScore ?? 0;
  const isBlacklisted = Boolean(dossier?.risk?.isBlacklisted);
  const flags = dossier?.risk?.flags || [];

  const profileSection = [
    '**Perfil do Cliente:**',
    `-# Usuário: <@${discordId}> (\`${discordId}\`)`,
    `-# Conta criada: ${userObj?.createdAt ? `${formatShortDateBR(userObj.createdAt)} (${accountAgeDays} dia(s))` : 'Indisponível'}`,
    `-# No servidor desde: ${member?.joinedAt ? formatShortDateBR(member.joinedAt) : 'Indisponível'}`,
    `-# Cargos (${rolesList.length}): ${rolesDisplay}`,
  ].join('\n');

  const statsSection = [
    '**Financeiro e Segurança:**',
    `-# Compras: **${dossier?.user?.total_orders || 0}** • Total gasto: \`${theme.formatCurrency(dossier?.user?.total_spent_cents || 0)}\``,
    `-# Tickets: **${ticketStats?.total || 0}** (${ticketStats?.open_cnt || 0} aberto(s)) • Nota média: ${ticketStats?.rated_cnt ? `\`${Number(ticketStats.avg_rating).toFixed(1)}/5\`` : 'Sem notas'}`,
    `-# Score de risco: \`${riskScore}/100\` • MEDs: \`${dossier?.user?.med_count || 0}\` • Blacklist: **${isBlacklisted ? 'SIM' : 'NÃO'}**`,
    `-# Alertas: ${flags.length ? flags.join(' | ') : 'Nenhum alerta ativo'}`,
  ].join('\n');

  const arrowEmoji = getEmoji('arrow', '<:setinha:1549112833642336286>');
  const ordersSection = orders.length
    ? [
        `**Últimos Pedidos (${orders.length}):**`,
        ...orders.map((o) => {
          const prod =
            o.variation_name && o.variation_name.toLowerCase() !== String(o.product_name || '').toLowerCase()
              ? `${o.product_name} (${o.variation_name})`
              : o.product_name || 'Produto';
          return `-# ${arrowEmoji} \`#${o.order_id}\` • **${prod}** • \`${theme.formatCurrency(o.amount_net_cents)}\` • ${formatShortDateBR(o.delivered_at || o.paid_at || o.created_at)}`;
        }),
      ].join('\n')
    : '**Últimos Pedidos:**\n-# Nenhuma compra confirmada encontrada nesta conta.';

  const sections = [profileSection, statsSection, ordersSection];

  if (tgAccesses.length > 0) {
    sections.push(
      [
        `**Acessos Telegram Resgatados (${tgAccesses.length}):**`,
        ...tgAccesses.slice(0, 4).map(
          (tg) =>
            `-# ${arrowEmoji} **${tg.product_name}** • TG: \`${tg.user_name}\` (\`${tg.user_id}\`)${tg.order_id ? ` • \`#${tg.order_id}\`` : ''} • ${tg.used_at}`
        ),
      ].join('\n')
    );
  }

  const accentColor =
    isBlacklisted || riskScore >= 70
      ? theme.colors.danger
      : riskScore >= 30
        ? theme.colors.warning
        : theme.colors.success;

  return buildStandardContainer({
    accentColor,
    header: `### ${getEmoji('scan', '<:lupa_Ghost:1457210126573244579>')} Scan do Cliente\n-# Consulta interna referente ao protocolo \`#${ticket.ticket_id}\``,
    sections,
    thumbnailUrl: avatarUrl,
    footer: `${getEmoji('shield')} Visível apenas para a equipe.`,
  });
}

function buildTicketMembersManageView(ticket) {
  const addSelect = new UserSelectMenuBuilder()
    .setCustomId(`ticket_member_add:${ticket.ticket_id}`)
    .setPlaceholder('Selecionar membro(s) para ADICIONAR ao tópico')
    .setMinValues(1)
    .setMaxValues(5);

  const removeSelect = new UserSelectMenuBuilder()
    .setCustomId(`ticket_member_remove:${ticket.ticket_id}`)
    .setPlaceholder('Selecionar membro(s) para REMOVER do tópico')
    .setMinValues(1)
    .setMaxValues(5);

  const container = buildStandardContainer({
    accentColor: customizerService.getAccentColor('ticket_open', null),
    header: `### ${getEmoji('members', '<:gratian_membros:1582748448258523167>')} Gerenciar Membros\nSelecione abaixo quem você deseja adicionar ou remover deste tópico.`,
    sections: [`**Informações:**\n-# Protocolo: \`#${ticket.ticket_id}\`\n-# Titular: <@${ticket.discord_id}>`],
    footer: `${getEmoji('shield')} Seleção nativa sem precisar digitar IDs.`,
  });

  return withOutsideRows(container, [
    new ActionRowBuilder().addComponents(addSelect),
    new ActionRowBuilder().addComponents(removeSelect),
  ]);
}

async function openTicket(interaction, categoryKey) {
  ensureTicketExtraColumns();
  startTicketScheduleWatcher(interaction.client);
  await interaction.reply(buildLoadingPayload('Criando seu ticket...', true));

  const storeName = getSetting('store_name', 'WW SENSI');
  const shieldEmoji = getEmoji('shield', '<:escudo:1473536744954662965>');
  const db = getDb();
  const categories = getTicketCategories();
  const category = categories.find((c) => c.key === categoryKey);
  if (!category) {
    return interaction.editReply(
      stripFlags(
        buildNoticePayload({
          type: 'danger',
          title: 'Categoria Inválida',
          subtitle: 'Esta categoria não está mais disponível.',
        })
      )
    );
  }

  const hoursEval = evaluateTicketBusinessHours();
  if (hoursEval.enabled && !hoursEval.isOpen && hoursEval.config.blockOutside) {
    return interaction.editReply(
      stripFlags(
        buildNoticePayload({
          type: 'warning',
          emojiKey: 'clock',
          title: 'Atendimento Indisponível',
          subtitle: 'Estamos fora do horário de expediente no momento.',
          details: [buildTicketHoursBlock()],
          footer: `${shieldEmoji} Atendimento oficial ${storeName}.`,
        })
      )
    );
  }

  const user = interaction.user;
  dataCross.upsertDiscordUser(user, interaction.member);

  const existing = db
    .prepare("SELECT * FROM tickets WHERE discord_id = ? AND category_key = ? AND status != 'CLOSED' LIMIT 1")
    .get(user.id, categoryKey);

  if (existing && existing.channel_id) {
    const ch = await interaction.guild.channels.fetch(existing.channel_id).catch(() => null);
    if (ch && !ch.archived) {
      const existingUrl = `https://discord.com/channels/${interaction.guildId}/${ch.id}`;
      return interaction.editReply(
        stripFlags(
          buildNoticePayload({
            type: 'warning',
            title: 'Ticket Já Aberto',
            subtitle: 'Você já possui um atendimento ativo nesta categoria.',
            details: [`**Atendimento em andamento:**\n-# Canal: <#${ch.id}>\n-# Protocolo: \`#${existing.ticket_id}\``],
            footer: `${shieldEmoji} Atendimento oficial ${storeName}.`,
            actionRows: makeRedirectRow(existingUrl, 'Ir para o ticket', 'tickets'),
          })
        )
      );
    }
    db.prepare("UPDATE tickets SET status = 'CLOSED', closed_at = datetime('now') WHERE ticket_id = ?").run(existing.ticket_id);
  }

  let parentChannel = interaction.channel;
  if (parentChannel?.isThread()) {
    parentChannel = parentChannel.parent;
  }

  if (!parentChannel || !parentChannel.isTextBased()) {
    return interaction.editReply(
      stripFlags(
        buildNoticePayload({
          type: 'danger',
          title: 'Canal Inválido',
          subtitle: 'Não foi possível identificar o canal de atendimento para abrir o tópico.',
        })
      )
    );
  }

  const me = interaction.guild.members.me || (await interaction.guild.members.fetchMe());
  const perms = parentChannel.permissionsFor(me);
  if (!perms?.has([PermissionFlagsBits.CreatePrivateThreads, PermissionFlagsBits.SendMessagesInThreads])) {
    return interaction.editReply(
      stripFlags(
        buildNoticePayload({
          type: 'danger',
          title: 'Permissão Insuficiente',
          subtitle: 'O bot precisa das permissões **Criar Tópicos Privados** e **Enviar Mensagens em Tópicos** neste canal.',
        })
      )
    );
  }

  const ticketId = generateSequentialTicketId();
  const threadName = buildTicketThreadName(category.label, user);
  const threadType =
    parentChannel.type === ChannelType.GuildText
      ? ChannelType.PrivateThread
      : ChannelType.PublicThread;

  const thread = await parentChannel.threads.create({
    name: threadName,
    autoArchiveDuration: 10080,
    type: threadType,
    invitable: false,
    reason: `Ticket #${ticketId} | Categoria: ${category.label} | Usuário: ${user.tag} (${user.id})`,
  });

  db.prepare(
    `INSERT INTO tickets (ticket_id, channel_id, discord_id, category_key, category_label, status)
     VALUES (?, ?, ?, ?, ?, 'OPEN')`
  ).run(ticketId, thread.id, user.id, category.key, category.label);

  const ticket = db.prepare('SELECT * FROM tickets WHERE ticket_id = ?').get(ticketId);
  const outsideHours = hoursEval.enabled && !hoursEval.isOpen;

  const controlMsg = await thread.send(
    buildTicketControlSendPayload(ticket, { pingRoles: true, outsideHours })
  );

  db.prepare('UPDATE tickets SET control_message_id = ? WHERE ticket_id = ?').run(controlMsg.id, ticketId);

  const customerInThread = await thread.members.fetch(user.id).catch(() => null);
  if (!customerInThread) {
    await thread.members.add(user.id).catch(() => {});
    cleanupThreadSystemMessages(thread, 500);
  }

  if (getTicketOpenDetectPurchase()) {
    const recentOrders = getUserConfirmedOrders(user.id, 10);
    if (recentOrders.length > 0) {
      const guildIconUrl = interaction.guild?.iconURL?.({ extension: 'png', size: 256 }) || null;
      const purchasePanel = buildPurchaseDetectionComponents(ticket, recentOrders, {
        guildId: interaction.guildId,
        guildIconUrl,
        isThreadPanel: true,
      });
      await thread.send(buildV2Payload(purchasePanel)).catch(() => {});
    }
  }

  logEvent({
    eventType: 'TICKET_OPENED',
    discordId: user.id,
    ticketId,
    details: { categoryKey, channelId: thread.id, outsideHours },
  });

  const ticketUrl = `https://discord.com/channels/${interaction.guildId}/${thread.id}`;
  return interaction.editReply(
    stripFlags(
      buildNoticePayload({
        type: 'success',
        emojiKey: 'verified',
        title: 'Ticket Criado com Sucesso',
        subtitle: `Seu atendimento privado foi aberto em <#${thread.id}>.`,
        details: [
          `**Resumo:**\n-# Protocolo: \`#${ticketId}\`\n-# Categoria: ${category.label}`,
        ],
        footer: `${shieldEmoji} Atendimento oficial ${storeName}.`,
        actionRows: makeRedirectRow(ticketUrl, 'Ir para o ticket', 'tickets'),
      })
    )
  );
}

async function closeTicketById(
  client,
  ticketId,
  { closedBy = 'SYSTEM', reason = 'Atendimento encerrado', sendRatingDm = true } = {}
) {
  const db = getDb();
  const ticket = db.prepare('SELECT * FROM tickets WHERE ticket_id = ?').get(ticketId);
  if (!ticket || ticket.status === 'CLOSED') return null;

  const storeName = getSetting('store_name', 'WW SENSI');
  const channel = ticket.channel_id ? await client.channels.fetch(ticket.channel_id).catch(() => null) : null;
  const serverName = channel?.guild?.name || storeName;
  const guildIconUrl = channel?.guild?.iconURL?.({ extension: 'png', size: 256 }) || null;
  const userObj = await client.users.fetch(ticket.discord_id).catch(() => null);
  const buyerAvatarUrl = userObj?.displayAvatarURL?.({ extension: 'png', size: 256 }) || null;
  let transcriptPath = null;

  if (channel && channel.isTextBased()) {
    try {
      transcriptPath = await generateChannelTranscript(channel, {
        prefix: 'ticket',
        referenceId: ticket.ticket_id,
        title: `Transcript Ticket #${ticket.ticket_id} — ${ticket.category_label}`,
        metadata: {
          Ticket: `#${ticket.ticket_id}`,
          Categoria: ticket.category_label,
          Cliente: ticket.discord_id,
          Atendente: ticket.claimed_by || (closedBy === 'GEN' ? 'Gen (IA)' : 'Não assumido'),
          FechadoPor: closedBy,
          Motivo: reason,
        },
      });
    } catch (err) {
      console.error(`[TICKET] Erro ao gerar transcript do ticket ${ticketId}:`, err.message);
    }

    // Dispara gancho de aprendizado da Gen antes de deletar o tópico
    if (typeof lifecycleHooks.onClosed === 'function') {
      await lifecycleHooks.onClosed({ client, ticket, channel, closedBy, reason, transcriptPath }).catch(() => {});
    }
  }

  db.prepare(
    `UPDATE tickets
     SET status = 'CLOSED',
         close_reason = ?,
         closed_by = ?,
         transcript_path = ?,
         closed_at = datetime('now')
     WHERE ticket_id = ?`
  ).run(reason, closedBy, transcriptPath, ticketId);

  logEvent({
    eventType: 'TICKET_CLOSED',
    discordId: ticket.discord_id,
    ticketId,
    actorId: closedBy,
    details: { reason, transcriptPath },
  });

  const closedDateStr = formatTicketDateBR(new Date());
  const closedByLabel =
    closedBy === 'SYSTEM'
      ? 'Sistema (Inatividade)'
      : closedBy === 'GEN'
        ? 'Gen (IA de Suporte)'
        : `<@${closedBy}>`;

  const logChannelId = getSetting('log_tickets_channel_id', '');
  if (logChannelId) {
    const logChannel = await client.channels.fetch(logChannelId).catch(() => null);
    if (logChannel && logChannel.isTextBased()) {
      const files = transcriptPath
        ? [new AttachmentBuilder(transcriptPath, { name: path.basename(transcriptPath) })]
        : [];

      const logContainer = buildStandardContainer({
        accentColor: customizerService.getAccentColor('logs_tickets', null),
        header: `### ${getEmoji('tickets')} Ticket Encerrado\nRegistro completo e transcript visual anexado em HTML.`,
        sections: [
          [
            '**Detalhes do Chamado:**',
            `-# Protocolo: \`#${ticket.ticket_id}\``,
            `-# Cliente: <@${ticket.discord_id}> (\`${ticket.discord_id}\`)`,
            `-# Categoria: ${ticket.category_label}`,
            `-# Atendente: ${ticket.claimed_by ? `<@${ticket.claimed_by}>` : closedBy === 'GEN' ? 'Gen (IA de Suporte)' : 'Não assumido'}`,
            `-# Fechado por: ${closedByLabel}`,
            `-# Motivo: ${reason}`,
          ].join('\n'),
        ],
        thumbnailUrl: buyerAvatarUrl || guildIconUrl,
        footer: `${getEmoji('audit')} Transcript salvo no volume • ${closedDateStr}`,
      });

      await logChannel.send(buildV2Payload(logContainer, { files })).catch(() => {});
    }
  }

  const fbCfg = customizerService.getFeedbackDmConfig();
  if (sendRatingDm && userObj && fbCfg.enabled) {
    try {
      const dmContainer = buildTicketRatingDmContainer({
        ticket,
        serverName,
        preview: false,
      });
      await userObj.send(buildV2Payload(dmContainer));
    } catch {
      // DM fechada
    }
  }

  if (channel) {
    await channel.delete(`Ticket #${ticketId} encerrado: ${reason}`).catch(async () => {
      await channel.setLocked(true).catch(() => {});
      await channel.setArchived(true).catch(() => {});
    });
  }

  return transcriptPath;
}

async function closeTicketByChannelId(
  client,
  channelId,
  { closedBy = 'GEN', reason = 'Atendimento concluído pela IA', sendRatingDm = true } = {}
) {
  const ticket = getTicketByChannelId(channelId);
  if (!ticket || ticket.status === 'CLOSED') return null;

  const transcriptPath = await closeTicketById(client, ticket.ticket_id, {
    closedBy,
    reason,
    sendRatingDm,
  });

  return {
    closed: true,
    ticketId: ticket.ticket_id,
    transcriptPath,
  };
}

function recordTicketMessageActivity(channelId) {
  const db = getDb();
  db.prepare(
    `UPDATE tickets
     SET last_message_at = datetime('now'), inactivity_warned_at = NULL
     WHERE channel_id = ? AND status != 'CLOSED'`
  ).run(channelId);
}

async function applyTicketStatusChange(interaction, ticket, newStatus) {
  const db = getDb();
  db.prepare('UPDATE tickets SET status = ? WHERE ticket_id = ?').run(newStatus, ticket.ticket_id);

  const customerUser = await interaction.client.users.fetch(ticket.discord_id).catch(() => null);
  const labelMap = {
    WAITING_STAFF: 'Aguardando',
    CLAIMED: 'Atendimento',
    WAITING_CUSTOMER: 'Cliente',
  };
  const nextName = buildTicketThreadName(labelMap[newStatus] || ticket.category_label, customerUser);
  await interaction.channel.setName(nextName).catch(() => {});
  cleanupThreadSystemMessages(interaction.channel);

  const updated = db.prepare('SELECT * FROM tickets WHERE ticket_id = ?').get(ticket.ticket_id);
  await interaction.update(buildTicketControlUpdatePayload(updated));
}

async function handleTicketInteraction(interaction) {
  ensureTicketExtraColumns();
  startTicketScheduleWatcher(interaction.client);
  const customId = interaction.customId || '';
  const db = getDb();
  const storeName = getSetting('store_name', 'WW SENSI');
  const shieldEmoji = getEmoji('shield', '<:escudo:1473536744954662965>');

  if (interaction.isStringSelectMenu() && customId === 'ticket_open_select_preview') {
    const cat = getTicketCategories().find((c) => c.key === interaction.values[0]);
    await interaction.reply(
      buildNoticePayload({
        type: 'neutral',
        title: 'Prévia do Seletor',
        subtitle: cat
          ? `Categoria **${cat.label}** testada com sucesso (modo prévia — nenhum ticket foi aberto).`
          : 'Seletor funcionando em modo prévia (nenhum ticket foi aberto).',
        footer: `${shieldEmoji} ${storeName}`,
        ephemeral: true,
      })
    );
    return true;
  }

  if (interaction.isStringSelectMenu() && customId === 'ticket_open_select') {
    await openTicket(interaction, interaction.values[0]);
    return true;
  }

  // ---- MENU "VER MAIS OPÇÕES" ----
  if (interaction.isStringSelectMenu() && customId.startsWith('ticket_more_options:')) {
    const [, ticketId] = customId.split(':');
    const selected = interaction.values[0];
    const ticket = db.prepare('SELECT * FROM tickets WHERE ticket_id = ?').get(ticketId);
    if (!ticket) {
      await interaction.reply(
        buildNoticePayload({
          type: 'danger',
          title: 'Ticket Não Encontrado',
          subtitle: 'Este atendimento não existe mais.',
        })
      );
      return true;
    }

    if (selected === 'SCAN_USER') {
      if (!(await ensureStaff(interaction))) return true;
      await interaction.reply(buildLoadingPayload('Consultando dados do cliente...', true));
      const scanContainer = await buildCustomerScanContainer(interaction, ticket);
      await interaction.editReply(stripFlags(buildV2Payload(scanContainer, { ephemeral: true })));
      return true;
    }

    if (selected === 'LINK_ORDER') {
      if (!isStaff(interaction.member) && interaction.user.id !== ticket.discord_id) {
        await interaction.reply(
          buildNoticePayload({
            type: 'danger',
            title: 'Sem Permissão',
            subtitle: 'Apenas o titular do ticket ou a Staff pode consultar compras.',
          })
        );
        return true;
      }

      const orders = getUserConfirmedOrders(ticket.discord_id, 25);
      if (orders.length === 0) {
        await interaction.reply(
          buildNoticePayload({
            type: 'warning',
            title: 'Nenhuma Compra Encontrada',
            subtitle: 'Não encontramos compras confirmadas registradas nesta conta.',
          })
        );
        return true;
      }

      const guildIconUrl = interaction.guild?.iconURL?.({ extension: 'png', size: 256 }) || null;
      const purchasePanel = buildPurchaseDetectionComponents(ticket, orders, {
        guildId: interaction.guildId,
        guildIconUrl,
        isThreadPanel: false,
      });

      await interaction.reply(buildV2Payload(purchasePanel, { ephemeral: true }));
      return true;
    }

    if (selected.startsWith('STATUS:')) {
      if (!(await ensureStaff(interaction))) return true;
      const newStatus = selected.split(':')[1];
      await applyTicketStatusChange(interaction, ticket, newStatus);
      return true;
    }

    if (selected === 'RENAME_THREAD') {
      if (!(await ensureStaff(interaction))) return true;
      const modal = new ModalBuilder()
        .setCustomId(`ticket_modal_rename:${ticket.ticket_id}`)
        .setTitle('Renomear Tópico do Ticket');
      modal.addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('new_name')
            .setLabel('Novo nome (sem emojis)')
            .setValue(stripEmojis(interaction.channel?.name || '').replace(/^•\s*/, ''))
            .setStyle(TextInputStyle.Short)
            .setMaxLength(90)
            .setRequired(true)
        )
      );
      await interaction.showModal(modal);
      return true;
    }

    if (selected === 'TRANSFER_CLAIM') {
      if (!(await ensureStaff(interaction))) return true;
      const transferSelect = new UserSelectMenuBuilder()
        .setCustomId(`ticket_transfer_pick:${ticket.ticket_id}`)
        .setPlaceholder('Selecione o atendente que assumirá este ticket')
        .setMinValues(1)
        .setMaxValues(1);

      const container = buildStandardContainer({
        accentColor: customizerService.getAccentColor('ticket_open', null),
        header: `### ${getEmoji('members')} Transferir Atendimento\nSelecione abaixo o membro da equipe que assumirá este chamado.`,
        sections: [`**Ticket:**\n-# Protocolo: \`#${ticket.ticket_id}\`\n-# Categoria: ${ticket.category_label}`],
        footer: `${shieldEmoji} ${storeName}`,
      });

      await interaction.reply(
        buildV2Payload(withOutsideRows(container, [new ActionRowBuilder().addComponents(transferSelect)]), { ephemeral: true })
      );
      return true;
    }

    if (selected === 'SEND_TRANSCRIPT') {
      if (!(await ensureStaff(interaction))) return true;
      await interaction.reply(buildLoadingPayload('Gerando prévia do transcript...', true));
      try {
        const transcriptPath = await generateChannelTranscript(interaction.channel, {
          prefix: 'ticket-preview',
          referenceId: ticket.ticket_id,
          title: `Prévia Transcript #${ticket.ticket_id} — ${ticket.category_label}`,
          metadata: {
            Ticket: `#${ticket.ticket_id}`,
            Categoria: ticket.category_label,
            Cliente: ticket.discord_id,
            Atendente: ticket.claimed_by || 'Não assumido',
            SolicitadoPor: interaction.user.id,
          },
        });
        const file = new AttachmentBuilder(transcriptPath, { name: path.basename(transcriptPath) });
        const container = buildNoticeContainer({
          type: 'success',
          title: 'Prévia do Transcript Gerada',
          subtitle: 'Arquivo HTML anexado acima (o atendimento permanece aberto).',
          details: [`**Referência:**\n-# Protocolo: \`#${ticket.ticket_id}\`\n-# Gerado em ${formatTicketDateBR(new Date())}`],
          footer: `${getEmoji('audit')} Consulta interna da equipe.`,
        });
        await interaction.editReply(stripFlags(buildV2Payload(container, { files: [file], ephemeral: true })));
      } catch (err) {
        await interaction.editReply(
          stripFlags(
            buildNoticePayload({
              type: 'danger',
              title: 'Erro ao Gerar Transcript',
              subtitle: err.message || 'Não foi possível gerar o arquivo agora.',
            })
          )
        );
      }
      return true;
    }
  }

  if (interaction.isStringSelectMenu() && customId.startsWith('ticket_pick_order:')) {
    const [, ticketId] = customId.split(':');
    const orderId = interaction.values[0];
    const ticket = db.prepare('SELECT * FROM tickets WHERE ticket_id = ?').get(ticketId);
    if (!ticket) return true;

    if (!isStaff(interaction.member) && interaction.user.id !== ticket.discord_id) {
      await interaction.reply(
        buildNoticePayload({
          type: 'danger',
          title: 'Sem Permissão',
          subtitle: 'Apenas o titular do ticket ou a Staff pode vincular pedidos.',
        })
      );
      return true;
    }

    const order = getOrderSummaryById(orderId);
    if (!order || order.discord_id !== ticket.discord_id) {
      await interaction.reply(
        buildNoticePayload({
          type: 'danger',
          title: 'Pedido Inválido',
          subtitle: 'Este pedido não pertence ao titular do ticket.',
        })
      );
      return true;
    }

    db.prepare('UPDATE tickets SET linked_order_id = ? WHERE ticket_id = ?').run(orderId, ticketId);
    const updated = db.prepare('SELECT * FROM tickets WHERE ticket_id = ?').get(ticketId);
    await refreshTicketControlMessage(interaction.client, updated);

    const prodLabel =
      order.variation_name && order.variation_name.toLowerCase() !== String(order.product_name || '').toLowerCase()
        ? `${order.product_name} (${order.variation_name})`
        : order.product_name || 'Produto';

    const confirmContainer = buildNoticeContainer({
      type: 'success',
      title: 'Compra Vinculada',
      subtitle: 'O produto foi vinculado ao painel principal do atendimento.',
      details: [
        `**Produto Selecionado:**\n-# Item: **${prodLabel}**\n-# Pedido: \`#${order.order_id}\`\n-# Valor: \`${theme.formatCurrency(order.amount_net_cents)}\``,
      ],
      thumbnailUrl: order.product_banner_url,
      footer: `${shieldEmoji} ${storeName}`,
    });

    const isEphemeralMsg = Boolean(interaction.message?.flags?.has(MessageFlags.Ephemeral));
    if (isEphemeralMsg) {
      await interaction.update(buildV2UpdatePayload(confirmContainer));
    } else {
      await interaction.reply(buildV2Payload(confirmContainer, { ephemeral: true }));
      if (interaction.message?.deletable) {
        await interaction.message.delete().catch(() => {});
      }
    }
    return true;
  }

  if (interaction.isUserSelectMenu() && customId.startsWith('ticket_transfer_pick:')) {
    if (!(await ensureStaff(interaction))) return true;
    const [, ticketId] = customId.split(':');
    const newStaffId = interaction.values[0];
    const ticket = db.prepare('SELECT * FROM tickets WHERE ticket_id = ?').get(ticketId);
    if (!ticket) return true;

    db.prepare("UPDATE tickets SET claimed_by = ?, status = 'CLAIMED' WHERE ticket_id = ?").run(newStaffId, ticketId);
    const updated = db.prepare('SELECT * FROM tickets WHERE ticket_id = ?').get(ticketId);
    await refreshTicketControlMessage(interaction.client, updated);

    if (typeof lifecycleHooks.onClaimed === 'function') {
      lifecycleHooks.onClaimed({ channelId: ticket.channel_id, ticketId, staffId: newStaffId });
    }

    logEvent({
      eventType: 'TICKET_TRANSFERRED',
      discordId: ticket.discord_id,
      ticketId,
      actorId: interaction.user.id,
      details: { newStaffId },
    });

    await interaction.update(
      buildV2UpdatePayload(
        buildNoticeContainer({
          type: 'success',
          title: 'Atendimento Transferido',
          subtitle: `Este ticket foi transferido para <@${newStaffId}>.`,
          details: [`**Referência:**\n-# Protocolo: \`#${ticketId}\``],
        })
      )
    );
    return true;
  }

  // Retrocompatibilidade com tickets abertos anteriormente
  if (interaction.isStringSelectMenu() && customId.startsWith('ticket_status:')) {
    if (!(await ensureStaff(interaction))) return true;
    const [, ticketId] = customId.split(':');
    const ticket = db.prepare('SELECT * FROM tickets WHERE ticket_id = ?').get(ticketId);
    if (!ticket) return true;
    await applyTicketStatusChange(interaction, ticket, interaction.values[0]);
    return true;
  }

  if (interaction.isButton() && customId.startsWith('ticket_')) {
    const parts = customId.split(':');
    const action = parts[0];
    const ticketId = parts[1];

    if (action === 'ticket_rate') {
      const stars = Number(parts[2]);
      const modal = new ModalBuilder()
        .setCustomId(`ticket_modal_rate:${ticketId}:${stars}`)
        .setTitle(`Avaliação: ${stars} Estrela(s)`);
      modal.addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('comment')
            .setLabel('Deixe um comentário (opcional)')
            .setStyle(TextInputStyle.Paragraph)
            .setRequired(false)
            .setMaxLength(500)
        )
      );
      await interaction.showModal(modal);
      return true;
    }

    const ticket = db.prepare('SELECT * FROM tickets WHERE ticket_id = ?').get(ticketId);
    if (!ticket) {
      await interaction.reply(
        buildNoticePayload({
          type: 'danger',
          title: 'Ticket Não Encontrado',
          subtitle: 'Este atendimento não existe mais.',
        })
      );
      return true;
    }

    if (action === 'ticket_dismiss_purchase') {
      if (!isStaff(interaction.member) && interaction.user.id !== ticket.discord_id) {
        await interaction.reply(
          buildNoticePayload({
            type: 'danger',
            title: 'Sem Permissão',
            subtitle: 'Apenas o titular do ticket ou a Staff pode fechar este painel.',
          })
        );
        return true;
      }
      await interaction.deferUpdate();
      if (interaction.message?.deletable) {
        await interaction.message.delete().catch(() => {});
      }
      return true;
    }

    if (action === 'ticket_claim') {
      if (!(await ensureStaff(interaction))) return true;
      if (ticket.claimed_by) {
        await interaction.reply(
          buildNoticePayload({
            type: 'warning',
            title: 'Já Assumido',
            subtitle: `Este ticket já está em atendimento com <@${ticket.claimed_by}>.`,
          })
        );
        return true;
      }

      db.prepare("UPDATE tickets SET claimed_by = ?, status = 'CLAIMED' WHERE ticket_id = ?").run(
        interaction.user.id,
        ticketId
      );
      const updated = db.prepare('SELECT * FROM tickets WHERE ticket_id = ?').get(ticketId);

      if (typeof lifecycleHooks.onClaimed === 'function') {
        lifecycleHooks.onClaimed({ channelId: ticket.channel_id, ticketId, staffId: interaction.user.id });
      }

      const customerUser = await interaction.client.users.fetch(ticket.discord_id).catch(() => null);
      await interaction.channel.setName(buildTicketThreadName('Atendimento', customerUser)).catch(() => {});
      cleanupThreadSystemMessages(interaction.channel);

      logEvent({
        eventType: 'TICKET_CLAIMED',
        discordId: ticket.discord_id,
        ticketId,
        actorId: interaction.user.id,
      });

      await interaction.update(buildTicketControlUpdatePayload(updated));
      return true;
    }

    if (action === 'ticket_notify') {
      if (!(await ensureStaff(interaction))) return true;
      await interaction.reply(buildLoadingPayload('Enviando notificação na DM do cliente...', true));
      try {
        const userObj = await interaction.client.users.fetch(ticket.discord_id);
        const ticketUrl = `https://discord.com/channels/${interaction.guildId}/${interaction.channelId}`;
        const guildIconUrl = interaction.guild?.iconURL?.({ extension: 'png', size: 256 }) || null;

        const dmContainer = buildStandardContainer({
          accentColor: customizerService.getAccentColor('ticket_open', theme.colors.warning),
          header: `### ${getEmoji('notify')} Sua Resposta é Aguardada\nA equipe respondeu no seu atendimento e aguarda seu retorno.`,
          sections: [
            [
              '**Informações do Ticket:**',
              `-# Protocolo: \`#${ticket.ticket_id}\``,
              `-# Categoria: ${ticket.category_label}`,
              `-# Atendente: <@${interaction.user.id}>`,
              `-# Notificado em ${formatTicketDateBR(new Date())}`,
            ].join('\n'),
          ],
          thumbnailUrl: guildIconUrl,
          footer: `${shieldEmoji} Atendimento oficial ${storeName}. Clique abaixo para acessar.`,
        });

        await userObj.send(
          buildV2Payload(withOutsideRows(dmContainer, makeRedirectRow(ticketUrl, 'Ir para o ticket', 'tickets')))
        );

        await interaction.editReply(
          stripFlags(
            buildNoticePayload({
              type: 'success',
              title: 'Cliente Notificado',
              subtitle: `Aviso enviado na DM de <@${ticket.discord_id}> com botão de acesso direto.`,
            })
          )
        );
      } catch {
        await interaction.editReply(
          stripFlags(
            buildNoticePayload({
              type: 'warning',
              title: 'DM Fechada',
              subtitle: 'Não foi possível enviar mensagem privada para este usuário.',
            })
          )
        );
      }
      return true;
    }

    if (action === 'ticket_members') {
      if (!(await ensureStaff(interaction))) return true;
      await interaction.reply(buildV2Payload(buildTicketMembersManageView(ticket), { ephemeral: true }));
      return true;
    }

    if (action === 'ticket_close') {
      if (!isStaff(interaction.member) && interaction.user.id !== ticket.discord_id) {
        await interaction.reply(
          buildNoticePayload({
            type: 'danger',
            title: 'Sem Permissão',
            subtitle: 'Apenas o titular do ticket ou a Staff pode fechar este atendimento.',
          })
        );
        return true;
      }
      const modal = new ModalBuilder()
        .setCustomId(`ticket_modal_close:${ticketId}`)
        .setTitle('Confirmar Fechamento de Ticket');
      modal.addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('reason')
            .setLabel('Motivo do fechamento (opcional)')
            .setStyle(TextInputStyle.Short)
            .setPlaceholder('Problema resolvido')
            .setRequired(false)
        )
      );
      await interaction.showModal(modal);
      return true;
    }
  }

  if (interaction.isUserSelectMenu() && (customId.startsWith('ticket_member_add:') || customId.startsWith('ticket_member_remove:'))) {
    if (!(await ensureStaff(interaction))) return true;
    const [op, ticketId] = customId.split(':');
    const ticket = db.prepare('SELECT * FROM tickets WHERE ticket_id = ?').get(ticketId);
    if (!ticket) return true;

    const selectedIds = interaction.values;

    if (op === 'ticket_member_add') {
      const added = [];
      for (const uid of selectedIds) {
        try {
          await interaction.channel.members.add(uid);
          added.push(`<@${uid}>`);
        } catch {
          // ignora falha individual
        }
      }
      cleanupThreadSystemMessages(interaction.channel);
      await interaction.update(
        buildV2UpdatePayload(
          buildNoticeContainer({
            type: added.length ? 'success' : 'warning',
            title: added.length ? 'Membro(s) Adicionado(s)' : 'Nenhum Membro Adicionado',
            subtitle: added.length
              ? `Adicionado(s) ao tópico: ${added.join(', ')}.`
              : 'Não foi possível adicionar os membros selecionados.',
          })
        )
      );
      return true;
    }

    if (op === 'ticket_member_remove') {
      const removed = [];
      for (const uid of selectedIds) {
        if (uid === ticket.discord_id || uid === interaction.client.user.id) continue;
        try {
          await interaction.channel.members.remove(uid);
          removed.push(`<@${uid}>`);
        } catch {
          // ignora falha individual
        }
      }
      cleanupThreadSystemMessages(interaction.channel);
      await interaction.update(
        buildV2UpdatePayload(
          buildNoticeContainer({
            type: removed.length ? 'success' : 'warning',
            title: removed.length ? 'Membro(s) Removido(s)' : 'Nenhum Membro Removido',
            subtitle: removed.length
              ? `Removido(s) do tópico: ${removed.join(', ')}.`
              : 'O titular do ticket e o bot não podem ser removidos.',
          })
        )
      );
      return true;
    }
  }

  if (interaction.isModalSubmit() && customId.startsWith('ticket_modal_')) {
    const parts = customId.split(':');
    const action = parts[0];
    const ticketId = parts[1];

    if (action === 'ticket_modal_rename') {
      if (!(await ensureStaff(interaction))) return true;
      const rawName = stripEmojis(interaction.fields.getTextInputValue('new_name')).replace(/^•\s*/, '');
      if (!rawName) {
        await interaction.reply(
          buildNoticePayload({
            type: 'danger',
            title: 'Nome Inválido',
            subtitle: 'Informe um nome válido (sem emojis) para o tópico.',
          })
        );
        return true;
      }
      const formattedName = `• ${rawName}`.slice(0, 100);
      await interaction.channel.setName(formattedName).catch(() => {});
      cleanupThreadSystemMessages(interaction.channel);
      await interaction.reply(
        buildNoticePayload({
          type: 'success',
          title: 'Tópico Renomeado',
          subtitle: `Nome alterado para **${formattedName}**.`,
        })
      );
      return true;
    }

    if (action === 'ticket_modal_close') {
      const reason = interaction.fields.getTextInputValue('reason').trim() || 'Atendimento concluído';
      await interaction.reply(buildLoadingPayload('Gerando transcript e encerrando ticket...', true));
      setTimeout(() => {
        closeTicketById(interaction.client, ticketId, { closedBy: interaction.user.id, reason }).catch(() => {});
      }, 2000);
      return true;
    }

    if (action === 'ticket_modal_rate') {
      const stars = Number(parts[2]);
      const comment = interaction.fields.getTextInputValue('comment').trim() || null;
      const ticket = db.prepare('SELECT * FROM tickets WHERE ticket_id = ?').get(ticketId);
      if (!ticket) {
        await interaction.reply(
          buildNoticePayload({
            type: 'danger',
            title: 'Ticket Não Encontrado',
            subtitle: 'Não foi possível localizar este atendimento.',
          })
        );
        return true;
      }
      if (ticket.rating) {
        await interaction.reply(
          buildNoticePayload({
            type: 'warning',
            title: 'Já Avaliado',
            subtitle: 'Você já enviou sua avaliação para este atendimento.',
          })
        );
        return true;
      }

      db.prepare('UPDATE tickets SET rating = ?, rating_comment = ? WHERE ticket_id = ?').run(stars, comment, ticketId);

      logEvent({
        eventType: 'TICKET_RATED',
        discordId: ticket.discord_id,
        ticketId,
        details: { stars, comment, claimedBy: ticket.claimed_by },
      });

      const ratingsChannelId = getSetting('log_ratings_channel_id', '');
      if (ratingsChannelId) {
        const ch = await interaction.client.channels.fetch(ratingsChannelId).catch(() => null);
        if (ch && ch.isTextBased()) {
          const fbCfg = customizerService.getFeedbackDmConfig();
          const starEmojiRaw = String(fbCfg.starEmoji || getEmoji('star', RATING_STAR_FALLBACK)).trim();
          const starsVisual = `${starEmojiRaw} `.repeat(stars).trim();
          const buyerAvatarUrl = interaction.user?.displayAvatarURL?.({ extension: 'png', size: 256 }) || null;
          const ratingColor =
            stars >= 4 ? theme.colors.success : stars === 3 ? theme.colors.warning : theme.colors.danger;

          const logContainer = buildStandardContainer({
            accentColor: customizerService.getAccentColor('logs_tickets', ratingColor),
            header: `### ⭐ Nova Avaliação — ${stars}/5\n${starsVisual}`,
            sections: [
              [
                '**Detalhes da Avaliação:**',
                `-# Protocolo: \`#${ticket.ticket_id}\``,
                `-# Cliente: <@${ticket.discord_id}>`,
                `-# Atendente: ${ticket.claimed_by ? `<@${ticket.claimed_by}>` : 'Equipe'}`,
                `-# Categoria: ${ticket.category_label}`,
                `-# Comentário: ${comment || 'Sem comentário adicional'}`,
              ].join('\n'),
            ],
            thumbnailUrl: buyerAvatarUrl,
            footer: `${shieldEmoji} ${storeName} • ${formatTicketDateBR(new Date())}`,
          });
          await ch.send(buildV2Payload(logContainer)).catch(() => {});
        }
      }

      await interaction.reply(
        buildNoticePayload({
          type: 'success',
          emojiKey: 'verified',
          title: 'Avaliação Registrada',
          subtitle: `Obrigado pelo feedback! Sua nota **${stars}/5** foi salva com sucesso.`,
          footer: `${shieldEmoji} Atendimento oficial ${storeName}.`,
        })
      );
      return true;
    }
  }

  return false;
}

module.exports = {
  setTicketLifecycleHooks,
  getTicketByChannelId,
  getUserConfirmedOrders,
  getTicketCategories,
  upsertTicketCategory,
  removeTicketCategoryByKey,
  getTicketHoursConfig,
  buildTicketHoursBlock,
  evaluateTicketBusinessHours,
  isWithinTicketHours,
  syncTicketScheduleAnnouncement,
  startTicketScheduleWatcher,
  getTicketPanelShowCategories,
  getTicketPanelBannerPosition,
  getTicketOpenShowHowItWorks,
  getTicketOpenDetectPurchase,
  buildTicketPanelContainer,
  buildTicketOpenPreviewComponents,
  buildTicketRatingDmContainer,
  publishTicketPanel,
  refreshTicketPanel,
  closeTicketById,
  closeTicketByChannelId,
  recordTicketMessageActivity,
  handleTicketInteraction,
};