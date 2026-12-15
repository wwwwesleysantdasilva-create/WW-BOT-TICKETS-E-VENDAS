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
const { runBackupNow } = require('../jobs/autoBackup');

function backRow(customId, label = 'Voltar') {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(customId).setLabel(label).setStyle(ButtonStyle.Secondary)
    ),
  ];
}

const CHANNEL_SETTING_LABELS = {
  cart_category_id: 'Categoria de Carrinhos',
  ticket_category_id: 'Categoria de Tickets',
  log_sales_channel_id: 'Log de Vendas',
  log_stock_channel_id: 'Log de Estoque',
  log_tickets_channel_id: 'Log de Tickets (Transcripts)',
  log_security_channel_id: 'Log de Seguranca / Antifraude',
  log_med_channel_id: 'Log de Defesa MED',
  log_ratings_channel_id: 'Log de Avaliacoes',
};

async function autoCreateServerChannels(guild) {
  const me = guild.members.me || (await guild.members.fetchMe());
  if (!me.permissions.has(PermissionFlagsBits.ManageChannels)) {
    throw new Error('O bot precisa da permissao **Gerenciar Canais** (`ManageChannels`) para criar categorias e logs automaticamente.');
  }

  const staffRoles = getSettingJson('staff_role_ids', []);
  const adminRoles = getSettingJson('admin_role_ids', []);
  const allowedRoleIds = [...new Set([...staffRoles, ...adminRoles])].filter(
    (roleId) => guild.roles.cache.has(roleId)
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
      summary.push(`- ${CHANNEL_SETTING_LABELS[settingKey]}: <#${existing.id}> *(ja existia)*`);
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
    ['log_sales_channel_id', '📦・log-vendas'],
    ['log_stock_channel_id', '🔑・log-estoque'],
    ['log_tickets_channel_id', '🎫・log-tickets'],
    ['log_security_channel_id', '🛡️・log-antifraude'],
    ['log_med_channel_id', '⚖️・log-defesa-med'],
    ['log_ratings_channel_id', '⭐・log-avaliacoes'],
  ];

  for (const [settingKey, channelName] of logDefs) {
    const existingId = getSetting(settingKey, '');
    const existing = existingId ? guild.channels.cache.get(existingId) : null;
    if (existing && existing.isTextBased()) {
      summary.push(`- ${CHANNEL_SETTING_LABELS[settingKey]}: <#${existing.id}> *(ja existia)*`);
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

// -------------------- VIEWS DO PAINEL --------------------

function buildHomeView() {
  const db = getDb();
  const storeName = getSetting('store_name', 'Central de Vendas');
  const activeGw = gatewayManager.getActiveGatewayName();
  const fallbackGw = gatewayManager.getFallbackGatewayName();
  const requireEmail = getSettingBool('require_email', false);

  const productsCount = db.prepare('SELECT COUNT(*) AS cnt FROM products WHERE is_active = 1').get().cnt;
  const couponsCount = db.prepare('SELECT COUNT(*) AS cnt FROM coupons WHERE is_active = 1').get().cnt;
  const todayRevenue = db
    .prepare("SELECT COALESCE(SUM(amount_net_cents), 0) AS total, COUNT(*) AS cnt FROM orders WHERE status IN ('PAID', 'DELIVERED') AND date(paid_at) = date('now')")
    .get();

  const overview = [
    `${emojis.store} **Loja:** **${storeName}**`,
    `${emojis.gateways} **Gateway Ativo:** \`${gatewayManager.getGatewayLabel(activeGw)}\` | **Fallback:** \`${fallbackGw ? gatewayManager.getGatewayLabel(fallbackGw) : 'Nenhum'}\``,
    `${emojis.gatewayRules} **Coleta de E-mail no Pix:** \`${requireEmail ? 'ATIVADO' : 'DESATIVADO'}\``,
    `${emojis.products} **Produtos Ativos:** \`${productsCount}\` | ${emojis.coupons} **Cupons Ativos:** \`${couponsCount}\``,
    `${emojis.balance} **Vendas Hoje:** \`${theme.formatCurrency(todayRevenue.total)}\` (\`${todayRevenue.cnt}\` pedido(s))`,
  ].join('\n');

  const row1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('panel_nav:gateways').setLabel('Gateways Pix').setEmoji(emojis.toComponent(emojis.gateways)).setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId('panel_nav:products').setLabel('Produtos e Estoque').setEmoji(emojis.toComponent(emojis.store)).setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId('panel_nav:coupons').setLabel('Cupons').setEmoji(emojis.toComponent(emojis.coupons)).setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId('panel_nav:tickets').setLabel('Tickets').setEmoji(emojis.toComponent(emojis.tickets)).setStyle(ButtonStyle.Primary)
  );

  const row2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('panel_nav:channels').setLabel('Canais e Cargos').setEmoji(emojis.toComponent(emojis.roles)).setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('panel_nav:rules').setLabel('Regras e Toggles').setEmoji(emojis.toComponent(emojis.gatewayRules)).setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('panel_nav:stats').setLabel('Estatisticas e Backup').setEmoji(emojis.toComponent(emojis.ranking)).setStyle(ButtonStyle.Success)
  );

  return createContainer({
    color: null,
    title: `${emojis.store} Painel Administrativo — ${storeName}`,
    sections: [overview],
    actionRows: [row1, row2],
    footer: `Volume: ${paths.dataDir} | Use os botoes abaixo para navegar`,
  });
}

function buildGatewaysView() {
  const list = gatewayManager.listConfiguredGateways();
  const active = gatewayManager.getActiveGatewayName();
  const fallback = gatewayManager.getFallbackGatewayName();

  const lines = list
    .map((g) => {
      const tags = [];
      if (g.name === active) tags.push('ATIVO');
      if (g.name === fallback) tags.push('FALLBACK');
      const tagStr = tags.length ? ` [${tags.join(' / ')}]` : '';
      return `${emojis.arrow} **${g.label}** (\`${g.name}\`)${tagStr} — Credenciais: \`${g.configured ? 'CONFIGURADO' : 'NAO CONFIGURADO'}\``;
    })
    .join('\n');

  const webhookBase = env.publicBaseUrl || 'https://SUA-URL-RAILWAY';
  const webhookInfo = [
    `${emojis.link} **URLs de Webhook (configure no painel do gateway):**`,
    `- PushinPay: \`${webhookBase}/webhooks/pushinpay?secret=SEU_WEBHOOK_SECRET\``,
    `- Mercado Pago: \`${webhookBase}/webhooks/mercadopago?secret=SEU_WEBHOOK_SECRET\``,
    `- Efi Bank: \`${webhookBase}/webhooks/efi?secret=SEU_WEBHOOK_SECRET\``,
    `- Asaas: \`${webhookBase}/webhooks/asaas?secret=SEU_WEBHOOK_SECRET\``,
  ].join('\n');

  const configSelect = new StringSelectMenuBuilder()
    .setCustomId('panel_gw_config')
    .setPlaceholder('Configurar credenciais de um gateway')
    .addOptions(
      list.map((g) =>
        new StringSelectMenuOptionBuilder()
          .setLabel(`Configurar ${g.label}`)
          .setDescription(g.configured ? 'Ja configurado (clique para atualizar)' : 'Clique para inserir chaves/tokens')
          .setEmoji(emojis.toComponent(emojis.gateways))
          .setValue(g.name)
      )
    );

  const activeSelect = new StringSelectMenuBuilder()
    .setCustomId('panel_gw_active')
    .setPlaceholder('Selecionar Gateway Principal (Ativo)')
    .addOptions(
      list.map((g) =>
        new StringSelectMenuOptionBuilder()
          .setLabel(`Principal: ${g.label}`)
          .setEmoji(emojis.toComponent(emojis.pix))
          .setValue(g.name)
          .setDefault(g.name === active)
      )
    );

  const fallbackSelect = new StringSelectMenuBuilder()
    .setCustomId('panel_gw_fallback')
    .setPlaceholder('Selecionar Gateway de Fallback Automatico')
    .addOptions([
      new StringSelectMenuOptionBuilder().setLabel('Sem Fallback (Desativado)').setValue('NONE').setDefault(!fallback),
      ...list.map((g) =>
        new StringSelectMenuOptionBuilder()
          .setLabel(`Fallback: ${g.label}`)
          .setValue(g.name)
          .setDefault(g.name === fallback)
      ),
    ]);

  const btnRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('panel_gw_test').setLabel('Testar Gateway Ativo').setEmoji(emojis.toComponent(emojis.check)).setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId('panel_nav:home').setLabel('Voltar').setStyle(ButtonStyle.Secondary)
  );

  return createContainer({
    color: null,
    title: `${emojis.gateways} Gestao de Multiplos Gateways Pix`,
    sections: [lines, webhookInfo],
    actionRows: [
      new ActionRowBuilder().addComponents(configSelect),
      new ActionRowBuilder().addComponents(activeSelect),
      new ActionRowBuilder().addComponents(fallbackSelect),
      btnRow,
    ],
    footer: 'Credenciais salvas com criptografia AES-256-GCM no SQLite.',
  });
}

