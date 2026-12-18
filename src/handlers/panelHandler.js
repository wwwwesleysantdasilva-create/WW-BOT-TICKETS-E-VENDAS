const fs = require('fs');
const path = require('path');
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  ChannelSelectMenuBuilder,
  RoleSelectMenuBuilder,
  ChannelType,
  PermissionFlagsBits,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  SeparatorBuilder,
  SeparatorSpacingSize,
  TextDisplayBuilder,
  MessageFlags,
} = require('discord.js');
const {
  getDb,
  getSetting,
  getSettingBool,
  getSettingNumber,
  getSettingJson,
  setSetting,
} = require('../database/db');
const { env, paths } = require('../config/env');
const theme = require('../ui/theme');
const emojis = require('../ui/emojis');
const {
  createContainer,
  withOutsideRows,
  buildV2Payload,
  buildV2UpdatePayload,
  buildStatusPayload,
} = require('../ui/containerHelper');
const panelDashboard = require('../ui/panelDashboard');
const { ensureAdmin } = require('../utils/permissions');
const { translateError } = require('../utils/errorTranslator');
const gatewayManager = require('../gateways/gatewayManager');
const salesService = require('../modules/salesService');
const cartHandler = require('../modules/cartHandler');
const ticketService = require('../modules/ticketService');
const customizerService = require('../modules/customizerService');
const modService = require('../modules/modService');
const telegramService = require('../modules/telegramService');
const telegramPanelHandler = require('./telegramPanelHandler');
const genPanelHandler = require('./genPanelHandler');
const testHandler = require('./testHandler');
const { runBackupNow } = require('../jobs/autoBackup');

const UI_EMOJI = {
  get ok() {
    return emojis.publish || emojis.check || '<:v_:1543470056304807938>';
  },
  get edit() {
    return emojis.edit || '<:lapis:1582899627244523620>';
  },
  get add() {
    return emojis.plus || emojis.add || '<:mais:1582405252563603526>';
  },
  get autoDelivery() {
    return emojis.autoDelivery || emojis.stock || '<:package1:1571125254733041725>';
  },
  get loading() {
    return emojis.loading || '<a:loading:1562856824267472906>';
  },
  get config() {
    return emojis.config || '<:configuracao:1571125536418299965>';
  },
  get back() {
    return emojis.back || '<:voltar:1582733673378218055>';
  },
  get cancel() {
    return emojis.cancel || emojis.error || '<:x_:1582929244214792396>';
  },
  get sync() {
    return emojis.loading || '<a:loading:1562856824267472906>';
  },
  get clock() {
    return emojis.clock || '<:n_relogio:1571124790289244231>';
  },
  get mod() {
    return emojis.mod || emojis.hammer || '<:martelo_StorM:1530945837046435850>';
  },
  get ai() {
    return emojis.chats || '<:chats:1582772657420771370>';
  },
  get telegram() {
    return emojis.link || '🔗';
  },
};

const BANNER_POSITIONS = ['top', 'middle', 'bottom'];
const BANNER_POS_LABELS = {
  top: 'Topo',
  middle: 'Meio',
  bottom: 'Base',
};

let productCartColChecked = false;
function ensureProductCartDescriptionColumn() {
  if (productCartColChecked) return;
  const db = getDb();
  const cols = db.prepare('PRAGMA table_info(products)').all().map((c) => c.name);
  if (!cols.includes('cart_description')) {
    db.exec('ALTER TABLE products ADD COLUMN cart_description TEXT');
  }
  if (!cols.includes('accent_color')) {
    db.exec('ALTER TABLE products ADD COLUMN accent_color TEXT');
  }
  productCartColChecked = true;
}

function learnEmojisFromFields(...values) {
  if (typeof emojis.learnFromText !== 'function') return;
  for (const val of values) {
    if (typeof val === 'string' && val.trim()) {
      emojis.learnFromText(val);
    }
  }
}

function safeEmoji(input) {
  if (!input) return undefined;
  if (typeof emojis.toComponent === 'function') {
    const parsed = emojis.toComponent(input);
    if (parsed) return parsed;
  }

  const raw = typeof emojis[input] === 'string' ? emojis[input] : String(input || '');
  const trimmed = raw.trim();
  if (!trimmed) return undefined;

  const match = trimmed.match(/^<(a?):([a-zA-Z0-9_]+):(\d+)>$/);
  if (match) {
    return {
      animated: match[1] === 'a',
      name: match[2],
      id: match[3],
    };
  }

  if (trimmed.length <= 14 && /[^\x00-\x7F]/.test(trimmed)) {
    return { name: trimmed };
  }

  return undefined;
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

function makeButton({ customId, label, style = ButtonStyle.Secondary, emoji = null, disabled = false }) {
  const btn = new ButtonBuilder()
    .setCustomId(customId)
    .setLabel(theme.truncate(String(label || 'Ação'), 78))
    .setStyle(style);
  const parsed = emoji ? safeEmoji(emoji) : undefined;
  if (parsed) btn.setEmoji(parsed);
  if (disabled) btn.setDisabled(true);
  return btn;
}

function makeBackButton(customId, label = 'Voltar') {
  return makeButton({
    customId,
    label,
    style: ButtonStyle.Secondary,
    emoji: UI_EMOJI.back,
  });
}

function makeCancelButton(customId, label = 'Cancelar', { style = ButtonStyle.Danger, disabled = false } = {}) {
  return makeButton({
    customId,
    label,
    style,
    emoji: UI_EMOJI.cancel,
    disabled,
  });
}

function makeRedirectButton(url, label = 'Ir para o canal') {
  return new ButtonBuilder().setLabel(label).setStyle(ButtonStyle.Link).setURL(url);
}

function buildDiscordLink(guildId, channelId, messageId = null) {
  if (!guildId || !channelId) return null;
  return messageId
    ? `https://discord.com/channels/${guildId}/${channelId}/${messageId}`
    : `https://discord.com/channels/${guildId}/${channelId}`;
}

function pairRows(buttons, perRow = 2) {
  const list = buttons.filter(Boolean);
  const rows = [];
  for (let i = 0; i < list.length; i += perRow) {
    rows.push(new ActionRowBuilder().addComponents(list.slice(i, i + perRow)));
  }
  return rows;
}

function backRow(customId, label = 'Voltar') {
  return [new ActionRowBuilder().addComponents(makeBackButton(customId, label))];
}

function backWithRedirectRow(backCustomId, url, redirectLabel = 'Ir para o canal', backLabel = 'Voltar') {
  const buttons = [];
  if (url) buttons.push(makeRedirectButton(url, redirectLabel));
  buttons.push(makeBackButton(backCustomId, backLabel));
  return [new ActionRowBuilder().addComponents(buttons)];
}

function buildLoadingPayload(text = 'Carregando...', ephemeral = true) {
  const container = createContainer({
    color: null,
    sections: [`${UI_EMOJI.loading} **${text}**`],
  });
  return buildV2Payload(container, { ephemeral });
}

function stripFlags(payload) {
  if (!payload || typeof payload !== 'object') return payload;
  const { flags: _ignored, ...rest } = payload;
  return rest;
}

function isInteractionMessageV2(interaction) {
  return Boolean(interaction.message?.flags?.has(MessageFlags.IsComponentsV2));
}

function resolveChannelLabel(guild, channelId) {
  if (!channelId) return 'Não definido';
  const ch = guild?.channels?.cache?.get(channelId);
  return ch ? `#${ch.name}` : `ID ${String(channelId).slice(-6)}`;
}

function resolveRolesLabel(guild, roleIds = []) {
  if (!Array.isArray(roleIds) || roleIds.length === 0) return 'Nenhum';
  const names = roleIds
    .map((id) => {
      const role = guild?.roles?.cache?.get(id);
      return role ? `@${role.name}` : null;
    })
    .filter(Boolean);
  if (names.length === 0) return `${roleIds.length} cargo(s)`;
  return names.slice(0, 2).join(', ') + (names.length > 2 ? ` +${names.length - 2}` : '');
}

async function getDashSafe(tab, options = {}) {
  try {
    return await panelDashboard.renderDashboardAttachment(tab, options);
  } catch (err) {
    console.error(`[PanelDashboard] Erro ao gerar aba ${tab}:`, err.message);
    return null;
  }
}

function buildRawOrFallback(dash, outsideRows, fallbackTitle = 'Painel') {
  if (dash?.url) {
    return panelDashboard.buildRawDashboardView(dash, outsideRows);
  }
  const fallback = createContainer({
    color: customizerService.getAccentColor('global', null),
    title: fallbackTitle,
  });
  return withOutsideRows(fallback, outsideRows);
}

async function respondPanelView(interaction, viewOrData, { alreadyDeferred = false } = {}) {
  const isWrapped =
    viewOrData &&
    typeof viewOrData === 'object' &&
    typeof viewOrData.isV2 === 'boolean' &&
    'payload' in viewOrData;

  const isV2 = isWrapped ? viewOrData.isV2 : true;
  const payload = isWrapped ? viewOrData.payload : viewOrData;
  const msgIsV2 = isInteractionMessageV2(interaction);
  const hasAttachments = Boolean(interaction.message?.attachments?.size > 0);
  const canUpdateInPlace =
    typeof interaction.update === 'function' &&
    Boolean(interaction.message) &&
    (interaction.isMessageComponent?.() || interaction.isFromMessage?.());

  if (canUpdateInPlace && msgIsV2 === isV2) {
    const updateData = isV2 ? buildV2UpdatePayload(payload) : { ...payload };
    if (hasAttachments || (Array.isArray(updateData.files) && updateData.files.length > 0)) {
      updateData.attachments = [];
    }
    if (alreadyDeferred) {
      await interaction.editReply(stripFlags(updateData));
    } else {
      await interaction.update(updateData);
    }
    return;
  }

  if (!isV2 && msgIsV2) {
    const classicReply = { ...payload, flags: MessageFlags.Ephemeral };
    if (alreadyDeferred) await interaction.followUp(classicReply);
    else await interaction.reply(classicReply);
    return;
  }

  if (isV2 && !msgIsV2) {
    const v2Reply = buildV2Payload(payload, { ephemeral: true });
    if (canUpdateInPlace && !alreadyDeferred) {
      const doneEmbed = new EmbedBuilder().setDescription('Painel atualizado abaixo.').setColor(0x22c55e);
      await interaction.update({ embeds: [doneEmbed], components: [], attachments: [] });
      await interaction.followUp(v2Reply);
    } else if (alreadyDeferred) {
      await interaction.followUp(v2Reply);
    } else {
      await interaction.reply(v2Reply);
    }
    return;
  }

  const fallback = isV2
    ? buildV2Payload(payload, { ephemeral: true })
    : { ...payload, flags: MessageFlags.Ephemeral };

  if (alreadyDeferred) await interaction.editReply(stripFlags(fallback));
  else await interaction.reply(fallback);
}

async function replyLoading(interaction, text = 'Carregando...') {
  await interaction.reply(buildLoadingPayload(text, true));
}

async function finishLoading(interaction, payload) {
  await interaction.editReply(stripFlags(payload));
}

function normalizeClockInput(raw, fallback) {
  const clean = String(raw || '').trim();
  const match = clean.match(/^(\d{1,2})(?:[:h](\d{2}))?$/i);
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2] ?? 0);
  if (!Number.isFinite(h) || !Number.isFinite(m) || h < 0 || h > 23 || m < 0 || m > 59) return null;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}` || fallback;
}

const CHANNEL_SETTING_LABELS = {
  cart_category_id: 'Categoria de Carrinhos',
  ticket_category_id: 'Categoria de Tickets',
  log_sales_channel_id: 'Log de Vendas',
  log_stock_channel_id: 'Log de Estoque',
  log_tickets_channel_id: 'Log de Tickets (Transcripts)',
  log_security_channel_id: 'Log de Segurança / Antifraude',
  log_med_channel_id: 'Log de Defesa MED',
  log_ratings_channel_id: 'Log de Avaliações',
  log_mod_join_leave_channel_id: 'Log de Entradas e Saídas',
  log_mod_punishments_channel_id: 'Log de Punições',
  log_mod_messages_channel_id: 'Log de Mensagens Apagadas',
};

async function autoCreateServerChannels(guild) {
  const me = guild.members.me || (await guild.members.fetchMe());
  if (!me.permissions.has(PermissionFlagsBits.ManageChannels)) {
    throw new Error('O bot precisa da permissão **Gerenciar Canais** para criar categorias e logs automaticamente.');
  }

  const staffRoles = getSettingJson('staff_role_ids', []);
  const adminRoles = getSettingJson('admin_role_ids', []);
  const allowedRoleIds = [...new Set([...staffRoles, ...adminRoles])].filter((roleId) =>
    guild.roles.cache.has(roleId)
  );

  const privateOverwrites = [
    {
      id: guild.roles.everyone.id,
      deny: [PermissionFlagsBits.ViewChannel],
    },
    {
      id: me.id,
      allow: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.AttachFiles,
        PermissionFlagsBits.EmbedLinks,
        PermissionFlagsBits.ReadMessageHistory,
        PermissionFlagsBits.ManageChannels,
      ],
    },
    ...allowedRoleIds.map((roleId) => ({
      id: roleId,
      allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory],
    })),
  ];

  const summary = [];

  async function ensureCategory(settingKey, name) {
    const existingId = getSetting(settingKey, '');
    const existing = existingId ? guild.channels.cache.get(existingId) : null;
    if (existing && existing.type === ChannelType.GuildCategory) {
      summary.push(`- ${CHANNEL_SETTING_LABELS[settingKey]}: <#${existing.id}> *(já existia)*`);
      return existing;
    }

    const created = await guild.channels.create({
      name,
      type: ChannelType.GuildCategory,
      permissionOverwrites: privateOverwrites,
    });
    setSetting(settingKey, created.id);
    summary.push(`- ${CHANNEL_SETTING_LABELS[settingKey]}: <#${created.id}> *(criado)*`);
    return created;
  }

  await ensureCategory('cart_category_id', '🛒・CARRINHOS');
  await ensureCategory('ticket_category_id', '🎫・TICKETS');

  const logsCatName = `📁・LOGS ${String(guild?.name || 'BOT').toUpperCase().slice(0, 20)}`;
  let logsCategory = guild.channels.cache.find(
    (c) => c.type === ChannelType.GuildCategory && (c.name === logsCatName || c.name === '📁・LOGS WW BOT')
  );
  if (!logsCategory) {
    logsCategory = await guild.channels.create({
      name: logsCatName,
      type: ChannelType.GuildCategory,
      permissionOverwrites: privateOverwrites,
    });
  }

  const logDefs = [
    ['log_sales_channel_id', '📑・log-vendas'],
    ['log_stock_channel_id', '📑・log-estoque'],
    ['log_tickets_channel_id', '📑・log-tickets'],
    ['log_security_channel_id', '📑・log-antifraude'],
    ['log_med_channel_id', '📑・log-defesa-med'],
    ['log_ratings_channel_id', '📑・log-avaliacoes'],
    ['log_mod_join_leave_channel_id', '📑・log-entradas-saidas'],
    ['log_mod_punishments_channel_id', '📑・log-punicoes'],
    ['log_mod_messages_channel_id', '📑・log-mensagens'],
  ];

  for (const [settingKey, channelName] of logDefs) {
    const existingId = getSetting(settingKey, '');
    const existing = existingId ? guild.channels.cache.get(existingId) : null;
    if (existing && existing.isTextBased()) {
      summary.push(`- ${CHANNEL_SETTING_LABELS[settingKey]}: <#${existing.id}> *(já existia)*`);
      continue;
    }

    const created = await guild.channels.create({
      name: channelName,
      type: ChannelType.GuildText,
      parent: logsCategory.id,
      permissionOverwrites: privateOverwrites,
    });
    setSetting(settingKey, created.id);
    summary.push(`- ${CHANNEL_SETTING_LABELS[settingKey]}: <#${created.id}> *(criado)*`);
  }

  return summary;
}

// -------------------- VIEWS DO PAINEL (DASHBOARD BENTO + NOME/LOGO DO SERVIDOR) --------------------

