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
  createContainer,
  withOutsideRows,
  buildV2Payload,
  buildV2UpdatePayload,
  buildStatusPayload,
} = require('../ui/containerHelper');
const { isStaff, ensureStaff } = require('../utils/permissions');
const dataCross = require('./dataCross');
const { logEvent } = require('./auditService');
const { generateChannelTranscript } = require('../utils/transcriptGenerator');

const DEFAULT_TICKET_CATEGORIES = [
  { key: 'suporte', label: 'Suporte Técnico', description: 'Ajuda com produtos adquiridos e configuração.' },
  { key: 'pre_venda', label: 'Dúvidas Pré-Venda', description: 'Informações antes de realizar sua compra.' },
  { key: 'financeiro', label: 'Financeiro / MED', description: 'Pagamentos, comprovantes e questões financeiras.' },
  { key: 'parcerias', label: 'Parcerias', description: 'Propostas comerciais e divulgação.' },
];

const BANNER_POSITIONS = ['top', 'middle', 'bottom'];
const SCHEDULE_LINK = 'https://discord.com/channels/14577838';

let scheduleWatcherStarted = false;
let scheduleCheckRunning = false;
let ticketSchemaChecked = false;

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

function getEmoji(key, fallback = '') {
  return emojis.get(key) || fallback;
}

function buildLoadingPayload(text = 'Carregando...', ephemeral = true) {
  const container = createContainer({
    color: null,
    sections: [`${getEmoji('loading', '<a:loading:1562856824267472906>')} **${text}**`],
  });
  return buildV2Payload(container, { ephemeral });
}

function stripFlags(payload) {
  if (!payload || typeof payload !== 'object') return payload;
  const { flags: _ignored, ...rest } = payload;
  return rest;
}

function makeRedirectRow(url, label = 'Ir para o ticket') {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setLabel(label).setStyle(ButtonStyle.Link).setURL(url)
    ),
  ];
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
                p.name AS product_name, p.description AS product_description, p.banner_url AS product_banner_url,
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
                p.name AS product_name, p.description AS product_description, p.banner_url AS product_banner_url,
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