function buildProductsView() {
  const products = salesService.listProducts(true);

  const lines = products.length
    ? products
        .slice(0, 15)
        .map((p) => {
          const full = salesService.getProductWithVariations(p.id);
          return `${emojis.arrow} \`#${p.id}\` **${p.name}** | Variacoes: \`${full.variations.length}\` | Painel: ${p.panel_channel_id ? `<#${p.panel_channel_id}>` : '`Nao publicado`'}`;
        })
        .join('\n')
    : '`Nenhum produto cadastrado ainda. Clique em Criar Produto abaixo.`';

  const actionRows = [];

  if (products.length > 0) {
    const select = new StringSelectMenuBuilder()
      .setCustomId('panel_prod_manage')
      .setPlaceholder('Selecione um produto para gerenciar variacoes e estoque')
      .addOptions(
        products.slice(0, 25).map((p) =>
          new StringSelectMenuOptionBuilder()
            .setLabel(theme.truncate(`#${p.id} — ${p.name}`, 95))
            .setDescription(theme.truncate(p.description, 95))
            .setEmoji(emojis.toComponent(emojis.products))
            .setValue(String(p.id))
        )
      );
    actionRows.push(new ActionRowBuilder().addComponents(select));
  }

  actionRows.push(
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('panel_prod_create').setLabel('Criar Produto').setEmoji(emojis.toComponent(emojis.order)).setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId('panel_nav:home').setLabel('Voltar').setStyle(ButtonStyle.Secondary)
    )
  );

  return createContainer({
    color: null,
    title: `${emojis.store} Produtos, Variacoes e Estoque Misto`,
    sections: [lines],
    actionRows,
    footer: `Total de produtos ativos: ${products.length}`,
  });
}

function buildProductDetailView(productId) {
  const product = salesService.getProductWithVariations(productId);
  if (!product || !product.is_active) return buildProductsView();

  const isPublished = Boolean(product.panel_channel_id && product.panel_message_id);
  const autoDeliveryOn =
    product.auto_delivery === undefined || product.auto_delivery === null
      ? true
      : Boolean(product.auto_delivery);

  const headerInfo = [
    `${emojis.products} **ID:** \`#${product.id}\` | **Nome:** **${product.name}**`,
    `**Descricao:** ${theme.truncate(product.description, 380)}`,
    `**Banner:** ${product.banner_url ? `\`${theme.truncate(product.banner_url, 120)}\`` : '`Nenhum`'}`,
    `${emojis.preview} **Preview:** ${product.preview_url ? `\`${theme.truncate(product.preview_url, 120)}\`` : '`Nao definida`'}`,
    `${emojis.delivered} **Selo Entrega Automatica:** \`${autoDeliveryOn ? 'ON' : 'OFF'}\``,
    `**Painel Publicado:** ${product.panel_channel_id ? `<#${product.panel_channel_id}>` : '`Ainda nao publicado`'}`,
  ].join('\n');

  const varsText = product.variations.length
    ? product.variations
        .map(
          (v) =>
            `${emojis.arrow} \`#${v.id}\` **${v.name}** | ${emojis.price} \`${theme.formatCurrency(v.price_cents)}\` | Tipo: \`${v.stock_type}\` | ${emojis.stock} \`${v.stock.label}\` | Cargo: ${v.role_id ? `<@&${v.role_id}>` : '`Nenhum`'}`
        )
        .join('\n')
    : '`Nenhuma variacao cadastrada. Adicione pelo menos uma variacao para vender.`';

  const actionRows = [];
  if (product.variations.length > 0) {
    const varSelect = new StringSelectMenuBuilder()
      .setCustomId(`panel_var_manage:${product.id}`)
      .setPlaceholder('Selecionar variacao para alterar preco, estoque ou cargo')
      .addOptions(
        product.variations.slice(0, 25).map((v) =>
          new StringSelectMenuOptionBuilder()
            .setLabel(theme.truncate(`#${v.id} ${v.name} — ${theme.formatCurrency(v.price_cents)}`, 95))
            .setDescription(theme.truncate(`${v.stock_type} | Estoque: ${v.stock.label}`, 95))
            .setEmoji(emojis.toComponent(emojis.stock))
            .setValue(String(v.id))
        )
      );
    actionRows.push(new ActionRowBuilder().addComponents(varSelect));
  }

  actionRows.push(
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`panel_var_create:${product.id}`).setLabel('Adicionar Variacao').setEmoji(emojis.toComponent(emojis.order)).setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(`panel_prod_publish:${product.id}`).setLabel('Publicar Painel').setEmoji(emojis.toComponent(emojis.globe)).setStyle(ButtonStyle.Primary),
      new ButtonBuilder()
        .setCustomId(`panel_prod_sync:${product.id}`)
        .setLabel('Sincronizar Vitrine')
        .setEmoji(emojis.toComponent(emojis.check))
        .setStyle(ButtonStyle.Primary)
        .setDisabled(!isPublished)
    )
  );

  actionRows.push(
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`panel_prod_edit:${product.id}`).setLabel('Editar Produto').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId(`panel_prod_toggle_auto:${product.id}`)
        .setLabel(`Entrega Auto: ${autoDeliveryOn ? 'ON' : 'OFF'}`)
        .setEmoji(emojis.toComponent(autoDeliveryOn ? emojis.check : emojis.error))
        .setStyle(autoDeliveryOn ? ButtonStyle.Success : ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`panel_prod_delete:${product.id}`).setLabel('Excluir').setEmoji(emojis.toComponent(emojis.error)).setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId('panel_nav:products').setLabel('Voltar').setStyle(ButtonStyle.Secondary)
    )
  );

  return createContainer({
    color: null,
    title: `${emojis.products} Gerenciar Produto #${product.id} — ${product.name}`,
    sections: [headerInfo, `**Variacoes:**\n${varsText}`],
    actionRows,
    footer: 'Selecione uma variacao acima para alterar preco, estoque ou cargo.',
  });
}