function getHomeRows() {
  return pairRows([
    makeButton({ customId: 'panel_nav:ecommerce', label: 'E-commerce', emoji: emojis.store, style: ButtonStyle.Success }),
    makeButton({ customId: 'panel_nav:tickets', label: 'Tickets', emoji: emojis.tickets, style: ButtonStyle.Success }),
    makeButton({ customId: 'panel_nav:bank', label: 'Banco', emoji: emojis.payments || emojis.pix, style: ButtonStyle.Primary }),
    makeButton({ customId: 'panel_nav:mod', label: 'Moderador', emoji: UI_EMOJI.mod, style: ButtonStyle.Primary }),
    makeButton({ customId: 'panel_nav:gen', label: 'IA (Gen)', emoji: UI_EMOJI.ai, style: ButtonStyle.Primary }),
    makeButton({ customId: 'panel_nav:telegram', label: 'Telegram', emoji: UI_EMOJI.telegram, style: ButtonStyle.Primary }),
    makeButton({ customId: 'panel_nav:status', label: 'Status', emoji: emojis.ranking, style: ButtonStyle.Secondary }),
    makeButton({ customId: 'panel_nav:config', label: 'Configurações', emoji: UI_EMOJI.config, style: ButtonStyle.Secondary }),
    makeButton({ customId: 'panel_nav:customizar', label: 'Customizar', emoji: UI_EMOJI.edit, style: ButtonStyle.Secondary }),
    makeButton({ customId: 'panel_nav:test', label: 'Testar', emoji: emojis.audit, style: ButtonStyle.Secondary }),
  ]);
}

// Compatível com /painel síncrono (aceita guild opcional)
function buildHomeView(guild = null) {
  const dash = panelDashboard.getCachedDashboardAttachment('home', guild);
  const label = guild?.name || getSetting('store_name', 'Painel');
  return buildRawOrFallback(dash, getHomeRows(), `${emojis.store} BOT — ${label}`);
}

async function buildHomeViewAsync(guild = null) {
  const dash = await getDashSafe('home', { guild });
  const label = guild?.name || getSetting('store_name', 'Painel');
  return buildRawOrFallback(dash, getHomeRows(), `${emojis.store} BOT — ${label}`);
}

async function buildBankView(guild = null) {
  const dash = await getDashSafe('bank', { guild });
  const list = gatewayManager.listConfiguredGateways();
  const active = gatewayManager.getActiveGatewayName();
  const rawFallback = gatewayManager.getFallbackGatewayName();
  const fallback = rawFallback && rawFallback !== active ? rawFallback : '';

  const configSelect = new StringSelectMenuBuilder()
    .setCustomId('panel_gw_config')
    .setPlaceholder('Configurar credenciais de um gateway')
    .addOptions(
      list.map((g) => {
        const opt = new StringSelectMenuOptionBuilder()
          .setLabel(g.label)
          .setDescription(g.configured ? 'Credenciais salvas (clique para atualizar)' : 'Inserir chaves e tokens')
          .setValue(g.name);
        const em = safeEmoji(emojis.gateways);
        if (em) opt.setEmoji(em);
        return opt;
      })
    );

  const activeSelect = new StringSelectMenuBuilder()
    .setCustomId('panel_gw_active')
    .setPlaceholder('Selecionar gateway principal')
    .addOptions(
      list.map((g) => {
        const opt = new StringSelectMenuOptionBuilder()
          .setLabel(`Principal: ${g.label}`)
          .setValue(g.name)
          .setDefault(g.name === active);
        const em = safeEmoji(emojis.pix);
        if (em) opt.setEmoji(em);
        return opt;
      })
    );

  const fallbackSelect = new StringSelectMenuBuilder()
    .setCustomId('panel_gw_fallback')
    .setPlaceholder('Selecionar gateway de fallback (Plano B)')
    .addOptions([
      new StringSelectMenuOptionBuilder().setLabel('Fallback: Desativado').setValue('NONE').setDefault(!fallback),
      ...list.map((g) =>
        new StringSelectMenuOptionBuilder()
          .setLabel(`Fallback: ${g.label}`)
          .setValue(g.name)
          .setDefault(g.name === fallback)
      ),
    ]);

  const controls = [
    new ActionRowBuilder().addComponents(configSelect),
    new ActionRowBuilder().addComponents(activeSelect),
    new ActionRowBuilder().addComponents(fallbackSelect),
    ...pairRows([
      makeButton({ customId: 'panel_gw_test', label: 'Testar Conexão', emoji: UI_EMOJI.ok, style: ButtonStyle.Success }),
      makeButton({ customId: 'panel_gw_webhooks', label: 'Webhooks', emoji: emojis.link, style: ButtonStyle.Primary }),
      makeBackButton('panel_nav:home'),
    ]),
  ];

  return buildRawOrFallback(dash, controls, `${emojis.gateways} Banco — Gateways Pix`);
}

async function buildEcommerceView(guild = null) {
  const dash = await getDashSafe('ecommerce', { guild });
  const products = salesService.listProducts(true);

  const controls = [];

  if (products.length > 0) {
    const select = new StringSelectMenuBuilder()
      .setCustomId('panel_prod_manage')
      .setPlaceholder('Selecionar produto para gerenciar')
      .addOptions(
        products.slice(0, 25).map((p) => {
          const full = salesService.getProductWithVariations(p.id);
          const pub = p.panel_channel_id ? 'Publicado' : 'Rascunho';
          const opt = new StringSelectMenuOptionBuilder()
            .setLabel(theme.truncate(`#${p.id} — ${p.name}`, 95))
            .setDescription(theme.truncate(`${full.variations.length} var. • ${pub} | ${p.description}`, 95))
            .setValue(String(p.id));
          const em = safeEmoji(emojis.products);
          if (em) opt.setEmoji(em);
          return opt;
        })
      );
    controls.push(new ActionRowBuilder().addComponents(select));
  }

  controls.push(
    ...pairRows([
      makeButton({ customId: 'panel_prod_create', label: 'Novo Produto', emoji: UI_EMOJI.add, style: ButtonStyle.Success }),
      makeButton({ customId: 'panel_nav:coupons', label: 'Cupons', emoji: emojis.coupons, style: ButtonStyle.Primary }),
      makeBackButton('panel_nav:home'),
    ])
  );

  return buildRawOrFallback(dash, controls, `${emojis.store} E-commerce`);
}

// EXCEÇÃO PRESERVADA: exibe a prévia real do produto enquanto edita
async function buildProductDetailViewData(productId, guild = null) {
  ensureProductCartDescriptionColumn();
  const product = salesService.getProductWithVariations(productId);
  if (!product || !product.is_active) return { isV2: true, payload: await buildEcommerceView(guild) };

  const isPublished = Boolean(product.panel_channel_id && product.panel_message_id);
  const autoDeliveryOn =
    product.auto_delivery === undefined || product.auto_delivery === null
      ? true
      : Boolean(product.auto_delivery);

  const outsideRows = [];
  if (product.variations.length > 0) {
    const varSelect = new StringSelectMenuBuilder()
      .setCustomId(`panel_var_manage:${product.id}`)
      .setPlaceholder('Gerenciar variação (preço, tipo de estoque, Telegram, cargo)')
      .addOptions(
        product.variations.slice(0, 25).map((v) => {
          const modeLabel = salesService.getDeliveryModeLabel(v.delivery_mode);
          const opt = new StringSelectMenuOptionBuilder()
            .setLabel(theme.truncate(`#${v.id} ${v.name} — ${theme.formatCurrency(v.price_cents)}`, 95))
            .setDescription(theme.truncate(`${modeLabel} | ${v.stock.label}`, 95))
            .setValue(String(v.id));
          const em = safeEmoji(emojis.stock);
          if (em) opt.setEmoji(em);
          return opt;
        })
      );
    outsideRows.push(new ActionRowBuilder().addComponents(varSelect));
  }

  outsideRows.push(
    ...pairRows([
      makeButton({ customId: `panel_var_create:${product.id}`, label: 'Nova Variação', emoji: UI_EMOJI.add, style: ButtonStyle.Success }),
      makeButton({ customId: `panel_prod_publish:${product.id}`, label: 'Publicar Vitrine', emoji: UI_EMOJI.ok, style: ButtonStyle.Primary }),
      makeButton({ customId: `panel_prod_edit:${product.id}`, label: 'Editar Produto', emoji: UI_EMOJI.edit, style: ButtonStyle.Primary }),
      makeButton({ customId: `panel_prod_color:${product.id}`, label: 'Cor Lateral', emoji: UI_EMOJI.edit, style: ButtonStyle.Secondary }),
      makeButton({
        customId: `panel_prod_sync:${product.id}`,
        label: 'Sincronizar',
        emoji: UI_EMOJI.sync,
        style: ButtonStyle.Secondary,
        disabled: !isPublished,
      }),
      makeButton({
        customId: `panel_prod_toggle_auto:${product.id}`,
        label: `Entrega Auto: ${autoDeliveryOn ? 'ON' : 'OFF'}`,
        emoji: UI_EMOJI.autoDelivery,
        style: autoDeliveryOn ? ButtonStyle.Success : ButtonStyle.Secondary,
      }),
      makeCancelButton(`panel_prod_delete:${product.id}`, 'Excluir Produto'),
      makeBackButton('panel_nav:ecommerce'),
    ])
  );

  if (customizerService.getProductDisplayMode() === 'CLASSIC' && typeof cartHandler.buildProductPanelPayload === 'function') {
    const classic = cartHandler.buildProductPanelPayload(product, { preview: true });
    const embed = classic.embeds?.[0]
      ? EmbedBuilder.from(classic.embeds[0])
      : new EmbedBuilder().setTitle(product.name).setDescription(product.description || 'Produto');

    embed.addFields({
      name: `Gerenciamento (#${product.id})`,
      value: `Vitrine: ${product.panel_channel_id ? `<#${product.panel_channel_id}>` : 'Rascunho'} • Variações: **${product.variations.length}** • Entrega Auto: **${autoDeliveryOn ? 'ON' : 'OFF'}** • Cor: ${product.accent_color ? `\`${product.accent_color}\`` : 'Padrão'}`,
      inline: false,
    });

    return {
      isV2: false,
      payload: { embeds: [embed], components: outsideRows },
    };
  }

  const metaLine = [
    `-# **Produto #${product.id}** • Vitrine: ${product.panel_channel_id ? `<#${product.panel_channel_id}>` : 'Rascunho'} • Variações: **${product.variations.length}**`,
    `-# Entrega Auto: **${autoDeliveryOn ? 'ON' : 'OFF'}** • Cor Lateral: ${product.accent_color ? `\`${product.accent_color}\`` : 'Padrão'}`,
  ].join('\n');

  const previewContainer = cartHandler.buildProductPanelContainer(product, { preview: true });
  previewContainer
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(metaLine));

  return {
    isV2: true,
    payload: withOutsideRows(previewContainer, outsideRows),
  };
}

// EXCEÇÃO PRESERVADA: edição de cor exibe a prévia real do produto
async function buildProductColorViewData(productId, guild = null) {
  ensureProductCartDescriptionColumn();
  const product = salesService.getProductWithVariations(productId);
  if (!product || !product.is_active) return { isV2: true, payload: await buildEcommerceView(guild) };

  const currentRaw = product.accent_color || 'DEFAULT';

  const presetSelect = new StringSelectMenuBuilder()
    .setCustomId(`panel_prod_color_preset:${product.id}`)
    .setPlaceholder('Escolher cor pronta para este produto')
    .addOptions(
      customizerService.COLOR_PRESETS.map((p) =>
        new StringSelectMenuOptionBuilder()
          .setLabel(theme.truncate(p.label, 95))
          .setDescription(theme.truncate(p.desc, 95))
          .setValue(p.value)
          .setDefault(currentRaw === p.value)
      )
    );

  const controls = [
    new ActionRowBuilder().addComponents(presetSelect),
    ...pairRows([
      makeButton({ customId: `panel_prod_color_hex:${product.id}`, label: 'Cor Personalizada (HEX)', emoji: UI_EMOJI.edit, style: ButtonStyle.Primary }),
      makeBackButton(`panel_prod_back:${product.id}`),
    ]),
  ];

  if (customizerService.getProductDisplayMode() === 'CLASSIC' && typeof cartHandler.buildProductPanelPayload === 'function') {
    const classic = cartHandler.buildProductPanelPayload(product, { preview: true });
    const embed = classic.embeds?.[0]
      ? EmbedBuilder.from(classic.embeds[0])
      : new EmbedBuilder().setTitle(product.name).setDescription(product.description || 'Produto');

    embed.addFields({
      name: 'Cor Lateral do Produto',
      value: `Cor atual: **${product.accent_color || 'Padrão (Global/Vitrine)'}** — alterações aparecem em tempo real.`,
      inline: false,
    });

    return {
      isV2: false,
      payload: { embeds: [embed], components: controls },
    };
  }

  const previewContainer = cartHandler.buildProductPanelContainer(product, { preview: true });
  previewContainer
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `-# ${UI_EMOJI.edit} **Editando Cor Lateral (#${product.id})** • Atual: **${product.accent_color || 'Padrão'}**`
      )
    );

  return {
    isV2: true,
    payload: withOutsideRows(previewContainer, controls),
  };
}

async function buildProductPublishSelectView(productId, currentChannelId, guild = null) {
  const product = salesService.getProductWithVariations(productId);
  if (!product) return buildEcommerceView(guild);

  const currLabel = resolveChannelLabel(guild, currentChannelId);
  const pubLabel = product.panel_channel_id ? resolveChannelLabel(guild, product.panel_channel_id) : 'Rascunho';

  const dash = await getDashSafe('ecommerce', {
    guild,
    headerTitle: 'Publicar Vitrine',
    subtitle: product.name,
    heroLine2: '& Escolha o Canal',
    badge: `Produto #${product.id}`,
    highlightLabel: 'Canal Atual',
    highlightValue: currLabel,
    highlightDelta: `Vitrine atual: ${pubLabel}`,
  });

  const channelSelect = new ChannelSelectMenuBuilder()
    .setCustomId(`panel_sel_prod_publish:${product.id}`)
    .setPlaceholder('Selecionar canal da vitrine')
    .setChannelTypes([ChannelType.GuildText, ChannelType.GuildAnnouncement]);

  const controls = [
    new ActionRowBuilder().addComponents(channelSelect),
    ...pairRows([
      makeButton({ customId: `panel_prod_publish_here:${product.id}`, label: 'Publicar Aqui', emoji: UI_EMOJI.ok, style: ButtonStyle.Success }),
      makeBackButton(`panel_prod_back:${product.id}`),
    ]),
  ];

  return buildRawOrFallback(dash, controls, `${UI_EMOJI.ok} Publicar — ${product.name}`);
}

