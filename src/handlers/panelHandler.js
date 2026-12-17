const fs = require('fs');
const path = require('path');
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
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
const { ensureAdmin } = require('../utils/permissions');
const { translateError } = require('../utils/errorTranslator');
const gatewayManager = require('../gateways/gatewayManager');
const salesService = require('../modules/salesService');
const cartHandler = require('../modules/cartHandler');
const ticketService = require('../modules/ticketService');
const customizerService = require('../modules/customizerService');
const modService = require('../modules/modService');
const testHandler = require('./testHandler');
const { runBackupNow } = require('../jobs/autoBackup');

const UI_EMOJI = {
  get ok() {
    return emojis.publish || emojis.check || '<:v_:1543470056304807938>';
  },
  get edit() {
    return emojis.edit || '<:lapis:1582899627244523620>';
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
    return emojis.error || '<:negative:1539069715413078106>';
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

function makeButton({ customId, label, style = ButtonStyle.Secondary, emoji = null, disabled = false }) {
  const btn = new ButtonBuilder().setCustomId(customId).setLabel(label).setStyle(style);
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

function pairRows(buttons) {
  const list = buttons.filter(Boolean);
  const rows = [];
  for (let i = 0; i < list.length; i += 2) {
    rows.push(new ActionRowBuilder().addComponents(list.slice(i, i + 2)));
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

  let logsCategory = guild.channels.cache.find(
    (c) => c.type === ChannelType.GuildCategory && c.name === '📁・LOGS WW BOT'
  );
  if (!logsCategory) {
    logsCategory = await guild.channels.create({
      name: '📁・LOGS WW BOT',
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

// -------------------- VIEWS DO PAINEL (SELECT MENUS -> 2 BOTOES POR LINHA) --------------------

function buildHomeView() {
  const db = getDb();
  const storeName = getSetting('store_name', 'WW SENSI');
  const activeGw = gatewayManager.getActiveGatewayName();
  const rawFallback = gatewayManager.getFallbackGatewayName();
  const fallbackGw = rawFallback && rawFallback !== activeGw ? rawFallback : '';
  const requireEmail = getSettingBool('require_email', false);

  const productsCount = db.prepare('SELECT COUNT(*) AS cnt FROM products WHERE is_active = 1').get().cnt;
  const couponsCount = db.prepare('SELECT COUNT(*) AS cnt FROM coupons WHERE is_active = 1').get().cnt;
  const todayRevenue = db
    .prepare(
      "SELECT COALESCE(SUM(amount_net_cents), 0) AS total, COUNT(*) AS cnt FROM orders WHERE status IN ('PAID', 'DELIVERED') AND date(paid_at) = date('now')"
    )
    .get();

  const overview = [
    `**Loja:** ${storeName}`,
    `**Banco Ativo:** ${gatewayManager.getGatewayLabel(activeGw)}${fallbackGw ? ` • Fallback: ${gatewayManager.getGatewayLabel(fallbackGw)}` : ''}`,
    `**E-mail no Pix:** ${requireEmail ? 'Ativado' : 'Desativado'}`,
    `**E-commerce:** ${productsCount} produto(s) • ${couponsCount} cupom(ns)`,
    `**Vendas Hoje:** \`${theme.formatCurrency(todayRevenue.total)}\` (${todayRevenue.cnt} pedido(s))`,
  ].join('\n');

  const outsideRows = pairRows([
    makeButton({ customId: 'panel_nav:ecommerce', label: 'E-commerce', emoji: emojis.store, style: ButtonStyle.Success }),
    makeButton({ customId: 'panel_nav:tickets', label: 'Tickets', emoji: emojis.tickets, style: ButtonStyle.Success }),
    makeButton({ customId: 'panel_nav:bank', label: 'Banco', emoji: emojis.gateways, style: ButtonStyle.Primary }),
    makeButton({ customId: 'panel_nav:mod', label: 'Moderador', emoji: UI_EMOJI.mod, style: ButtonStyle.Primary }),
    makeButton({ customId: 'panel_nav:status', label: 'Status', emoji: emojis.ranking, style: ButtonStyle.Secondary }),
    makeButton({ customId: 'panel_nav:config', label: 'Configurações', emoji: UI_EMOJI.config, style: ButtonStyle.Secondary }),
    makeButton({ customId: 'panel_nav:customizar', label: 'Customizar', emoji: UI_EMOJI.edit, style: ButtonStyle.Secondary }),
    makeButton({ customId: 'panel_nav:test', label: 'Testar', emoji: emojis.audit, style: ButtonStyle.Secondary }),
  ]);

  const container = createContainer({
    color: customizerService.getAccentColor('global', null),
    title: `${emojis.store} Painel — ${storeName}`,
    sections: [overview],
    footer: `Volume ${paths.dataDir}`,
  });

  return withOutsideRows(container, outsideRows);
}

function buildBankView() {
  const list = gatewayManager.listConfiguredGateways();
  const active = gatewayManager.getActiveGatewayName();
  const rawFallback = gatewayManager.getFallbackGatewayName();
  const fallback = rawFallback && rawFallback !== active ? rawFallback : '';

  const lines = list
    .map((g) => {
      const tags = [];
      if (g.name === active) tags.push('Ativo');
      if (g.name === fallback) tags.push('Fallback');
      const status = g.configured ? 'Configurado' : 'Pendente';
      const suffix = tags.length ? ` • ${tags.join(' / ')}` : '';
      return `${emojis.arrow} **${g.label}** — ${status}${suffix}`;
    })
    .join('\n');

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

  const container = createContainer({
    color: customizerService.getAccentColor('global', null),
    title: `${emojis.gateways} Banco — Gateways Pix`,
    sections: [lines],
    footer: 'Credenciais criptografadas em AES-256-GCM.',
  });

  return withOutsideRows(container, [
    new ActionRowBuilder().addComponents(configSelect),
    new ActionRowBuilder().addComponents(activeSelect),
    new ActionRowBuilder().addComponents(fallbackSelect),
    ...pairRows([
      makeButton({ customId: 'panel_gw_test', label: 'Testar Conexão', emoji: UI_EMOJI.ok, style: ButtonStyle.Success }),
      makeButton({ customId: 'panel_gw_webhooks', label: 'Webhooks', emoji: emojis.link, style: ButtonStyle.Primary }),
      makeBackButton('panel_nav:home'),
    ]),
  ]);
}

function buildEcommerceView() {
  const products = salesService.listProducts(true);
  const coupons = salesService.listCoupons();
  const activeCoupons = coupons.filter((c) => c.is_active).length;

  const summary = products.length
    ? products
        .slice(0, 15)
        .map((p) => {
          const full = salesService.getProductWithVariations(p.id);
          const pub = p.panel_channel_id ? 'Publicado' : 'Rascunho';
          return `${emojis.arrow} **#${p.id} ${theme.truncate(p.name, 30)}** — ${full.variations.length} var. • ${pub}`;
        })
        .join('\n')
    : 'Nenhum produto cadastrado. Clique em **Novo Produto** abaixo.';

  const outsideRows = [];

  if (products.length > 0) {
    const select = new StringSelectMenuBuilder()
      .setCustomId('panel_prod_manage')
      .setPlaceholder('Selecionar produto para gerenciar')
      .addOptions(
        products.slice(0, 25).map((p) => {
          const opt = new StringSelectMenuOptionBuilder()
            .setLabel(theme.truncate(`#${p.id} — ${p.name}`, 95))
            .setDescription(theme.truncate(p.description, 95))
            .setValue(String(p.id));
          const em = safeEmoji(emojis.products);
          if (em) opt.setEmoji(em);
          return opt;
        })
      );
    outsideRows.push(new ActionRowBuilder().addComponents(select));
  }

  outsideRows.push(
    ...pairRows([
      makeButton({ customId: 'panel_prod_create', label: 'Novo Produto', emoji: emojis.order, style: ButtonStyle.Success }),
      makeButton({ customId: 'panel_nav:coupons', label: 'Cupons', emoji: emojis.coupons, style: ButtonStyle.Primary }),
      makeBackButton('panel_nav:home'),
    ])
  );

  const container = createContainer({
    color: customizerService.getAccentColor('product_panel', null),
    title: `${emojis.store} E-commerce`,
    sections: [summary],
    footer: `${products.length} produto(s) ativo(s) • ${activeCoupons} cupom(ns) ativo(s)`,
  });

  return withOutsideRows(container, outsideRows);
}

function buildProductDetailView(productId) {
  ensureProductCartDescriptionColumn();
  const product = salesService.getProductWithVariations(productId);
  if (!product || !product.is_active) return buildEcommerceView();

  const isPublished = Boolean(product.panel_channel_id && product.panel_message_id);
  const autoDeliveryOn =
    product.auto_delivery === undefined || product.auto_delivery === null
      ? true
      : Boolean(product.auto_delivery);

  const metaLine = [
    `-# **Produto #${product.id}** • Vitrine: ${product.panel_channel_id ? `<#${product.panel_channel_id}>` : 'Rascunho'} • Variações: **${product.variations.length}**`,
    `-# Entrega Auto: **${autoDeliveryOn ? 'ON' : 'OFF'}** • Cor Lateral: ${product.accent_color ? `\`${product.accent_color}\`` : 'Padrão'}`,
  ].join('\n');

  let previewContainer;
  if (typeof cartHandler.buildProductPanelContainer === 'function') {
    previewContainer = cartHandler.buildProductPanelContainer(product, { preview: true });
    previewContainer
      .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(metaLine));
  } else {
    previewContainer = createContainer({
      color: customizerService.getAccentColor('product_panel', null),
      title: `${emojis.products} Produto #${product.id} — ${product.name}`,
      sections: [metaLine],
    });
  }

  const outsideRows = [];
  if (product.variations.length > 0) {
    const varSelect = new StringSelectMenuBuilder()
      .setCustomId(`panel_var_manage:${product.id}`)
      .setPlaceholder('Gerenciar variação (preço, estoque, cargo)')
      .addOptions(
        product.variations.slice(0, 25).map((v) => {
          const opt = new StringSelectMenuOptionBuilder()
            .setLabel(theme.truncate(`#${v.id} ${v.name} — ${theme.formatCurrency(v.price_cents)}`, 95))
            .setDescription(theme.truncate(`${v.stock_type} | ${v.stock.label}`, 95))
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
      makeButton({ customId: `panel_var_create:${product.id}`, label: 'Nova Variação', emoji: emojis.order, style: ButtonStyle.Success }),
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
        emoji: emojis.delivered,
        style: autoDeliveryOn ? ButtonStyle.Success : ButtonStyle.Secondary,
      }),
      makeCancelButton(`panel_prod_delete:${product.id}`, 'Excluir Produto'),
      makeBackButton('panel_nav:ecommerce'),
    ])
  );

  return withOutsideRows(previewContainer, outsideRows);
}

function buildProductPublishSelectView(productId, currentChannelId) {
  const product = salesService.getProductWithVariations(productId);
  if (!product) return buildEcommerceView();

  const desc = `Selecione o canal onde a vitrine de **${product.name}** será publicada.\nCanal atual: <#${currentChannelId}>`;

  const channelSelect = new ChannelSelectMenuBuilder()
    .setCustomId(`panel_sel_prod_publish:${product.id}`)
    .setPlaceholder('Selecionar canal da vitrine')
    .setChannelTypes([ChannelType.GuildText, ChannelType.GuildAnnouncement]);

  const container = createContainer({
    color: customizerService.getAccentColor('product_panel', null),
    title: `${UI_EMOJI.ok} Publicar — ${product.name}`,
    sections: [desc],
  });

  return withOutsideRows(container, [
    new ActionRowBuilder().addComponents(channelSelect),
    ...pairRows([
      makeButton({ customId: `panel_prod_publish_here:${product.id}`, label: 'Publicar Aqui', emoji: UI_EMOJI.ok, style: ButtonStyle.Success }),
      makeBackButton(`panel_prod_back:${product.id}`),
    ]),
  ]);
}

function buildVariationDetailView(variationId) {
  const v = salesService.getVariationById(variationId);
  if (!v || !v.is_active) return buildEcommerceView();

  const infoText = [
    `**Variação:** #${v.id} ${v.name}`,
    `**Preço:** \`${theme.formatCurrency(v.price_cents)}\``,
    `**Tipo de Estoque:** ${v.stock_type}`,
    `**Disponível:** ${v.stock.label} • **Vendidos:** ${v.sold_count || 0}`,
    `**Alerta Mínimo:** ${v.low_stock_alert}`,
    `**Cargo Automático:** ${v.role_id ? `<@&${v.role_id}>` : 'Nenhum'}`,
    `**Descrição:** ${v.description || 'Nenhuma'}`,
  ].join('\n');

  const sections = [infoText];

  if (v.stock_type === 'FIXO') {
    sections.push(`**Entrega Fixa**\n${theme.truncate(v.fixed_content || '(Vazio)', 600)}`);
  }

  const roleSelect = new RoleSelectMenuBuilder()
    .setCustomId(`panel_var_role:${v.id}`)
    .setPlaceholder('Selecionar cargo automático (opcional)')
    .setMinValues(1)
    .setMaxValues(1);

  const buttons =
    v.stock_type === 'UNITARIO'
      ? [
          makeButton({ customId: `panel_stock_add:${v.id}`, label: 'Abastecer', emoji: emojis.stock, style: ButtonStyle.Success }),
          makeButton({ customId: `panel_stock_peek:${v.id}`, label: 'Ver Estoque', emoji: emojis.audit, style: ButtonStyle.Secondary }),
          makeButton({ customId: `panel_var_edit:${v.id}`, label: 'Editar Preço', emoji: UI_EMOJI.edit, style: ButtonStyle.Primary }),
          makeCancelButton(`panel_stock_clear:${v.id}`, 'Limpar Estoque'),
          makeButton({ customId: `panel_var_role_clear:${v.id}`, label: 'Remover Cargo', emoji: emojis.roles, style: ButtonStyle.Secondary, disabled: !v.role_id }),
          makeCancelButton(`panel_var_delete:${v.product_id}:${v.id}`, 'Excluir Variação'),
          makeBackButton(`panel_prod_back:${v.product_id}`),
        ]
      : [
          makeButton({ customId: `panel_stock_fixed:${v.id}`, label: 'Editar Entrega Fixa', emoji: UI_EMOJI.edit, style: ButtonStyle.Success }),
          makeButton({ customId: `panel_var_edit:${v.id}`, label: 'Editar Preço', emoji: UI_EMOJI.edit, style: ButtonStyle.Primary }),
          makeButton({ customId: `panel_var_role_clear:${v.id}`, label: 'Remover Cargo', emoji: emojis.roles, style: ButtonStyle.Secondary, disabled: !v.role_id }),
          makeCancelButton(`panel_var_delete:${v.product_id}:${v.id}`, 'Excluir Variação'),
          makeBackButton(`panel_prod_back:${v.product_id}`),
        ];

  const container = createContainer({
    color: customizerService.getAccentColor('product_panel', null),
    title: `${emojis.stock} Variação — ${v.name}`,
    sections,
    footer: `Produto #${v.product_id} | Alterações sincronizam automaticamente.`,
  });

  return withOutsideRows(container, [
    new ActionRowBuilder().addComponents(roleSelect),
    ...pairRows(buttons),
  ]);
}

function buildCouponsView() {
  const coupons = salesService.listCoupons();
  const productsMap = new Map(salesService.listProducts(false).map((p) => [Number(p.id), p.name]));

  const text = coupons.length
    ? coupons
        .slice(0, 15)
        .map((c) => {
          const val =
            c.discount_type === 'PERCENT'
              ? `${c.discount_value}%`
              : `\`${theme.formatCurrency(c.discount_value)}\``;
          const scope = c.product_id ? productsMap.get(Number(c.product_id)) || `Produto #${c.product_id}` : 'Global';
          return `${emojis.arrow} **${c.code}** — ${val} • ${scope} • Usos: ${c.uses_count}/${c.max_uses || '∞'} • ${c.is_active ? 'Ativo' : 'Inativo'}`;
        })
        .join('\n')
    : 'Nenhum cupom cadastrado.';

  const outsideRows = [];
  if (coupons.length > 0) {
    const toggleSel = new StringSelectMenuBuilder()
      .setCustomId('panel_coupon_action')
      .setPlaceholder('Ativar, desativar ou excluir cupom')
      .addOptions(
        coupons.slice(0, 12).flatMap((c) => {
          const optToggle = new StringSelectMenuOptionBuilder()
            .setLabel(theme.truncate(`${c.is_active ? 'Desativar' : 'Ativar'} ${c.code}`, 95))
            .setValue(`TOGGLE:${c.code}`);
          const emCoupon = safeEmoji(emojis.coupons);
          if (emCoupon) optToggle.setEmoji(emCoupon);

          const optDel = new StringSelectMenuOptionBuilder()
            .setLabel(theme.truncate(`Excluir ${c.code}`, 95))
            .setValue(`DELETE:${c.code}`);
          const emErr = safeEmoji(emojis.error);
          if (emErr) optDel.setEmoji(emErr);

          return [optToggle, optDel];
        })
      );
    outsideRows.push(new ActionRowBuilder().addComponents(toggleSel));
  }

  outsideRows.push(
    ...pairRows([
      makeButton({ customId: 'panel_coupon_create', label: 'Novo Cupom', emoji: emojis.coupons, style: ButtonStyle.Success }),
      makeBackButton('panel_nav:ecommerce'),
    ])
  );

  const container = createContainer({
    color: customizerService.getAccentColor('global', null),
    title: `${emojis.coupons} Cupons — E-commerce`,
    sections: [text],
  });

  return withOutsideRows(container, outsideRows);
}

function buildCouponCreateView(selectedProductId = null) {
  const products = salesService.listProducts(true);
  const selectedProd = selectedProductId
    ? products.find((p) => Number(p.id) === Number(selectedProductId))
    : null;

  const targetKey = selectedProd ? String(selectedProd.id) : 'GLOBAL';

  const infoText = [
    '**Passo 1:** Selecione abaixo em qual produto o cupom será válido (ou deixe em **Todos os Produtos**).',
    '**Passo 2:** Escolha se o desconto será em **Porcentagem (%)** ou **Valor Fixo (R$)**.',
    '',
    `**Validade selecionada:** ${selectedProd ? selectedProd.name : 'Todos os Produtos (Global)'}`,
  ].join('\n');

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

  const container = createContainer({
    color: customizerService.getAccentColor('global', null),
    title: `${emojis.coupons} Novo Cupom de Desconto`,
    sections: [infoText],
  });

  return withOutsideRows(container, [
    new ActionRowBuilder().addComponents(prodSelect),
    ...pairRows([
      makeButton({ customId: `panel_coupon_open_modal:PERCENT:${targetKey}`, label: 'Desconto em %', emoji: emojis.coupons, style: ButtonStyle.Success }),
      makeButton({ customId: `panel_coupon_open_modal:FIXED:${targetKey}`, label: 'Desconto em R$', emoji: emojis.price, style: ButtonStyle.Primary }),
      makeBackButton('panel_nav:coupons'),
    ]),
  ]);
}

function buildTicketHoursView() {
  const cfg = ticketService.getTicketHoursConfig();
  const hoursPreview = ticketService.buildTicketHoursBlock();

  const statusLines = [
    `**Exibir na Embed:** ${cfg.enabled ? 'Ativado' : 'Desativado'}`,
    `**Expediente (Seg a Sex):** \`${cfg.start}\` às \`${cfg.end}\` *(Horário de Brasília)*`,
    `**Finais de Semana:** \`${cfg.weekend}\``,
    `**Fora do Horário:** ${cfg.blockOutside ? 'Bloquear abertura de tickets' : 'Permitir abertura normalmente'}`,
    `**Avisos Automáticos:** ${cfg.announceEnabled ? 'Ativado' : 'Desativado'}`,
    `**Canal de Avisos:** ${cfg.announceChannelId ? `<#${cfg.announceChannelId}>` : 'Não definido'}`,
  ].join('\n');

  const channelSelect = new ChannelSelectMenuBuilder()
    .setCustomId('panel_tkt_hours_channel')
    .setPlaceholder('Selecionar canal de anúncios (Online / Indisponível)')
    .setChannelTypes([ChannelType.GuildText, ChannelType.GuildAnnouncement]);

  const container = createContainer({
    color: customizerService.getAccentColor('ticket_panel', null),
    title: `${UI_EMOJI.clock} Horários e Expediente`,
    sections: [statusLines, `**Prévia na Embed**\n${hoursPreview}`],
    footer: 'Quando o expediente vira, o bot apaga o aviso anterior e posta um novo.',
  });

  return withOutsideRows(container, [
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
        emoji: cfg.blockOutside ? emojis.error : UI_EMOJI.ok,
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
  ]);
}

function buildTicketsView(options = {}) {
  const mode = typeof options === 'string' ? options : options?.mode || null;
  const categories = ticketService.getTicketCategories();
  const panelCh = getSetting('ticket_panel_channel_id', '');
  const panelMsg = getSetting('ticket_panel_message_id', '');
  const bannerPos = ticketService.getTicketPanelBannerPosition();
  const showCategories = ticketService.getTicketPanelShowCategories();
  const hoursCfg = ticketService.getTicketHoursConfig();

  if (mode === 'hours') {
    return buildTicketHoursView();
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
            const em = (c.emoji ? safeEmoji(c.emoji) : undefined) || safeEmoji(emojis.tickets);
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
            const em = safeEmoji(emojis.error);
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
        makeButton({ customId: 'panel_tkt_add_cat', label: '+ Nova Categoria', emoji: emojis.plus, style: ButtonStyle.Success }),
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

function buildTicketPublishSelectView(currentChannelId) {
  const desc = `Selecione o canal para enviar o **Painel de Tickets**.\nCanal atual: <#${currentChannelId}>`;

  const channelSelect = new ChannelSelectMenuBuilder()
    .setCustomId('panel_sel_tkt_publish')
    .setPlaceholder('Selecionar canal do painel de tickets')
    .setChannelTypes([ChannelType.GuildText, ChannelType.GuildAnnouncement]);

  const container = createContainer({
    color: customizerService.getAccentColor('ticket_panel', null),
    title: `${UI_EMOJI.ok} Publicar Painel de Tickets`,
    sections: [desc],
  });

  return withOutsideRows(container, [
    new ActionRowBuilder().addComponents(channelSelect),
    ...pairRows([
      makeButton({ customId: 'panel_tkt_publish_here', label: 'Publicar Aqui', emoji: UI_EMOJI.ok, style: ButtonStyle.Success }),
      makeBackButton('panel_nav:tickets'),
    ]),
  ]);
}

// ---- CONFIGURACOES (REGRAS + CANAIS E CARGOS NO MESMO AMBIENTE) ----

function buildConfigView() {
  const requireEmail = getSettingBool('require_email', false);
  const storeName = getSetting('store_name', 'WW SENSI');
  const pixExp = getSettingNumber('pix_expiration_minutes', 15);
  const cartClose = getSettingNumber('cart_close_after_delivery_minutes', 10);
  const minAge = getSettingNumber('min_account_age_days', 7);
  const idleHours = getSettingNumber('ticket_inactivity_hours', 24);
  const graceHours = getSettingNumber('ticket_inactivity_grace_hours', 6);
  const staffRoles = getSettingJson('staff_role_ids', []);
  const adminRoles = getSettingJson('admin_role_ids', []);

  const fmtCh = (key) => {
    const val = getSetting(key, '');
    return val ? `<#${val}>` : 'Não definido';
  };

  const rulesSection = [
    '**Regras Gerais**',
    `**Loja:** ${storeName} • **E-mail no Pix:** ${requireEmail ? 'Ativado' : 'Desativado'}`,
    `**Expiração Pix:** ${pixExp} min • **Fecha Carrinho:** ${cartClose} min`,
    `**Conta Mínima:** ${minAge} dia(s) • **Ticket Inativo:** ${idleHours}h (+${graceHours}h)`,
  ].join('\n');

  const channelsSection = [
    '**Canais e Cargos**',
    `**Carrinhos:** ${fmtCh('cart_category_id')}`,
    `**Tickets:** ${fmtCh('ticket_category_id')}`,
    `**Log Vendas:** ${fmtCh('log_sales_channel_id')}`,
    `**Log Estoque:** ${fmtCh('log_stock_channel_id')}`,
    `**Log Tickets:** ${fmtCh('log_tickets_channel_id')}`,
    `**Log Antifraude:** ${fmtCh('log_security_channel_id')}`,
    `**Log Defesa MED:** ${fmtCh('log_med_channel_id')}`,
    `**Log Avaliações:** ${fmtCh('log_ratings_channel_id')}`,
    `**Staff:** ${staffRoles.length ? staffRoles.map((r) => `<@&${r}>`).join(', ') : 'Nenhum'}`,
    `**Admin:** ${adminRoles.length ? adminRoles.map((r) => `<@&${r}>`).join(', ') : 'Permissão Admin'}`,
  ].join('\n');

  const container = createContainer({
    color: customizerService.getAccentColor('global', null),
    title: `${UI_EMOJI.config} Configurações`,
    sections: [rulesSection, channelsSection],
  });

  return withOutsideRows(
    container,
    pairRows([
      makeButton({
        customId: 'panel_rule_toggle_email',
        label: `E-mail: ${requireEmail ? 'ON' : 'OFF'}`,
        emoji: requireEmail ? UI_EMOJI.ok : emojis.error,
        style: requireEmail ? ButtonStyle.Success : ButtonStyle.Secondary,
      }),
      makeButton({ customId: 'panel_rule_edit', label: 'Editar Tempos', emoji: UI_EMOJI.edit, style: ButtonStyle.Primary }),
      makeButton({ customId: 'panel_ch_cats', label: 'Logs (1/2)', emoji: emojis.audit, style: ButtonStyle.Secondary }),
      makeButton({ customId: 'panel_ch_logs2', label: 'Logs (2/2)', emoji: emojis.audit, style: ButtonStyle.Secondary }),
      makeButton({ customId: 'panel_ch_roles', label: 'Cargos', emoji: emojis.roles, style: ButtonStyle.Secondary }),
      makeButton({ customId: 'panel_ch_auto_create', label: 'Criar Canais Auto', emoji: UI_EMOJI.ok, style: ButtonStyle.Success }),
      makeBackButton('panel_nav:home'),
    ])
  );
}

function buildChannelsMainSelectView() {
  const fmtCh = (key) => {
    const val = getSetting(key, '');
    return val ? `<#${val}>` : 'Não definido';
  };

  const lines = [
    `**1. Carrinhos:** ${fmtCh('cart_category_id')}`,
    `**2. Tickets:** ${fmtCh('ticket_category_id')}`,
    `**3. Log Vendas:** ${fmtCh('log_sales_channel_id')}`,
    `**4. Log Estoque:** ${fmtCh('log_stock_channel_id')}`,
  ].join('\n');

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

  const container = createContainer({
    color: customizerService.getAccentColor('global', null),
    title: `${emojis.roles} Canais e Logs (1/2)`,
    sections: [lines],
  });

  return withOutsideRows(container, [
    new ActionRowBuilder().addComponents(selCartCat),
    new ActionRowBuilder().addComponents(selTktCat),
    new ActionRowBuilder().addComponents(selLogSales),
    new ActionRowBuilder().addComponents(selLogStock),
    ...pairRows([
      makeButton({ customId: 'panel_ch_logs2', label: 'Próximo (2/2)', emoji: emojis.arrow, style: ButtonStyle.Primary }),
      makeBackButton('panel_nav:config'),
    ]),
  ]);
}

function buildChannelsLogs2SelectView() {
  const fmtCh = (key) => {
    const val = getSetting(key, '');
    return val ? `<#${val}>` : 'Não definido';
  };

  const lines = [
    `**5. Log Tickets:** ${fmtCh('log_tickets_channel_id')}`,
    `**6. Log Antifraude:** ${fmtCh('log_security_channel_id')}`,
    `**7. Log Defesa MED:** ${fmtCh('log_med_channel_id')}`,
    `**8. Log Avaliações:** ${fmtCh('log_ratings_channel_id')}`,
  ].join('\n');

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

  const container = createContainer({
    color: customizerService.getAccentColor('global', null),
    title: `${emojis.audit} Canais e Logs (2/2)`,
    sections: [lines],
  });

  return withOutsideRows(container, [
    new ActionRowBuilder().addComponents(selLogTickets),
    new ActionRowBuilder().addComponents(selLogSec),
    new ActionRowBuilder().addComponents(selLogMed),
    new ActionRowBuilder().addComponents(selLogRatings),
    ...pairRows([
      makeButton({ customId: 'panel_ch_cats', label: 'Anterior (1/2)', emoji: UI_EMOJI.back, style: ButtonStyle.Primary }),
      makeBackButton('panel_nav:config'),
    ]),
  ]);
}

function buildRolesSelectView() {
  const staffRoles = getSettingJson('staff_role_ids', []);
  const adminRoles = getSettingJson('admin_role_ids', []);

  const lines = [
    `**Staff:** ${staffRoles.length ? staffRoles.map((r) => `<@&${r}>`).join(', ') : 'Nenhum'}`,
    `**Admin:** ${adminRoles.length ? adminRoles.map((r) => `<@&${r}>`).join(', ') : 'Apenas Permissão Admin'}`,
  ].join('\n');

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

  const container = createContainer({
    color: customizerService.getAccentColor('global', null),
    title: `${emojis.roles} Cargos Staff e Admin`,
    sections: [lines],
  });

  return withOutsideRows(container, [
    new ActionRowBuilder().addComponents(staffSelect),
    new ActionRowBuilder().addComponents(adminSelect),
    ...pairRows([
      makeCancelButton('panel_clear_roles:staff', 'Limpar Staff', { disabled: staffRoles.length === 0 }),
      makeCancelButton('panel_clear_roles:admin', 'Limpar Admin', { disabled: adminRoles.length === 0 }),
      makeBackButton('panel_nav:config'),
    ]),
  ]);
}

function buildStatusView() {
  const db = getDb();
  const revToday = db
    .prepare("SELECT COALESCE(SUM(amount_net_cents), 0) AS t, COUNT(*) AS c FROM orders WHERE status IN ('PAID', 'DELIVERED') AND date(paid_at) = date('now')")
    .get();
  const rev7 = db
    .prepare("SELECT COALESCE(SUM(amount_net_cents), 0) AS t, COUNT(*) AS c FROM orders WHERE status IN ('PAID', 'DELIVERED') AND paid_at >= datetime('now', '-7 days')")
    .get();
  const rev30 = db
    .prepare("SELECT COALESCE(SUM(amount_net_cents), 0) AS t, COUNT(*) AS c FROM orders WHERE status IN ('PAID', 'DELIVERED') AND paid_at >= datetime('now', '-30 days')")
    .get();
  const revAll = db
    .prepare("SELECT COALESCE(SUM(amount_net_cents), 0) AS t, COUNT(*) AS c FROM orders WHERE status IN ('PAID', 'DELIVERED')")
    .get();
  const medCount = db.prepare('SELECT COUNT(*) AS c FROM med_cases').get().c;
  const ratingStats = db.prepare('SELECT AVG(rating) AS avg, COUNT(rating) AS cnt FROM tickets WHERE rating IS NOT NULL').get();

  const dbSizeKb = fs.existsSync(paths.dbFile) ? (fs.statSync(paths.dbFile).size / 1024).toFixed(1) : '0';
  const backupsCnt = fs.existsSync(paths.backupsDir) ? fs.readdirSync(paths.backupsDir).length : 0;
  const transcriptsCnt = fs.existsSync(paths.transcriptsDir) ? fs.readdirSync(paths.transcriptsDir).length : 0;
  const medFilesCnt = fs.existsSync(paths.medDir) ? fs.readdirSync(paths.medDir).length : 0;

  const finText = [
    `**Hoje:** \`${theme.formatCurrency(revToday.t)}\` (${revToday.c} venda(s))`,
    `**7 dias:** \`${theme.formatCurrency(rev7.t)}\` (${rev7.c} venda(s))`,
    `**30 dias:** \`${theme.formatCurrency(rev30.t)}\` (${rev30.c} venda(s))`,
    `**Total:** \`${theme.formatCurrency(revAll.t)}\` (${revAll.c} venda(s))`,
    `**MEDs:** ${medCount} • **Nota Média:** ${ratingStats.cnt ? `${Number(ratingStats.avg).toFixed(2)}/5` : 'Sem notas'}`,
  ].join('\n');

  const sysText = [
    `**Banco:** ${dbSizeKb} KB (${paths.dataDir})`,
    `**Arquivos:** ${backupsCnt} backups • ${transcriptsCnt} transcripts • ${medFilesCnt} MED`,
    `**Uptime:** ${Math.floor(process.uptime() / 60)} min`,
  ].join('\n');

  const container = createContainer({
    color: customizerService.getAccentColor('global', null),
    title: `${emojis.ranking} Status — Financeiro e Sistema`,
    sections: [finText, sysText],
  });

  return withOutsideRows(
    container,
    pairRows([
      makeButton({ customId: 'panel_backup_now', label: 'Backup Agora', emoji: emojis.audit, style: ButtonStyle.Success }),
      makeBackButton('panel_nav:home'),
    ])
  );
}

function buildCustomizarView() {
  return customizerService.buildCustomizerHomeView();
}

// -------------------- ROTEADOR DE INTERACOES DO PAINEL --------------------

async function handlePanelInteraction(interaction) {
  const customId = interaction.customId || '';
  if (!customId.startsWith('panel_')) return false;

  if (!(await ensureAdmin(interaction))) return true;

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

  // Navegacao principal
  if (interaction.isButton() && customId.startsWith('panel_nav:')) {
    const view = customId.split(':')[1];
    if (view === 'test') {
      await interaction.update(buildV2UpdatePayload(testHandler.buildTestView(interaction.user.id)));
      return true;
    }

    const map = {
      home: buildHomeView,
      bank: buildBankView,
      gateways: buildBankView,
      ecommerce: buildEcommerceView,
      products: buildEcommerceView,
      coupons: buildCouponsView,
      tickets: buildTicketsView,
      config: buildConfigView,
      channels: buildConfigView,
      rules: buildConfigView,
      status: buildStatusView,
      stats: buildStatusView,
      customizar: buildCustomizarView,
      mod: modService.buildModHomeView,
    };
    const builder = map[view] || buildHomeView;
    await interaction.update(buildV2UpdatePayload(builder()));
    return true;
  }

  // ---- BANCO (GATEWAYS) ----
  if (interaction.isStringSelectMenu() && customId === 'panel_gw_active') {
    const selected = interaction.values[0];
    gatewayManager.setActiveGateway(selected);
    if (gatewayManager.getFallbackGatewayName() === selected) {
      gatewayManager.setFallbackGateway('');
    }
    await interaction.update(buildV2UpdatePayload(buildBankView()));
    return true;
  }

  if (interaction.isStringSelectMenu() && customId === 'panel_gw_fallback') {
    const val = interaction.values[0];
    const active = gatewayManager.getActiveGatewayName();
    gatewayManager.setFallbackGateway(val === 'NONE' || val === active ? '' : val);
    await interaction.update(buildV2UpdatePayload(buildBankView()));
    return true;
  }

  if (interaction.isButton() && customId === 'panel_gw_webhooks') {
    const webhookBase = env.publicBaseUrl || 'https://SUA-URL-RAILWAY';
    const webhookText = [
      'Cole a URL correspondente no painel do gateway:',
      `**PushinPay:** ${webhookBase}/webhooks/pushinpay?secret=SEU_WEBHOOK_SECRET`,
      `**Mercado Pago:** ${webhookBase}/webhooks/mercadopago?secret=SEU_WEBHOOK_SECRET`,
      `**Efí Bank:** ${webhookBase}/webhooks/efi?secret=SEU_WEBHOOK_SECRET`,
      `**Asaas:** ${webhookBase}/webhooks/asaas?secret=SEU_WEBHOOK_SECRET`,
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
        title: `${res.ok ? UI_EMOJI.ok : emojis.error} Teste — ${gatewayManager.getGatewayLabel(active)}`,
        message: res.message,
        actionRows: backRow('panel_nav:bank'),
        ephemeral: true,
      })
    );
    return true;
  }

  if (interaction.isStringSelectMenu() && customId === 'panel_gw_config') {
    const gw = interaction.values[0];
    const modal = new ModalBuilder()
      .setCustomId(`panel_modal_gw:${gw}`)
      .setTitle(`Configurar ${gatewayManager.getGatewayLabel(gw)}`);

    if (gw === 'pushinpay') {
      modal.addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder().setCustomId('token').setLabel('Bearer Token PushinPay').setStyle(TextInputStyle.Short).setRequired(true)
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder().setCustomId('base_url').setLabel('Base URL (opcional)').setPlaceholder('https://api.pushinpay.com.br/api').setStyle(TextInputStyle.Short).setRequired(false)
        )
      );
    } else if (gw === 'mercadopago') {
      modal.addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder().setCustomId('access_token').setLabel('Access Token (Produção)').setStyle(TextInputStyle.Short).setRequired(true)
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder().setCustomId('default_payer_email').setLabel('E-mail padrão do pagador (fallback)').setValue('cliente@loja.com').setStyle(TextInputStyle.Short).setRequired(false)
        )
      );
    } else if (gw === 'efi') {
      modal.addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder().setCustomId('client_id').setLabel('Client ID Efí Bank').setStyle(TextInputStyle.Short).setRequired(true)
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder().setCustomId('client_secret').setLabel('Client Secret Efí Bank').setStyle(TextInputStyle.Short).setRequired(true)
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder().setCustomId('pix_key').setLabel('Chave Pix cadastrada na Efí').setStyle(TextInputStyle.Short).setRequired(true)
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder().setCustomId('cert_p12_base64').setLabel('Certificado .p12 em Base64').setStyle(TextInputStyle.Paragraph).setRequired(true)
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder().setCustomId('cert_passphrase').setLabel('Senha do Certificado (se houver)').setStyle(TextInputStyle.Short).setRequired(false)
        )
      );
    } else if (gw === 'asaas') {
      modal.addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder().setCustomId('api_key').setLabel('API Key Asaas').setStyle(TextInputStyle.Short).setRequired(true)
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder().setCustomId('default_customer_id').setLabel('Customer ID padrão (opcional)').setStyle(TextInputStyle.Short).setRequired(false)
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder().setCustomId('sandbox').setLabel('Modo Sandbox? (true ou false)').setValue('false').setStyle(TextInputStyle.Short).setRequired(false)
        )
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
      } else if (val) {
        creds[key] = val;
      }
    }
    gatewayManager.saveGatewayCredentials(gw, creds, true);
    await interaction.reply(
      buildStatusPayload({
        type: 'success',
        title: `${UI_EMOJI.ok} Credenciais Salvas`,
        message: `Gateway **${gatewayManager.getGatewayLabel(gw)}** atualizado com sucesso.`,
        actionRows: backRow('panel_nav:bank'),
        ephemeral: true,
      })
    );
    return true;
  }

  // ---- E-COMMERCE (PRODUTOS, VARIACOES, ESTOQUE E CUPONS) ----
  if (interaction.isButton() && customId === 'panel_prod_create') {
    const modal = new ModalBuilder().setCustomId('panel_modal_prod_create').setTitle('Novo Produto');
    modal.addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('name').setLabel('Nome do Produto').setStyle(TextInputStyle.Short).setRequired(true)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('description').setLabel('Descrição da Vitrine').setStyle(TextInputStyle.Paragraph).setRequired(true)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('cart_description')
          .setLabel('Descrição na Revisão do Carrinho (opcional)')
          .setPlaceholder('Deixe vazio para usar a mesma descrição da vitrine')
          .setStyle(TextInputStyle.Paragraph)
          .setRequired(false)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('banner_url').setLabel('URL do Banner (opcional)').setStyle(TextInputStyle.Short).setRequired(false)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('preview_url').setLabel('Link/Imagem da Preview (opcional ou OFF)').setStyle(TextInputStyle.Short).setRequired(false)
      )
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
    await interaction.reply(buildV2Payload(buildProductDetailView(prod.id), { ephemeral: true }));
    return true;
  }

  if (interaction.isStringSelectMenu() && customId === 'panel_prod_manage') {
    await interaction.update(buildV2UpdatePayload(buildProductDetailView(Number(interaction.values[0]))));
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_prod_back:')) {
    const prodId = Number(customId.split(':')[1]);
    await interaction.update(buildV2UpdatePayload(buildProductDetailView(prodId)));
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_var_back:')) {
    const varId = Number(customId.split(':')[1]);
    await interaction.update(buildV2UpdatePayload(buildVariationDetailView(varId)));
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_prod_color:')) {
    const prodId = Number(customId.split(':')[1]);
    const prod = salesService.getProductWithVariations(prodId);
    if (!prod) return true;
    const modal = new ModalBuilder()
      .setCustomId(`panel_modal_prod_color:${prodId}`)
      .setTitle(`Cor Lateral — #${prodId}`);
    modal.addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('accent_color')
          .setLabel('Cor HEX (#D4AF37), OFF (sem cor) ou DEFAULT')
          .setPlaceholder('#D4AF37')
          .setValue(prod.accent_color || '')
          .setStyle(TextInputStyle.Short)
          .setRequired(false)
      )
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
          title: `${emojis.error} Cor Inválida`,
          message: 'Informe um código HEX válido (ex: `#D4AF37`), `OFF` ou deixe vazio para usar o padrão.',
          actionRows: backRow(`panel_prod_back:${prodId}`),
          ephemeral: true,
        })
      );
      return true;
    }

    const savedVal = norm === 'DEFAULT' ? null : norm;
    salesService.updateProduct(prodId, { accent_color: savedVal });
    const synced = await cartHandler.refreshProductPanel(interaction.client, prodId);
    const url = synced ? buildDiscordLink(interaction.guildId, synced.channelId, synced.messageId) : null;

    await interaction.reply(
      buildStatusPayload({
        type: 'success',
        title: `${UI_EMOJI.ok} Cor Lateral Atualizada`,
        message: `Cor do produto #${prodId} definida para **${savedVal || 'Padrão'}**.`,
        actionRows: backWithRedirectRow(`panel_prod_back:${prodId}`, url, 'Ir para a vitrine'),
        ephemeral: true,
      })
    );
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_prod_toggle_auto:')) {
    const prodId = Number(customId.split(':')[1]);
    const prod = salesService.getProductWithVariations(prodId);
    if (!prod) return true;
    const current = prod.auto_delivery === undefined || prod.auto_delivery === null ? true : Boolean(prod.auto_delivery);
    salesService.updateProduct(prodId, { auto_delivery: !current });
    await cartHandler.refreshProductPanel(interaction.client, prodId);
    await interaction.update(buildV2UpdatePayload(buildProductDetailView(prodId)));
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
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('name').setLabel('Nome').setValue(prod.name).setStyle(TextInputStyle.Short).setRequired(true)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('description').setLabel('Descrição da Vitrine').setValue(prod.description).setStyle(TextInputStyle.Paragraph).setRequired(true)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('cart_description')
          .setLabel('Descrição na Revisão do Carrinho (opcional)')
          .setPlaceholder('Deixe vazio para manter a mesma descrição da vitrine')
          .setValue(prod.cart_description || '')
          .setStyle(TextInputStyle.Paragraph)
          .setRequired(false)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('banner_url').setLabel('URL do Banner').setValue(prod.banner_url || '').setStyle(TextInputStyle.Short).setRequired(false)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('preview_url').setLabel('Link/Imagem da Preview (opcional ou OFF)').setValue(prod.preview_url || '').setStyle(TextInputStyle.Short).setRequired(false)
      )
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
    const synced = await cartHandler.refreshProductPanel(interaction.client, prodId);
    const url = synced ? buildDiscordLink(interaction.guildId, synced.channelId, synced.messageId) : null;

    await interaction.reply(
      buildStatusPayload({
        type: 'success',
        title: `${UI_EMOJI.ok} Produto Atualizado`,
        message: 'Alterações salvas e vitrine sincronizada com sucesso.',
        actionRows: backWithRedirectRow(`panel_prod_back:${prodId}`, url, 'Ir para a vitrine'),
        ephemeral: true,
      })
    );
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
    await interaction.update(buildV2UpdatePayload(buildEcommerceView()));
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_prod_publish:')) {
    const prodId = Number(customId.split(':')[1]);
    await interaction.update(buildV2UpdatePayload(buildProductPublishSelectView(prodId, interaction.channelId)));
    return true;
  }

  if (interaction.isChannelSelectMenu() && customId.startsWith('panel_sel_prod_publish:')) {
    const prodId = Number(customId.split(':')[1]);
    const chId = interaction.values[0];
    try {
      const sentMsg = await cartHandler.publishProductPanel(interaction.client, prodId, chId);
      const url = buildDiscordLink(interaction.guildId, chId, sentMsg?.id);
      await interaction.update(buildV2UpdatePayload(buildProductDetailView(prodId)));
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
          title: `${emojis.error} Erro`,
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
      await interaction.update(buildV2UpdatePayload(buildProductDetailView(prodId)));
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
          title: `${emojis.error} Erro`,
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
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('name').setLabel('Nome da variação (ex: Mensal, Permanente)').setStyle(TextInputStyle.Short).setRequired(true)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('price').setLabel('Preço em reais (ex: 19,90)').setStyle(TextInputStyle.Short).setRequired(true)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('stock_type').setLabel('Tipo de Estoque: UNITARIO ou FIXO').setValue('UNITARIO').setStyle(TextInputStyle.Short).setRequired(true)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('description').setLabel('Descrição curta (opcional)').setStyle(TextInputStyle.Short).setRequired(false)
      )
    );
    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && customId.startsWith('panel_modal_var_create:')) {
    const prodId = Number(customId.split(':')[1]);
    const rawPrice = interaction.fields.getTextInputValue('price').replace(',', '.');
    const priceCents = Math.round(Number(rawPrice) * 100);
    const stockType = interaction.fields.getTextInputValue('stock_type').trim().toUpperCase();
    const varName = interaction.fields.getTextInputValue('name');
    const varDesc = interaction.fields.getTextInputValue('description') || '';
    learnEmojisFromFields(varName, varDesc);

    if (!Number.isFinite(priceCents) || priceCents < 100) {
      await interaction.reply(
        buildStatusPayload({
          type: 'danger',
          title: `${emojis.error} Preço Inválido`,
          message: 'Informe um preço mínimo de `R$ 1,00`.',
          actionRows: backRow(`panel_prod_back:${prodId}`),
          ephemeral: true,
        })
      );
      return true;
    }
    if (!['UNITARIO', 'FIXO'].includes(stockType)) {
      await interaction.reply(
        buildStatusPayload({
          type: 'danger',
          title: `${emojis.error} Tipo Inválido`,
          message: 'Use exatamente UNITARIO ou FIXO.',
          actionRows: backRow(`panel_prod_back:${prodId}`),
          ephemeral: true,
        })
      );
      return true;
    }
    const created = salesService.createVariation({
      productId: prodId,
      name: varName,
      priceCents,
      stockType,
      roleId: null,
      description: varDesc,
    });
    await cartHandler.refreshProductPanel(interaction.client, prodId);
    await interaction.reply(buildV2Payload(buildVariationDetailView(created.id), { ephemeral: true }));
    return true;
  }

  if (interaction.isStringSelectMenu() && customId.startsWith('panel_var_manage:')) {
    const varId = Number(interaction.values[0]);
    await interaction.update(buildV2UpdatePayload(buildVariationDetailView(varId)));
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_var_edit:')) {
    const varId = Number(customId.split(':')[1]);
    const v = salesService.getVariationById(varId);
    if (!v) return true;

    const modal = new ModalBuilder().setCustomId(`panel_modal_var_edit:${varId}`).setTitle(`Editar Variação #${varId}`);

    modal.addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('name').setLabel('Nome da variação').setValue(v.name).setStyle(TextInputStyle.Short).setRequired(true)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('price')
          .setLabel('Novo preço em reais (ex: 14,90)')
          .setValue((v.price_cents / 100).toFixed(2).replace('.', ','))
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('description').setLabel('Descrição curta (opcional)').setValue(v.description || '').setStyle(TextInputStyle.Short).setRequired(false)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('low_stock_alert').setLabel('Alerta de estoque mínimo').setValue(String(v.low_stock_alert ?? 3)).setStyle(TextInputStyle.Short).setRequired(false)
      )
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
          title: `${emojis.error} Preço Inválido`,
          message: 'Informe um preço mínimo de `R$ 1,00`.',
          actionRows: backRow(`panel_var_back:${varId}`),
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

    const synced = await cartHandler.refreshProductPanel(interaction.client, updated.product_id);
    const url = synced ? buildDiscordLink(interaction.guildId, synced.channelId, synced.messageId) : null;

    await interaction.reply(
      buildStatusPayload({
        type: 'success',
        title: `${UI_EMOJI.ok} Variação Atualizada`,
        message: `**${updated.name}** atualizado para \`${theme.formatCurrency(updated.price_cents)}\` e sincronizado com a vitrine.`,
        actionRows: backWithRedirectRow(`panel_var_back:${varId}`, url, 'Ir para a vitrine'),
        ephemeral: true,
      })
    );
    return true;
  }

  if (interaction.isRoleSelectMenu() && customId.startsWith('panel_var_role:')) {
    const varId = Number(customId.split(':')[1]);
    const roleId = interaction.values[0];
    const v = salesService.updateVariation(varId, { role_id: roleId });
    if (v) await cartHandler.refreshProductPanel(interaction.client, v.product_id);
    await interaction.update(buildV2UpdatePayload(buildVariationDetailView(varId)));
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_var_role_clear:')) {
    const varId = Number(customId.split(':')[1]);
    const v = salesService.updateVariation(varId, { role_id: null });
    if (v) await cartHandler.refreshProductPanel(interaction.client, v.product_id);
    await interaction.update(buildV2UpdatePayload(buildVariationDetailView(varId)));
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_var_delete:')) {
    const [, prodId, varId] = customId.split(':');
    salesService.deleteVariation(Number(varId));
    await cartHandler.refreshProductPanel(interaction.client, Number(prodId));
    await interaction.update(buildV2UpdatePayload(buildProductDetailView(Number(prodId))));
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_stock_add:')) {
    const varId = Number(customId.split(':')[1]);
    const modal = new ModalBuilder().setCustomId(`panel_modal_stock_add:${varId}`).setTitle('Abastecer Estoque');
    modal.addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('lines').setLabel('Cole 1 chave, conta ou link por linha').setStyle(TextInputStyle.Paragraph).setRequired(true)
      )
    );
    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && customId.startsWith('panel_modal_stock_add:')) {
    const varId = Number(customId.split(':')[1]);
    const added = salesService.addUnitStock(varId, interaction.fields.getTextInputValue('lines'));
    const v = salesService.getVariationById(varId);
    const synced = v ? await cartHandler.refreshProductPanel(interaction.client, v.product_id) : null;
    const url = synced ? buildDiscordLink(interaction.guildId, synced.channelId, synced.messageId) : null;

    await interaction.reply(
      buildStatusPayload({
        type: 'success',
        title: `${emojis.stock} Estoque Abastecido`,
        message: `**Adicionados:** ${added}\n**Estoque atual:** ${v?.stock.label || added}`,
        actionRows: backWithRedirectRow(`panel_var_back:${varId}`, url, 'Ir para a vitrine'),
        ephemeral: true,
      })
    );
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
    if (v) await cartHandler.refreshProductPanel(interaction.client, v.product_id);
    await interaction.update(buildV2UpdatePayload(buildVariationDetailView(varId)));
    await interaction.followUp(
      buildStatusPayload({
        type: 'warning',
        title: `${emojis.warn} Estoque Limpo`,
        message: `${removed} item(ns) removido(s).`,
        actionRows: backRow(`panel_var_back:${varId}`),
        ephemeral: true,
      })
    );
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_stock_fixed:')) {
    const varId = Number(customId.split(':')[1]);
    const v = salesService.getVariationById(varId);
    if (!v) return true;
    const modal = new ModalBuilder().setCustomId(`panel_modal_stock_fixed:${varId}`).setTitle('Entrega Fixa');
    modal.addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('fixed_content').setLabel('Conteúdo/link entregue após pagamento').setValue(v.fixed_content || '').setStyle(TextInputStyle.Paragraph).setRequired(true)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('max_sales').setLabel('Limite máximo de vagas (vazio = ilimitado)').setValue(v.max_sales ? String(v.max_sales) : '').setStyle(TextInputStyle.Short).setRequired(false)
      )
    );
    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && customId.startsWith('panel_modal_stock_fixed:')) {
    const varId = Number(customId.split(':')[1]);
    const maxRaw = interaction.fields.getTextInputValue('max_sales').trim();
    const maxSales = maxRaw ? Number(maxRaw) : null;
    const v = salesService.updateVariation(varId, {
      fixed_content: interaction.fields.getTextInputValue('fixed_content'),
      max_sales: Number.isFinite(maxSales) && maxSales > 0 ? maxSales : null,
    });
    const synced = await cartHandler.refreshProductPanel(interaction.client, v.product_id);
    const url = synced ? buildDiscordLink(interaction.guildId, synced.channelId, synced.messageId) : null;

    await interaction.reply(
      buildStatusPayload({
        type: 'success',
        title: `${UI_EMOJI.ok} Entrega Fixa Salva`,
        message: 'Conteúdo fixo e limite de vagas atualizados.',
        actionRows: backWithRedirectRow(`panel_var_back:${varId}`, url, 'Ir para a vitrine'),
        ephemeral: true,
      })
    );
    return true;
  }

  // ---- CUPONS ----
  if (interaction.isButton() && customId === 'panel_coupon_create') {
    await interaction.update(buildV2UpdatePayload(buildCouponCreateView(null)));
    return true;
  }

  if (interaction.isStringSelectMenu() && customId === 'panel_coupon_pick_prod') {
    const picked = interaction.values[0];
    const prodId = picked === 'GLOBAL' ? null : Number(picked);
    await interaction.update(buildV2UpdatePayload(buildCouponCreateView(prodId)));
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_coupon_open_modal:')) {
    const [, type, targetKey] = customId.split(':');
    const isPercent = type === 'PERCENT';
    const modal = new ModalBuilder()
      .setCustomId(`panel_modal_coupon_create:${type}:${targetKey}`)
      .setTitle(isPercent ? 'Cupom — Desconto em %' : 'Cupom — Desconto em R$');

    modal.addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('code')
          .setLabel('Código do Cupom (ex: WW10)')
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('value')
          .setLabel(isPercent ? 'Porcentagem de desconto (1 a 99)' : 'Valor do desconto em reais (ex: 5,00)')
          .setPlaceholder(isPercent ? 'Ex: 15' : 'Ex: 5,00')
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('max_uses')
          .setLabel('Quantidade máxima de usos (vazio = ilimitado)')
          .setPlaceholder('Ex: 50')
          .setStyle(TextInputStyle.Short)
          .setRequired(false)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('max_uses_per_user')
          .setLabel('Usos por cliente (padrão: 1)')
          .setValue('1')
          .setStyle(TextInputStyle.Short)
          .setRequired(false)
      )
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
          title: `${emojis.error} Valor Inválido`,
          message: 'Informe um valor numérico positivo para o desconto.',
          actionRows: backRow('panel_nav:coupons'),
          ephemeral: true,
        })
      );
      return true;
    }

    if (type === 'PERCENT' && rawVal > 99) {
      await interaction.reply(
        buildStatusPayload({
          type: 'danger',
          title: `${emojis.error} Porcentagem Inválida`,
          message: 'O desconto em porcentagem deve ficar entre 1% e 99%.',
          actionRows: backRow('panel_nav:coupons'),
          ephemeral: true,
        })
      );
      return true;
    }

    const discountValue = type === 'FIXED' ? Math.round(rawVal * 100) : Math.round(rawVal);
    const maxUsesRaw = interaction.fields.getTextInputValue('max_uses').trim();
    const maxPerUserRaw = interaction.fields.getTextInputValue('max_uses_per_user').trim();
    const productId = targetKey && targetKey !== 'GLOBAL' ? Number(targetKey) : null;

    const c = salesService.createCoupon({
      code: interaction.fields.getTextInputValue('code'),
      discountType: type,
      discountValue,
      maxUses: maxUsesRaw ? Number(maxUsesRaw) : null,
      maxUsesPerUser: maxPerUserRaw ? Math.max(1, Number(maxPerUserRaw)) : 1,
      productId,
    });

    const formattedDiscount =
      c.discount_type === 'PERCENT' ? `${c.discount_value}%` : `\`${theme.formatCurrency(c.discount_value)}\``;

    await interaction.reply(
      buildStatusPayload({
        type: 'success',
        title: `${emojis.coupons} Cupom Criado`,
        message: `Cupom **${c.code}** (${formattedDiscount}) ativado com sucesso.`,
        actionRows: backRow('panel_nav:coupons'),
        ephemeral: true,
      })
    );
    return true;
  }

  if (interaction.isStringSelectMenu() && customId === 'panel_coupon_action') {
    const [op, code] = interaction.values[0].split(':');
    if (op === 'DELETE') salesService.deleteCoupon(code);
    else salesService.toggleCoupon(code);
    await interaction.update(buildV2UpdatePayload(buildCouponsView()));
    return true;
  }

  // ---- TICKETS (EMBED PÚBLICA, TICKET ABERTO, CATEGORIAS E HORÁRIOS) ----
  if (interaction.isButton() && customId === 'panel_tkt_edit_embed') {
    await interaction.update(buildV2UpdatePayload(buildTicketsView({ mode: 'embed_options' })));
    return true;
  }

  if (interaction.isButton() && customId === 'panel_tkt_edit_embed_modal') {
    const modal = new ModalBuilder().setCustomId('panel_modal_tkt_edit_embed').setTitle('Editar Embed do Ticket');
    modal.addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('title')
          .setLabel('Título do Painel de Tickets')
          .setValue(getSetting('ticket_panel_title', 'Central de Atendimento'))
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('description')
          .setLabel('Descrição do Painel')
          .setValue(getSetting('ticket_panel_description', 'Selecione abaixo a categoria correspondente ao seu assunto para abrir um tópico privado com a equipe.'))
          .setStyle(TextInputStyle.Paragraph)
          .setRequired(true)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('banner_url')
          .setLabel('URL do Banner (opcional)')
          .setValue(getSetting('ticket_panel_banner_url', ''))
          .setStyle(TextInputStyle.Short)
          .setRequired(false)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('footer')
          .setLabel('Rodapé (opcional)')
          .setValue(getSetting('ticket_panel_footer', 'Todos os atendimentos são registrados e possuem transcript automático.'))
          .setStyle(TextInputStyle.Short)
          .setRequired(false)
      )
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

    let syncedRes = null;
    if (typeof ticketService.refreshTicketPanel === 'function') {
      syncedRes = await ticketService.refreshTicketPanel(interaction.client).catch(() => null);
    }

    const url = syncedRes ? buildDiscordLink(interaction.guildId, syncedRes.channelId, syncedRes.messageId) : null;

    await interaction.reply(
      buildStatusPayload({
        type: 'success',
        title: `${UI_EMOJI.ok} Embed de Tickets Salva`,
        message: syncedRes
          ? 'Configuração salva e painel publicado sincronizado.'
          : 'Configuração salva. Clique em Publicar ou Sincronizar para atualizar no canal.',
        actionRows: backWithRedirectRow('panel_nav:tickets', url, 'Ir para o painel'),
        ephemeral: true,
      })
    );
    return true;
  }

  if (interaction.isButton() && customId === 'panel_tkt_toggle_cats') {
    const next = !ticketService.getTicketPanelShowCategories();
    setSetting('ticket_panel_show_categories', next ? 'true' : 'false');
    await ticketService.refreshTicketPanel(interaction.client).catch(() => {});
    await interaction.update(buildV2UpdatePayload(buildTicketsView({ mode: 'embed_options' })));
    return true;
  }

  if (interaction.isButton() && customId === 'panel_tkt_toggle_hours') {
    const next = !ticketService.getTicketHoursConfig().enabled;
    setSetting('ticket_hours_enabled', next ? 'true' : 'false');
    await ticketService.refreshTicketPanel(interaction.client).catch(() => {});
    await interaction.update(buildV2UpdatePayload(buildTicketsView({ mode: 'embed_options' })));
    return true;
  }

  if (interaction.isStringSelectMenu() && customId === 'panel_tkt_set_banner_pos') {
    const pickedPos = interaction.values[0];
    if (BANNER_POSITIONS.includes(pickedPos)) {
      setSetting('ticket_panel_banner_position', pickedPos);
      await ticketService.refreshTicketPanel(interaction.client).catch(() => {});
    }
    await interaction.update(buildV2UpdatePayload(buildTicketsView({ mode: 'embed_options' })));
    return true;
  }

  // ---- TICKET ABERTO (PRÉVIA REAL + EDIÇÃO) ----
  if (interaction.isButton() && customId === 'panel_tkt_edit_open') {
    await interaction.update(buildV2UpdatePayload(buildTicketsView({ mode: 'open_ticket' })));
    return true;
  }

  if (interaction.isButton() && customId === 'panel_tkt_open_toggle_how') {
    const next = !ticketService.getTicketOpenShowHowItWorks();
    setSetting('ticket_open_show_how_it_works', next ? 'true' : 'false');
    await interaction.update(buildV2UpdatePayload(buildTicketsView({ mode: 'open_ticket' })));
    return true;
  }

  if (interaction.isButton() && customId === 'panel_tkt_open_toggle_purchase') {
    const next = !ticketService.getTicketOpenDetectPurchase();
    setSetting('ticket_open_detect_purchase', next ? 'true' : 'false');
    await interaction.update(buildV2UpdatePayload(buildTicketsView({ mode: 'open_ticket' })));
    return true;
  }

  if (interaction.isButton() && customId === 'panel_tkt_open_edit_modal') {
    const defaultShield = emojis.shield || '<:escudo:1473536744954662965>';
    const modal = new ModalBuilder()
      .setCustomId('panel_modal_tkt_edit_open')
      .setTitle('Editar Embed do Ticket Aberto');

    modal.addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('title')
          .setLabel('Título (use {ticket_id}, {category}, {store})')
          .setValue(getSetting('ticket_open_title', 'Central de Atendimento'))
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('description')
          .setLabel('Subtítulo / mensagem inicial')
          .setPlaceholder('Ex: Seu atendimento foi iniciado com sucesso.')
          .setValue(getSetting('ticket_open_description', 'Seu atendimento foi iniciado com sucesso.'))
          .setStyle(TextInputStyle.Paragraph)
          .setRequired(false)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('banner_url')
          .setLabel('URL do Banner (opcional)')
          .setValue(getSetting('ticket_open_banner_url', ''))
          .setStyle(TextInputStyle.Short)
          .setRequired(false)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('footer')
          .setLabel('Rodapé (use {store}, {date})')
          .setValue(getSetting('ticket_open_footer', `${defaultShield} Atendimento oficial {store}. Não compartilhe senhas ou códigos.`))
          .setStyle(TextInputStyle.Short)
          .setRequired(false)
      )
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

    await interaction.reply(
      buildStatusPayload({
        type: 'success',
        title: `${UI_EMOJI.ok} Ticket Aberto Atualizado`,
        message: 'Os novos tickets usarão este visual automaticamente.',
        actionRows: backRow('panel_tkt_edit_open'),
        ephemeral: true,
      })
    );
    return true;
  }

  // ---- HORÁRIOS E EXPEDIENTE ----
  if (interaction.isButton() && customId === 'panel_tkt_hours_menu') {
    await interaction.update(buildV2UpdatePayload(buildTicketsView({ mode: 'hours' })));
    return true;
  }

  if (interaction.isChannelSelectMenu() && customId === 'panel_tkt_hours_channel') {
    const chId = interaction.values[0];
    setSetting('ticket_hours_announce_channel_id', chId);
    await interaction.update(buildV2UpdatePayload(buildTicketHoursView()));
    return true;
  }

  if (interaction.isButton() && customId === 'panel_tkt_hours_toggle_embed') {
    const next = !ticketService.getTicketHoursConfig().enabled;
    setSetting('ticket_hours_enabled', next ? 'true' : 'false');
    await ticketService.refreshTicketPanel(interaction.client).catch(() => {});
    await interaction.update(buildV2UpdatePayload(buildTicketHoursView()));
    return true;
  }

  if (interaction.isButton() && customId === 'panel_tkt_hours_toggle_block') {
    const next = !ticketService.getTicketHoursConfig().blockOutside;
    setSetting('ticket_hours_block_outside', next ? 'true' : 'false');
    await interaction.update(buildV2UpdatePayload(buildTicketHoursView()));
    return true;
  }

  if (interaction.isButton() && customId === 'panel_tkt_hours_toggle_announce') {
    const next = !ticketService.getTicketHoursConfig().announceEnabled;
    setSetting('ticket_hours_announce_enabled', next ? 'true' : 'false');
    if (next) {
      await ticketService.syncTicketScheduleAnnouncement(interaction.client, { force: false }).catch(() => {});
    }
    await interaction.update(buildV2UpdatePayload(buildTicketHoursView()));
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
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('start')
          .setLabel('Início do expediente — Seg a Sex (ex: 10:00)')
          .setValue(cfg.start)
          .setPlaceholder('10:00')
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('end')
          .setLabel('Fim do expediente — Seg a Sex (ex: 20:00)')
          .setValue(cfg.end)
          .setPlaceholder('20:00')
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('weekend')
          .setLabel('Finais de semana (ex: Horario Indefinido)')
          .setValue(cfg.weekend)
          .setPlaceholder('Horario Indefinido ou 12:00 ~ 18:00')
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
      )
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
          title: `${emojis.error} Horário Inválido`,
          message: 'Informe horários válidos no formato `HH:MM` (exemplo: `10:00` e `20:00`).',
          actionRows: backRow('panel_tkt_hours_menu'),
          ephemeral: true,
        })
      );
      return true;
    }

    setSetting('ticket_hours_start', startNorm);
    setSetting('ticket_hours_end', endNorm);
    setSetting('ticket_hours_weekend', weekendText);

    await ticketService.refreshTicketPanel(interaction.client).catch(() => {});

    await interaction.reply(
      buildStatusPayload({
        type: 'success',
        title: `${UI_EMOJI.ok} Horários Atualizados`,
        message: `Expediente definido para **${startNorm} ~ ${endNorm}** (Finais de semana: **${weekendText}**).`,
        actionRows: backRow('panel_tkt_hours_menu'),
        ephemeral: true,
      })
    );
    return true;
  }

  // ---- CATEGORIAS DE TICKET ----
  if (interaction.isButton() && customId === 'panel_tkt_manage_cats') {
    await interaction.update(buildV2UpdatePayload(buildTicketsView({ mode: 'cats' })));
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
    await interaction.update(buildV2UpdatePayload(buildTicketPublishSelectView(interaction.channelId)));
    return true;
  }

  if (interaction.isChannelSelectMenu() && customId === 'panel_sel_tkt_publish') {
    const chId = interaction.values[0];
    const sentMsg = await ticketService.publishTicketPanel(interaction.client, chId);
    const url = buildDiscordLink(interaction.guildId, chId, sentMsg?.id);
    await interaction.update(buildV2UpdatePayload(buildTicketsView()));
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
    await interaction.update(buildV2UpdatePayload(buildTicketsView()));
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
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('label').setLabel('Nome exibido no menu').setStyle(TextInputStyle.Short).setRequired(true)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('description').setLabel('Descrição curta').setStyle(TextInputStyle.Short).setRequired(true)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('emoji')
          .setLabel('Emoji da categoria (opcional)')
          .setPlaceholder('<:nome:id>, :nome: ou emoji do teclado')
          .setStyle(TextInputStyle.Short)
          .setRequired(false)
      )
    );
    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && customId === 'panel_modal_tkt_add_cat') {
    const label = interaction.fields.getTextInputValue('label');
    const description = interaction.fields.getTextInputValue('description');
    const emoji = interaction.fields.getTextInputValue('emoji').trim();
    learnEmojisFromFields(label, description, emoji);

    const created = ticketService.upsertTicketCategory({ label, description, emoji });
    const synced = await ticketService.refreshTicketPanel(interaction.client).catch(() => null);
    const url = synced ? buildDiscordLink(interaction.guildId, synced.channelId, synced.messageId) : null;

    await interaction.reply(
      buildStatusPayload({
        type: 'success',
        title: `${UI_EMOJI.ok} Categoria Salva`,
        message: `Categoria **${created.label}** adicionada.`,
        actionRows: backWithRedirectRow('panel_tkt_manage_cats', url, 'Ir para o painel'),
        ephemeral: true,
      })
    );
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
          actionRows: backRow('panel_tkt_manage_cats'),
          ephemeral: true,
        })
      );
      return true;
    }

    const modal = new ModalBuilder()
      .setCustomId(`panel_modal_tkt_edit_cat:${cat.key}`)
      .setTitle('Editar Categoria');
    modal.addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('label')
          .setLabel('Nome exibido no menu')
          .setValue(cat.label)
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('description')
          .setLabel('Descrição curta')
          .setValue(cat.description || '')
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('emoji')
          .setLabel('Emoji da categoria (opcional)')
          .setPlaceholder('<:nome:id>, :nome: ou deixe vazio p/ padrão')
          .setValue(cat.emoji || '')
          .setStyle(TextInputStyle.Short)
          .setRequired(false)
      )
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

    const updated = ticketService.upsertTicketCategory({ key, label, description, emoji });
    const synced = await ticketService.refreshTicketPanel(interaction.client).catch(() => null);
    const url = synced ? buildDiscordLink(interaction.guildId, synced.channelId, synced.messageId) : null;

    await interaction.reply(
      buildStatusPayload({
        type: 'success',
        title: `${UI_EMOJI.ok} Categoria Atualizada`,
        message: `Categoria **${updated.label}** salva e sincronizada.`,
        actionRows: backWithRedirectRow('panel_tkt_manage_cats', url, 'Ir para o painel'),
        ephemeral: true,
      })
    );
    return true;
  }

  if (interaction.isStringSelectMenu() && customId === 'panel_tkt_cat_pick_delete') {
    const key = interaction.values[0];
    const target = ticketService.getTicketCategories().find((c) => c.key === key);
    ticketService.removeTicketCategoryByKey(key);
    await ticketService.refreshTicketPanel(interaction.client).catch(() => {});
    await interaction.update(buildV2UpdatePayload(buildTicketsView({ mode: 'cats' })));
    await interaction.followUp(
      buildStatusPayload({
        type: 'warning',
        title: `${emojis.warn} Categoria Removida`,
        message: `Categoria **${target?.label || key}** removida.`,
        actionRows: backRow('panel_tkt_manage_cats'),
        ephemeral: true,
      })
    );
    return true;
  }

  // ---- CONFIGURACOES (CANAIS, CARGOS E REGRAS) ----
  if (interaction.isButton() && customId === 'panel_ch_cats') {
    await interaction.update(buildV2UpdatePayload(buildChannelsMainSelectView()));
    return true;
  }

  if (interaction.isButton() && customId === 'panel_ch_logs2') {
    await interaction.update(buildV2UpdatePayload(buildChannelsLogs2SelectView()));
    return true;
  }

  if (interaction.isChannelSelectMenu() && customId.startsWith('panel_ch_set:')) {
    const [, screen, settingKey] = customId.split(':');
    const selectedId = interaction.values[0];
    setSetting(settingKey, selectedId);
    const nextView = screen === 'logs2' ? buildChannelsLogs2SelectView() : buildChannelsMainSelectView();
    await interaction.update(buildV2UpdatePayload(nextView));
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
          title: `${emojis.error} Erro ao Criar Canais`,
          message: translateError(err),
          actionRows: backRow('panel_nav:config'),
          ephemeral: true,
        })
      );
    }
    return true;
  }

  if (interaction.isButton() && customId === 'panel_ch_roles') {
    await interaction.update(buildV2UpdatePayload(buildRolesSelectView()));
    return true;
  }

  if (interaction.isRoleSelectMenu() && customId.startsWith('panel_sel_roles:')) {
    const target = customId.split(':')[1];
    const roleIds = interaction.values;
    if (target === 'staff') setSetting('staff_role_ids', roleIds);
    else if (target === 'admin') setSetting('admin_role_ids', roleIds);
    await interaction.update(buildV2UpdatePayload(buildRolesSelectView()));
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_clear_roles:')) {
    const target = customId.split(':')[1];
    if (target === 'staff') setSetting('staff_role_ids', []);
    else if (target === 'admin') setSetting('admin_role_ids', []);
    await interaction.update(buildV2UpdatePayload(buildRolesSelectView()));
    return true;
  }

  if (interaction.isButton() && customId === 'panel_rule_toggle_email') {
    const current = getSettingBool('require_email', false);
    setSetting('require_email', current ? 'false' : 'true');
    await interaction.update(buildV2UpdatePayload(buildConfigView()));
    return true;
  }

  if (interaction.isButton() && customId === 'panel_rule_edit') {
    const modal = new ModalBuilder().setCustomId('panel_modal_rule_edit').setTitle('Editar Nome e Tempos');
    modal.addComponents(
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('store_name').setLabel('Nome da Loja').setValue(getSetting('store_name', 'WW SENSI')).setStyle(TextInputStyle.Short).setRequired(true)),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('pix_expiration_minutes').setLabel('Expiração do Pix (minutos)').setValue(String(getSettingNumber('pix_expiration_minutes', 15))).setStyle(TextInputStyle.Short).setRequired(true)),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('cart_close_after_delivery_minutes').setLabel('Fechar carrinho pós-entrega (minutos)').setValue(String(getSettingNumber('cart_close_after_delivery_minutes', 10))).setStyle(TextInputStyle.Short).setRequired(true)),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('min_account_age_days').setLabel('Idade mínima da conta — antifraude (dias)').setValue(String(getSettingNumber('min_account_age_days', 7))).setStyle(TextInputStyle.Short).setRequired(true)),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('ticket_inactivity_hours').setLabel('Inatividade de ticket para aviso (horas)').setValue(String(getSettingNumber('ticket_inactivity_hours', 24))).setStyle(TextInputStyle.Short).setRequired(true))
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
    await interaction.reply(
      buildStatusPayload({
        type: 'success',
        title: `${UI_EMOJI.ok} Configurações Salvas`,
        message: 'Nome da loja e tempos atualizados com sucesso.',
        actionRows: backRow('panel_nav:config'),
        ephemeral: true,
      })
    );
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
  handlePanelInteraction,
};