function buildProductPublishSelectView(productId, currentChannelId) {
  const product = salesService.getProductWithVariations(productId);
  if (!product) return buildProductsView();

  const desc = [
    `Selecione abaixo o canal onde a vitrine de **${product.name}** (\`#${product.id}\`) sera publicada.`,
    `Canal atual desta conversa: <#${currentChannelId}>`,
  ].join('\n');

  const channelSelect = new ChannelSelectMenuBuilder()
    .setCustomId(`panel_sel_prod_publish:${product.id}`)
    .setPlaceholder('Selecionar canal para publicar a vitrine')
    .setChannelTypes([ChannelType.GuildText, ChannelType.GuildAnnouncement]);

  const btnRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`panel_prod_publish_here:${product.id}`)
      .setLabel('Publicar neste canal')
      .setEmoji(emojis.toComponent(emojis.globe))
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`panel_prod_back:${product.id}`)
      .setLabel('Voltar')
      .setStyle(ButtonStyle.Secondary)
  );

  return createContainer({
    color: null,
    title: `${emojis.globe} Publicar Vitrine — ${product.name}`,
    sections: [desc],
    actionRows: [new ActionRowBuilder().addComponents(channelSelect), btnRow],
    footer: 'Ao selecionar um canal no menu, a vitrine e enviada imediatamente.',
  });
}

function buildVariationDetailView(variationId) {
  const v = salesService.getVariationById(variationId);
  if (!v || !v.is_active) return buildProductsView();

  const details = [
    `${emojis.products} **Variacao:** **${v.name}** (\`#${v.id}\`)`,
    `${emojis.price} **Preco:** \`${theme.formatCurrency(v.price_cents)}\``,
    `**Descricao:** ${v.description ? v.description : '`Nenhuma`'}`,
    `${emojis.stock} **Tipo de Estoque:** \`${v.stock_type}\``,
    `**Disponivel:** \`${v.stock.label}\` | **Vendidos:** \`${v.sold_count || 0}\``,
    `${emojis.roles} **Cargo Automatico:** ${v.role_id ? `<@&${v.role_id}>` : '`Nenhum`'}`,
    `${emojis.warn} **Alerta Estoque Minimo:** \`${v.low_stock_alert}\``,
    v.stock_type === 'FIXO'
      ? `**Conteudo Fixo:** \`\`\`\n${theme.truncate(v.fixed_content || '(Vazio)', 600)}\n\`\`\``
      : '',
  ]
    .filter(Boolean)
    .join('\n');

  const roleSelect = new RoleSelectMenuBuilder()
    .setCustomId(`panel_var_role:${v.id}`)
    .setPlaceholder('Selecionar Cargo Automatico ao comprar (opcional)')
    .setMinValues(1)
    .setMaxValues(1);

  const stockButtons = [];
  if (v.stock_type === 'UNITARIO') {
    stockButtons.push(
      new ButtonBuilder().setCustomId(`panel_stock_add:${v.id}`).setLabel('Abastecer Estoque').setEmoji(emojis.toComponent(emojis.stock)).setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(`panel_stock_peek:${v.id}`).setLabel('Ver Estoque').setEmoji(emojis.toComponent(emojis.preview)).setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId(`panel_stock_clear:${v.id}`).setLabel('Limpar Estoque').setEmoji(emojis.toComponent(emojis.error)).setStyle(ButtonStyle.Danger)
    );
  } else {
    stockButtons.push(
      new ButtonBuilder().setCustomId(`panel_stock_fixed:${v.id}`).setLabel('Editar Entrega Fixa').setEmoji(emojis.toComponent(emojis.stock)).setStyle(ButtonStyle.Success)
    );
  }

  const manageButtons = [
    new ButtonBuilder().setCustomId(`panel_var_edit:${v.id}`).setLabel('Editar Preco / Dados').setEmoji(emojis.toComponent(emojis.price)).setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(`panel_var_role_clear:${v.id}`)
      .setLabel('Remover Cargo')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(!v.role_id),
    new ButtonBuilder().setCustomId(`panel_var_delete:${v.product_id}:${v.id}`).setLabel('Excluir Variacao').setEmoji(emojis.toComponent(emojis.error)).setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId(`panel_prod_back:${v.product_id}`).setLabel('Voltar').setStyle(ButtonStyle.Secondary),
  ];

  return createContainer({
    color: null,
    title: `${emojis.stock} Estoque e Configuracao — ${v.name}`,
    sections: [details],
    actionRows: [
      new ActionRowBuilder().addComponents(roleSelect),
      new ActionRowBuilder().addComponents(stockButtons),
      new ActionRowBuilder().addComponents(manageButtons),
    ],
    footer: `Produto #${v.product_id} | Alteracoes de preco sincronizam com a vitrine automaticamente.`,
  });
}

function buildCouponsView() {
  const coupons = salesService.listCoupons();
  const lines = coupons.length
    ? coupons
        .slice(0, 15)
        .map((c) => {
          const val = c.discount_type === 'PERCENT' ? `${c.discount_value}%` : theme.formatCurrency(c.discount_value);
          return `${emojis.arrow} \`${c.code}\` | Desconto: **${val}** | Usos: \`${c.uses_count}/${c.max_uses || '∞'}\` | Status: \`${c.is_active ? 'ATIVO' : 'INATIVO'}\``;
        })
        .join('\n')
    : '`Nenhum cupom cadastrado.`';

  const actionRows = [];
  if (coupons.length > 0) {
    const toggleSel = new StringSelectMenuBuilder()
      .setCustomId('panel_coupon_action')
      .setPlaceholder('Alternar status (Ativar/Desativar) ou Excluir cupom')
      .addOptions(
        coupons.slice(0, 12).flatMap((c) => [
          new StringSelectMenuOptionBuilder()
            .setLabel(theme.truncate(`${c.is_active ? 'Desativar' : 'Ativar'} cupom ${c.code}`, 95))
            .setEmoji(emojis.toComponent(emojis.coupons))
            .setValue(`TOGGLE:${c.code}`),
          new StringSelectMenuOptionBuilder()
            .setLabel(theme.truncate(`Excluir cupom ${c.code}`, 95))
            .setEmoji(emojis.toComponent(emojis.error))
            .setValue(`DELETE:${c.code}`),
        ])
      );
    actionRows.push(new ActionRowBuilder().addComponents(toggleSel));
  }

  actionRows.push(
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('panel_coupon_create').setLabel('Criar Cupom').setEmoji(emojis.toComponent(emojis.coupons)).setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId('panel_nav:home').setLabel('Voltar').setStyle(ButtonStyle.Secondary)
    )
  );

  return createContainer({
    color: null,
    title: `${emojis.coupons} Gestao de Cupons de Desconto`,
    sections: [lines],
    actionRows,
  });
}

function buildTicketsView() {
  const categories = ticketService.getTicketCategories();
  const panelCh = getSetting('ticket_panel_channel_id', '');
  const idleHours = getSettingNumber('ticket_inactivity_hours', 24);
  const graceHours = getSettingNumber('ticket_inactivity_grace_hours', 6);

  const lines = [
    `${emojis.tickets} **Painel Publicado em:** ${panelCh ? `<#${panelCh}>` : '`Nao publicado`'}`,
    `${emojis.clock} **Fechamento por Inatividade:** Aviso apos \`${idleHours}h\` | Fecha apos +\`${graceHours}h\``,
    '',
    '**Categorias Atuais:**',
    ...categories.map((c) => `${emojis.arrow} \`${c.key}\` — **${c.label}**: ${c.description || '-'}`),
  ].join('\n');

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('panel_tkt_publish').setLabel('Publicar Painel de Tickets').setEmoji(emojis.toComponent(emojis.tickets)).setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId('panel_tkt_add_cat').setLabel('Adicionar Categoria').setEmoji(emojis.toComponent(emojis.order)).setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId('panel_tkt_del_cat').setLabel('Remover Categoria').setEmoji(emojis.toComponent(emojis.error)).setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId('panel_nav:home').setLabel('Voltar').setStyle(ButtonStyle.Secondary)
  );

  return createContainer({
    color: null,
    title: `${emojis.tickets} Configuracao de Tickets e Transcripts HTML`,
    sections: [lines],
    actionRows: [row],
  });
}

