const path = require('path');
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
  UserSelectMenuBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  ChannelType,
  PermissionFlagsBits,
  AttachmentBuilder,
  MessageFlags,
} = require('discord.js');
const { getDb, getSetting, getSettingBool, getSettingJson, setSetting } = require('../database/db');
const { generateId } = require('../utils/crypto');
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
  { key: 'suporte', label: 'Suporte Tecnico', description: 'Ajuda com produtos adquiridos e configuracao.' },
  { key: 'pre_venda', label: 'Duvidas Pre-Venda', description: 'Informacoes antes de realizar sua compra.' },
  { key: 'financeiro', label: 'Financeiro / MED', description: 'Pagamentos, comprovantes e questoes financeiras.' },
  { key: 'parcerias', label: 'Parcerias', description: 'Propostas comerciais e divulgacao.' },
];

const BANNER_POSITIONS = ['top', 'middle', 'bottom'];
const SCHEDULE_LINK = 'https://discord.com/channels/14577838';

let scheduleWatcherStarted = false;
let scheduleCheckRunning = false;

function getCustomerSlug(user) {
  const raw = user?.username || user?.tag || 'cliente';
  return raw.toLowerCase().replace(/[^a-z0-9._-]/g, '').slice(0, 22) || 'cliente';
}

function safeComponentEmoji(raw) {
  if (!raw) return undefined;
  if (typeof emojis.toComponent === 'function') {
    const parsed = emojis.toComponent(raw);
    if (parsed) return parsed;
  }
  const match = String(raw).trim().match(/^<(a?):([a-zA-Z0-9_]+):(\d+)>$/);
  if (!match) return undefined;
  return { animated: match[1] === 'a', name: match[2], id: match[3] };
}

function resolveNamedComponentEmoji(keys, fallbackRaw = undefined) {
  for (const k of keys) {
    const val = emojis[k];
    if (typeof val === 'string' && val.trim()) {
      const parsed = safeComponentEmoji(val);
      if (parsed) return parsed;
    }
  }
  return fallbackRaw ? safeComponentEmoji(fallbackRaw) : undefined;
}

function resolveNamedTextEmoji(keys, fallbackStr = '') {
  for (const k of keys) {
    const val = emojis[k];
    if (typeof val === 'string' && val.trim()) {
      return val.trim();
    }
  }
  return fallbackStr;
}