// EXCEÇÃO PRESERVADA: edição de variação (com seletor dos 4 estilos de estoque + grupo Telegram)
async function buildVariationDetailView(variationId, guild = null) {
  const v = salesService.getVariationById(variationId);
  if (!v || !v.is_active) return buildEcommerceView(guild);

  const mode = salesService.getEffectiveDeliveryMode(v);
  const modeLabel = salesService.getDeliveryModeLabel(mode);
  const tgGroups = telegramService.listTelegramGroups();
  const linkedGroup = v.telegram_group_id
    ? tgGroups.find((g) => String(g.group_id) === String(v.telegram_group_id))
    : null;

  const infoLines = [
    `**Variação:** #${v.id} ${v.name}`,
    `**Preço:** \`${theme.formatCurrency(v.price_cents)}\``,
    `**Estilo de Estoque:** \`${modeLabel}\``,
    `**Disponível:** ${v.stock.label} • **Vendidos:** ${v.sold_count || 0}`,
    `**Alerta Mínimo:** ${v.low_stock_alert}`,
    `**Cargo Automático:** ${v.role_id ? `<@&${v.role_id}>` : 'Nenhum'}`,
    `**Descrição:** ${v.description || 'Nenhuma'}`,
  ];

  if (mode === 'TELEGRAM_AUTO') {
    infoLines.push(
      `**Grupo Telegram:** ${
        linkedGroup
          ? `**${linkedGroup.name}** (\`${linkedGroup.group_id}\`)`
          : v.telegram_group_id
            ? `ID \`${v.telegram_group_id}\``
            : '⚠️ **Selecione um grupo abaixo** para liberar vendas'
      }`
    );
  }

  const sections = [infoLines.join('\n')];

  if (mode === 'FIXO') {
    sections.push(`**Entrega Fixa**\n${theme.truncate(v.fixed_content || '(Vazio)', 600)}`);
  } else if (mode === 'MANUAL') {
    sections.push(
      `**Instrução Pós-Pagamento (Entrega Manual)**\n${theme.truncate(
        v.fixed_content || 'Padrão: avisa o cliente e marca a equipe no carrinho para liberação manual.',
        600
      )}`
    );
  }

  const modeSelect = new StringSelectMenuBuilder()
    .setCustomId(`panel_var_mode:${v.id}`)
    .setPlaceholder(`Estilo de estoque: ${modeLabel}`)
    .addOptions(
      new StringSelectMenuOptionBuilder()
        .setLabel('Telegram Automático')
        .setDescription('Gera convite único (1 uso) na hora da aprovação do Pix')
        .setValue('TELEGRAM_AUTO')
        .setDefault(mode === 'TELEGRAM_AUTO'),
      new StringSelectMenuOptionBuilder()
        .setLabel('Estoque Unitário')
        .setDescription('Consome 1 item por venda da lista abastecida')
        .setValue('UNITARIO')
        .setDefault(mode === 'UNITARIO'),
      new StringSelectMenuOptionBuilder()
        .setLabel('Entrega Fixa')
        .setDescription('Entrega o mesmo texto/link para todos os compradores')
        .setValue('FIXO')
        .setDefault(mode === 'FIXO'),
      new StringSelectMenuOptionBuilder()
        .setLabel('Entrega Manual')
        .setDescription('Confirma o Pix e chama a equipe no carrinho para entregar')
        .setValue('MANUAL')
        .setDefault(mode === 'MANUAL')
    );

  const outsideRows = [new ActionRowBuilder().addComponents(modeSelect)];

  if (mode === 'TELEGRAM_AUTO' && tgGroups.length > 0) {
    const tgSelect = new StringSelectMenuBuilder()
      .setCustomId(`panel_var_tg_group:${v.id}`)
      .setPlaceholder(linkedGroup ? `Grupo: ${linkedGroup.name}` : 'Selecionar grupo do Telegram para entrega')
      .addOptions([
        ...tgGroups.slice(0, 24).map((g) =>
          new StringSelectMenuOptionBuilder()
            .setLabel(theme.truncate(g.name, 95))
            .setDescription(`ID: ${g.group_id}`)
            .setValue(g.id)
            .setDefault(String(v.telegram_group_id || '') === String(g.group_id))
        ),
        new StringSelectMenuOptionBuilder()
          .setLabel('Desvincular grupo')
          .setDescription('Remove o grupo vinculado desta variação')
          .setValue('NONE'),
      ]);
    outsideRows.push(new ActionRowBuilder().addComponents(tgSelect));
  }

  const roleSelect = new RoleSelectMenuBuilder()
    .setCustomId(`panel_var_role:${v.id}`)
    .setPlaceholder('Selecionar cargo automático (opcional)')
    .setMinValues(1)
    .setMaxValues(1);
  outsideRows.push(new ActionRowBuilder().addComponents(roleSelect));

  if (mode === 'UNITARIO') {
    outsideRows.push(
      new ActionRowBuilder().addComponents(
        makeButton({ customId: `panel_stock_add:${v.id}`, label: 'Abastecer', emoji: UI_EMOJI.add, style: ButtonStyle.Success }),
        makeButton({ customId: `panel_stock_peek:${v.id}`, label: 'Ver Estoque', emoji: emojis.audit, style: ButtonStyle.Secondary }),
        makeCancelButton(`panel_stock_clear:${v.id}`, 'Limpar Estoque')
      ),
      new ActionRowBuilder().addComponents(
        makeButton({ customId: `panel_var_edit:${v.id}`, label: 'Editar Preço', emoji: UI_EMOJI.edit, style: ButtonStyle.Primary }),
        makeCancelButton(`panel_var_role_clear:${v.id}`, 'Sem Cargo', { style: ButtonStyle.Secondary, disabled: !v.role_id }),
        makeCancelButton(`panel_var_delete:${v.product_id}:${v.id}`, 'Excluir'),
        makeBackButton(`panel_prod_back:${v.product_id}`)
      )
    );
  } else if (mode === 'TELEGRAM_AUTO') {
    outsideRows.push(
      new ActionRowBuilder().addComponents(
        makeButton({ customId: `panel_var_limit:${v.id}`, label: 'Limite de Vagas', emoji: UI_EMOJI.config, style: ButtonStyle.Success }),
        makeButton({ customId: `panel_var_edit:${v.id}`, label: 'Editar Preço', emoji: UI_EMOJI.edit, style: ButtonStyle.Primary }),
        makeCancelButton(`panel_var_role_clear:${v.id}`, 'Sem Cargo', { style: ButtonStyle.Secondary, disabled: !v.role_id })
      ),
      new ActionRowBuilder().addComponents(
        makeCancelButton(`panel_var_delete:${v.product_id}:${v.id}`, 'Excluir Variação'),
        makeBackButton(`panel_prod_back:${v.product_id}`)
      )
    );
  } else {
    outsideRows.push(
      new ActionRowBuilder().addComponents(
        makeButton({
          customId: `panel_stock_fixed:${v.id}`,
          label: mode === 'MANUAL' ? 'Msg Manual & Vagas' : 'Editar Entrega Fixa',
          emoji: UI_EMOJI.edit,
          style: ButtonStyle.Success,
        }),
        makeButton({ customId: `panel_var_edit:${v.id}`, label: 'Editar Preço', emoji: UI_EMOJI.edit, style: ButtonStyle.Primary }),
        makeCancelButton(`panel_var_role_clear:${v.id}`, 'Sem Cargo', { style: ButtonStyle.Secondary, disabled: !v.role_id })
      ),
      new ActionRowBuilder().addComponents(
        makeCancelButton(`panel_var_delete:${v.product_id}:${v.id}`, 'Excluir Variação'),
        makeBackButton(`panel_prod_back:${v.product_id}`)
      )
    );
  }

  const container = createContainer({
    color: customizerService.getAccentColor('product_panel', null),
    title: `${emojis.stock} Variação — ${v.name}`,
    sections,
    footer:
      mode === 'TELEGRAM_AUTO' && tgGroups.length === 0
        ? 'Nenhum grupo Telegram sincronizado ainda — adicione o bot como Admin em um grupo e envie uma mensagem lá.'
        : `Produto #${v.product_id} | Alterações sincronizam automaticamente.`,
  });

  return withOutsideRows(container, outsideRows);
}

async function buildCouponsView(guild = null) {
  const coupons = salesService.listCoupons();
  const activeCount = coupons.filter((c) => c.is_active).length;
  const totalUses = coupons.reduce((acc, c) => acc + (Number(c.uses_count) || 0), 0);

  const tableRows = coupons.length
    ? coupons.slice(0, 2).map((c) => ({
        tag: c.discount_type === 'PERCENT' ? '%' : 'R$',
        icon: 'ecommerce',
        title: c.code,
        subtitle: c.product_id ? `Somente produto #${c.product_id}` : 'Válido em toda a loja',
        col1: c.discount_type === 'PERCENT' ? `${c.discount_value}%` : theme.formatCurrency(c.discount_value),
        col2: `${c.uses_count}/${c.max_uses || '∞'}`,
        statusLabel: c.is_active ? 'Ativo' : 'Pausado',
        statusColor: c.is_active ? '#22C55E' : '#FACC15',
        trend: [2, 3, 4, 4, 6, 7],
      }))
    : [
        {
          tag: 'NEW',
          icon: 'ecommerce',
          title: 'Nenhum cupom criado',
          subtitle: 'Clique em Novo Cupom abaixo',
          col1: '--',
          col2: '0/∞',
          statusLabel: 'Vazio',
          statusColor: '#FACC15',
          trend: [2, 2, 3, 3, 4, 4],
        },
      ];

  const dash = await getDashSafe('ecommerce', {
    guild,
    headerTitle: 'Gestão de Cupons',
    subtitle: 'Cupons de Desconto',
    heroLine2: '& Promoções Ativas',
    badge: `${activeCount} Ativo(s) • ${totalUses} Usos`,
    highlightLabel: 'Cupons Cadastrados',
    highlightValue: `${activeCount} / ${coupons.length}`,
    highlightDelta: `${totalUses} resgate(s) acumulados`,
    tableTitle: 'Cupons Recentes',
    tableCols: ['Código', 'Desconto', 'Usos', 'Status', 'Tendência'],
    tableRows,
  });

  const controls = [];
  if (coupons.length > 0) {
    const toggleSel = new StringSelectMenuBuilder()
      .setCustomId('panel_coupon_action')
      .setPlaceholder('Ativar, desativar ou excluir cupom')
      .addOptions(
        coupons.slice(0, 12).flatMap((c) => {
          const val = c.discount_type === 'PERCENT' ? `${c.discount_value}%` : theme.formatCurrency(c.discount_value);
          const optToggle = new StringSelectMenuOptionBuilder()
            .setLabel(theme.truncate(`${c.is_active ? 'Desativar' : 'Ativar'} ${c.code} (${val})`, 95))
            .setDescription(`Usos: ${c.uses_count}/${c.max_uses || '∞'} • ${c.is_active ? 'Ativo' : 'Inativo'}`)
            .setValue(`TOGGLE:${c.code}`);
          const emCoupon = safeEmoji(emojis.coupons);
          if (emCoupon) optToggle.setEmoji(emCoupon);

          const optDel = new StringSelectMenuOptionBuilder()
            .setLabel(theme.truncate(`Excluir ${c.code}`, 95))
            .setValue(`DELETE:${c.code}`);
          const emErr = safeEmoji(UI_EMOJI.cancel);
          if (emErr) optDel.setEmoji(emErr);

          return [optToggle, optDel];
        })
      );
    controls.push(new ActionRowBuilder().addComponents(toggleSel));
  }

  controls.push(
    ...pairRows([
      makeButton({ customId: 'panel_coupon_create', label: 'Novo Cupom', emoji: UI_EMOJI.add, style: ButtonStyle.Success }),
      makeBackButton('panel_nav:ecommerce'),
    ])
  );

  return buildRawOrFallback(dash, controls, `${emojis.coupons} Cupons — E-commerce`);
}

async function buildCouponCreateView(selectedProductId = null, guild = null) {
  const products = salesService.listProducts(true);
  const selectedProd = selectedProductId
    ? products.find((p) => Number(p.id) === Number(selectedProductId))
    : null;

  const targetKey = selectedProd ? String(selectedProd.id) : 'GLOBAL';

  const dash = await getDashSafe('ecommerce', {
    guild,
    headerTitle: 'Novo Cupom',
    subtitle: 'Criar Desconto',
    heroLine2: '& Definir Validade',
    badge: selectedProd ? `Produto #${selectedProd.id}` : 'Escopo: Global',
    highlightLabel: 'Escopo Selecionado',
    highlightValue: selectedProd ? selectedProd.name : 'Global',
    highlightDelta: 'Escolha % ou R$ fixo abaixo',
  });

  const prodSelect = new StringSelectMenuBuilder()
    .setCustomId('panel_coupon_pick_prod')
    .setPlaceholder('Escolher produto onde o cupom funciona')
    .addOptions([
      new StringSelectMenuOptionBuilder()
        .setLabel('Todos os Produtos (Global)')
        .setDescription('O cupom funcionará em qualquer produto da loja')
        .setValue('GLOBAL')
        .setDefault(!selectedProd),
      ...products.slice(0, 24).map((p) =>
        new StringSelectMenuOptionBuilder()
          .setLabel(theme.truncate(p.name, 95))
          .setDescription(`Válido apenas para o produto #${p.id}`)
          .setValue(String(p.id))
          .setDefault(Boolean(selectedProd && Number(selectedProd.id) === Number(p.id)))
      ),
    ]);

  const controls = [
    new ActionRowBuilder().addComponents(prodSelect),
    ...pairRows([
      makeButton({ customId: `panel_coupon_open_modal:PERCENT:${targetKey}`, label: 'Desconto em %', emoji: UI_EMOJI.add, style: ButtonStyle.Success }),
      makeButton({ customId: `panel_coupon_open_modal:FIXED:${targetKey}`, label: 'Desconto em R$', emoji: UI_EMOJI.add, style: ButtonStyle.Primary }),
      makeBackButton('panel_nav:coupons'),
    ]),
  ];

  return buildRawOrFallback(dash, controls, `${emojis.coupons} Novo Cupom`);
}

async function buildTicketHoursView(guild = null) {
  const cfg = ticketService.getTicketHoursConfig();

  const dash = await getDashSafe('tickets', {
    guild,
    headerTitle: 'Horários & Expediente',
    subtitle: `${cfg.start} às ${cfg.end}`,
    heroLine2: '& Avisos Automáticos',
    badge: `Na Embed: ${cfg.enabled ? 'ON' : 'OFF'}`,
    highlightLabel: 'Canal de Avisos',
    highlightValue: resolveChannelLabel(guild, cfg.announceChannelId),
    highlightDelta: `Fora horário: ${cfg.blockOutside ? 'Bloquear' : 'Permitir'}`,
  });

  const channelSelect = new ChannelSelectMenuBuilder()
    .setCustomId('panel_tkt_hours_channel')
    .setPlaceholder('Selecionar canal de anúncios (Online / Indisponível)')
    .setChannelTypes([ChannelType.GuildText, ChannelType.GuildAnnouncement]);

  const controls = [
    new ActionRowBuilder().addComponents(channelSelect),
    ...pairRows([
      makeButton({
        customId: 'panel_tkt_hours_toggle_embed',
        label: `Na Embed: ${cfg.enabled ? 'ON' : 'OFF'}`,
        emoji: UI_EMOJI.clock,
        style: cfg.enabled ? ButtonStyle.Success : ButtonStyle.Secondary,
      }),
      makeButton({
        customId: 'panel_tkt_hours_edit_modal',
        label: 'Editar Horários',
        emoji: UI_EMOJI.edit,
        style: ButtonStyle.Primary,
      }),
      makeButton({
        customId: 'panel_tkt_hours_toggle_block',
        label: `Fora Horário: ${cfg.blockOutside ? 'Bloquear' : 'Permitir'}`,
        emoji: cfg.blockOutside ? UI_EMOJI.cancel : UI_EMOJI.ok,
        style: cfg.blockOutside ? ButtonStyle.Danger : ButtonStyle.Secondary,
      }),
      makeButton({
        customId: 'panel_tkt_hours_toggle_announce',
        label: `Avisos Auto: ${cfg.announceEnabled ? 'ON' : 'OFF'}`,
        emoji: emojis.notify,
        style: cfg.announceEnabled ? ButtonStyle.Success : ButtonStyle.Secondary,
      }),
      makeButton({
        customId: 'panel_tkt_hours_post_now',
        label: 'Postar Aviso Agora',
        emoji: UI_EMOJI.ok,
        style: ButtonStyle.Primary,
        disabled: !cfg.announceChannelId,
      }),
      makeBackButton('panel_nav:tickets'),
    ]),
  ];

  return buildRawOrFallback(dash, controls, `${UI_EMOJI.clock} Horários e Expediente`);
}