function buildTicketPublishSelectView(currentChannelId) {
  const desc = [
    'Selecione abaixo o canal onde o **Painel de Atendimento (Tickets)** sera publicado.',
    `Canal atual desta conversa: <#${currentChannelId}>`,
  ].join('\n');

  const channelSelect = new ChannelSelectMenuBuilder()
    .setCustomId('panel_sel_tkt_publish')
    .setPlaceholder('Selecionar canal para publicar painel de tickets')
    .setChannelTypes([ChannelType.GuildText, ChannelType.GuildAnnouncement]);

  const btnRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('panel_tkt_publish_here')
      .setLabel('Publicar neste canal')
      .setEmoji(emojis.toComponent(emojis.tickets))
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId('panel_nav:tickets')
      .setLabel('Voltar')
      .setStyle(ButtonStyle.Secondary)
  );

  return createContainer({
    color: null,
    title: `${emojis.tickets} Publicar Painel de Tickets`,
    sections: [desc],
    actionRows: [new ActionRowBuilder().addComponents(channelSelect), btnRow],
    footer: 'Ao selecionar o canal, o painel e publicado automaticamente.',
  });
}

function buildChannelsView() {
  const staffRoles = getSettingJson('staff_role_ids', []);
  const adminRoles = getSettingJson('admin_role_ids', []);

  const fmtCh = (key) => {
    const val = getSetting(key, '');
    return val ? `<#${val}>` : '`Nao definido`';
  };

  const lines = [
    `**Categoria de Carrinhos:** ${fmtCh('cart_category_id')}`,
    `**Categoria de Tickets:** ${fmtCh('ticket_category_id')}`,
    `**Log de Vendas:** ${fmtCh('log_sales_channel_id')}`,
    `**Log de Estoque:** ${fmtCh('log_stock_channel_id')}`,
    `**Log de Tickets (Transcripts):** ${fmtCh('log_tickets_channel_id')}`,
    `**Log de Seguranca / Antifraude:** ${fmtCh('log_security_channel_id')}`,
    `**Log de Defesa MED:** ${fmtCh('log_med_channel_id')}`,
    `**Log de Avaliacoes:** ${fmtCh('log_ratings_channel_id')}`,
    `${emojis.roles} **Cargos de Staff:** ${staffRoles.length ? staffRoles.map((r) => `<@&${r}>`).join(', ') : '`Nenhum`'}`,
    `${emojis.roles} **Cargos de Admin:** ${adminRoles.length ? adminRoles.map((r) => `<@&${r}>`).join(', ') : '`Apenas Permissao Administrador`'}`,
  ].join('\n');

  const row1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('panel_ch_cats').setLabel('Categorias e Logs Principais').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId('panel_ch_logs2').setLabel('Logs Antifraude / MED / Notas').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId('panel_ch_auto_create').setLabel('Criar Canais Automaticamente').setEmoji(emojis.toComponent(emojis.check)).setStyle(ButtonStyle.Success)
  );

  const row2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('panel_ch_roles').setLabel('Cargos Staff e Admin').setEmoji(emojis.toComponent(emojis.roles)).setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('panel_nav:home').setLabel('Voltar').setStyle(ButtonStyle.Secondary)
  );

  return createContainer({
    color: null,
    title: `${emojis.roles} Canais de Logs, Categorias e Cargos`,
    sections: [lines],
    actionRows: [row1, row2],
    footer: 'Selecione canais e cargos nos menus nativos ou crie os logs automaticamente.',
  });
}

function buildChannelsMainSelectView() {
  const fmtCh = (key) => {
    const val = getSetting(key, '');
    return val ? `<#${val}>` : '`Nao definido`';
  };

  const lines = [
    'Selecione cada categoria ou canal de log diretamente nos menus abaixo:',
    '',
    `**1. Categoria de Carrinhos:** ${fmtCh('cart_category_id')}`,
    `**2. Categoria de Tickets:** ${fmtCh('ticket_category_id')}`,
    `**3. Log de Vendas:** ${fmtCh('log_sales_channel_id')}`,
    `**4. Log de Estoque:** ${fmtCh('log_stock_channel_id')}`,
  ].join('\n');

  const selCartCat = new ChannelSelectMenuBuilder()
    .setCustomId('panel_ch_set:main:cart_category_id')
    .setPlaceholder('1. Selecionar Categoria de Carrinhos')
    .setChannelTypes([ChannelType.GuildCategory]);

  const selTktCat = new ChannelSelectMenuBuilder()
    .setCustomId('panel_ch_set:main:ticket_category_id')
    .setPlaceholder('2. Selecionar Categoria de Tickets')
    .setChannelTypes([ChannelType.GuildCategory]);

  const selLogSales = new ChannelSelectMenuBuilder()
    .setCustomId('panel_ch_set:main:log_sales_channel_id')
    .setPlaceholder('3. Selecionar Canal Log de Vendas')
    .setChannelTypes([ChannelType.GuildText]);

  const selLogStock = new ChannelSelectMenuBuilder()
    .setCustomId('panel_ch_set:main:log_stock_channel_id')
    .setPlaceholder('4. Selecionar Canal Log de Estoque')
    .setChannelTypes([ChannelType.GuildText]);

  const btnRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('panel_ch_logs2').setLabel('Proximo: Logs Tickets / MED / Notas').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId('panel_ch_auto_create').setLabel('Criar Todos Automaticamente').setEmoji(emojis.toComponent(emojis.check)).setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId('panel_nav:channels').setLabel('Voltar').setStyle(ButtonStyle.Secondary)
  );

  return createContainer({
    color: null,
    title: `${emojis.roles} Categorias e Logs Principais (1/2)`,
    sections: [lines],
    actionRows: [
      new ActionRowBuilder().addComponents(selCartCat),
      new ActionRowBuilder().addComponents(selTktCat),
      new ActionRowBuilder().addComponents(selLogSales),
      new ActionRowBuilder().addComponents(selLogStock),
      btnRow,
    ],
    footer: 'Cada selecao e salva instantaneamente no SQLite.',
  });
}

function buildChannelsLogs2SelectView() {
  const fmtCh = (key) => {
    const val = getSetting(key, '');
    return val ? `<#${val}>` : '`Nao definido`';
  };

  const lines = [
    'Selecione os canais restantes diretamente nos menus abaixo:',
    '',
    `**5. Log de Tickets (Transcripts):** ${fmtCh('log_tickets_channel_id')}`,
    `**6. Log de Seguranca / Antifraude:** ${fmtCh('log_security_channel_id')}`,
    `**7. Log de Defesa MED:** ${fmtCh('log_med_channel_id')}`,
    `**8. Log de Avaliacoes:** ${fmtCh('log_ratings_channel_id')}`,
  ].join('\n');

  const selLogTickets = new ChannelSelectMenuBuilder()
    .setCustomId('panel_ch_set:logs2:log_tickets_channel_id')
    .setPlaceholder('5. Selecionar Canal Log de Tickets')
    .setChannelTypes([ChannelType.GuildText]);

  const selLogSec = new ChannelSelectMenuBuilder()
    .setCustomId('panel_ch_set:logs2:log_security_channel_id')
    .setPlaceholder('6. Selecionar Canal Alertas Antifraude')
    .setChannelTypes([ChannelType.GuildText]);

  const selLogMed = new ChannelSelectMenuBuilder()
    .setCustomId('panel_ch_set:logs2:log_med_channel_id')
    .setPlaceholder('7. Selecionar Canal Defesa de MED')
    .setChannelTypes([ChannelType.GuildText]);

  const selLogRatings = new ChannelSelectMenuBuilder()
    .setCustomId('panel_ch_set:logs2:log_ratings_channel_id')
    .setPlaceholder('8. Selecionar Canal Avaliacoes')
    .setChannelTypes([ChannelType.GuildText]);

  const btnRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('panel_ch_cats').setLabel('Anterior: Categorias e Vendas').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId('panel_ch_auto_create').setLabel('Criar Todos Automaticamente').setEmoji(emojis.toComponent(emojis.check)).setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId('panel_nav:channels').setLabel('Voltar').setStyle(ButtonStyle.Secondary)
  );

  return createContainer({
    color: null,
    title: `${emojis.audit} Logs de Tickets, Antifraude e MED (2/2)`,
    sections: [lines],
    actionRows: [
      new ActionRowBuilder().addComponents(selLogTickets),
      new ActionRowBuilder().addComponents(selLogSec),
      new ActionRowBuilder().addComponents(selLogMed),
      new ActionRowBuilder().addComponents(selLogRatings),
      btnRow,
    ],
    footer: 'Cada selecao e salva instantaneamente no SQLite.',
  });
}