function upsertTicketCategory({ key = null, label, description = '' }) {
  const cleanLabel = String(label || '').trim();
  if (!cleanLabel) throw new Error('Informe o nome da categoria.');
  const cleanDesc = String(description || '').trim() || 'Atendimento especializado.';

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
  const clockEmoji = getEmoji('clock', '<:n_relogio:1571124790289244231>');
  const hoursBlock = buildTicketHoursBlock();

  const container = new ContainerBuilder().setAccentColor(
    isOpen
      ? resolveAccentColor(theme.colors?.success, 0x22c55e)
      : resolveAccentColor(theme.colors?.danger, 0xef4444)
  );

  if (isOpen) {
    const openHint = panelChId
      ? `\n\nAbra seu chamado em <#${panelChId}> para ser atendido pela equipe.`
      : '';
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `### ${clockEmoji} Atendimento Online\n\nNosso suporte está disponível agora.${openHint}\n\n${hoursBlock}`
      )
    );
  } else {
    const offlineHint = cfg.blockOutside
      ? '\n\nA abertura de novos tickets fica pausada até o próximo expediente.'
      : '\n\nVocê ainda pode abrir seu ticket normalmente e responderemos assim que retornarmos.';
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `### ${clockEmoji} Atendimento Indisponível\n\nNosso expediente foi encerrado no momento.${offlineHint}\n\n${hoursBlock}`
      )
    );
  }

  container
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# ${storeName}`));

  const sentMsg = await channel.send(buildV2Payload(container));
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
          .map((c) => `${arrowEmoji} **${c.label}** — ${c.description || 'Atendimento especializado.'}`)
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
      .setDisabled(Boolean(preview))
      .addOptions(
        categories.slice(0, 25).map((c) => {
          const opt = new StringSelectMenuOptionBuilder()
            .setLabel(theme.truncate(c.label, 95))
            .setDescription(theme.truncate(c.description || 'Abrir atendimento', 95))
            .setValue(c.key);
          if (ticketOptEmoji) opt.setEmoji(ticketOptEmoji);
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
    container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`-# ${theme.truncate(footer, 500)}`)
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

// -------------------- PAINEL VISUAL DE DETECÇÃO DE COMPRAS (COM MINIATURA DO PRODUTO) --------------------

function buildPurchaseDetectionComponents(ticket, orders, { guildId = null, guildIconUrl = null, isThreadPanel = true } = {}) {
  const storeName = getSetting('store_name', 'WW SENSI');
  const stockEmojiStr = getEmoji('stock', '<:package1:1571125254733041725>');
  const displayOrders = orders.slice(0, 4);

  const container = new ContainerBuilder().addTextDisplayComponents(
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
    const errEmoji = safeComponentEmoji(getEmoji('error'));
    if (errEmoji) dismissBtn.setEmoji(errEmoji);
    outsideRows.push(new ActionRowBuilder().addComponents(dismissBtn));
  }

  return withOutsideRows(container, outsideRows);
}

// -------------------- CONTROLES INTERNOS DO TICKET (JSON EXATO + VER MAIS OPÇÕES) --------------------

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
  const accent = statusColorMap[ticket.status];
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
      opt('Renomear Tópico (Staff)', 'Definir um nome personalizado para este canal', 'RENAME_THREAD', 'config'),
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

// -------------------- SCAN DO CLIENTE (STAFF ONLY) --------------------

async function buildCustomerScanContainer(interaction, ticket) {
  const db = getDb();
  const discordId = ticket.discord_id;
  const dossier = dataCross.buildDossierData(discordId);
  const orders = getUserConfirmedOrders(discordId, 5);
  const member = await interaction.guild.members.fetch(discordId).catch(() => null);
  const userObj = member?.user || (await interaction.client.users.fetch(discordId).catch(() => null));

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
    `**Usuário:** <@${discordId}> (\`${discordId}\`)`,
    `**Conta criada:** ${userObj?.createdAt ? `${formatShortDateBR(userObj.createdAt)} (${accountAgeDays} dia(s))` : 'Indisponível'}`,
    `**Entrada no servidor:** ${member?.joinedAt ? formatShortDateBR(member.joinedAt) : 'Indisponível'}`,
    `**Cargos (${rolesList.length}):** ${rolesDisplay}`,
  ].join('\n');

  const statsSection = [
    '**Financeiro e Segurança**',
    `**Compras:** ${dossier?.user?.total_orders || 0} • **Total Gasto:** \`${theme.formatCurrency(dossier?.user?.total_spent_cents || 0)}\``,
    `**Tickets:** ${ticketStats?.total || 0} (${ticketStats?.open_cnt || 0} aberto(s)) • **Nota Média:** ${ticketStats?.rated_cnt ? `${Number(ticketStats.avg_rating).toFixed(1)}/5` : 'Sem notas'}`,
    `**Score de Risco:** ${riskScore}/100 • **MEDs:** ${dossier?.user?.med_count || 0} • **Blacklist:** ${isBlacklisted ? 'SIM' : 'NÃO'}`,
    `**Alertas:** ${flags.length ? flags.join(' | ') : 'Nenhum alerta ativo'}`,
  ].join('\n');

  const arrowEmoji = getEmoji('arrow', '<:setinha:1549112833642336286>');
  const ordersSection = orders.length
    ? [
        `**Últimos Pedidos (${orders.length})**`,
        ...orders.map((o) => {
          const prod =
            o.variation_name && o.variation_name !== o.product_name
              ? `${o.product_name} (${o.variation_name})`
              : o.product_name || 'Produto';
          return `${arrowEmoji} \`#${o.order_id}\` — **${prod}** • \`${theme.formatCurrency(o.amount_net_cents)}\` • ${o.status} (${formatShortDateBR(o.delivered_at || o.paid_at || o.created_at)})`;
        }),
      ].join('\n')
    : '**Últimos Pedidos**\nNenhuma compra confirmada encontrada neste ID.';

  const color =
    isBlacklisted || riskScore >= 70
      ? theme.colors.danger
      : riskScore >= 30
        ? theme.colors.warning
        : theme.colors.success;

  return createContainer({
    color,
    title: `${getEmoji('scan', '<:lupa_Ghost:1457210126573244579>')} Scan do Cliente — #${ticket.ticket_id}`,
    sections: [profileSection, statsSection, ordersSection],
    footer: 'Consulta interna visível apenas para Staff.',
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

  const container = createContainer({
    color: null,
    title: `${getEmoji('members', '<:gratian_membros:1582748448258523167>')} Gerenciar Membros — #${ticket.ticket_id}`,
    sections: [
      `Cliente titular: <@${ticket.discord_id}>\nSelecione direto nos menus abaixo quem você deseja adicionar ou remover deste tópico privado:`,
    ],
    footer: 'Seleção nativa sem precisar digitar IDs.',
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

  const db = getDb();
  const categories = getTicketCategories();
  const category = categories.find((c) => c.key === categoryKey);
  if (!category) {
    return interaction.editReply(
      stripFlags(
        buildStatusPayload({ type: 'danger', title: `${getEmoji('error')} Categoria Inválida`, message: 'Categoria não encontrada.', ephemeral: true })
      )
    );
  }

  const hoursEval = evaluateTicketBusinessHours();
  if (hoursEval.enabled && !hoursEval.isOpen && hoursEval.config.blockOutside) {
    return interaction.editReply(
      stripFlags(
        buildStatusPayload({
          type: 'warning',
          title: `${getEmoji('clock')} Atendimento Indisponível`,
          message: `Estamos fora do horário de expediente no momento.\n\n${buildTicketHoursBlock()}`,
          ephemeral: true,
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
          buildStatusPayload({
            type: 'warning',
            title: `${getEmoji('warn')} Ticket Já Aberto`,
            message: `Você já possui um ticket aberto nesta categoria em <#${ch.id}> (#${existing.ticket_id}).`,
            actionRows: makeRedirectRow(existingUrl, 'Ir para o ticket'),
            ephemeral: true,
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
        buildStatusPayload({
          type: 'danger',
          title: `${getEmoji('error')} Canal Inválido`,
          message: 'Não foi possível identificar o canal de atendimento para abrir o tópico.',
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
          title: `${getEmoji('error')} Permissão Insuficiente`,
          message: 'O bot precisa das permissões **Criar Tópicos Privados** e **Enviar Mensagens em Tópicos** neste canal.',
          ephemeral: true,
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
  const createdContainer = new ContainerBuilder().addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      `### ${getEmoji('verified', getEmoji('check'))} Seu ticket foi criado com sucesso\nAtendimento aberto em <#${thread.id}>\n\n-# Protocolo \`#${ticketId}\``
    )
  );

  return interaction.editReply(
    stripFlags(
      buildV2Payload(
        withOutsideRows(createdContainer, makeRedirectRow(ticketUrl, 'Ir para o ticket')),
        { ephemeral: true }
      )
    )
  );
}

async function closeTicketById(client, ticketId, { closedBy = 'SYSTEM', reason = 'Atendimento encerrado' } = {}) {
  const db = getDb();
  const ticket = db.prepare('SELECT * FROM tickets WHERE ticket_id = ?').get(ticketId);
  if (!ticket || ticket.status === 'CLOSED') return null;

  const channel = ticket.channel_id ? await client.channels.fetch(ticket.channel_id).catch(() => null) : null;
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
          Atendente: ticket.claimed_by || 'Não assumido',
          FechadoPor: closedBy,
          Motivo: reason,
        },
      });
    } catch (err) {
      console.error(`[TICKET] Erro ao gerar transcript do ticket ${ticketId}:`, err.message);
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

  const logChannelId = getSetting('log_tickets_channel_id', '');
  if (logChannelId) {
    const logChannel = await client.channels.fetch(logChannelId).catch(() => null);
    if (logChannel && logChannel.isTextBased()) {
      const files = transcriptPath
        ? [new AttachmentBuilder(transcriptPath, { name: path.basename(transcriptPath) })]
        : [];
      const container = createContainer({
        color: null,
        title: `${getEmoji('tickets')} Ticket Encerrado — #${ticket.ticket_id}`,
        sections: [
          [
            `**Cliente:** <@${ticket.discord_id}> (${ticket.discord_id})`,
            `**Categoria:** ${ticket.category_label}`,
            `**Atendente:** ${ticket.claimed_by ? `<@${ticket.claimed_by}>` : 'Não assumido'}`,
            `**Fechado por:** ${closedBy === 'SYSTEM' ? 'Sistema (Inatividade)' : `<@${closedBy}>`}`,
            `**Motivo:** ${reason}`,
          ].join('\n'),
        ],
        footer: `Transcript visual anexado em HTML | ${theme.formatDateBR(new Date())}`,
      });
      await logChannel.send(buildV2Payload(container, { files })).catch(() => {});
    }
  }

  try {
    const userObj = await client.users.fetch(ticket.discord_id);
    const rateRow = new ActionRowBuilder().addComponents(
      [1, 2, 3, 4, 5].map((star) =>
        new ButtonBuilder()
          .setCustomId(`ticket_rate:${ticket.ticket_id}:${star}`)
          .setLabel(`${star} Estrela${star > 1 ? 's' : ''}`)
          .setStyle(star >= 4 ? ButtonStyle.Success : star === 3 ? ButtonStyle.Primary : ButtonStyle.Secondary)
      )
    );
    const dmContainer = createContainer({
      color: null,
      title: `Avalie seu Atendimento — #${ticket.ticket_id}`,
      sections: [
        `Seu ticket na categoria **${ticket.category_label}** foi encerrado.\n**Motivo:** ${reason}`,
        'Como você avalia o atendimento recebido? Clique em uma nota abaixo (1 a 5 estrelas).',
      ],
      footer: 'Sua avaliação ajuda a melhorar nosso suporte.',
    });
    await userObj.send(buildV2Payload(withOutsideRows(dmContainer, [rateRow])));
  } catch {
    // DM fechada
  }

  if (channel) {
    await channel.delete(`Ticket #${ticketId} encerrado: ${reason}`).catch(async () => {
      await channel.setLocked(true).catch(() => {});
      await channel.setArchived(true).catch(() => {});
    });
  }

  return transcriptPath;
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
        buildStatusPayload({ type: 'danger', title: `${getEmoji('error')} Ticket Não Encontrado`, message: 'Este ticket não existe mais.', ephemeral: true })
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
          buildStatusPayload({ type: 'danger', title: `${getEmoji('error')} Sem Permissão`, message: 'Apenas o titular do ticket ou a Staff pode consultar compras.', ephemeral: true })
        );
        return true;
      }

      const orders = getUserConfirmedOrders(ticket.discord_id, 25);
      if (orders.length === 0) {
        await interaction.reply(
          buildStatusPayload({
            type: 'warning',
            title: `${getEmoji('warn')} Nenhuma Compra Encontrada`,
            message: 'Não encontramos compras confirmadas registradas nesta conta.',
            ephemeral: true,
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

      const container = createContainer({
        color: null,
        title: `${getEmoji('members')} Transferir Atendimento — #${ticket.ticket_id}`,
        sections: ['Selecione abaixo o membro da equipe que assumirá este chamado:'],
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
        const container = createContainer({
          color: theme.colors.success,
          title: `${getEmoji('check')} Prévia do Transcript Gerada`,
          sections: ['Arquivo HTML anexado acima (o ticket permanece aberto normalmente).'],
        });
        await interaction.editReply(stripFlags(buildV2Payload(container, { files: [file], ephemeral: true })));
      } catch (err) {
        await interaction.editReply(
          stripFlags(
            buildStatusPayload({
              type: 'danger',
              title: `${getEmoji('error')} Erro ao Gerar Transcript`,
              message: err.message || 'Não foi possível gerar o arquivo agora.',
              ephemeral: true,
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
        buildStatusPayload({ type: 'danger', title: `${getEmoji('error')} Sem Permissão`, message: 'Apenas o titular do ticket ou a Staff pode vincular pedidos.', ephemeral: true })
      );
      return true;
    }

    const order = getOrderSummaryById(orderId);
    if (!order || order.discord_id !== ticket.discord_id) {
      await interaction.reply(
        buildStatusPayload({ type: 'danger', title: `${getEmoji('error')} Pedido Inválido`, message: 'Este pedido não pertence ao titular do ticket.', ephemeral: true })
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

    const confirmContainer = createContainer({
      color: theme.colors.success,
      title: `${getEmoji('check')} Compra Vinculada`,
      sections: [
        `Produto **${prodLabel}** (\`#${order.order_id}\`) vinculado ao atendimento e atualizado no painel principal.`,
      ],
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

    logEvent({
      eventType: 'TICKET_TRANSFERRED',
      discordId: ticket.discord_id,
      ticketId,
      actorId: interaction.user.id,
      details: { newStaffId },
    });

    await interaction.update(
      buildV2UpdatePayload(
        createContainer({
          color: theme.colors.success,
          title: `${getEmoji('check')} Atendimento Transferido`,
          sections: [`Este ticket foi transferido para <@${newStaffId}>.`],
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
        buildStatusPayload({ type: 'danger', title: `${getEmoji('error')} Ticket Não Encontrado`, message: 'Este ticket não existe mais.', ephemeral: true })
      );
      return true;
    }

    if (action === 'ticket_dismiss_purchase') {
      if (!isStaff(interaction.member) && interaction.user.id !== ticket.discord_id) {
        await interaction.reply(
          buildStatusPayload({ type: 'danger', title: `${getEmoji('error')} Sem Permissão`, message: 'Apenas o titular do ticket ou a Staff pode fechar este painel.', ephemeral: true })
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
          buildStatusPayload({
            type: 'warning',
            title: `${getEmoji('warn')} Já Assumido`,
            message: `Este ticket já foi assumido por <@${ticket.claimed_by}>.`,
            ephemeral: true,
          })
        );
        return true;
      }

      db.prepare("UPDATE tickets SET claimed_by = ?, status = 'CLAIMED' WHERE ticket_id = ?").run(
        interaction.user.id,
        ticketId
      );
      const updated = db.prepare('SELECT * FROM tickets WHERE ticket_id = ?').get(ticketId);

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
      try {
        const userObj = await interaction.client.users.fetch(ticket.discord_id);
        const ticketUrl = `https://discord.com/channels/${interaction.guildId}/${interaction.channelId}`;
        const container = createContainer({
          color: theme.colors.warning,
          title: 'Sua Resposta é Aguardada no Ticket',
          sections: [
            `A equipe respondeu o seu ticket #${ticket.ticket_id} (**${ticket.category_label}**). Clique abaixo para acessar.`,
          ],
        });
        await userObj.send(
          buildV2Payload(withOutsideRows(container, makeRedirectRow(ticketUrl, 'Ir para o ticket')))
        );
        await interaction.reply(
          buildStatusPayload({ type: 'success', title: `${getEmoji('check')} Cliente Notificado`, message: 'Aviso enviado na DM do cliente.', ephemeral: true })
        );
      } catch {
        await interaction.reply(
          buildStatusPayload({ type: 'warning', title: `${getEmoji('warn')} DM Fechada`, message: 'Não foi possível enviar DM para este usuário.', ephemeral: true })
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
          buildStatusPayload({ type: 'danger', title: `${getEmoji('error')} Sem Permissão`, message: 'Apenas o dono do ticket ou a Staff pode fechar.', ephemeral: true })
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
          createContainer({
            color: theme.colors.success,
            title: `${getEmoji('check')} Membro(s) Adicionado(s)`,
            sections: [
              added.length
                ? `Adicionado(s) ao tópico: ${added.join(', ')}.`
                : 'Não foi possível adicionar os membros selecionados.',
            ],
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
          createContainer({
            color: removed.length ? theme.colors.success : theme.colors.warning,
            title: removed.length ? `${getEmoji('check')} Membro(s) Removido(s)` : `${getEmoji('warn')} Nenhum Membro Removido`,
            sections: [
              removed.length
                ? `Removido(s) do tópico: ${removed.join(', ')}.`
                : 'O titular do ticket e o bot não podem ser removidos.',
            ],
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
          buildStatusPayload({ type: 'danger', title: `${getEmoji('error')} Nome Inválido`, message: 'Informe um nome válido (sem emojis) para o tópico.', ephemeral: true })
        );
        return true;
      }
      const formattedName = `• ${rawName}`.slice(0, 100);
      await interaction.channel.setName(formattedName).catch(() => {});
      cleanupThreadSystemMessages(interaction.channel);
      await interaction.reply(
        buildStatusPayload({
          type: 'success',
          title: `${getEmoji('check')} Tópico Renomeado`,
          message: `Nome alterado para **${formattedName}**.`,
          ephemeral: true,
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
        await interaction.reply(buildStatusPayload({ type: 'danger', title: `${getEmoji('error')} Erro`, message: 'Ticket não encontrado.', ephemeral: true }));
        return true;
      }
      if (ticket.rating) {
        await interaction.reply(buildStatusPayload({ type: 'warning', title: `${getEmoji('warn')} Já Avaliado`, message: 'Você já enviou sua avaliação para este atendimento.', ephemeral: true }));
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
          const starsBar = '★'.repeat(stars) + '☆'.repeat(5 - stars);
          const container = createContainer({
            color: stars >= 4 ? theme.colors.success : stars === 3 ? theme.colors.warning : theme.colors.danger,
            title: `Nova Avaliação de Atendimento — ${stars}/5`,
            sections: [
              [
                `**Nota:** ${starsBar} (${stars}/5)`,
                `**Cliente:** <@${ticket.discord_id}>`,
                `**Atendente:** ${ticket.claimed_by ? `<@${ticket.claimed_by}>` : 'Equipe'}`,
                `**Categoria:** ${ticket.category_label} • **Ticket:** #${ticket.ticket_id}`,
                `**Comentário:** ${comment || 'Sem comentário adicional'}`,
              ].join('\n'),
            ],
            footer: theme.formatDateBR(new Date()),
          });
          await ch.send(buildV2Payload(container)).catch(() => {});
        }
      }

      await interaction.reply(
        buildStatusPayload({
          type: 'success',
          title: `${getEmoji('check')} Avaliação Registrada`,
          message: `Obrigado! Sua nota **${stars}/5** foi registrada com sucesso.`,
          ephemeral: true,
        })
      );
      return true;
    }
  }

  return false;
}

module.exports = {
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
  publishTicketPanel,
  refreshTicketPanel,
  closeTicketById,
  recordTicketMessageActivity,
  handleTicketInteraction,
};