function resolveAccentColor(color, fallback = 0x22c55e) {
  if (typeof color === 'number' && Number.isFinite(color)) return color;
  if (typeof color === 'string') {
    const hex = color.trim().replace(/^#/, '');
    if (/^[0-9a-f]{6}$/i.test(hex)) return parseInt(hex, 16);
  }
  return fallback;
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
  const clockEmoji = resolveNamedTextEmoji(['n_relogio', 'relogio', 'clock', 'waiting'], '🕒');
  const arrowEmoji = resolveNamedTextEmoji(['setinha', 'arrow'], '→');

  return [
    `**${clockEmoji} Horario de atendimento:**`,
    `${arrowEmoji} Segunda a sexta Das : [${cfg.start}](${SCHEDULE_LINK}) ~ [ ${cfg.end}](${SCHEDULE_LINK})`,
    `${arrowEmoji} Finais de semana : [${cfg.weekend} ](${SCHEDULE_LINK})`,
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
  for (const p of parts) {
    map[p.type] = p.value;
  }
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
  const clockEmoji = resolveNamedTextEmoji(['n_relogio', 'relogio', 'clock', 'waiting'], '🕒');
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
  if (scheduleWatcherStarted || !client) return;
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

function getTicketOpenShowSummary() {
  return getSettingBool('ticket_open_show_summary', true);
}

function buildBannerGalleryBlock(bannerUrl) {
  return new MediaGalleryBuilder().addItems(
    new MediaGalleryItemBuilder().setURL(bannerUrl)
  );
}

// -------------------- PAINEL PUBLICO DE TICKETS (MENU DENTRO DO CONTAINER) --------------------

function buildTicketPanelContainer({ preview = false } = {}) {
  const storeName = getSetting('store_name', 'WW SENSI');
  const title = getSetting('ticket_panel_title', `Central de Atendimento — ${storeName}`);
  const description = getSetting(
    'ticket_panel_description',
    'Selecione abaixo a categoria correspondente ao seu assunto para abrir um topico privado com a equipe.'
  );
  const bannerRaw = getSetting('ticket_panel_banner_url', '').trim();
  const bannerUrl = /^https?:\/\//i.test(bannerRaw) ? bannerRaw : null;
  const bannerPos = getTicketPanelBannerPosition();
  const showCategories = getTicketPanelShowCategories();
  const showHours = getTicketHoursConfig().enabled;
  const footer = getSetting(
    'ticket_panel_footer',
    'Todos os atendimentos sao registrados e possuem transcript automatico.'
  );

  const categories = getTicketCategories();
  const container = new ContainerBuilder();

  if (bannerUrl && bannerPos === 'top') {
    container.addMediaGalleryComponents(buildBannerGalleryBlock(bannerUrl));
    container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
  }

  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(`### ${emojis.tickets} ${title}\n\n${theme.truncate(description, 2200)}`)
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
          .map((c) => `${emojis.arrow} **${c.label}** — ${c.description || 'Atendimento especializado.'}`)
          .join('\n')
      : 'Nenhuma categoria disponivel no momento.';

    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(theme.truncate(`**Categorias Disponiveis**\n${catLines}`, 2200))
    );
  }

  if (bannerUrl && bannerPos === 'middle') {
    container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
    container.addMediaGalleryComponents(buildBannerGalleryBlock(bannerUrl));
  }

  if (categories.length > 0) {
    const ticketOptEmoji = safeComponentEmoji(emojis.tickets);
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
  const channel = await client.channels.fetch(channelId);
  if (!channel || !channel.isTextBased()) throw new Error('Canal invalido para painel de tickets.');

  const msg = await channel.send(buildV2Payload(buildTicketPanelContainer()));
  setSetting('ticket_panel_channel_id', channelId);
  setSetting('ticket_panel_message_id', msg.id);
  return msg;
}

async function refreshTicketPanel(client, { strict = false } = {}) {
  startTicketScheduleWatcher(client);
  try {
    const channelId = getSetting('ticket_panel_channel_id', '');
    const messageId = getSetting('ticket_panel_message_id', '');
    if (!channelId || !messageId) {
      if (strict) throw new Error('O painel de tickets ainda nao foi publicado. Clique em Publicar primeiro.');
      return null;
    }

    const channel = await client.channels.fetch(channelId).catch(() => null);
    if (!channel || !channel.isTextBased()) {
      if (strict) throw new Error('O canal onde o painel de tickets estava publicado nao foi encontrado.');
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
    console.warn('[TICKET] Nao foi possivel sincronizar painel de tickets:', err.message);
    return null;
  }
}

// -------------------- CONTROLES INTERNOS DO TICKET (SELECT ACIMA + BOTOES ABAIXO) --------------------

function applyOpenTicketPlaceholders(template, { ticket, storeName, dateStr }) {
  return String(template || '')
    .replace(/\{ticket_id\}/gi, ticket.ticket_id || '')
    .replace(/\{category\}/gi, ticket.category_label || '')
    .replace(/\{user\}/gi, ticket.discord_id ? `<@${ticket.discord_id}>` : '@Cliente')
    .replace(/\{store\}/gi, storeName)
    .replace(/\{date\}/gi, dateStr);
}

function buildTicketOpenPreviewContainer() {
  const sampleTicket = {
    ticket_id: 'TKT-EXEMPLO',
    category_label: 'Suporte Técnico',
    discord_id: null,
    status: 'OPEN',
    claimed_by: null,
    created_at: new Date().toISOString(),
  };

  const sampleDossier = [
    '**Resumo Rapido do Cliente**',
    `**Compras:** 3 • **Total Gasto:** \`${theme.formatCurrency(2100)}\``,
    '**Score de Risco:** 0/100 • **MEDs:** 0 • **Blacklist:** NAO',
    '**Alertas:** Nenhum alerta ativo',
  ].join('\n');

  return buildTicketControlContainer(sampleTicket, sampleDossier, { preview: true });
}

function buildTicketControlContainer(ticket, dossierSummary, { preview = false } = {}) {
  const statusLabels = {
    OPEN: 'Aberto (Aguardando Staff)',
    CLAIMED: 'Em Atendimento',
    WAITING_STAFF: 'Aguardando Staff',
    WAITING_CUSTOMER: 'Aguardando Cliente',
    CLOSED: 'Fechado',
  };

  const statusColorMap = {
    OPEN: null,
    WAITING_STAFF: null,
    CLAIMED: theme.colors.success,
    WAITING_CUSTOMER: theme.colors.warning,
    CLOSED: null,
  };

  const storeName = getSetting('store_name', 'WW SENSI');
  const dateStr = theme.formatDateBR(ticket.created_at);
  const rawTitle = getSetting('ticket_open_title', 'Atendimento #{ticket_id}');
  const rawDesc = getSetting('ticket_open_description', '').trim();
  const bannerRaw = getSetting('ticket_open_banner_url', '').trim();
  const bannerUrl = /^https?:\/\//i.test(bannerRaw) ? bannerRaw : null;
  const showSummary = getTicketOpenShowSummary();
  const rawFooter = getSetting('ticket_open_footer', 'Aberto em {date}');

  const resolvedTitle = applyOpenTicketPlaceholders(rawTitle, { ticket, storeName, dateStr });
  const resolvedDesc = rawDesc
    ? applyOpenTicketPlaceholders(rawDesc, { ticket, storeName, dateStr })
    : '';
  const resolvedFooter = applyOpenTicketPlaceholders(rawFooter, { ticket, storeName, dateStr });

  const customerDisplay = ticket.discord_id
    ? `<@${ticket.discord_id}> (${ticket.discord_id})`
    : '@Cliente (Prévia)';

  const infoLines = [
    `**Ticket:** ${ticket.ticket_id}`,
    `**Categoria:** ${ticket.category_label}`,
    `**Cliente:** ${customerDisplay}`,
    `**Status:** ${statusLabels[ticket.status] || ticket.status}`,
    `**Atendente:** ${ticket.claimed_by ? `<@${ticket.claimed_by}>` : 'Aguardando Claim'}`,
  ];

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
    ? `### ${emojis.tickets} ${resolvedTitle}\n\n${theme.truncate(resolvedDesc, 1500)}`
    : `### ${emojis.tickets} ${resolvedTitle}`;

  container
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(headerText))
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(infoLines.join('\n')));

  if (showSummary && dossierSummary) {
    container
      .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(theme.truncate(dossierSummary, 1800)));
  }

  if (resolvedFooter) {
    container
      .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# ${theme.truncate(resolvedFooter, 500)}`));
  }

  if (preview) {
    return container;
  }

  const statusSelect = new StringSelectMenuBuilder()
    .setCustomId(`ticket_status:${ticket.ticket_id}`)
    .setPlaceholder('Alterar status / renomear topico (Staff)')
    .addOptions(
      new StringSelectMenuOptionBuilder().setLabel('Aguardando Staff').setValue('WAITING_STAFF'),
      new StringSelectMenuOptionBuilder().setLabel('Em Atendimento').setValue('CLAIMED'),
      new StringSelectMenuOptionBuilder().setLabel('Aguardando Cliente').setValue('WAITING_CUSTOMER')
    );

  const rowSelect = new ActionRowBuilder().addComponents(statusSelect);

  const claimBtn = new ButtonBuilder()
    .setCustomId(`ticket_claim:${ticket.ticket_id}`)
    .setLabel(ticket.claimed_by ? 'Assumido' : 'Assumir')
    .setStyle(ButtonStyle.Success)
    .setDisabled(Boolean(ticket.claimed_by));
  const claimEmoji = resolveNamedComponentEmoji(['welcome', 'Welcome', 'WELCOME'], emojis.check);
  if (claimEmoji) claimBtn.setEmoji(claimEmoji);

  const notifyBtn = new ButtonBuilder()
    .setCustomId(`ticket_notify:${ticket.ticket_id}`)
    .setLabel('Notificar DM')
    .setStyle(ButtonStyle.Primary);
  const notifyEmoji = resolveNamedComponentEmoji(['notify'], emojis.notify);
  if (notifyEmoji) notifyBtn.setEmoji(notifyEmoji);

  const membersBtn = new ButtonBuilder()
    .setCustomId(`ticket_members:${ticket.ticket_id}`)
    .setLabel('Membros')
    .setStyle(ButtonStyle.Secondary);
  const membersEmoji = resolveNamedComponentEmoji(['gratian_membros', 'membros', 'members', 'roles'], emojis.roles);
  if (membersEmoji) membersBtn.setEmoji(membersEmoji);

  const closeBtn = new ButtonBuilder()
    .setCustomId(`ticket_close:${ticket.ticket_id}`)
    .setLabel('Fechar')
    .setStyle(ButtonStyle.Danger);
  const closeEmoji = resolveNamedComponentEmoji(['error', 'cancel'], emojis.error);
  if (closeEmoji) closeBtn.setEmoji(closeEmoji);

  const rowButtons1 = new ActionRowBuilder().addComponents(claimBtn, notifyBtn);
  const rowButtons2 = new ActionRowBuilder().addComponents(membersBtn, closeBtn);

  return withOutsideRows(container, [rowSelect, rowButtons1, rowButtons2]);
}