function buildRolesSelectView() {
  const staffRoles = getSettingJson('staff_role_ids', []);
  const adminRoles = getSettingJson('admin_role_ids', []);

  const lines = [
    'Selecione os cargos diretamente nos menus nativos abaixo (voce pode marcar varios):',
    '',
    `${emojis.roles} **Cargos de Staff (Atendimento/Tickets):** ${staffRoles.length ? staffRoles.map((r) => `<@&${r}>`).join(', ') : '`Nenhum`'}`,
    `${emojis.roles} **Cargos de Admin (Acesso ao /painel):** ${adminRoles.length ? adminRoles.map((r) => `<@&${r}>`).join(', ') : '`Apenas Permissao Administrador`'}`,
  ].join('\n');

  const staffSelect = new RoleSelectMenuBuilder()
    .setCustomId('panel_sel_roles:staff')
    .setPlaceholder('Selecionar Cargos de Staff (marque 1 ou mais)')
    .setMinValues(1)
    .setMaxValues(10);

  const adminSelect = new RoleSelectMenuBuilder()
    .setCustomId('panel_sel_roles:admin')
    .setPlaceholder('Selecionar Cargos de Admin (marque 1 ou mais)')
    .setMinValues(1)
    .setMaxValues(10);

  const btnRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('panel_clear_roles:staff')
      .setLabel('Limpar Staff')
      .setEmoji(emojis.toComponent(emojis.error))
      .setStyle(ButtonStyle.Danger)
      .setDisabled(staffRoles.length === 0),
    new ButtonBuilder()
      .setCustomId('panel_clear_roles:admin')
      .setLabel('Limpar Admin')
      .setEmoji(emojis.toComponent(emojis.error))
      .setStyle(ButtonStyle.Danger)
      .setDisabled(adminRoles.length === 0),
    new ButtonBuilder().setCustomId('panel_nav:channels').setLabel('Voltar').setStyle(ButtonStyle.Secondary)
  );

  return createContainer({
    color: null,
    title: `${emojis.roles} Cargos de Staff e Admin`,
    sections: [lines],
    actionRows: [
      new ActionRowBuilder().addComponents(staffSelect),
      new ActionRowBuilder().addComponents(adminSelect),
      btnRow,
    ],
    footer: 'Os cargos selecionados sao salvos na hora no SQLite.',
  });
}

function buildRulesView() {
  const requireEmail = getSettingBool('require_email', false);
  const storeName = getSetting('store_name', 'Central de Vendas');
  const pixExp = getSettingNumber('pix_expiration_minutes', 15);
  const cartClose = getSettingNumber('cart_close_after_delivery_minutes', 10);
  const minAge = getSettingNumber('min_account_age_days', 7);
  const idleHours = getSettingNumber('ticket_inactivity_hours', 24);
  const graceHours = getSettingNumber('ticket_inactivity_grace_hours', 6);

  const lines = [
    `${emojis.store} **Nome da Loja:** **${storeName}**`,
    `${emojis.gatewayRules} **Coleta de E-mail antes do Pix:** \`${requireEmail ? 'ATIVADO' : 'DESATIVADO'}\``,
    `${emojis.clock} **Expiracao do Pix:** \`${pixExp} minuto(s)\``,
    `${emojis.clock} **Auto-fechamento do Carrinho pos-entrega:** \`${cartClose} minuto(s)\``,
    `${emojis.warn} **Alerta Antifraude — Idade minima da conta:** \`${minAge} dia(s)\``,
    `${emojis.tickets} **Inatividade de Ticket:** Aviso em \`${idleHours}h\` | Fechamento apos \`${graceHours}h\``,
  ].join('\n');

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('panel_rule_toggle_email')
      .setLabel(`Coleta de E-mail: ${requireEmail ? 'ATIVADO' : 'DESATIVADO'}`)
      .setEmoji(emojis.toComponent(requireEmail ? emojis.check : emojis.error))
      .setStyle(requireEmail ? ButtonStyle.Success : ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('panel_rule_edit').setLabel('Editar Nome e Tempos').setEmoji(emojis.toComponent(emojis.clock)).setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId('panel_nav:home').setLabel('Voltar').setStyle(ButtonStyle.Secondary)
  );

  return createContainer({
    color: null,
    title: `${emojis.gatewayRules} Regras de Negocio e Toggles`,
    sections: [lines],
    actionRows: [row],
    footer: 'Alteracoes entram em vigor imediatamente sem reiniciar o bot.',
  });
}

function buildStatsView() {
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

  const finLines = [
    `${emojis.balance} **Hoje:** \`${theme.formatCurrency(revToday.t)}\` (\`${revToday.c}\` venda(s))`,
    `${emojis.calendar} **Ultimos 7 dias:** \`${theme.formatCurrency(rev7.t)}\` (\`${rev7.c}\` venda(s))`,
    `${emojis.calendar} **Ultimos 30 dias:** \`${theme.formatCurrency(rev30.t)}\` (\`${rev30.c}\` venda(s))`,
    `${emojis.ranking} **Total Geral:** \`${theme.formatCurrency(revAll.t)}\` (\`${revAll.c}\` venda(s))`,
    `${emojis.hammer} **Casos de MED:** \`${medCount}\` | **Nota Media Tickets:** \`${ratingStats.cnt ? `${Number(ratingStats.avg).toFixed(2)}/5 (${ratingStats.cnt})` : 'Sem notas'}\``,
  ].join('\n');

  const volLines = [
    `${emojis.audit} **Diretorio Volume:** \`${paths.dataDir}\``,
    `**SQLite (\`database.sqlite\`):** \`${dbSizeKb} KB\``,
    `**Backups salvos:** \`${backupsCnt}\` | **Transcripts HTML:** \`${transcriptsCnt}\` | **Arquivos MED:** \`${medFilesCnt}\``,
    `${emojis.clock} **Uptime do Processo:** \`${Math.floor(process.uptime() / 60)} min\``,
  ].join('\n');

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('panel_backup_now').setLabel('Fazer Backup Manual Agora').setEmoji(emojis.toComponent(emojis.audit)).setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId('panel_nav:home').setLabel('Voltar').setStyle(ButtonStyle.Secondary)
  );

  return createContainer({
    color: null,
    title: `${emojis.ranking} Estatisticas Financeiras e Saude do Volume /data`,
    sections: [finLines, volLines],
    actionRows: [row],
  });
}

// -------------------- ROTEADOR DE INTERACOES DO PAINEL --------------------