// EXCEÇÃO PRESERVADA: exibe a prévia real do painel de tickets e ticket aberto
async function buildTicketsView(options = {}) {
  const mode = typeof options === 'string' ? options : options?.mode || null;
  const guild = typeof options === 'object' ? options?.guild || null : null;
  const categories = ticketService.getTicketCategories();
  const panelCh = getSetting('ticket_panel_channel_id', '');
  const panelMsg = getSetting('ticket_panel_message_id', '');
  const bannerPos = ticketService.getTicketPanelBannerPosition();
  const showCategories = ticketService.getTicketPanelShowCategories();
  const hoursCfg = ticketService.getTicketHoursConfig();

  if (mode === 'hours') {
    return buildTicketHoursView(guild);
  }

  if (mode === 'open_ticket') {
    const showHowItWorks = ticketService.getTicketOpenShowHowItWorks();
    const detectPurchase = ticketService.getTicketOpenDetectPurchase();
    const openPreviewComponents = ticketService.buildTicketOpenPreviewComponents();
    const previewList = Array.isArray(openPreviewComponents)
      ? openPreviewComponents
      : [openPreviewComponents];

    const rows = pairRows([
      makeButton({
        customId: 'panel_tkt_open_edit_modal',
        label: 'Textos e Banner',
        emoji: UI_EMOJI.edit,
        style: ButtonStyle.Primary,
      }),
      makeButton({
        customId: 'panel_tkt_open_toggle_how',
        label: `Como Funciona: ${showHowItWorks ? 'ON' : 'OFF'}`,
        emoji: emojis.chats,
        style: showHowItWorks ? ButtonStyle.Success : ButtonStyle.Secondary,
      }),
      makeButton({
        customId: 'panel_tkt_open_toggle_purchase',
        label: `Detectar Compra: ${detectPurchase ? 'ON' : 'OFF'}`,
        emoji: emojis.stock,
        style: detectPurchase ? ButtonStyle.Success : ButtonStyle.Secondary,
      }),
      makeBackButton('panel_nav:tickets'),
    ]);

    return withOutsideRows(previewList[0], [...previewList.slice(1), ...rows]);
  }

  const sampleContainer = ticketService.buildTicketPanelContainer({ preview: true });
  const outsideRows = [];

  if (mode === 'embed_options') {
    const posSelect = new StringSelectMenuBuilder()
      .setCustomId('panel_tkt_set_banner_pos')
      .setPlaceholder(`Posição da imagem: ${BANNER_POS_LABELS[bannerPos] || 'Meio'}`)
      .addOptions(
        BANNER_POSITIONS.map((pos) =>
          new StringSelectMenuOptionBuilder()
            .setLabel(`Imagem no ${BANNER_POS_LABELS[pos]}`)
            .setDescription(`Posiciona a imagem na ${BANNER_POS_LABELS[pos].toLowerCase()} do container`)
            .setValue(pos)
            .setDefault(pos === bannerPos)
        )
      );

    outsideRows.push(new ActionRowBuilder().addComponents(posSelect));

    outsideRows.push(
      ...pairRows([
        makeButton({
          customId: 'panel_tkt_edit_embed_modal',
          label: 'Textos e Banner',
          emoji: UI_EMOJI.edit,
          style: ButtonStyle.Primary,
        }),
        makeButton({
          customId: 'panel_tkt_toggle_cats',
          label: `Categorias: ${showCategories ? 'ON' : 'OFF'}`,
          emoji: emojis.products,
          style: showCategories ? ButtonStyle.Success : ButtonStyle.Secondary,
        }),
        makeButton({
          customId: 'panel_tkt_toggle_hours',
          label: `Horário: ${hoursCfg.enabled ? 'ON' : 'OFF'}`,
          emoji: UI_EMOJI.clock,
          style: hoursCfg.enabled ? ButtonStyle.Success : ButtonStyle.Secondary,
        }),
        makeBackButton('panel_nav:tickets'),
      ])
    );

    return withOutsideRows(sampleContainer, outsideRows);
  }

  if (mode === 'cats') {
    if (categories.length > 0) {
      const editSelect = new StringSelectMenuBuilder()
        .setCustomId('panel_tkt_cat_pick_edit')
        .setPlaceholder('Selecionar categoria para editar')
        .addOptions(
          categories.slice(0, 25).map((c) => {
            const opt = new StringSelectMenuOptionBuilder()
              .setLabel(theme.truncate(c.label, 95))
              .setDescription(theme.truncate(c.description || 'Editar nome, descrição e emoji', 95))
              .setValue(c.key);
            const em = (c.emoji ? safeEmoji(c.emoji) : undefined) || safeEmoji(UI_EMOJI.edit);
            if (em) opt.setEmoji(em);
            return opt;
          })
        );

      const delSelect = new StringSelectMenuBuilder()
        .setCustomId('panel_tkt_cat_pick_delete')
        .setPlaceholder('Selecionar categoria para remover')
        .addOptions(
          categories.slice(0, 25).map((c) => {
            const opt = new StringSelectMenuOptionBuilder()
              .setLabel(theme.truncate(`Remover: ${c.label}`, 95))
              .setDescription(theme.truncate(c.description || 'Excluir esta categoria', 95))
              .setValue(c.key);
            const em = safeEmoji(UI_EMOJI.cancel);
            if (em) opt.setEmoji(em);
            return opt;
          })
        );

      outsideRows.push(
        new ActionRowBuilder().addComponents(editSelect),
        new ActionRowBuilder().addComponents(delSelect)
      );
    }

    outsideRows.push(
      ...pairRows([
        makeButton({ customId: 'panel_tkt_add_cat', label: 'Nova Categoria', emoji: UI_EMOJI.add, style: ButtonStyle.Success }),
        makeBackButton('panel_nav:tickets'),
      ])
    );

    return withOutsideRows(sampleContainer, outsideRows);
  }

  outsideRows.push(
    ...pairRows([
      makeButton({ customId: 'panel_tkt_publish', label: 'Publicar', emoji: UI_EMOJI.ok, style: ButtonStyle.Success }),
      makeButton({ customId: 'panel_tkt_edit_embed', label: 'Editar Embed', emoji: UI_EMOJI.edit, style: ButtonStyle.Primary }),
      makeButton({ customId: 'panel_tkt_edit_open', label: 'Editar Ticket Aberto', emoji: UI_EMOJI.edit, style: ButtonStyle.Primary }),
      makeButton({ customId: 'panel_tkt_manage_cats', label: 'Editar Categoria', emoji: UI_EMOJI.edit, style: ButtonStyle.Primary }),
      makeButton({ customId: 'panel_tkt_hours_menu', label: 'Horários', emoji: UI_EMOJI.clock, style: ButtonStyle.Secondary }),
      makeButton({
        customId: 'panel_tkt_sync',
        label: 'Sincronizar',
        emoji: UI_EMOJI.sync,
        style: ButtonStyle.Secondary,
        disabled: !panelCh || !panelMsg,
      }),
      makeBackButton('panel_nav:home'),
    ])
  );

  return withOutsideRows(sampleContainer, outsideRows);
}

async function buildTicketPublishSelectView(currentChannelId, guild = null) {
  const panelCh = getSetting('ticket_panel_channel_id', '');
  const categories = ticketService.getTicketCategories();

  const dash = await getDashSafe('tickets', {
    guild,
    headerTitle: 'Publicar Tickets',
    subtitle: 'Escolha o Canal',
    heroLine2: '& Envie o Painel',
    badge: `${categories.length} Categoria(s)`,
    highlightLabel: 'Canal Atual',
    highlightValue: resolveChannelLabel(guild, currentChannelId),
    highlightDelta: `Publicado: ${resolveChannelLabel(guild, panelCh)}`,
  });

  const channelSelect = new ChannelSelectMenuBuilder()
    .setCustomId('panel_sel_tkt_publish')
    .setPlaceholder('Selecionar canal do painel de tickets')
    .setChannelTypes([ChannelType.GuildText, ChannelType.GuildAnnouncement]);

  const controls = [
    new ActionRowBuilder().addComponents(channelSelect),
    ...pairRows([
      makeButton({ customId: 'panel_tkt_publish_here', label: 'Publicar Aqui', emoji: UI_EMOJI.ok, style: ButtonStyle.Success }),
      makeBackButton('panel_nav:tickets'),
    ]),
  ];

  return buildRawOrFallback(dash, controls, `${UI_EMOJI.ok} Publicar Painel de Tickets`);
}

// ---- CONFIGURACOES ----

async function buildConfigView(guild = null) {
  const dash = await getDashSafe('config', { guild });
  const requireEmail = getSettingBool('require_email', false);

  const controls = pairRows([
    makeButton({
      customId: 'panel_rule_toggle_email',
      label: `E-mail: ${requireEmail ? 'ON' : 'OFF'}`,
      emoji: requireEmail ? UI_EMOJI.ok : UI_EMOJI.cancel,
      style: requireEmail ? ButtonStyle.Success : ButtonStyle.Secondary,
    }),
    makeButton({ customId: 'panel_rule_edit', label: 'Editar Tempos', emoji: UI_EMOJI.edit, style: ButtonStyle.Primary }),
    makeButton({ customId: 'panel_ch_cats', label: 'Logs (1/2)', emoji: emojis.audit, style: ButtonStyle.Secondary }),
    makeButton({ customId: 'panel_ch_logs2', label: 'Logs (2/2)', emoji: emojis.audit, style: ButtonStyle.Secondary }),
    makeButton({ customId: 'panel_ch_roles', label: 'Cargos', emoji: emojis.roles, style: ButtonStyle.Secondary }),
    makeButton({ customId: 'panel_ch_auto_create', label: 'Criar Canais Auto', emoji: UI_EMOJI.add, style: ButtonStyle.Success }),
    makeBackButton('panel_nav:home'),
  ]);

  return buildRawOrFallback(dash, controls, `${UI_EMOJI.config} Configurações`);
}

async function buildChannelsMainSelectView(guild = null) {
  const cartCat = resolveChannelLabel(guild, getSetting('cart_category_id', ''));
  const tktCat = resolveChannelLabel(guild, getSetting('ticket_category_id', ''));
  const logSales = resolveChannelLabel(guild, getSetting('log_sales_channel_id', ''));
  const logStock = resolveChannelLabel(guild, getSetting('log_stock_channel_id', ''));

  const dash = await getDashSafe('config', {
    guild,
    headerTitle: 'Canais & Logs (1/2)',
    subtitle: 'Categorias & Vendas',
    heroLine2: '& Log de Estoque',
    badge: 'Página 1 de 2',
    tableTitle: 'Vínculos Atuais (1/2)',
    tableCols: ['Canal', 'Destino', 'Tipo', 'Status', 'Tendência'],
    tableRows: [
      {
        tag: 'CAT',
        icon: 'config',
        title: `Carrinhos: ${cartCat}`,
        subtitle: `Tickets: ${tktCat}`,
        col1: 'Categorias',
        col2: 'Privado',
        statusLabel: cartCat !== 'Não definido' ? 'Definido' : 'Pendente',
        statusColor: cartCat !== 'Não definido' ? '#22C55E' : '#FACC15',
        trend: [4, 5, 5, 6, 7, 7],
      },
      {
        tag: 'LOG',
        icon: 'status',
        title: `Vendas: ${logSales}`,
        subtitle: `Estoque: ${logStock}`,
        col1: 'Logs',
        col2: 'Tempo real',
        statusLabel: logSales !== 'Não definido' ? 'Definido' : 'Pendente',
        statusColor: logSales !== 'Não definido' ? '#22C55E' : '#FACC15',
        trend: [3, 4, 5, 6, 6, 8],
      },
    ],
  });

  const selCartCat = new ChannelSelectMenuBuilder()
    .setCustomId('panel_ch_set:main:cart_category_id')
    .setPlaceholder('1. Categoria de Carrinhos')
    .setChannelTypes([ChannelType.GuildCategory]);

  const selTktCat = new ChannelSelectMenuBuilder()
    .setCustomId('panel_ch_set:main:ticket_category_id')
    .setPlaceholder('2. Categoria de Tickets')
    .setChannelTypes([ChannelType.GuildCategory]);

  const selLogSales = new ChannelSelectMenuBuilder()
    .setCustomId('panel_ch_set:main:log_sales_channel_id')
    .setPlaceholder('3. Log de Vendas')
    .setChannelTypes([ChannelType.GuildText]);

  const selLogStock = new ChannelSelectMenuBuilder()
    .setCustomId('panel_ch_set:main:log_stock_channel_id')
    .setPlaceholder('4. Log de Estoque')
    .setChannelTypes([ChannelType.GuildText]);

  const controls = [
    new ActionRowBuilder().addComponents(selCartCat),
    new ActionRowBuilder().addComponents(selTktCat),
    new ActionRowBuilder().addComponents(selLogSales),
    new ActionRowBuilder().addComponents(selLogStock),
    ...pairRows([
      makeButton({ customId: 'panel_ch_logs2', label: 'Próximo (2/2)', emoji: emojis.arrow, style: ButtonStyle.Primary }),
      makeBackButton('panel_nav:config'),
    ]),
  ];

  return buildRawOrFallback(dash, controls, `${emojis.roles} Canais e Logs (1/2)`);
}

async function buildChannelsLogs2SelectView(guild = null) {
  const logTkt = resolveChannelLabel(guild, getSetting('log_tickets_channel_id', ''));
  const logSec = resolveChannelLabel(guild, getSetting('log_security_channel_id', ''));
  const logMed = resolveChannelLabel(guild, getSetting('log_med_channel_id', ''));
  const logRat = resolveChannelLabel(guild, getSetting('log_ratings_channel_id', ''));

  const dash = await getDashSafe('config', {
    guild,
    headerTitle: 'Canais & Logs (2/2)',
    subtitle: 'Segurança, MED',
    heroLine2: '& Avaliações',
    badge: 'Página 2 de 2',
    tableTitle: 'Vínculos Atuais (2/2)',
    tableCols: ['Canal', 'Destino', 'Tipo', 'Status', 'Tendência'],
    tableRows: [
      {
        tag: 'TKT',
        icon: 'tickets',
        title: `Tickets: ${logTkt}`,
        subtitle: `Avaliações: ${logRat}`,
        col1: 'Suporte',
        col2: 'HTML',
        statusLabel: logTkt !== 'Não definido' ? 'Definido' : 'Pendente',
        statusColor: logTkt !== 'Não definido' ? '#22C55E' : '#FACC15',
        trend: [4, 5, 6, 6, 7, 8],
      },
      {
        tag: 'MED',
        icon: 'mod',
        title: `Antifraude: ${logSec}`,
        subtitle: `Defesa MED: ${logMed}`,
        col1: 'Segurança',
        col2: 'Alertas',
        statusLabel: logMed !== 'Não definido' ? 'Definido' : 'Pendente',
        statusColor: logMed !== 'Não definido' ? '#22C55E' : '#FACC15',
        trend: [3, 4, 5, 5, 6, 7],
      },
    ],
  });

  const selLogTickets = new ChannelSelectMenuBuilder()
    .setCustomId('panel_ch_set:logs2:log_tickets_channel_id')
    .setPlaceholder('5. Log de Tickets')
    .setChannelTypes([ChannelType.GuildText]);

  const selLogSec = new ChannelSelectMenuBuilder()
    .setCustomId('panel_ch_set:logs2:log_security_channel_id')
    .setPlaceholder('6. Log Antifraude')
    .setChannelTypes([ChannelType.GuildText]);

  const selLogMed = new ChannelSelectMenuBuilder()
    .setCustomId('panel_ch_set:logs2:log_med_channel_id')
    .setPlaceholder('7. Log Defesa MED')
    .setChannelTypes([ChannelType.GuildText]);

  const selLogRatings = new ChannelSelectMenuBuilder()
    .setCustomId('panel_ch_set:logs2:log_ratings_channel_id')
    .setPlaceholder('8. Log Avaliações')
    .setChannelTypes([ChannelType.GuildText]);

  const controls = [
    new ActionRowBuilder().addComponents(selLogTickets),
    new ActionRowBuilder().addComponents(selLogSec),
    new ActionRowBuilder().addComponents(selLogMed),
    new ActionRowBuilder().addComponents(selLogRatings),
    ...pairRows([
      makeButton({ customId: 'panel_ch_cats', label: 'Anterior (1/2)', emoji: UI_EMOJI.back, style: ButtonStyle.Primary }),
      makeBackButton('panel_nav:config'),
    ]),
  ];

  return buildRawOrFallback(dash, controls, `${emojis.audit} Canais e Logs (2/2)`);
}