function buildTicketMembersManageView(ticket) {
  const addSelect = new UserSelectMenuBuilder()
    .setCustomId(`ticket_member_add:${ticket.ticket_id}`)
    .setPlaceholder('Selecionar membro(s) para ADICIONAR ao topico')
    .setMinValues(1)
    .setMaxValues(5);

  const removeSelect = new UserSelectMenuBuilder()
    .setCustomId(`ticket_member_remove:${ticket.ticket_id}`)
    .setPlaceholder('Selecionar membro(s) para REMOVER do topico')
    .setMinValues(1)
    .setMaxValues(5);

  const container = createContainer({
    color: null,
    title: `${emojis.roles} Gerenciar Membros — ${ticket.ticket_id}`,
    sections: [
      `Cliente titular: <@${ticket.discord_id}>\nSelecione direto nos menus abaixo quem voce deseja adicionar ou remover deste topico privado:`,
    ],
    footer: 'Selecao nativa sem precisar digitar IDs.',
  });

  return withOutsideRows(container, [
    new ActionRowBuilder().addComponents(addSelect),
    new ActionRowBuilder().addComponents(removeSelect),
  ]);
}

async function openTicket(interaction, categoryKey) {
  startTicketScheduleWatcher(interaction.client);
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const db = getDb();
  const categories = getTicketCategories();
  const category = categories.find((c) => c.key === categoryKey);
  if (!category) {
    return interaction.editReply(
      buildStatusPayload({ type: 'danger', title: `${emojis.error} Categoria Invalida`, message: 'Categoria nao encontrada.', ephemeral: true })
    );
  }

  const hoursEval = evaluateTicketBusinessHours();
  if (hoursEval.enabled && !hoursEval.isOpen && hoursEval.config.blockOutside) {
    const clockEmoji = resolveNamedTextEmoji(['n_relogio', 'relogio', 'clock', 'waiting'], '🕒');
    return interaction.editReply(
      buildStatusPayload({
        type: 'warning',
        title: `${clockEmoji} Atendimento Indisponível`,
        message: `Estamos fora do horário de expediente no momento.\n\n${buildTicketHoursBlock()}`,
        ephemeral: true,
      })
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
      return interaction.editReply(
        buildStatusPayload({
          type: 'warning',
          title: `${emojis.warn} Ticket Ja Aberto`,
          message: `Voce ja possui um ticket aberto nesta categoria: <#${ch.id}> (${existing.ticket_id}).`,
          ephemeral: true,
        })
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
      buildStatusPayload({
        type: 'danger',
        title: `${emojis.error} Canal Invalido`,
        message: 'Nao foi possivel identificar o canal de atendimento para abrir o topico.',
        ephemeral: true,
      })
    );
  }

  const me = interaction.guild.members.me || (await interaction.guild.members.fetchMe());
  const perms = parentChannel.permissionsFor(me);
  if (!perms?.has([PermissionFlagsBits.CreatePrivateThreads, PermissionFlagsBits.SendMessagesInThreads])) {
    return interaction.editReply(
      buildStatusPayload({
        type: 'danger',
        title: `${emojis.error} Permissao Insuficiente`,
        message: 'O bot precisa das permissoes **Criar Topicos Privados** e **Enviar Mensagens em Topicos** neste canal.',
        ephemeral: true,
      })
    );
  }

  const ticketId = generateId('TKT');
  const safeSlug = getCustomerSlug(user);
  const threadType =
    parentChannel.type === ChannelType.GuildText
      ? ChannelType.PrivateThread
      : ChannelType.PublicThread;

  const thread = await parentChannel.threads.create({
    name: `⏳・aguardando-${safeSlug}`,
    autoArchiveDuration: 10080,
    type: threadType,
    invitable: false,
    reason: `Ticket ${ticketId} | Categoria: ${category.label} | Usuario: ${user.tag} (${user.id})`,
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

  db.prepare(
    `INSERT INTO tickets (ticket_id, channel_id, discord_id, category_key, category_label, status)
     VALUES (?, ?, ?, ?, ?, 'OPEN')`
  ).run(ticketId, thread.id, user.id, category.key, category.label);

  const ticket = db.prepare('SELECT * FROM tickets WHERE ticket_id = ?').get(ticketId);
  const dossier = dataCross.buildDossierData(user.id);

  const staffMentions = staffRoleIds.map((id) => `<@&${id}>`).join(' ');
  const outsideHoursNote =
    hoursEval.enabled && !hoursEval.isOpen
      ? `\n${emojis.warn} **Fora do Expediente:** Responderemos assim que o atendimento retornar.`
      : '';

  const dossierSummary = [
    '**Resumo Rapido do Cliente**',
    `**Compras:** ${dossier?.user?.total_orders || 0} • **Total Gasto:** \`${theme.formatCurrency(dossier?.user?.total_spent_cents || 0)}\``,
    `**Score de Risco:** ${dossier?.risk?.riskScore || 0}/100 • **MEDs:** ${dossier?.user?.med_count || 0} • **Blacklist:** ${dossier?.risk?.isBlacklisted ? 'SIM' : 'NAO'}`,
    `**Alertas:** ${dossier?.risk?.flags?.length ? dossier.risk.flags.join(' | ') : 'Nenhum alerta ativo'}`,
    staffMentions ? `\n**Equipe:** ${staffMentions}` : '',
    outsideHoursNote,
  ]
    .filter(Boolean)
    .join('\n');

  await thread.send(buildV2Payload(buildTicketControlContainer(ticket, dossierSummary)));

  logEvent({
    eventType: 'TICKET_OPENED',
    discordId: user.id,
    ticketId,
    details: { categoryKey, channelId: thread.id, outsideHours: hoursEval.enabled && !hoursEval.isOpen },
  });

  return interaction.editReply(
    buildStatusPayload({
      type: 'neutral',
      title: `${emojis.tickets} Ticket Criado`,
      message: `Seu ticket privado foi aberto em <#${thread.id}> (${ticketId}).`,
      ephemeral: true,
    })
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
        title: `Transcript Ticket ${ticket.ticket_id} — ${ticket.category_label}`,
        metadata: {
          Ticket: ticket.ticket_id,
          Categoria: ticket.category_label,
          Cliente: ticket.discord_id,
          Atendente: ticket.claimed_by || 'Nao assumido',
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
        title: `${emojis.tickets} Ticket Encerrado — ${ticket.ticket_id}`,
        sections: [
          [
            `**Cliente:** <@${ticket.discord_id}> (${ticket.discord_id})`,
            `**Categoria:** ${ticket.category_label}`,
            `**Atendente:** ${ticket.claimed_by ? `<@${ticket.claimed_by}>` : 'Nao assumido'}`,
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
      title: `Avalie seu Atendimento — ${ticket.ticket_id}`,
      sections: [
        `Seu ticket na categoria **${ticket.category_label}** foi encerrado.\n**Motivo:** ${reason}`,
        'Como voce avalia o atendimento recebido? Clique em uma nota abaixo (1 a 5 estrelas).',
      ],
      footer: 'Sua avaliacao ajuda a melhorar nosso suporte.',
    });
    await userObj.send(buildV2Payload(withOutsideRows(dmContainer, [rateRow])));
  } catch {
    // DM fechada
  }

  if (channel) {
    await channel.delete(`Ticket ${ticketId} encerrado: ${reason}`).catch(async () => {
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

async function handleTicketInteraction(interaction) {
  startTicketScheduleWatcher(interaction.client);
  const customId = interaction.customId || '';
  const db = getDb();

  if (interaction.isStringSelectMenu() && customId === 'ticket_open_select') {
    await openTicket(interaction, interaction.values[0]);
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
        .setTitle(`Avaliacao: ${stars} Estrela(s)`);
      modal.addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('comment')
            .setLabel('Deixe um comentario (opcional)')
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
        buildStatusPayload({ type: 'danger', title: `${emojis.error} Ticket Nao Encontrado`, message: 'Este ticket nao existe mais.', ephemeral: true })
      );
      return true;
    }

    if (action === 'ticket_claim') {
      if (!(await ensureStaff(interaction))) return true;
      if (ticket.claimed_by) {
        await interaction.reply(
          buildStatusPayload({
            type: 'warning',
            title: `${emojis.warn} Ja Assumido`,
            message: `Este ticket ja foi assumido por <@${ticket.claimed_by}>.`,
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
      const safeSlug = getCustomerSlug(customerUser);
      await interaction.channel.setName(`🟢・atendimento-${safeSlug}`).catch(() => {});

      logEvent({
        eventType: 'TICKET_CLAIMED',
        discordId: ticket.discord_id,
        ticketId,
        actorId: interaction.user.id,
      });

      await interaction.update(
        buildV2UpdatePayload(
          buildTicketControlContainer(updated, `Atendimento assumido por <@${interaction.user.id}> em ${theme.formatDateBR(new Date())}.`)
        )
      );
      return true;
    }

    if (action === 'ticket_notify') {
      if (!(await ensureStaff(interaction))) return true;
      try {
        const userObj = await interaction.client.users.fetch(ticket.discord_id);
        const linkBtn = new ActionRowBuilder().addComponents(
          new ButtonBuilder()
            .setLabel('Ir para o Ticket')
            .setStyle(ButtonStyle.Link)
            .setURL(`https://discord.com/channels/${interaction.guildId}/${interaction.channelId}`)
        );
        const container = createContainer({
          color: theme.colors.warning,
          title: 'Sua Resposta e Aguardada no Ticket',
          sections: [
            `A equipe respondeu o seu ticket ${ticket.ticket_id} (**${ticket.category_label}**). Clique abaixo para acessar.`,
          ],
        });
        await userObj.send(buildV2Payload(withOutsideRows(container, [linkBtn])));
        await interaction.reply(
          buildStatusPayload({ type: 'success', title: `${emojis.check} Cliente Notificado`, message: 'Aviso enviado na DM do cliente.', ephemeral: true })
        );
      } catch {
        await interaction.reply(
          buildStatusPayload({ type: 'warning', title: `${emojis.warn} DM Fechada`, message: 'Nao foi possivel enviar DM para este usuario.', ephemeral: true })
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
          buildStatusPayload({ type: 'danger', title: `${emojis.error} Sem Permissao`, message: 'Apenas o dono do ticket ou a Staff pode fechar.', ephemeral: true })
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
      await interaction.update(
        buildV2UpdatePayload(
          createContainer({
            color: theme.colors.success,
            title: `${emojis.check} Membro(s) Adicionado(s)`,
            sections: [
              added.length
                ? `Adicionado(s) ao topico: ${added.join(', ')}.`
                : 'Nao foi possivel adicionar os membros selecionados.',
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
      await interaction.update(
        buildV2UpdatePayload(
          createContainer({
            color: removed.length ? theme.colors.success : theme.colors.warning,
            title: removed.length ? `${emojis.check} Membro(s) Removido(s)` : `${emojis.warn} Nenhum Membro Removido`,
            sections: [
              removed.length
                ? `Removido(s) do topico: ${removed.join(', ')}.`
                : 'O titular do ticket e o bot nao podem ser removidos.',
            ],
          })
        )
      );
      return true;
    }
  }

  if (interaction.isStringSelectMenu() && customId.startsWith('ticket_status:')) {
    if (!(await ensureStaff(interaction))) return true;
    const [, ticketId] = customId.split(':');
    const newStatus = interaction.values[0];
    const ticket = db.prepare('SELECT * FROM tickets WHERE ticket_id = ?').get(ticketId);
    if (!ticket) return true;

    db.prepare('UPDATE tickets SET status = ? WHERE ticket_id = ?').run(newStatus, ticketId);

    const customerUser = await interaction.client.users.fetch(ticket.discord_id).catch(() => null);
    const safeSlug = getCustomerSlug(customerUser);
    const prefixMap = {
      WAITING_STAFF: '⏳・aguardando',
      CLAIMED: '🟢・atendimento',
      WAITING_CUSTOMER: '💬・cliente',
    };
    await interaction.channel.setName(`${prefixMap[newStatus] || '🎫・ticket'}-${safeSlug}`).catch(() => {});

    const updated = db.prepare('SELECT * FROM tickets WHERE ticket_id = ?').get(ticketId);
    await interaction.update(
      buildV2UpdatePayload(
        buildTicketControlContainer(updated, `Status atualizado para **${newStatus}** por <@${interaction.user.id}>.`)
      )
    );
    return true;
  }

  if (interaction.isModalSubmit() && customId.startsWith('ticket_modal_')) {
    const parts = customId.split(':');
    const action = parts[0];
    const ticketId = parts[1];

    if (action === 'ticket_modal_close') {
      const reason = interaction.fields.getTextInputValue('reason').trim() || 'Atendimento concluido';
      await interaction.reply(
        buildStatusPayload({
          type: 'neutral',
          title: `${emojis.tickets} Encerrando Ticket`,
          message: 'Gerando transcript visual HTML e salvando no volume /data. O topico sera fechado em instantes...',
          ephemeral: true,
        })
      );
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
        await interaction.reply(buildStatusPayload({ type: 'danger', title: `${emojis.error} Erro`, message: 'Ticket nao encontrado.', ephemeral: true }));
        return true;
      }
      if (ticket.rating) {
        await interaction.reply(buildStatusPayload({ type: 'warning', title: `${emojis.warn} Ja Avaliado`, message: 'Voce ja enviou sua avaliacao para este atendimento.', ephemeral: true }));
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
            title: `Nova Avaliacao de Atendimento — ${stars}/5`,
            sections: [
              [
                `**Nota:** ${starsBar} (${stars}/5)`,
                `**Cliente:** <@${ticket.discord_id}>`,
                `**Atendente:** ${ticket.claimed_by ? `<@${ticket.claimed_by}>` : 'Equipe'}`,
                `**Categoria:** ${ticket.category_label} • **Ticket:** ${ticket.ticket_id}`,
                `**Comentario:** ${comment || 'Sem comentario adicional'}`,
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
          title: `${emojis.check} Avaliacao Registrada`,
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
  getTicketOpenShowSummary,
  buildTicketPanelContainer,
  buildTicketOpenPreviewContainer,
  publishTicketPanel,
  refreshTicketPanel,
  closeTicketById,
  recordTicketMessageActivity,
  handleTicketInteraction,
};