async function handlePanelInteraction(interaction) {
  const customId = interaction.customId || '';
  if (!customId.startsWith('panel_')) return false;

  if (!(await ensureAdmin(interaction))) return true;

  // Navegacao principal
  if (interaction.isButton() && customId.startsWith('panel_nav:')) {
    const view = customId.split(':')[1];
    const map = {
      home: buildHomeView,
      gateways: buildGatewaysView,
      products: buildProductsView,
      coupons: buildCouponsView,
      tickets: buildTicketsView,
      channels: buildChannelsView,
      rules: buildRulesView,
      stats: buildStatsView,
    };
    const builder = map[view] || buildHomeView;
    await interaction.update(buildV2UpdatePayload(builder()));
    return true;
  }

  // ---- GATEWAYS ----
  if (interaction.isStringSelectMenu() && customId === 'panel_gw_active') {
    gatewayManager.setActiveGateway(interaction.values[0]);
    await interaction.update(buildV2UpdatePayload(buildGatewaysView()));
    return true;
  }

  if (interaction.isStringSelectMenu() && customId === 'panel_gw_fallback') {
    const val = interaction.values[0];
    gatewayManager.setFallbackGateway(val === 'NONE' ? '' : val);
    await interaction.update(buildV2UpdatePayload(buildGatewaysView()));
    return true;
  }

  if (interaction.isButton() && customId === 'panel_gw_test') {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const active = gatewayManager.getActiveGatewayName();
    const res = await gatewayManager.testGatewayConnection(active);
    await interaction.editReply(
      buildStatusPayload({
        type: res.ok ? 'success' : 'danger',
        title: `${res.ok ? emojis.check : emojis.error} Teste de Conexao — ${gatewayManager.getGatewayLabel(active)}`,
        message: res.message,
        actionRows: backRow('panel_nav:gateways', 'Voltar'),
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
          new TextInputBuilder().setCustomId('access_token').setLabel('Access Token (Producao)').setStyle(TextInputStyle.Short).setRequired(true)
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder().setCustomId('default_payer_email').setLabel('E-mail padrao do pagador (fallback)').setValue('cliente@loja.com').setStyle(TextInputStyle.Short).setRequired(false)
        )
      );
    } else if (gw === 'efi') {
      modal.addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder().setCustomId('client_id').setLabel('Client ID Efi Bank').setStyle(TextInputStyle.Short).setRequired(true)
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder().setCustomId('client_secret').setLabel('Client Secret Efi Bank').setStyle(TextInputStyle.Short).setRequired(true)
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder().setCustomId('pix_key').setLabel('Chave Pix cadastrada na Efi').setStyle(TextInputStyle.Short).setRequired(true)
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
          new TextInputBuilder().setCustomId('default_customer_id').setLabel('Customer ID padrao (opcional)').setStyle(TextInputStyle.Short).setRequired(false)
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
        title: `${emojis.check} Credenciais Salvas`,
        message: `Credenciais de **${gatewayManager.getGatewayLabel(gw)}** criptografadas e gravadas no banco com sucesso.`,
        actionRows: backRow('panel_nav:gateways', 'Voltar'),
        ephemeral: true,
      })
    );
    return true;
  }

  // ---- PRODUTOS, VARIACOES E ESTOQUE ----
  if (interaction.isButton() && customId === 'panel_prod_create') {
    const modal = new ModalBuilder().setCustomId('panel_modal_prod_create').setTitle('Criar Novo Produto');
    modal.addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('name').setLabel('Nome do Produto').setStyle(TextInputStyle.Short).setRequired(true)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('description').setLabel('Descricao completa').setStyle(TextInputStyle.Paragraph).setRequired(true)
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
    const prod = salesService.createProduct({
      name: interaction.fields.getTextInputValue('name'),
      description: interaction.fields.getTextInputValue('description'),
      bannerUrl: interaction.fields.getTextInputValue('banner_url') || null,
      previewUrl: interaction.fields.getTextInputValue('preview_url') || null,
    });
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
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      const synced = await cartHandler.refreshProductPanel(interaction.client, prodId, { strict: true });
      await interaction.editReply(
        buildStatusPayload({
          type: 'success',
          title: `${emojis.check} Vitrine Sincronizada`,
          message: `A vitrine do produto \`#${prodId}\` em <#${synced.channelId}> foi atualizada com os precos e estoques atuais.`,
          actionRows: backRow(`panel_prod_back:${prodId}`, 'Voltar'),
          ephemeral: true,
        })
      );
    } catch (err) {
      await interaction.editReply(
        buildStatusPayload({
          type: 'warning',
          title: `${emojis.warn} Nao Foi Possivel Sincronizar`,
          message: translateError(err),
          actionRows: backRow(`panel_prod_back:${prodId}`, 'Voltar'),
          ephemeral: true,
        })
      );
    }
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_prod_edit:')) {
    const prodId = Number(customId.split(':')[1]);
    const prod = salesService.getProductWithVariations(prodId);
    if (!prod) return true;
    const modal = new ModalBuilder().setCustomId(`panel_modal_prod_edit:${prodId}`).setTitle(`Editar Produto #${prodId}`);
    modal.addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('name').setLabel('Nome').setValue(prod.name).setStyle(TextInputStyle.Short).setRequired(true)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('description').setLabel('Descricao').setValue(prod.description).setStyle(TextInputStyle.Paragraph).setRequired(true)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('banner_url').setLabel('URL Banner').setValue(prod.banner_url || '').setStyle(TextInputStyle.Short).setRequired(false)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('preview_url').setLabel('Link/Imagem da Preview (opcional ou OFF)').setValue(prod.preview_url || '').setStyle(TextInputStyle.Short).setRequired(false)
      )
    );
    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && customId.startsWith('panel_modal_prod_edit:')) {
    const prodId = Number(customId.split(':')[1]);
    salesService.updateProduct(prodId, {
      name: interaction.fields.getTextInputValue('name'),
      description: interaction.fields.getTextInputValue('description'),
      banner_url: interaction.fields.getTextInputValue('banner_url').trim() || null,
      preview_url: interaction.fields.getTextInputValue('preview_url').trim() || null,
    });
    await cartHandler.refreshProductPanel(interaction.client, prodId);
    await interaction.reply(
      buildStatusPayload({
        type: 'success',
        title: `${emojis.check} Produto Atualizado`,
        message: 'Alteracoes salvas e vitrine sincronizada automaticamente.',
        actionRows: backRow(`panel_prod_back:${prodId}`, 'Voltar'),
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
    await interaction.update(buildV2UpdatePayload(buildProductsView()));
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
      await cartHandler.publishProductPanel(interaction.client, prodId, chId);
      await interaction.update(buildV2UpdatePayload(buildProductDetailView(prodId)));
      await interaction.followUp(
        buildStatusPayload({
          type: 'success',
          title: `${emojis.check} Vitrine Publicada`,
          message: `Painel do produto \`#${prodId}\` enviado em <#${chId}>.`,
          actionRows: backRow(`panel_prod_back:${prodId}`, 'Voltar'),
          ephemeral: true,
        })
      );
    } catch (err) {
      await interaction.reply(
        buildStatusPayload({
          type: 'danger',
          title: `${emojis.error} Erro`,
          message: translateError(err),
          actionRows: backRow(`panel_prod_back:${prodId}`, 'Voltar'),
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
      await cartHandler.publishProductPanel(interaction.client, prodId, chId);
      await interaction.update(buildV2UpdatePayload(buildProductDetailView(prodId)));
      await interaction.followUp(
        buildStatusPayload({
          type: 'success',
          title: `${emojis.check} Vitrine Publicada`,
          message: `Painel do produto \`#${prodId}\` enviado em <#${chId}>.`,
          actionRows: backRow(`panel_prod_back:${prodId}`, 'Voltar'),
          ephemeral: true,
        })
      );
    } catch (err) {
      await interaction.reply(
        buildStatusPayload({
          type: 'danger',
          title: `${emojis.error} Erro`,
          message: translateError(err),
          actionRows: backRow(`panel_prod_back:${prodId}`, 'Voltar'),
          ephemeral: true,
        })
      );
    }
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_var_create:')) {
    const prodId = Number(customId.split(':')[1]);
    const modal = new ModalBuilder().setCustomId(`panel_modal_var_create:${prodId}`).setTitle('Adicionar Variacao');
    modal.addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('name').setLabel('Nome da variacao (ex: Mensal, Permanente)').setStyle(TextInputStyle.Short).setRequired(true)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('price').setLabel('Preco em reais (ex: 19.90)').setStyle(TextInputStyle.Short).setRequired(true)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('stock_type').setLabel('Tipo de Estoque: UNITARIO ou FIXO').setValue('UNITARIO').setStyle(TextInputStyle.Short).setRequired(true)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('description').setLabel('Descricao curta (opcional)').setStyle(TextInputStyle.Short).setRequired(false)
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
    if (!Number.isFinite(priceCents) || priceCents < 100) {
      await interaction.reply(
        buildStatusPayload({
          type: 'danger',
          title: `${emojis.error} Preco Invalido`,
          message: 'Informe um preco minimo de R$ 1,00.',
          actionRows: backRow(`panel_prod_back:${prodId}`, 'Voltar'),
          ephemeral: true,
        })
      );
      return true;
    }
    if (!['UNITARIO', 'FIXO'].includes(stockType)) {
      await interaction.reply(
        buildStatusPayload({
          type: 'danger',
          title: `${emojis.error} Tipo Invalido`,
          message: 'Use exatamente `UNITARIO` ou `FIXO`.',
          actionRows: backRow(`panel_prod_back:${prodId}`, 'Voltar'),
          ephemeral: true,
        })
      );
      return true;
    }
    const created = salesService.createVariation({
      productId: prodId,
      name: interaction.fields.getTextInputValue('name'),
      priceCents,
      stockType,
      roleId: null,
      description: interaction.fields.getTextInputValue('description') || '',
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

    const modal = new ModalBuilder()
      .setCustomId(`panel_modal_var_edit:${varId}`)
      .setTitle(`Editar Variacao #${varId}`);

    modal.addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('name')
          .setLabel('Nome da variacao')
          .setValue(v.name)
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('price')
          .setLabel('Novo preco em reais (ex: 14.90)')
          .setValue((v.price_cents / 100).toFixed(2).replace('.', ','))
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('description')
          .setLabel('Descricao curta (opcional)')
          .setValue(v.description || '')
          .setStyle(TextInputStyle.Short)
          .setRequired(false)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('low_stock_alert')
          .setLabel('Alerta de estoque minimo')
          .setValue(String(v.low_stock_alert ?? 3))
          .setStyle(TextInputStyle.Short)
          .setRequired(false)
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
          title: `${emojis.error} Preco Invalido`,
          message: 'Informe um preco minimo de R$ 1,00.',
          actionRows: backRow(`panel_var_back:${varId}`, 'Voltar'),
          ephemeral: true,
        })
      );
      return true;
    }

    const alertRaw = Number(interaction.fields.getTextInputValue('low_stock_alert'));
    const updated = salesService.updateVariation(varId, {
      name: interaction.fields.getTextInputValue('name').trim(),
      price_cents: priceCents,
      description: interaction.fields.getTextInputValue('description').trim() || null,
      low_stock_alert: Number.isFinite(alertRaw) && alertRaw >= 0 ? Math.round(alertRaw) : current.low_stock_alert,
    });

    await cartHandler.refreshProductPanel(interaction.client, updated.product_id);

    await interaction.reply(
      buildStatusPayload({
        type: 'success',
        title: `${emojis.check} Preco e Dados Atualizados`,
        message: `**${updated.name}** atualizado para \`${theme.formatCurrency(updated.price_cents)}\` e sincronizado com a vitrine.`,
        actionRows: backRow(`panel_var_back:${varId}`, 'Voltar'),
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
    const modal = new ModalBuilder().setCustomId(`panel_modal_stock_add:${varId}`).setTitle('Abastecer Estoque Unitario');
    modal.addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('lines')
          .setLabel('Cole 1 key/conta/link por linha')
          .setStyle(TextInputStyle.Paragraph)
          .setRequired(true)
      )
    );
    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && customId.startsWith('panel_modal_stock_add:')) {
    const varId = Number(customId.split(':')[1]);
    const added = salesService.addUnitStock(varId, interaction.fields.getTextInputValue('lines'));
    const v = salesService.getVariationById(varId);
    if (v) await cartHandler.refreshProductPanel(interaction.client, v.product_id);
    await interaction.reply(
      buildStatusPayload({
        type: 'success',
        title: `${emojis.stock} Estoque Abastecido`,
        message: `\`${added}\` item(ns) adicionado(s). Estoque atual: \`${v?.stock.label || added}\`.`,
        actionRows: backRow(`panel_var_back:${varId}`, 'Voltar'),
        ephemeral: true,
      })
    );
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_stock_peek:')) {
    const varId = Number(customId.split(':')[1]);
    const items = salesService.peekAvailableUnitStock(varId, 15);
    const text = items.length
      ? items.map((i, idx) => `${idx + 1}. \`${theme.truncate(i.content, 90)}\``).join('\n')
      : '`Estoque vazio.`';
    await interaction.reply(
      buildStatusPayload({
        type: 'neutral',
        title: `${emojis.preview} Amostra do Estoque (ate 15 itens)`,
        message: text,
        actionRows: backRow(`panel_var_back:${varId}`, 'Voltar'),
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
        message: `\`${removed}\` item(ns) disponivel(is) removido(s).`,
        actionRows: backRow(`panel_var_back:${varId}`, 'Voltar'),
        ephemeral: true,
      })
    );
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_stock_fixed:')) {
    const varId = Number(customId.split(':')[1]);
    const v = salesService.getVariationById(varId);
    if (!v) return true;
    const modal = new ModalBuilder().setCustomId(`panel_modal_stock_fixed:${varId}`).setTitle('Configurar Entrega Fixa');
    modal.addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('fixed_content')
          .setLabel('Conteudo/link entregue apos pagamento')
          .setValue(v.fixed_content || '')
          .setStyle(TextInputStyle.Paragraph)
          .setRequired(true)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('max_sales')
          .setLabel('Limite maximo de vagas (vazio = ilimitado)')
          .setValue(v.max_sales ? String(v.max_sales) : '')
          .setStyle(TextInputStyle.Short)
          .setRequired(false)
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
    await cartHandler.refreshProductPanel(interaction.client, v.product_id);
    await interaction.reply(
      buildStatusPayload({
        type: 'success',
        title: `${emojis.check} Entrega Fixa Salva`,
        message: 'Conteudo fixo e limite de vagas atualizados.',
        actionRows: backRow(`panel_var_back:${varId}`, 'Voltar'),
        ephemeral: true,
      })
    );
    return true;
  }

  // ---- CUPONS ----
  if (interaction.isButton() && customId === 'panel_coupon_create') {
    const modal = new ModalBuilder().setCustomId('panel_modal_coupon_create').setTitle('Criar Cupom de Desconto');
    modal.addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('code').setLabel('Codigo do Cupom (ex: VIP10)').setStyle(TextInputStyle.Short).setRequired(true)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('type').setLabel('Tipo: PERCENT ou FIXED').setValue('PERCENT').setStyle(TextInputStyle.Short).setRequired(true)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('value').setLabel('Valor (% se PERCENT, ou reais ex 5.00 se FIXED)').setStyle(TextInputStyle.Short).setRequired(true)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('max_uses').setLabel('Limite total de usos (vazio = ilimitado)').setStyle(TextInputStyle.Short).setRequired(false)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('product_id').setLabel('ID do produto especifico (vazio = global)').setStyle(TextInputStyle.Short).setRequired(false)
      )
    );
    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && customId === 'panel_modal_coupon_create') {
    const type = interaction.fields.getTextInputValue('type').trim().toUpperCase();
    const rawVal = Number(interaction.fields.getTextInputValue('value').replace(',', '.'));
    if (!['PERCENT', 'FIXED'].includes(type) || !Number.isFinite(rawVal) || rawVal <= 0) {
      await interaction.reply(
        buildStatusPayload({
          type: 'danger',
          title: `${emojis.error} Dados Invalidos`,
          message: 'Use PERCENT ou FIXED com valor numerico positivo.',
          actionRows: backRow('panel_nav:coupons', 'Voltar'),
          ephemeral: true,
        })
      );
      return true;
    }
    const discountValue = type === 'FIXED' ? Math.round(rawVal * 100) : Math.round(rawVal);
    const maxUsesRaw = interaction.fields.getTextInputValue('max_uses').trim();
    const prodIdRaw = interaction.fields.getTextInputValue('product_id').trim();
    const c = salesService.createCoupon({
      code: interaction.fields.getTextInputValue('code'),
      discountType: type,
      discountValue,
      maxUses: maxUsesRaw ? Number(maxUsesRaw) : null,
      productId: prodIdRaw ? Number(prodIdRaw) : null,
    });
    await interaction.reply(
      buildStatusPayload({
        type: 'success',
        title: `${emojis.coupons} Cupom Criado`,
        message: `Cupom \`${c.code}\` salvo e ativado.`,
        actionRows: backRow('panel_nav:coupons', 'Voltar'),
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

  // ---- TICKETS ----
  if (interaction.isButton() && customId === 'panel_tkt_publish') {
    await interaction.update(buildV2UpdatePayload(buildTicketPublishSelectView(interaction.channelId)));
    return true;
  }

  if (interaction.isChannelSelectMenu() && customId === 'panel_sel_tkt_publish') {
    const chId = interaction.values[0];
    await ticketService.publishTicketPanel(interaction.client, chId);
    await interaction.update(buildV2UpdatePayload(buildTicketsView()));
    await interaction.followUp(
      buildStatusPayload({
        type: 'success',
        title: `${emojis.tickets} Painel de Tickets Publicado`,
        message: `Enviado em <#${chId}>.`,
        actionRows: backRow('panel_nav:tickets', 'Voltar'),
        ephemeral: true,
      })
    );
    return true;
  }

  if (interaction.isButton() && customId === 'panel_tkt_publish_here') {
    const chId = interaction.channelId;
    await ticketService.publishTicketPanel(interaction.client, chId);
    await interaction.update(buildV2UpdatePayload(buildTicketsView()));
    await interaction.followUp(
      buildStatusPayload({
        type: 'success',
        title: `${emojis.tickets} Painel de Tickets Publicado`,
        message: `Enviado em <#${chId}>.`,
        actionRows: backRow('panel_nav:tickets', 'Voltar'),
        ephemeral: true,
      })
    );
    return true;
  }

  if (interaction.isButton() && customId === 'panel_tkt_add_cat') {
    const modal = new ModalBuilder().setCustomId('panel_modal_tkt_add_cat').setTitle('Adicionar Categoria de Ticket');
    modal.addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('key').setLabel('Chave unica sem espacos (ex: reembolso)').setStyle(TextInputStyle.Short).setRequired(true)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('label').setLabel('Nome exibido no menu').setStyle(TextInputStyle.Short).setRequired(true)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('description').setLabel('Descricao curta').setStyle(TextInputStyle.Short).setRequired(true)
      )
    );
    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && customId === 'panel_modal_tkt_add_cat') {
    const cats = ticketService.getTicketCategories();
    const key = interaction.fields.getTextInputValue('key').trim().toLowerCase().replace(/[^a-z0-9_]/g, '');
    const filtered = cats.filter((c) => c.key !== key);
    filtered.push({
      key,
      label: interaction.fields.getTextInputValue('label').trim(),
      description: interaction.fields.getTextInputValue('description').trim(),
    });
    setSetting('ticket_categories', filtered);
    await interaction.reply(
      buildStatusPayload({
        type: 'success',
        title: `${emojis.check} Categoria Adicionada`,
        message: `Categoria \`${key}\` salva. Republique o painel para atualizar o menu.`,
        actionRows: backRow('panel_nav:tickets', 'Voltar'),
        ephemeral: true,
      })
    );
    return true;
  }

  if (interaction.isButton() && customId === 'panel_tkt_del_cat') {
    const modal = new ModalBuilder().setCustomId('panel_modal_tkt_del_cat').setTitle('Remover Categoria de Ticket');
    modal.addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('key').setLabel('Chave (key) da categoria a remover').setStyle(TextInputStyle.Short).setRequired(true)
      )
    );
    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && customId === 'panel_modal_tkt_del_cat') {
    const key = interaction.fields.getTextInputValue('key').trim().toLowerCase();
    const cats = ticketService.getTicketCategories().filter((c) => c.key !== key);
    setSetting('ticket_categories', cats);
    await interaction.reply(
      buildStatusPayload({
        type: 'warning',
        title: `${emojis.warn} Categoria Removida`,
        message: `Categoria \`${key}\` removida.`,
        actionRows: backRow('panel_nav:tickets', 'Voltar'),
        ephemeral: true,
      })
    );
    return true;
  }

  // ---- CANAIS E CARGOS ----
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
    await interaction.deferUpdate();
    try {
      const summary = await autoCreateServerChannels(interaction.guild);
      await interaction.editReply(buildV2UpdatePayload(buildChannelsView()));
      await interaction.followUp(
        buildStatusPayload({
          type: 'success',
          title: `${emojis.check} Canais e Categorias Criados`,
          message: summary.join('\n'),
          actionRows: backRow('panel_nav:channels', 'Voltar'),
          ephemeral: true,
        })
      );
    } catch (err) {
      await interaction.followUp(
        buildStatusPayload({
          type: 'danger',
          title: `${emojis.error} Erro ao Criar Canais`,
          message: translateError(err),
          actionRows: backRow('panel_nav:channels', 'Voltar'),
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

  // ---- REGRAS E TOGGLES ----
  if (interaction.isButton() && customId === 'panel_rule_toggle_email') {
    const current = getSettingBool('require_email', false);
    setSetting('require_email', current ? 'false' : 'true');
    await interaction.update(buildV2UpdatePayload(buildRulesView()));
    return true;
  }

  if (interaction.isButton() && customId === 'panel_rule_edit') {
    const modal = new ModalBuilder().setCustomId('panel_modal_rule_edit').setTitle('Editar Nome e Tempos');
    modal.addComponents(
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('store_name').setLabel('Nome da Loja').setValue(getSetting('store_name', 'Central de Vendas')).setStyle(TextInputStyle.Short).setRequired(true)),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('pix_expiration_minutes').setLabel('Expiracao Pix (minutos)').setValue(String(getSettingNumber('pix_expiration_minutes', 15))).setStyle(TextInputStyle.Short).setRequired(true)),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('cart_close_after_delivery_minutes').setLabel('Fechar carrinho pos-entrega (minutos)').setValue(String(getSettingNumber('cart_close_after_delivery_minutes', 10))).setStyle(TextInputStyle.Short).setRequired(true)),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('min_account_age_days').setLabel('Idade minima conta alerta antifraude (dias)').setValue(String(getSettingNumber('min_account_age_days', 7))).setStyle(TextInputStyle.Short).setRequired(true)),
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
        title: `${emojis.check} Regras Atualizadas`,
        message: 'Configuracoes de negocio salvas com sucesso.',
        actionRows: backRow('panel_nav:rules', 'Voltar'),
        ephemeral: true,
      })
    );
    return true;
  }

  // ---- BACKUP MANUAL ----
  if (interaction.isButton() && customId === 'panel_backup_now') {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const file = await runBackupNow('manual');
    await interaction.editReply(
      buildStatusPayload({
        type: 'success',
        title: `${emojis.audit} Backup Concluido`,
        message: `Snapshot consistente do SQLite salvo no volume:\n\`${path.basename(file)}\``,
        actionRows: backRow('panel_nav:stats', 'Voltar'),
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