async function buildRolesSelectView(guild = null) {
  const staffRoles = getSettingJson('staff_role_ids', []);
  const adminRoles = getSettingJson('admin_role_ids', []);

  const dash = await getDashSafe('config', {
    guild,
    headerTitle: 'Cargos & Acesso',
    subtitle: 'Hierarquia Staff',
    heroLine2: '& Administradores',
    badge: `${staffRoles.length} Staff • ${adminRoles.length} Admin`,
    highlightLabel: 'Controle de Acesso',
    highlightValue: 'Ativo',
    highlightDelta: 'Aplicado em todos os comandos',
    tableTitle: 'Cargos Configurados',
    tableCols: ['Nível', 'Qtd.', 'Permissão', 'Status', 'Tendência'],
    tableRows: [
      {
        tag: 'STF',
        icon: 'tickets',
        title: `Staff: ${resolveRolesLabel(guild, staffRoles)}`,
        subtitle: 'Atendimento de tickets e moderação',
        col1: `${staffRoles.length} cargo(s)`,
        col2: 'Staff',
        statusLabel: staffRoles.length ? 'Ativo' : 'Vazio',
        statusColor: staffRoles.length ? '#22C55E' : '#FACC15',
        trend: [3, 4, 5, 5, 6, 6],
      },
      {
        tag: 'ADM',
        icon: 'mod',
        title: `Admin: ${adminRoles.length ? resolveRolesLabel(guild, adminRoles) : 'Permissão Admin'}`,
        subtitle: 'Acesso total ao /painel e gateways',
        col1: adminRoles.length ? `${adminRoles.length} cargo(s)` : 'Nativo',
        col2: 'Total',
        statusLabel: 'Protegido',
        statusColor: '#22C55E',
        trend: [5, 6, 6, 7, 8, 9],
      },
    ],
  });

  const staffSelect = new RoleSelectMenuBuilder()
    .setCustomId('panel_sel_roles:staff')
    .setPlaceholder('Selecionar cargos de Staff')
    .setMinValues(1)
    .setMaxValues(10);

  const adminSelect = new RoleSelectMenuBuilder()
    .setCustomId('panel_sel_roles:admin')
    .setPlaceholder('Selecionar cargos de Admin')
    .setMinValues(1)
    .setMaxValues(10);

  const controls = [
    new ActionRowBuilder().addComponents(staffSelect),
    new ActionRowBuilder().addComponents(adminSelect),
    ...pairRows([
      makeCancelButton('panel_clear_roles:staff', 'Limpar Staff', { disabled: staffRoles.length === 0 }),
      makeCancelButton('panel_clear_roles:admin', 'Limpar Admin', { disabled: adminRoles.length === 0 }),
      makeBackButton('panel_nav:config'),
    ]),
  ];

  return buildRawOrFallback(dash, controls, `${emojis.roles} Cargos Staff e Admin`);
}

async function buildStatusView(guild = null) {
  const dash = await getDashSafe('status', { guild });

  const controls = pairRows([
    makeButton({ customId: 'panel_backup_now', label: 'Backup Agora', emoji: emojis.audit, style: ButtonStyle.Success }),
    makeBackButton('panel_nav:home'),
  ]);

  return buildRawOrFallback(dash, controls, `${emojis.ranking} Status — Financeiro e Sistema`);
}

async function buildCustomizarView(guild = null) {
  const view = await customizerService.buildCustomizerHomeView();
  return panelDashboard.replaceContainerWithRawDashboard(view, 'customizar', { guild });
}

// -------------------- ROTEADOR DE INTERACOES DO PAINEL --------------------

async function handlePanelInteraction(interaction) {
  const customId = interaction.customId || '';
  if (!customId.startsWith('panel_')) return false;

  if (!(await ensureAdmin(interaction))) return true;

  if (interaction.guild) {
    panelDashboard.rememberGuild(interaction.guild);
  }

  if (typeof emojis.syncFromClient === 'function') {
    emojis.syncFromClient(interaction.client).catch(() => {});
  }
  ticketService.startTicketScheduleWatcher(interaction.client);

  // Central de Testes
  if (customId.startsWith('panel_test_')) {
    return testHandler.handleTestInteraction(interaction);
  }

  // Aba Customizar
  if (customId.startsWith('panel_cust_')) {
    return customizerService.handleCustomizerInteraction(interaction);
  }

  // Aba Moderador
  if (customId.startsWith('panel_mod_')) {
    return modService.handleModInteraction(interaction);
  }

  // Aba Telegram
  if (customId.startsWith('panel_tg_')) {
    return telegramPanelHandler.handleTelegramPanelInteraction(interaction);
  }

  // Aba IA (Gen)
  if (customId.startsWith('panel_gen_')) {
    return genPanelHandler.handleGenPanelInteraction(interaction);
  }

  // Navegacao principal
  if (interaction.isButton() && customId.startsWith('panel_nav:')) {
    const view = customId.split(':')[1];
    const guild = interaction.guild;

    if (view === 'test') {
      const testView = await panelDashboard.replaceContainerWithRawDashboard(
        testHandler.buildTestView(interaction.user.id),
        'test',
        { guild }
      );
      await respondPanelView(interaction, testView);
      return true;
    }

    if (view === 'mod') {
      const modView = await panelDashboard.replaceContainerWithRawDashboard(
        modService.buildModHomeView(),
        'mod',
        { guild }
      );
      await respondPanelView(interaction, modView);
      return true;
    }

    const map = {
      home: () => buildHomeViewAsync(guild),
      bank: () => buildBankView(guild),
      gateways: () => buildBankView(guild),
      ecommerce: () => buildEcommerceView(guild),
      products: () => buildEcommerceView(guild),
      coupons: () => buildCouponsView(guild),
      tickets: () => buildTicketsView({ guild }),
      config: () => buildConfigView(guild),
      channels: () => buildConfigView(guild),
      rules: () => buildConfigView(guild),
      status: () => buildStatusView(guild),
      stats: () => buildStatusView(guild),
      customizar: () => buildCustomizarView(guild),
      gen: () => genPanelHandler.buildGenHomeView(guild),
      telegram: () => telegramPanelHandler.buildTelegramHomeView(guild),
    };
    const builder = map[view] || (() => buildHomeViewAsync(guild));
    await respondPanelView(interaction, await builder());
    return true;
  }

  // ---- BANCO (GATEWAYS) ----
  if (interaction.isStringSelectMenu() && customId === 'panel_gw_active') {
    const selected = interaction.values[0];
    gatewayManager.setActiveGateway(selected);
    if (gatewayManager.getFallbackGatewayName() === selected) {
      gatewayManager.setFallbackGateway('');
    }
    await respondPanelView(interaction, await buildBankView(interaction.guild));
    return true;
  }

  if (interaction.isStringSelectMenu() && customId === 'panel_gw_fallback') {
    const val = interaction.values[0];
    const active = gatewayManager.getActiveGatewayName();
    gatewayManager.setFallbackGateway(val === 'NONE' || val === active ? '' : val);
    await respondPanelView(interaction, await buildBankView(interaction.guild));
    return true;
  }

  if (interaction.isButton() && customId === 'panel_gw_webhooks') {
    const rawBase = String(env.publicBaseUrl || '').trim().replace(/\/+$/, '');
    const webhookBase = rawBase
      ? /^https?:\/\//i.test(rawBase)
        ? rawBase
        : `https://${rawBase}`
      : 'https://SUA-URL-RAILWAY';

    const webhookText = [
      'Cole a URL correspondente no painel do gateway:',
      `**PushinPay:** ${webhookBase}/webhooks/pushinpay?secret=SEU_WEBHOOK_SECRET`,
      `**Mercado Pago:** ${webhookBase}/webhooks/mercadopago?secret=SEU_WEBHOOK_SECRET`,
      `**Efí Bank:** ${webhookBase}/webhooks/efi?secret=SEU_WEBHOOK_SECRET`,
      `**Asaas:** ${webhookBase}/webhooks/asaas?secret=SEU_WEBHOOK_SECRET`,
      `**AbacatePay:** ${webhookBase}/webhooks/abacatepay?secret=SEU_WEBHOOK_SECRET`,
      `**PagBank:** ${webhookBase}/webhooks/pagbank?secret=SEU_WEBHOOK_SECRET`,
      `**Woovi (OpenPix):** ${webhookBase}/webhooks/woovi?secret=SEU_WEBHOOK_SECRET`,
      `**Banco Inter (PJ):** ${webhookBase}/webhooks/inter?secret=SEU_WEBHOOK_SECRET`,
    ].join('\n');

    await interaction.reply(
      buildStatusPayload({
        type: 'neutral',
        title: `${emojis.link} URLs de Webhook`,
        message: webhookText,
        actionRows: backRow('panel_nav:bank'),
        ephemeral: true,
      })
    );
    return true;
  }

  if (interaction.isButton() && customId === 'panel_gw_test') {
    await replyLoading(interaction, 'Testando conexão com o gateway...');
    const active = gatewayManager.getActiveGatewayName();
    const res = await gatewayManager.testGatewayConnection(active);
    await finishLoading(
      interaction,
      buildStatusPayload({
        type: res.ok ? 'success' : 'danger',
        title: `${res.ok ? UI_EMOJI.ok : UI_EMOJI.cancel} Teste — ${gatewayManager.getGatewayLabel(active)}`,
        message: res.message,
        actionRows: backRow('panel_nav:bank'),
        ephemeral: true,
      })
    );
    return true;
  }

  if (interaction.isStringSelectMenu() && customId === 'panel_gw_config') {
    const gw = interaction.values[0];
    const savedCreds = gatewayManager.getGatewayCredentials(gw)?.credentials || {};
    const modal = new ModalBuilder()
      .setCustomId(`panel_modal_gw:${gw}`)
      .setTitle(theme.truncate(`Configurar ${gatewayManager.getGatewayLabel(gw)}`, 45));

    if (gw === 'pushinpay') {
      modal.addComponents(
        makeTextInput({ customId: 'token', label: 'Bearer Token PushinPay', required: true }),
        makeTextInput({
          customId: 'base_url',
          label: 'Base URL (opcional)',
          placeholder: 'https://api.pushinpay.com.br/api',
          value: savedCreds.base_url || '',
        })
      );
    } else if (gw === 'mercadopago') {
      modal.addComponents(
        makeTextInput({ customId: 'access_token', label: 'Access Token (Produção)', required: true }),
        makeTextInput({
          customId: 'default_payer_email',
          label: 'E-mail padrão do pagador (opcional)',
          value: savedCreds.default_payer_email || 'cliente@loja.com',
        })
      );
    } else if (gw === 'efi') {
      modal.addComponents(
        makeTextInput({ customId: 'client_id', label: 'Client ID Efí Bank', required: true }),
        makeTextInput({ customId: 'client_secret', label: 'Client Secret Efí Bank', required: true }),
        makeTextInput({
          customId: 'pix_key',
          label: 'Chave Pix cadastrada na Efí',
          value: savedCreds.pix_key || '',
          required: true,
        }),
        makeTextInput({ customId: 'cert_p12_base64', label: 'Certificado .p12 em Base64', style: TextInputStyle.Paragraph, required: true }),
        makeTextInput({ customId: 'cert_passphrase', label: 'Senha do Certificado (opcional)' })
      );
    } else if (gw === 'asaas') {
      modal.addComponents(
        makeTextInput({ customId: 'api_key', label: 'API Key Asaas', required: true }),
        makeTextInput({
          customId: 'default_customer_id',
          label: 'Customer ID padrão (opcional)',
          value: savedCreds.default_customer_id || '',
        }),
        makeTextInput({
          customId: 'sandbox',
          label: 'Modo Sandbox? (true ou false)',
          value: savedCreds.sandbox ? 'true' : 'false',
        })
      );
    } else if (gw === 'abacatepay') {
      modal.addComponents(
        makeTextInput({ customId: 'api_key', label: 'API Key AbacatePay', required: true }),
        makeTextInput({
          customId: 'webhook_secret',
          label: 'Webhook Secret (opcional)',
          placeholder: 'Vazio = usa WEBHOOK_SECRET do bot',
        }),
        makeTextInput({
          customId: 'base_url',
          label: 'Base URL (opcional)',
          placeholder: 'https://api.abacatepay.com',
          value: savedCreds.base_url || '',
        })
      );
    } else if (gw === 'pagbank') {
      modal.addComponents(
        makeTextInput({ customId: 'token', label: 'Token PagBank (Produção ou Sandbox)', required: true }),
        makeTextInput({
          customId: 'default_payer_tax_id',
          label: 'CPF/CNPJ padrão do pagador',
          placeholder: 'Apenas números (não use o próprio CPF)',
          value: savedCreds.default_payer_tax_id || '',
          required: true,
        }),
        makeTextInput({
          customId: 'default_payer_email',
          label: 'E-mail padrão do pagador (opcional)',
          value: savedCreds.default_payer_email || 'cliente@loja.com',
        }),
        makeTextInput({
          customId: 'sandbox',
          label: 'Modo Sandbox? (true ou false)',
          value: savedCreds.sandbox ? 'true' : 'false',
        })
      );
    } else if (gw === 'woovi') {
      modal.addComponents(
        makeTextInput({ customId: 'app_id', label: 'AppID Woovi (OpenPix)', required: true }),
        makeTextInput({
          customId: 'webhook_secret',
          label: 'Webhook Secret / Auth (opcional)',
          placeholder: 'Vazio = usa WEBHOOK_SECRET do bot',
        }),
        makeTextInput({
          customId: 'sandbox',
          label: 'Modo Sandbox? (true ou false)',
          value: savedCreds.sandbox ? 'true' : 'false',
        })
      );
    } else if (gw === 'inter') {
      modal.addComponents(
        makeTextInput({ customId: 'client_id', label: 'Client ID Banco Inter', required: true }),
        makeTextInput({ customId: 'client_secret', label: 'Client Secret Banco Inter', required: true }),
        makeTextInput({
          customId: 'pix_key',
          label: 'Chave Pix cadastrada no Inter',
          value: savedCreds.pix_key || '',
          required: true,
        }),
        makeTextInput({
          customId: 'cert_crt',
          label: 'Certificado (.crt) PEM ou Base64',
          style: TextInputStyle.Paragraph,
          required: true,
        }),
        makeTextInput({
          customId: 'cert_key',
          label: 'Chave Privada (.key) PEM ou Base64',
          style: TextInputStyle.Paragraph,
          required: true,
        })
      );
    }

    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && customId.startsWith('panel_modal_gw:')) {
    const gw = customId.split(':')[1];
    const creds = {};
    for (const [key, field] of interaction.fields.fields) {
      const val = field.value.trim();
      if (key === 'sandbox') {
        creds[key] = val.toLowerCase() === 'true';
      } else if (key === 'default_payer_tax_id') {
        const digits = val.replace(/\D/g, '');
        if (digits) creds[key] = digits;
      } else if (val) {
        creds[key] = val;
      }
    }
    gatewayManager.saveGatewayCredentials(gw, creds, true);
    await respondPanelView(interaction, await buildBankView(interaction.guild));
    return true;
  }

  // ---- E-COMMERCE ----
  if (interaction.isButton() && customId === 'panel_prod_create') {
    const modal = new ModalBuilder().setCustomId('panel_modal_prod_create').setTitle('Novo Produto');
    modal.addComponents(
      makeTextInput({ customId: 'name', label: 'Nome do Produto', required: true }),
      makeTextInput({ customId: 'description', label: 'Descrição da Vitrine', style: TextInputStyle.Paragraph, required: true }),
      makeTextInput({ customId: 'cart_description', label: 'Descrição no Carrinho (opcional)', placeholder: 'Vazio = mesma descrição da vitrine', style: TextInputStyle.Paragraph }),
      makeTextInput({ customId: 'banner_url', label: 'URL do Banner (opcional)' }),
      makeTextInput({ customId: 'preview_url', label: 'Link/Imagem da Preview (ou OFF)' })
    );
    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && customId === 'panel_modal_prod_create') {
    ensureProductCartDescriptionColumn();
    const name = interaction.fields.getTextInputValue('name');
    const description = interaction.fields.getTextInputValue('description');
    const cartDescription = interaction.fields.getTextInputValue('cart_description').trim() || null;
    learnEmojisFromFields(name, description, cartDescription);

    const prod = salesService.createProduct({
      name,
      description,
      bannerUrl: interaction.fields.getTextInputValue('banner_url') || null,
      previewUrl: interaction.fields.getTextInputValue('preview_url') || null,
    });
    getDb().prepare('UPDATE products SET cart_description = ? WHERE id = ?').run(cartDescription, prod.id);
    await respondPanelView(interaction, await buildProductDetailViewData(prod.id, interaction.guild));
    return true;
  }

  if (interaction.isStringSelectMenu() && customId === 'panel_prod_manage') {
    await respondPanelView(interaction, await buildProductDetailViewData(Number(interaction.values[0]), interaction.guild));
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_prod_back:')) {
    const prodId = Number(customId.split(':')[1]);
    await respondPanelView(interaction, await buildProductDetailViewData(prodId, interaction.guild));
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_var_back:')) {
    const varId = Number(customId.split(':')[1]);
    await respondPanelView(interaction, await buildVariationDetailView(varId, interaction.guild));
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_prod_color:')) {
    const prodId = Number(customId.split(':')[1]);
    await respondPanelView(interaction, await buildProductColorViewData(prodId, interaction.guild));
    return true;
  }

  if (interaction.isStringSelectMenu() && customId.startsWith('panel_prod_color_preset:')) {
    const prodId = Number(customId.split(':')[1]);
    const picked = interaction.values[0];
    const savedVal = picked === 'DEFAULT' ? null : picked;
    salesService.updateProduct(prodId, { accent_color: savedVal });
    await respondPanelView(interaction, await buildProductColorViewData(prodId, interaction.guild));
    cartHandler.refreshProductPanel(interaction.client, prodId).catch(() => {});
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_prod_color_hex:')) {
    const prodId = Number(customId.split(':')[1]);
    const prod = salesService.getProductWithVariations(prodId);
    if (!prod) return true;
    const modal = new ModalBuilder()
      .setCustomId(`panel_modal_prod_color:${prodId}`)
      .setTitle(`Cor Lateral — #${prodId}`);
    modal.addComponents(
      makeTextInput({
        customId: 'accent_color',
        label: 'HEX (#D4AF37), OFF ou DEFAULT',
        placeholder: '#D4AF37',
        value: prod.accent_color || '',
        maxLength: 20,
      })
    );
    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && customId.startsWith('panel_modal_prod_color:')) {
    const prodId = Number(customId.split(':')[1]);
    const raw = interaction.fields.getTextInputValue('accent_color').trim();
    const norm = raw ? customizerService.normalizeHexColor(raw) : 'DEFAULT';
    if (!norm) {
      await interaction.reply(
        buildStatusPayload({
          type: 'danger',
          title: `${UI_EMOJI.cancel} Cor Inválida`,
          message: 'Informe um código HEX válido (ex: `#D4AF37`), `OFF` ou deixe vazio para usar o padrão.',
          ephemeral: true,
        })
      );
      return true;
    }

    const savedVal = norm === 'DEFAULT' ? null : norm;
    salesService.updateProduct(prodId, { accent_color: savedVal });
    await respondPanelView(interaction, await buildProductColorViewData(prodId, interaction.guild));
    cartHandler.refreshProductPanel(interaction.client, prodId).catch(() => {});
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_prod_toggle_auto:')) {
    const prodId = Number(customId.split(':')[1]);
    const prod = salesService.getProductWithVariations(prodId);
    if (!prod) return true;
    const current = prod.auto_delivery === undefined || prod.auto_delivery === null ? true : Boolean(prod.auto_delivery);
    salesService.updateProduct(prodId, { auto_delivery: !current });
    await respondPanelView(interaction, await buildProductDetailViewData(prodId, interaction.guild));
    cartHandler.refreshProductPanel(interaction.client, prodId).catch(() => {});
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_prod_sync:')) {
    const prodId = Number(customId.split(':')[1]);
    await replyLoading(interaction, 'Sincronizando vitrine...');
    try {
      const synced = await cartHandler.refreshProductPanel(interaction.client, prodId, { strict: true });
      const url = buildDiscordLink(interaction.guildId, synced?.channelId, synced?.messageId);
      await finishLoading(
        interaction,
        buildStatusPayload({
          type: 'success',
          title: `${UI_EMOJI.ok} Vitrine Sincronizada`,
          message: `Produto #${prodId} atualizado em <#${synced.channelId}>.`,
          actionRows: backWithRedirectRow(`panel_prod_back:${prodId}`, url, 'Ir para a vitrine'),
          ephemeral: true,
        })
      );
    } catch (err) {
      await finishLoading(
        interaction,
        buildStatusPayload({
          type: 'warning',
          title: `${emojis.warn} Falha ao Sincronizar`,
          message: translateError(err),
          actionRows: backRow(`panel_prod_back:${prodId}`),
          ephemeral: true,
        })
      );
    }
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_prod_edit:')) {
    ensureProductCartDescriptionColumn();
    const prodId = Number(customId.split(':')[1]);
    const prod = salesService.getProductWithVariations(prodId);
    if (!prod) return true;
    const modal = new ModalBuilder().setCustomId(`panel_modal_prod_edit:${prodId}`).setTitle(`Editar Produto #${prodId}`);
    modal.addComponents(
      makeTextInput({ customId: 'name', label: 'Nome do Produto', value: prod.name, required: true }),
      makeTextInput({ customId: 'description', label: 'Descrição da Vitrine', style: TextInputStyle.Paragraph, value: prod.description, required: true }),
      makeTextInput({ customId: 'cart_description', label: 'Descrição no Carrinho (opcional)', placeholder: 'Vazio = mesma descrição da vitrine', style: TextInputStyle.Paragraph, value: prod.cart_description || '' }),
      makeTextInput({ customId: 'banner_url', label: 'URL do Banner (opcional)', value: prod.banner_url || '' }),
      makeTextInput({ customId: 'preview_url', label: 'Link/Imagem da Preview (ou OFF)', value: prod.preview_url || '' })
    );
    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && customId.startsWith('panel_modal_prod_edit:')) {
    ensureProductCartDescriptionColumn();
    const prodId = Number(customId.split(':')[1]);
    const name = interaction.fields.getTextInputValue('name');
    const description = interaction.fields.getTextInputValue('description');
    const cartDescription = interaction.fields.getTextInputValue('cart_description').trim() || null;
    learnEmojisFromFields(name, description, cartDescription);

    salesService.updateProduct(prodId, {
      name,
      description,
      banner_url: interaction.fields.getTextInputValue('banner_url').trim() || null,
      preview_url: interaction.fields.getTextInputValue('preview_url').trim() || null,
    });
    getDb().prepare('UPDATE products SET cart_description = ? WHERE id = ?').run(cartDescription, prodId);

    await respondPanelView(interaction, await buildProductDetailViewData(prodId, interaction.guild));
    cartHandler.refreshProductPanel(interaction.client, prodId).catch(() => {});
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_prod_delete:')) {
    const prodId = Number(customId.split(':')[1]);
    const prod = salesService.getProductWithVariations(prodId);
    if (prod?.panel_channel_id && prod?.panel_message_id) {
      const ch = await interaction.client.channels.fetch(prod.panel_channel_id).catch(() => null);
      if (ch && ch.isTextBased()) {
        const msg = await ch.messages.fetch(prod.panel_message_id).catch(() => null);
        if (msg) await msg.delete().catch(() => {});
      }
    }
    salesService.deleteProduct(prodId);
    await respondPanelView(interaction, await buildEcommerceView(interaction.guild));
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_prod_publish:')) {
    const prodId = Number(customId.split(':')[1]);
    await respondPanelView(
      interaction,
      await buildProductPublishSelectView(prodId, interaction.channelId, interaction.guild)
    );
    return true;
  }

  if (interaction.isChannelSelectMenu() && customId.startsWith('panel_sel_prod_publish:')) {
    const prodId = Number(customId.split(':')[1]);
    const chId = interaction.values[0];
    try {
      const sentMsg = await cartHandler.publishProductPanel(interaction.client, prodId, chId);
      const url = buildDiscordLink(interaction.guildId, chId, sentMsg?.id);
      await respondPanelView(interaction, await buildProductDetailViewData(prodId, interaction.guild));
      await interaction.followUp(
        buildStatusPayload({
          type: 'success',
          title: `${UI_EMOJI.ok} Vitrine Publicada`,
          message: `Produto #${prodId} enviado em <#${chId}>.`,
          actionRows: backWithRedirectRow(`panel_prod_back:${prodId}`, url, 'Ir para a vitrine'),
          ephemeral: true,
        })
      );
    } catch (err) {
      await interaction.reply(
        buildStatusPayload({
          type: 'danger',
          title: `${UI_EMOJI.cancel} Erro`,
          message: translateError(err),
          actionRows: backRow(`panel_prod_back:${prodId}`),
          ephemeral: true,
        })
      );
    }
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_prod_publish_here:')) {
    const prodId = Number(customId.split(':')[1]);
    const chId = interaction.channelId;
    try {
      const sentMsg = await cartHandler.publishProductPanel(interaction.client, prodId, chId);
      const url = buildDiscordLink(interaction.guildId, chId, sentMsg?.id);
      await respondPanelView(interaction, await buildProductDetailViewData(prodId, interaction.guild));
      await interaction.followUp(
        buildStatusPayload({
          type: 'success',
          title: `${UI_EMOJI.ok} Vitrine Publicada`,
          message: `Produto #${prodId} enviado em <#${chId}>.`,
          actionRows: backWithRedirectRow(`panel_prod_back:${prodId}`, url, 'Ir para a vitrine'),
          ephemeral: true,
        })
      );
    } catch (err) {
      await interaction.reply(
        buildStatusPayload({
          type: 'danger',
          title: `${UI_EMOJI.cancel} Erro`,
          message: translateError(err),
          actionRows: backRow(`panel_prod_back:${prodId}`),
          ephemeral: true,
        })
      );
    }
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_var_create:')) {
    const prodId = Number(customId.split(':')[1]);
    const modal = new ModalBuilder().setCustomId(`panel_modal_var_create:${prodId}`).setTitle('Nova Variação');
    modal.addComponents(
      makeTextInput({ customId: 'name', label: 'Nome da variação (ex: Vitalício)', required: true }),
      makeTextInput({ customId: 'price', label: 'Preço em reais (ex: 19,90)', required: true }),
      makeTextInput({
        customId: 'stock_type',
        label: 'Estilo: TELEGRAM, UNITARIO, FIXO ou MANUAL',
        value: 'TELEGRAM',
        required: true,
      }),
      makeTextInput({ customId: 'description', label: 'Descrição curta (opcional)' })
    );
    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && customId.startsWith('panel_modal_var_create:')) {
    const prodId = Number(customId.split(':')[1]);
    const rawPrice = interaction.fields.getTextInputValue('price').replace(',', '.');
    const priceCents = Math.round(Number(rawPrice) * 100);
    const rawMode = interaction.fields.getTextInputValue('stock_type').trim().toUpperCase();
    const modeAliasMap = {
      TELEGRAM: 'TELEGRAM_AUTO',
      TELEGRAM_AUTO: 'TELEGRAM_AUTO',
      AUTO: 'TELEGRAM_AUTO',
      AUTOMATICO: 'TELEGRAM_AUTO',
      UNITARIO: 'UNITARIO',
      FIXO: 'FIXO',
      MANUAL: 'MANUAL',
    };
    const deliveryMode = modeAliasMap[rawMode];
    const varName = interaction.fields.getTextInputValue('name');
    const varDesc = interaction.fields.getTextInputValue('description') || '';
    learnEmojisFromFields(varName, varDesc);

    if (!Number.isFinite(priceCents) || priceCents < 100) {
      await interaction.reply(
        buildStatusPayload({
          type: 'danger',
          title: `${UI_EMOJI.cancel} Preço Inválido`,
          message: 'Informe um preço mínimo de `R$ 1,00`.',
          ephemeral: true,
        })
      );
      return true;
    }
    if (!deliveryMode) {
      await interaction.reply(
        buildStatusPayload({
          type: 'danger',
          title: `${UI_EMOJI.cancel} Estilo de Estoque Inválido`,
          message: 'Use **TELEGRAM**, **UNITARIO**, **FIXO** ou **MANUAL**.',
          ephemeral: true,
        })
      );
      return true;
    }
    const created = salesService.createVariation({
      productId: prodId,
      name: varName,
      priceCents,
      deliveryMode,
      roleId: null,
      description: varDesc,
    });
    await respondPanelView(interaction, await buildVariationDetailView(created.id, interaction.guild));
    cartHandler.refreshProductPanel(interaction.client, prodId).catch(() => {});
    return true;
  }

  if (interaction.isStringSelectMenu() && customId.startsWith('panel_var_manage:')) {
    const varId = Number(interaction.values[0]);
    await respondPanelView(interaction, await buildVariationDetailView(varId, interaction.guild));
    return true;
  }

  // ---- ALTERAR ESTILO DE ESTOQUE & GRUPO TELEGRAM NA VARIAÇÃO ----
  if (interaction.isStringSelectMenu() && customId.startsWith('panel_var_mode:')) {
    const varId = Number(customId.split(':')[1]);
    const nextMode = interaction.values[0];
    const v = salesService.updateVariation(varId, { delivery_mode: nextMode });
    await respondPanelView(interaction, await buildVariationDetailView(varId, interaction.guild));
    if (v) cartHandler.refreshProductPanel(interaction.client, v.product_id).catch(() => {});
    return true;
  }

  if (interaction.isStringSelectMenu() && customId.startsWith('panel_var_tg_group:')) {
    const varId = Number(customId.split(':')[1]);
    const picked = interaction.values[0];
    let nextGroupId = null;
    if (picked !== 'NONE') {
      const grp = telegramService.getTelegramGroupByKeyOrId(picked);
      if (grp) nextGroupId = grp.group_id;
    }
    const v = salesService.updateVariation(varId, {
      delivery_mode: 'TELEGRAM_AUTO',
      telegram_group_id: nextGroupId,
    });
    await respondPanelView(interaction, await buildVariationDetailView(varId, interaction.guild));
    if (v) cartHandler.refreshProductPanel(interaction.client, v.product_id).catch(() => {});
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_var_limit:')) {
    const varId = Number(customId.split(':')[1]);
    const v = salesService.getVariationById(varId);
    if (!v) return true;
    const modal = new ModalBuilder()
      .setCustomId(`panel_modal_var_limit:${varId}`)
      .setTitle('Limite de Vagas — Telegram Auto');
    modal.addComponents(
      makeTextInput({
        customId: 'max_sales',
        label: 'Limite de vendas (vazio = ilimitado)',
        placeholder: 'Ex: 50 (ou deixe vazio)',
        value: v.max_sales ? String(v.max_sales) : '',
      })
    );
    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && customId.startsWith('panel_modal_var_limit:')) {
    const varId = Number(customId.split(':')[1]);
    const raw = interaction.fields.getTextInputValue('max_sales').trim();
    const parsed = raw ? Number(raw) : null;
    const v = salesService.updateVariation(varId, {
      max_sales: Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : null,
    });
    await respondPanelView(interaction, await buildVariationDetailView(varId, interaction.guild));
    if (v) cartHandler.refreshProductPanel(interaction.client, v.product_id).catch(() => {});
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_var_edit:')) {
    const varId = Number(customId.split(':')[1]);
    const v = salesService.getVariationById(varId);
    if (!v) return true;

    const modal = new ModalBuilder().setCustomId(`panel_modal_var_edit:${varId}`).setTitle(`Editar Variação #${varId}`);
    modal.addComponents(
      makeTextInput({ customId: 'name', label: 'Nome da variação', value: v.name, required: true }),
      makeTextInput({ customId: 'price', label: 'Novo preço em reais (ex: 14,90)', value: (v.price_cents / 100).toFixed(2).replace('.', ','), required: true }),
      makeTextInput({ customId: 'description', label: 'Descrição curta (opcional)', value: v.description || '' }),
      makeTextInput({ customId: 'low_stock_alert', label: 'Alerta de estoque mínimo', value: String(v.low_stock_alert ?? 3) })
    );

    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && customId.startsWith('panel_modal_var_edit:')) {
    const varId = Number(customId.split(':')[1]);
    const current = salesService.getVariationById(varId);
    if (!current) return true;

    const rawPrice = interaction.fields.getTextInputValue('price').replace(',', '.');
    const priceCents = Math.round(Number(rawPrice) * 100);
    if (!Number.isFinite(priceCents) || priceCents < 100) {
      await interaction.reply(
        buildStatusPayload({
          type: 'danger',
          title: `${UI_EMOJI.cancel} Preço Inválido`,
          message: 'Informe um preço mínimo de `R$ 1,00`.',
          ephemeral: true,
        })
      );
      return true;
    }

    const varName = interaction.fields.getTextInputValue('name').trim();
    const varDesc = interaction.fields.getTextInputValue('description').trim() || null;
    learnEmojisFromFields(varName, varDesc);

    const alertRaw = Number(interaction.fields.getTextInputValue('low_stock_alert'));
    const updated = salesService.updateVariation(varId, {
      name: varName,
      price_cents: priceCents,
      description: varDesc,
      low_stock_alert: Number.isFinite(alertRaw) && alertRaw >= 0 ? Math.round(alertRaw) : current.low_stock_alert,
    });

    await respondPanelView(interaction, await buildVariationDetailView(varId, interaction.guild));
    cartHandler.refreshProductPanel(interaction.client, updated.product_id).catch(() => {});
    return true;
  }

  if (interaction.isRoleSelectMenu() && customId.startsWith('panel_var_role:')) {
    const varId = Number(customId.split(':')[1]);
    const roleId = interaction.values[0];
    const v = salesService.updateVariation(varId, { role_id: roleId });
    await respondPanelView(interaction, await buildVariationDetailView(varId, interaction.guild));
    if (v) cartHandler.refreshProductPanel(interaction.client, v.product_id).catch(() => {});
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_var_role_clear:')) {
    const varId = Number(customId.split(':')[1]);
    const v = salesService.updateVariation(varId, { role_id: null });
    await respondPanelView(interaction, await buildVariationDetailView(varId, interaction.guild));
    if (v) cartHandler.refreshProductPanel(interaction.client, v.product_id).catch(() => {});
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_var_delete:')) {
    const [, prodId, varId] = customId.split(':');
    salesService.deleteVariation(Number(varId));
    await respondPanelView(interaction, await buildProductDetailViewData(Number(prodId), interaction.guild));
    cartHandler.refreshProductPanel(interaction.client, Number(prodId)).catch(() => {});
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_stock_add:')) {
    const varId = Number(customId.split(':')[1]);
    const modal = new ModalBuilder().setCustomId(`panel_modal_stock_add:${varId}`).setTitle('Abastecer Estoque');
    modal.addComponents(
      makeTextInput({
        customId: 'lines',
        label: 'Cole 1 chave, conta ou link por linha',
        style: TextInputStyle.Paragraph,
        required: true,
      })
    );
    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && customId.startsWith('panel_modal_stock_add:')) {
    const varId = Number(customId.split(':')[1]);
    salesService.addUnitStock(varId, interaction.fields.getTextInputValue('lines'));
    const v = salesService.getVariationById(varId);
    await respondPanelView(interaction, await buildVariationDetailView(varId, interaction.guild));
    if (v) cartHandler.refreshProductPanel(interaction.client, v.product_id).catch(() => {});
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_stock_peek:')) {
    const varId = Number(customId.split(':')[1]);
    const items = salesService.peekAvailableUnitStock(varId, 15);
    const text = items.length ? items.map((i, idx) => `${idx + 1}. ${theme.truncate(i.content, 90)}`).join('\n') : 'Estoque vazio.';
    await interaction.reply(
      buildStatusPayload({
        type: 'neutral',
        title: `${emojis.audit} Amostra do Estoque (até 15)`,
        message: text,
        actionRows: backRow(`panel_var_back:${varId}`),
        ephemeral: true,
      })
    );
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_stock_clear:')) {
    const varId = Number(customId.split(':')[1]);
    const removed = salesService.clearAvailableUnitStock(varId);
    const v = salesService.getVariationById(varId);
    await respondPanelView(interaction, await buildVariationDetailView(varId, interaction.guild));
    if (v) cartHandler.refreshProductPanel(interaction.client, v.product_id).catch(() => {});
    await interaction.followUp(
      buildStatusPayload({
        type: 'warning',
        title: `${emojis.warn} Estoque Limpo`,
        message: `${removed} item(ns) removido(s).`,
        ephemeral: true,
      })
    );
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_stock_fixed:')) {
    const varId = Number(customId.split(':')[1]);
    const v = salesService.getVariationById(varId);
    if (!v) return true;
    const isManual = salesService.getEffectiveDeliveryMode(v) === 'MANUAL';
    const modal = new ModalBuilder()
      .setCustomId(`panel_modal_stock_fixed:${varId}`)
      .setTitle(isManual ? 'Entrega Manual — Mensagem & Vagas' : 'Entrega Fixa');
    modal.addComponents(
      makeTextInput({
        customId: 'fixed_content',
        label: isManual ? 'Instrução após aprovação (vazio = padrão)' : 'Conteúdo/link entregue após pagamento',
        placeholder: isManual ? 'Ex: Envie seu modelo de iPhone aqui que a equipe já vai liberar.' : '',
        style: TextInputStyle.Paragraph,
        value: v.fixed_content || '',
        required: !isManual,
      }),
      makeTextInput({
        customId: 'max_sales',
        label: 'Limite de vagas (vazio = ilimitado)',
        value: v.max_sales ? String(v.max_sales) : '',
      })
    );
    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && customId.startsWith('panel_modal_stock_fixed:')) {
    const varId = Number(customId.split(':')[1]);
    const maxRaw = interaction.fields.getTextInputValue('max_sales').trim();
    const maxSales = maxRaw ? Number(maxRaw) : null;
    const fixedText = interaction.fields.getTextInputValue('fixed_content').trim() || null;
    const v = salesService.updateVariation(varId, {
      fixed_content: fixedText,
      max_sales: Number.isFinite(maxSales) && maxSales > 0 ? maxSales : null,
    });
    await respondPanelView(interaction, await buildVariationDetailView(varId, interaction.guild));
    cartHandler.refreshProductPanel(interaction.client, v.product_id).catch(() => {});
    return true;
  }

  // ---- CUPONS ----
  if (interaction.isButton() && customId === 'panel_coupon_create') {
    await respondPanelView(interaction, await buildCouponCreateView(null, interaction.guild));
    return true;
  }

  if (interaction.isStringSelectMenu() && customId === 'panel_coupon_pick_prod') {
    const picked = interaction.values[0];
    const prodId = picked === 'GLOBAL' ? null : Number(picked);
    await respondPanelView(interaction, await buildCouponCreateView(prodId, interaction.guild));
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_coupon_open_modal:')) {
    const [, type, targetKey] = customId.split(':');
    const isPercent = type === 'PERCENT';
    const modal = new ModalBuilder()
      .setCustomId(`panel_modal_coupon_create:${type}:${targetKey}`)
      .setTitle(isPercent ? 'Cupom — Desconto em %' : 'Cupom — Desconto em R$');

    modal.addComponents(
      makeTextInput({ customId: 'code', label: 'Código do Cupom (ex: WW10)', required: true }),
      makeTextInput({
        customId: 'value',
        label: isPercent ? 'Porcentagem de desconto (1 a 99)' : 'Desconto em reais (ex: 5,00)',
        placeholder: isPercent ? 'Ex: 15' : 'Ex: 5,00',
        required: true,
      }),
      makeTextInput({ customId: 'max_uses', label: 'Máximo de usos (vazio = ilimitado)', placeholder: 'Ex: 50' }),
      makeTextInput({ customId: 'max_uses_per_user', label: 'Usos por cliente (padrão: 1)', value: '1' })
    );
    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && customId.startsWith('panel_modal_coupon_create:')) {
    const [, type, targetKey] = customId.split(':');
    const rawVal = Number(interaction.fields.getTextInputValue('value').replace(',', '.'));
    if (!['PERCENT', 'FIXED'].includes(type) || !Number.isFinite(rawVal) || rawVal <= 0) {
      await interaction.reply(
        buildStatusPayload({
          type: 'danger',
          title: `${UI_EMOJI.cancel} Valor Inválido`,
          message: 'Informe um valor numérico positivo para o desconto.',
          ephemeral: true,
        })
      );
      return true;
    }

    if (type === 'PERCENT' && rawVal > 99) {
      await interaction.reply(
        buildStatusPayload({
          type: 'danger',
          title: `${UI_EMOJI.cancel} Porcentagem Inválida`,
          message: 'O desconto em porcentagem deve ficar entre 1% e 99%.',
          ephemeral: true,
        })
      );
      return true;
    }

    const discountValue = type === 'FIXED' ? Math.round(rawVal * 100) : Math.round(rawVal);
    const maxUsesRaw = interaction.fields.getTextInputValue('max_uses').trim();
    const maxPerUserRaw = interaction.fields.getTextInputValue('max_uses_per_user').trim();
    const productId = targetKey && targetKey !== 'GLOBAL' ? Number(targetKey) : null;

    salesService.createCoupon({
      code: interaction.fields.getTextInputValue('code'),
      discountType: type,
      discountValue,
      maxUses: maxUsesRaw ? Number(maxUsesRaw) : null,
      maxUsesPerUser: maxPerUserRaw ? Math.max(1, Number(maxPerUserRaw)) : 1,
      productId,
    });

    await respondPanelView(interaction, await buildCouponsView(interaction.guild));
    return true;
  }

  if (interaction.isStringSelectMenu() && customId === 'panel_coupon_action') {
    const [op, code] = interaction.values[0].split(':');
    if (op === 'DELETE') salesService.deleteCoupon(code);
    else salesService.toggleCoupon(code);
    await respondPanelView(interaction, await buildCouponsView(interaction.guild));
    return true;
  }

  // ---- TICKETS ----
  if (interaction.isButton() && customId === 'panel_tkt_edit_embed') {
    await respondPanelView(interaction, await buildTicketsView({ mode: 'embed_options', guild: interaction.guild }));
    return true;
  }

  if (interaction.isButton() && customId === 'panel_tkt_edit_embed_modal') {
    const modal = new ModalBuilder().setCustomId('panel_modal_tkt_edit_embed').setTitle('Editar Embed do Ticket');
    modal.addComponents(
      makeTextInput({
        customId: 'title',
        label: 'Título do Painel de Tickets',
        value: getSetting('ticket_panel_title', 'Central de Atendimento'),
        required: true,
      }),
      makeTextInput({
        customId: 'description',
        label: 'Descrição do Painel',
        style: TextInputStyle.Paragraph,
        value: getSetting('ticket_panel_description', 'Selecione abaixo a categoria correspondente ao seu assunto para abrir um tópico privado com a equipe.'),
        required: true,
      }),
      makeTextInput({
        customId: 'banner_url',
        label: 'URL do Banner (opcional)',
        value: getSetting('ticket_panel_banner_url', ''),
      }),
      makeTextInput({
        customId: 'footer',
        label: 'Rodapé (opcional)',
        value: getSetting('ticket_panel_footer', 'Todos os atendimentos são registrados e possuem transcript automático.'),
      })
    );
    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && customId === 'panel_modal_tkt_edit_embed') {
    const title = interaction.fields.getTextInputValue('title').trim();
    const description = interaction.fields.getTextInputValue('description').trim();
    const bannerUrl = interaction.fields.getTextInputValue('banner_url').trim();
    const footer = interaction.fields.getTextInputValue('footer').trim();
    learnEmojisFromFields(title, description, footer);

    setSetting('ticket_panel_title', title);
    setSetting('ticket_panel_description', description);
    setSetting('ticket_panel_banner_url', bannerUrl);
    setSetting('ticket_panel_footer', footer);

    await respondPanelView(interaction, await buildTicketsView({ mode: 'embed_options', guild: interaction.guild }));
    if (typeof ticketService.refreshTicketPanel === 'function') {
      ticketService.refreshTicketPanel(interaction.client).catch(() => {});
    }
    return true;
  }

  if (interaction.isButton() && customId === 'panel_tkt_toggle_cats') {
    const next = !ticketService.getTicketPanelShowCategories();
    setSetting('ticket_panel_show_categories', next ? 'true' : 'false');
    await respondPanelView(interaction, await buildTicketsView({ mode: 'embed_options', guild: interaction.guild }));
    ticketService.refreshTicketPanel(interaction.client).catch(() => {});
    return true;
  }

  if (interaction.isButton() && customId === 'panel_tkt_toggle_hours') {
    const next = !ticketService.getTicketHoursConfig().enabled;
    setSetting('ticket_hours_enabled', next ? 'true' : 'false');
    await respondPanelView(interaction, await buildTicketsView({ mode: 'embed_options', guild: interaction.guild }));
    ticketService.refreshTicketPanel(interaction.client).catch(() => {});
    return true;
  }

  if (interaction.isStringSelectMenu() && customId === 'panel_tkt_set_banner_pos') {
    const pickedPos = interaction.values[0];
    if (BANNER_POSITIONS.includes(pickedPos)) {
      setSetting('ticket_panel_banner_position', pickedPos);
      ticketService.refreshTicketPanel(interaction.client).catch(() => {});
    }
    await respondPanelView(interaction, await buildTicketsView({ mode: 'embed_options', guild: interaction.guild }));
    return true;
  }

  // ---- TICKET ABERTO ----
  if (interaction.isButton() && customId === 'panel_tkt_edit_open') {
    await respondPanelView(interaction, await buildTicketsView({ mode: 'open_ticket', guild: interaction.guild }));
    return true;
  }

  if (interaction.isButton() && customId === 'panel_tkt_open_toggle_how') {
    const next = !ticketService.getTicketOpenShowHowItWorks();
    setSetting('ticket_open_show_how_it_works', next ? 'true' : 'false');
    await respondPanelView(interaction, await buildTicketsView({ mode: 'open_ticket', guild: interaction.guild }));
    return true;
  }

  if (interaction.isButton() && customId === 'panel_tkt_open_toggle_purchase') {
    const next = !ticketService.getTicketOpenDetectPurchase();
    setSetting('ticket_open_detect_purchase', next ? 'true' : 'false');
    await respondPanelView(interaction, await buildTicketsView({ mode: 'open_ticket', guild: interaction.guild }));
    return true;
  }

  if (interaction.isButton() && customId === 'panel_tkt_open_edit_modal') {
    const defaultShield = emojis.shield || '<:escudo:1473536744954662965>';
    const modal = new ModalBuilder()
      .setCustomId('panel_modal_tkt_edit_open')
      .setTitle('Editar Embed do Ticket Aberto');

    modal.addComponents(
      makeTextInput({
        customId: 'title',
        label: 'Título ({ticket_id}, {category}, {store})',
        value: getSetting('ticket_open_title', 'Central de Atendimento'),
        required: true,
      }),
      makeTextInput({
        customId: 'description',
        label: 'Subtítulo / mensagem inicial',
        placeholder: 'Ex: Seu atendimento foi iniciado com sucesso.',
        style: TextInputStyle.Paragraph,
        value: getSetting('ticket_open_description', 'Seu atendimento foi iniciado com sucesso.'),
      }),
      makeTextInput({
        customId: 'banner_url',
        label: 'URL do Banner (opcional)',
        value: getSetting('ticket_open_banner_url', ''),
      }),
      makeTextInput({
        customId: 'footer',
        label: 'Rodapé ({store}, {date})',
        value: getSetting('ticket_open_footer', `${defaultShield} Atendimento oficial {store}. Não compartilhe senhas ou códigos.`),
      })
    );

    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && customId === 'panel_modal_tkt_edit_open') {
    const title = interaction.fields.getTextInputValue('title').trim();
    const description = interaction.fields.getTextInputValue('description').trim();
    const bannerUrl = interaction.fields.getTextInputValue('banner_url').trim();
    const footer = interaction.fields.getTextInputValue('footer').trim();
    learnEmojisFromFields(title, description, footer);

    setSetting('ticket_open_title', title);
    setSetting('ticket_open_description', description);
    setSetting('ticket_open_banner_url', bannerUrl);
    setSetting('ticket_open_footer', footer);

    await respondPanelView(interaction, await buildTicketsView({ mode: 'open_ticket', guild: interaction.guild }));
    return true;
  }

  // ---- HORÁRIOS E EXPEDIENTE ----
  if (interaction.isButton() && customId === 'panel_tkt_hours_menu') {
    await respondPanelView(interaction, await buildTicketHoursView(interaction.guild));
    return true;
  }

  if (interaction.isChannelSelectMenu() && customId === 'panel_tkt_hours_channel') {
    const chId = interaction.values[0];
    setSetting('ticket_hours_announce_channel_id', chId);
    await respondPanelView(interaction, await buildTicketHoursView(interaction.guild));
    return true;
  }

  if (interaction.isButton() && customId === 'panel_tkt_hours_toggle_embed') {
    const next = !ticketService.getTicketHoursConfig().enabled;
    setSetting('ticket_hours_enabled', next ? 'true' : 'false');
    await respondPanelView(interaction, await buildTicketHoursView(interaction.guild));
    ticketService.refreshTicketPanel(interaction.client).catch(() => {});
    return true;
  }

  if (interaction.isButton() && customId === 'panel_tkt_hours_toggle_block') {
    const next = !ticketService.getTicketHoursConfig().blockOutside;
    setSetting('ticket_hours_block_outside', next ? 'true' : 'false');
    await respondPanelView(interaction, await buildTicketHoursView(interaction.guild));
    return true;
  }

  if (interaction.isButton() && customId === 'panel_tkt_hours_toggle_announce') {
    const next = !ticketService.getTicketHoursConfig().announceEnabled;
    setSetting('ticket_hours_announce_enabled', next ? 'true' : 'false');
    if (next) {
      ticketService.syncTicketScheduleAnnouncement(interaction.client, { force: false }).catch(() => {});
    }
    await respondPanelView(interaction, await buildTicketHoursView(interaction.guild));
    return true;
  }

  if (interaction.isButton() && customId === 'panel_tkt_hours_post_now') {
    await replyLoading(interaction, 'Postando aviso de expediente...');
    try {
      const res = await ticketService.syncTicketScheduleAnnouncement(interaction.client, { force: true });
      const label = res?.state === 'ONLINE' ? 'Atendimento Online' : 'Atendimento Indisponível';
      const url = buildDiscordLink(interaction.guildId, res?.channelId, res?.messageId);
      await finishLoading(
        interaction,
        buildStatusPayload({
          type: 'success',
          title: `${UI_EMOJI.ok} Aviso Postado`,
          message: `Aviso **${label}** enviado em <#${res.channelId}> (o aviso anterior foi removido).`,
          actionRows: backWithRedirectRow('panel_tkt_hours_menu', url, 'Ir para o aviso'),
          ephemeral: true,
        })
      );
    } catch (err) {
      await finishLoading(
        interaction,
        buildStatusPayload({
          type: 'warning',
          title: `${emojis.warn} Falha ao Postar Aviso`,
          message: translateError(err),
          actionRows: backRow('panel_tkt_hours_menu'),
          ephemeral: true,
        })
      );
    }
    return true;
  }

  if (interaction.isButton() && customId === 'panel_tkt_hours_edit_modal') {
    const cfg = ticketService.getTicketHoursConfig();
    const modal = new ModalBuilder()
      .setCustomId('panel_modal_tkt_hours_edit')
      .setTitle('Configurar Horários de Atendimento');

    modal.addComponents(
      makeTextInput({ customId: 'start', label: 'Início Seg a Sex (ex: 10:00)', placeholder: '10:00', value: cfg.start, required: true }),
      makeTextInput({ customId: 'end', label: 'Fim Seg a Sex (ex: 20:00)', placeholder: '20:00', value: cfg.end, required: true }),
      makeTextInput({ customId: 'weekend', label: 'Finais de semana', placeholder: 'Horario Indefinido ou 12:00 ~ 18:00', value: cfg.weekend, required: true })
    );

    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && customId === 'panel_modal_tkt_hours_edit') {
    const startNorm = normalizeClockInput(interaction.fields.getTextInputValue('start'), null);
    const endNorm = normalizeClockInput(interaction.fields.getTextInputValue('end'), null);
    const weekendText = interaction.fields.getTextInputValue('weekend').trim() || 'Horario Indefinido';

    if (!startNorm || !endNorm) {
      await interaction.reply(
        buildStatusPayload({
          type: 'danger',
          title: `${UI_EMOJI.cancel} Horário Inválido`,
          message: 'Informe horários válidos no formato `HH:MM` (exemplo: `10:00` e `20:00`).',
          ephemeral: true,
        })
      );
      return true;
    }

    setSetting('ticket_hours_start', startNorm);
    setSetting('ticket_hours_end', endNorm);
    setSetting('ticket_hours_weekend', weekendText);

    await respondPanelView(interaction, await buildTicketHoursView(interaction.guild));
    ticketService.refreshTicketPanel(interaction.client).catch(() => {});
    return true;
  }

  // ---- CATEGORIAS DE TICKET ----
  if (interaction.isButton() && customId === 'panel_tkt_manage_cats') {
    await respondPanelView(interaction, await buildTicketsView({ mode: 'cats', guild: interaction.guild }));
    return true;
  }

  if (interaction.isButton() && customId === 'panel_tkt_sync') {
    await replyLoading(interaction, 'Sincronizando painel de tickets...');
    try {
      const synced = await ticketService.refreshTicketPanel(interaction.client, { strict: true });
      const url = buildDiscordLink(interaction.guildId, synced?.channelId, synced?.messageId);
      await finishLoading(
        interaction,
        buildStatusPayload({
          type: 'success',
          title: `${UI_EMOJI.ok} Painel Sincronizado`,
          message: `Embed de tickets atualizada em <#${synced.channelId}>.`,
          actionRows: backWithRedirectRow('panel_nav:tickets', url, 'Ir para o painel'),
          ephemeral: true,
        })
      );
    } catch (err) {
      await finishLoading(
        interaction,
        buildStatusPayload({
          type: 'warning',
          title: `${emojis.warn} Falha ao Sincronizar`,
          message: translateError(err),
          actionRows: backRow('panel_nav:tickets'),
          ephemeral: true,
        })
      );
    }
    return true;
  }

  if (interaction.isButton() && customId === 'panel_tkt_publish') {
    await respondPanelView(
      interaction,
      await buildTicketPublishSelectView(interaction.channelId, interaction.guild)
    );
    return true;
  }

  if (interaction.isChannelSelectMenu() && customId === 'panel_sel_tkt_publish') {
    const chId = interaction.values[0];
    const sentMsg = await ticketService.publishTicketPanel(interaction.client, chId);
    const url = buildDiscordLink(interaction.guildId, chId, sentMsg?.id);
    await respondPanelView(interaction, await buildTicketsView({ guild: interaction.guild }));
    await interaction.followUp(
      buildStatusPayload({
        type: 'success',
        title: `${UI_EMOJI.ok} Painel Publicado`,
        message: `Painel de tickets enviado em <#${chId}>.`,
        actionRows: backWithRedirectRow('panel_nav:tickets', url, 'Ir para o painel'),
        ephemeral: true,
      })
    );
    return true;
  }

  if (interaction.isButton() && customId === 'panel_tkt_publish_here') {
    const chId = interaction.channelId;
    const sentMsg = await ticketService.publishTicketPanel(interaction.client, chId);
    const url = buildDiscordLink(interaction.guildId, chId, sentMsg?.id);
    await respondPanelView(interaction, await buildTicketsView({ guild: interaction.guild }));
    await interaction.followUp(
      buildStatusPayload({
        type: 'success',
        title: `${UI_EMOJI.ok} Painel Publicado`,
        message: `Painel de tickets enviado em <#${chId}>.`,
        actionRows: backWithRedirectRow('panel_nav:tickets', url, 'Ir para o painel'),
        ephemeral: true,
      })
    );
    return true;
  }

  if (interaction.isButton() && customId === 'panel_tkt_add_cat') {
    const modal = new ModalBuilder().setCustomId('panel_modal_tkt_add_cat').setTitle('Nova Categoria de Ticket');
    modal.addComponents(
      makeTextInput({ customId: 'label', label: 'Nome exibido no menu', required: true }),
      makeTextInput({ customId: 'description', label: 'Descrição curta', required: true }),
      makeTextInput({ customId: 'emoji', label: 'Emoji da categoria (opcional)', placeholder: '<:nome:id>, :nome: ou emoji do teclado' })
    );
    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && customId === 'panel_modal_tkt_add_cat') {
    const label = interaction.fields.getTextInputValue('label');
    const description = interaction.fields.getTextInputValue('description');
    const emoji = interaction.fields.getTextInputValue('emoji').trim();
    learnEmojisFromFields(label, description, emoji);

    ticketService.upsertTicketCategory({ label, description, emoji });
    await respondPanelView(interaction, await buildTicketsView({ mode: 'cats', guild: interaction.guild }));
    ticketService.refreshTicketPanel(interaction.client).catch(() => {});
    return true;
  }

  if (interaction.isStringSelectMenu() && customId === 'panel_tkt_cat_pick_edit') {
    const key = interaction.values[0];
    const cat = ticketService.getTicketCategories().find((c) => c.key === key);
    if (!cat) {
      await interaction.reply(
        buildStatusPayload({
          type: 'warning',
          title: `${emojis.warn} Categoria Não Encontrada`,
          message: 'Essa categoria não existe mais.',
          ephemeral: true,
        })
      );
      return true;
    }

    const modal = new ModalBuilder()
      .setCustomId(`panel_modal_tkt_edit_cat:${cat.key}`)
      .setTitle('Editar Categoria');
    modal.addComponents(
      makeTextInput({ customId: 'label', label: 'Nome exibido no menu', value: cat.label, required: true }),
      makeTextInput({ customId: 'description', label: 'Descrição curta', value: cat.description || '', required: true }),
      makeTextInput({ customId: 'emoji', label: 'Emoji da categoria (opcional)', placeholder: '<:nome:id>, :nome: ou vazio', value: cat.emoji || '' })
    );
    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && customId.startsWith('panel_modal_tkt_edit_cat:')) {
    const key = customId.split(':')[1];
    const label = interaction.fields.getTextInputValue('label');
    const description = interaction.fields.getTextInputValue('description');
    const emoji = interaction.fields.getTextInputValue('emoji').trim();
    learnEmojisFromFields(label, description, emoji);

    ticketService.upsertTicketCategory({ key, label, description, emoji });
    await respondPanelView(interaction, await buildTicketsView({ mode: 'cats', guild: interaction.guild }));
    ticketService.refreshTicketPanel(interaction.client).catch(() => {});
    return true;
  }

  if (interaction.isStringSelectMenu() && customId === 'panel_tkt_cat_pick_delete') {
    const key = interaction.values[0];
    ticketService.removeTicketCategoryByKey(key);
    await respondPanelView(interaction, await buildTicketsView({ mode: 'cats', guild: interaction.guild }));
    ticketService.refreshTicketPanel(interaction.client).catch(() => {});
    return true;
  }

  // ---- CONFIGURACOES ----
  if (interaction.isButton() && customId === 'panel_ch_cats') {
    await respondPanelView(interaction, await buildChannelsMainSelectView(interaction.guild));
    return true;
  }

  if (interaction.isButton() && customId === 'panel_ch_logs2') {
    await respondPanelView(interaction, await buildChannelsLogs2SelectView(interaction.guild));
    return true;
  }

  if (interaction.isChannelSelectMenu() && customId.startsWith('panel_ch_set:')) {
    const [, screen, settingKey] = customId.split(':');
    const selectedId = interaction.values[0];
    setSetting(settingKey, selectedId);
    const nextView =
      screen === 'logs2'
        ? await buildChannelsLogs2SelectView(interaction.guild)
        : await buildChannelsMainSelectView(interaction.guild);
    await respondPanelView(interaction, nextView);
    return true;
  }

  if (interaction.isButton() && customId === 'panel_ch_auto_create') {
    await replyLoading(interaction, 'Criando categorias e canais de logs (📑)...');
    try {
      const summary = await autoCreateServerChannels(interaction.guild);
      await finishLoading(
        interaction,
        buildStatusPayload({
          type: 'success',
          title: `${UI_EMOJI.ok} Canais Criados`,
          message: summary.join('\n'),
          actionRows: backRow('panel_nav:config'),
          ephemeral: true,
        })
      );
    } catch (err) {
      await finishLoading(
        interaction,
        buildStatusPayload({
          type: 'danger',
          title: `${UI_EMOJI.cancel} Erro ao Criar Canais`,
          message: translateError(err),
          actionRows: backRow('panel_nav:config'),
          ephemeral: true,
        })
      );
    }
    return true;
  }

  if (interaction.isButton() && customId === 'panel_ch_roles') {
    await respondPanelView(interaction, await buildRolesSelectView(interaction.guild));
    return true;
  }

  if (interaction.isRoleSelectMenu() && customId.startsWith('panel_sel_roles:')) {
    const target = customId.split(':')[1];
    const roleIds = interaction.values;
    if (target === 'staff') setSetting('staff_role_ids', roleIds);
    else if (target === 'admin') setSetting('admin_role_ids', roleIds);
    await respondPanelView(interaction, await buildRolesSelectView(interaction.guild));
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_clear_roles:')) {
    const target = customId.split(':')[1];
    if (target === 'staff') setSetting('staff_role_ids', []);
    else if (target === 'admin') setSetting('admin_role_ids', []);
    await respondPanelView(interaction, await buildRolesSelectView(interaction.guild));
    return true;
  }

  if (interaction.isButton() && customId === 'panel_rule_toggle_email') {
    const current = getSettingBool('require_email', false);
    setSetting('require_email', current ? 'false' : 'true');
    await respondPanelView(interaction, await buildConfigView(interaction.guild));
    return true;
  }

  if (interaction.isButton() && customId === 'panel_rule_edit') {
    const modal = new ModalBuilder().setCustomId('panel_modal_rule_edit').setTitle('Editar Nome e Tempos');
    modal.addComponents(
      makeTextInput({ customId: 'store_name', label: 'Nome da Loja', value: getSetting('store_name', 'WW SENSI'), required: true }),
      makeTextInput({ customId: 'pix_expiration_minutes', label: 'Expiração do Pix (minutos)', value: String(getSettingNumber('pix_expiration_minutes', 15)), required: true }),
      makeTextInput({ customId: 'cart_close_after_delivery_minutes', label: 'Fechar carrinho pós-entrega (min)', value: String(getSettingNumber('cart_close_after_delivery_minutes', 10)), required: true }),
      makeTextInput({ customId: 'min_account_age_days', label: 'Idade mínima da conta (dias)', value: String(getSettingNumber('min_account_age_days', 7)), required: true }),
      makeTextInput({ customId: 'ticket_inactivity_hours', label: 'Inatividade de ticket (horas)', value: String(getSettingNumber('ticket_inactivity_hours', 24)), required: true })
    );
    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && customId === 'panel_modal_rule_edit') {
    setSetting('store_name', interaction.fields.getTextInputValue('store_name').trim());
    for (const k of ['pix_expiration_minutes', 'cart_close_after_delivery_minutes', 'min_account_age_days', 'ticket_inactivity_hours']) {
      const n = Number(interaction.fields.getTextInputValue(k));
      if (Number.isFinite(n) && n >= 0) setSetting(k, String(Math.round(n)));
    }
    await respondPanelView(interaction, await buildConfigView(interaction.guild));
    return true;
  }

  // ---- BACKUP MANUAL ----
  if (interaction.isButton() && customId === 'panel_backup_now') {
    await replyLoading(interaction, 'Gerando backup do banco de dados...');
    const file = await runBackupNow('manual');
    await finishLoading(
      interaction,
      buildStatusPayload({
        type: 'success',
        title: `${emojis.audit} Backup Concluído`,
        message: `**Arquivo:** ${path.basename(file)}`,
        actionRows: backRow('panel_nav:status'),
        ephemeral: true,
      })
    );
    return true;
  }

  return false;
}

module.exports = {
  buildHomeView,
  buildHomeViewAsync,
  handlePanelInteraction,
};