const {
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  MessageFlags,
} = require('discord.js');
const { getDb, getSetting, getSettingJson } = require('../database/db');
const { sha256 } = require('../utils/crypto');
const theme = require('../ui/theme');
const emojis = require('../ui/emojis');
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
const gatewayManager = require('../gateways/gatewayManager');
const salesService = require('../modules/salesService');
const cartHandler = require('../modules/cartHandler');
const ticketService = require('../modules/ticketService');

const FENCE = '`'.repeat(3);
const RATING_STAR_FALLBACK = '<:75645star:1530945292667715666>';
const SAMPLE_PIX_CODE =
  '00020126580014BR.GOV.BCB.PIX0114+5548999999999520400005303986540510.005802BR5908WW SENSI6008CRICIUMA62150511PEDTESTE0016304E9D0';

function getEmoji(key, fallback = '') {
  return (typeof emojis.get === 'function' ? emojis.get(key) : emojis[key]) || fallback;
}

function getStoreName() {
  return getSetting('store_name', 'WW SENSI') || 'WW SENSI';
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
  get verify() {
    return getEmoji('verified', '<:v_:1543470056304807938>');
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
  get error() {
    return getEmoji('error', '<:negative:1539069715413078106>');
  },
  get back() {
    return getEmoji('back', '<:voltar:1582733673378218055>');
  },
  get pixWhite() {
    return getEmoji('pixWhite', getEmoji('gateways', '<:pixbranco:1582192664453976244>'));
  },
  get coupon() {
    return getEmoji('coupons', '<:cupom:1582193252205858989>');
  },
  get plus() {
    return getEmoji('plus', '<:mais:1582405252563603526>');
  },
  get tickets() {
    return getEmoji('tickets', '<:suporte_emoji:1558760623582478437>');
  },
  get members() {
    return getEmoji('members', '<:gratian_membros:1582748448258523167>');
  },
  get chats() {
    return getEmoji('chats', '<:chats:1582772657420771370>');
  },
  get image() {
    return getEmoji('image', '<:image:1582772819555524688>');
  },
  get scan() {
    return getEmoji('scan', '<:lupa_Ghost:1457210126573244579>');
  },
  get welcome() {
    return getEmoji('welcome', '<:welcome:1539037082356424775>');
  },
  get clock() {
    return getEmoji('clock', '<:n_relogio:1571124790289244231>');
  },
};

const SEND_MODES = ['CHANNEL', 'EPHEMERAL', 'DM'];
const SEND_MODE_META = {
  CHANNEL: { label: 'Envio: Neste Canal', desc: 'Envia direto neste canal (ideal para #rascunhos)', emojiKey: 'globe' },
  EPHEMERAL: { label: 'Envio: Só para Mim', desc: 'Envia em mensagem privada (efêmera)', emojiKey: 'audit' },
  DM: { label: 'Envio: Minha DM', desc: 'Envia na sua mensagem direta (DM)', emojiKey: 'notify' },
};

const userSendModes = new Map();

function getUserSendMode(userId) {
  return userSendModes.get(userId) || 'CHANNEL';
}

function cycleUserSendMode(userId) {
  const current = getUserSendMode(userId);
  const next = SEND_MODES[(SEND_MODES.indexOf(current) + 1) % SEND_MODES.length];
  userSendModes.set(userId, next);
  return next;
}

function getSafeActiveGatewayName() {
  if (typeof gatewayManager.getActiveGatewayName === 'function') {
    return gatewayManager.getActiveGatewayName() || 'pushinpay';
  }
  return getSetting('active_gateway', 'pushinpay') || 'pushinpay';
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

function makeBackButton(customId = 'panel_nav:test', label = 'Voltar') {
  return makeButton({
    customId,
    label,
    emoji: UI_EMOJI.back,
    style: ButtonStyle.Secondary,
  });
}

function backRow(customId = 'panel_nav:test', label = 'Voltar') {
  return [new ActionRowBuilder().addComponents(makeBackButton(customId, label))];
}

function backWithRedirectRow(backCustomId, url, redirectLabel = 'Ir para o teste', emojiKey = 'globe') {
  const btns = [];
  if (url) {
    btns.push(makeButton({ url, label: redirectLabel, emoji: emojiKey, style: ButtonStyle.Link }));
  }
  btns.push(makeBackButton(backCustomId));
  return [new ActionRowBuilder().addComponents(btns)];
}

function makeOption({ label, description, value, emoji = null }) {
  const opt = new StringSelectMenuOptionBuilder()
    .setLabel(theme.truncate(label, 95))
    .setDescription(theme.truncate(description, 95))
    .setValue(value);
  const parsed = emoji ? safeEmoji(emoji) : undefined;
  if (parsed) opt.setEmoji(parsed);
  return opt;
}

function pairRows(buttons) {
  const list = buttons.filter(Boolean);
  const rows = [];
  for (let i = 0; i < list.length; i += 2) {
    rows.push(new ActionRowBuilder().addComponents(list.slice(i, i + 2)));
  }
  return rows;
}

function formatDotDateBR(input = new Date()) {
  const d = input instanceof Date ? input : new Date(input);
  const safeDate = Number.isNaN(d.getTime()) ? new Date() : d;
  const parts = new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(safeDate);
  const map = {};
  for (const p of parts) map[p.type] = p.value;
  return `${map.day}/${map.month}/${map.year} · ${map.hour}:${map.minute}.`;
}

// -------------------- DADOS FICTICIOS (SANDBOX — ZERO EFEITO NO BANCO) --------------------

function getSampleProduct() {
  const active = salesService.listProducts(true);
  if (active.length > 0) {
    const withBanner = active.find((p) => p.banner_url && /^https?:\/\//i.test(String(p.banner_url).trim()));
    const target = withBanner || active[0];
    const full = salesService.getProductWithVariations(target.id);
    if (full && full.variations.length > 0) return full;

    if (withBanner && active[0].id !== withBanner.id) {
      const fallback = salesService.getProductWithVariations(active[0].id);
      if (fallback && fallback.variations.length > 0) return fallback;
    }
  }

  return {
    id: 0,
    name: 'PACK 24K',
    description: 'Configuração completa com entrega automática imediata após a confirmação do pagamento.',
    cart_description: 'Revise os itens selecionados antes de prosseguir para o pagamento.',
    banner_url: null,
    preview_url: null,
    auto_delivery: 1,
    variations: [
      {
        id: 0,
        product_id: 0,
        name: 'Acesso Completo',
        price_cents: 1990,
        stock_type: 'UNITARIO',
        max_sales: null,
        stock: { available: 15, label: '15 unidade(s)' },
      },
    ],
  };
}

function buildMockOrder(user) {
  const prod = getSampleProduct();
  const v = prod.variations[0];
  const priceCents = v?.price_cents || 1990;
  const item = {
    productId: prod.id,
    product_id: prod.id,
    productName: prod.name,
    product_name: prod.name,
    variationId: v?.id || 0,
    variation_id: v?.id || 0,
    variationName: v?.name || 'Padrão',
    variation_name: v?.name || 'Padrão',
    priceCents,
    price_cents: priceCents,
    quantity: 1,
    stockType: v?.stock_type || 'UNITARIO',
    stock_type: v?.stock_type || 'UNITARIO',
  };

  return {
    order_id: 'PED-TESTE-0001',
    discord_id: user.id,
    product_id: prod.id,
    variation_id: v?.id || 0,
    product_name: prod.name,
    product_banner_url: prod.banner_url || null,
    variation_name: v?.name || 'Padrão',
    quantity: 1,
    coupon_code: null,
    amount_gross_cents: priceCents,
    amount_discount_cents: 0,
    amount_net_cents: priceCents,
    status: 'CART',
    gateway: getSafeActiveGatewayName(),
    txid: 'TXIDTESTE0001',
    end_to_end_id: 'E0000000020261215TESTE0001',
    payer_name: user.username,
    payer_document: '000.000.000-00',
    payer_bank: 'Banco Exemplo S.A.',
    pix_copy_paste: SAMPLE_PIX_CODE,
    paid_at: new Date().toISOString(),
    cart_items_json: JSON.stringify([item]),
    items: [item],
  };
}

function buildMockTicket(user) {
  const cats = ticketService.getTicketCategories();
  const cat = cats[0] || { key: 'suporte', label: 'Suporte Técnico' };
  return {
    ticket_id: 'TKT-0001',
    discord_id: user.id,
    category_key: cat.key,
    category_label: cat.label,
    status: 'OPEN',
    claimed_by: null,
    created_at: new Date().toISOString(),
  };
}

// -------------------- CONSTRUTORES DE TELAS DE TESTE --------------------

async function buildPreviewPayloadByKey(key, interaction) {
  const user = interaction.user;
  const prod = getSampleProduct();
  const mockOrder = buildMockOrder(user);
  const mockTicket = buildMockTicket(user);
  const proofHash = sha256({ order_id: mockOrder.order_id, discord_id: user.id, test: true });
  const nowIso = new Date().toISOString();
  const nowDot = formatDotDateBR(nowIso);
  const serverName = interaction.guild?.name || getStoreName();
  const guildIconUrl = interaction.guild?.iconURL?.({ extension: 'png', size: 512 }) || null;
  const userAvatarUrl = user.displayAvatarURL?.({ extension: 'png', size: 256 }) || guildIconUrl;
  const productThumb =
    prod.banner_url && /^https?:\/\/\S+$/i.test(String(prod.banner_url).trim())
      ? String(prod.banner_url).trim()
      : guildIconUrl;

  // ---- VENDAS E CARRINHO (VISUAL ORIGINAL PRESERVADO) ----
  if (key === 'vitrine') {
    return buildV2Payload(cartHandler.buildProductPanelContainer(prod));
  }

  if (key === 'preview') {
    const preview = String(prod.preview_url || '').trim();
    const hasRealPreview = preview && preview.toUpperCase() !== 'OFF';
    const isImage = hasRealPreview && /^https?:\/\/\S+\.(png|jpe?g|gif|webp)(\?\S*)?$/i.test(preview);
    const isLink = hasRealPreview && /^https?:\/\/\S+$/i.test(preview);

    const previewContainer = createContainer({
      color: null,
      title: `Preview — ${prod.name}`,
      sections: [
        hasRealPreview
          ? isImage
            ? 'Confira a prévia do produto abaixo:'
            : preview
          : 'Nenhuma preview cadastrada para este produto ainda.',
      ],
      imageUrl: isImage ? preview : null,
      footer: getStoreName(),
    });

    const linkRow = isLink
      ? [new ActionRowBuilder().addComponents(makeButton({ url: preview, label: 'Abrir Preview', style: ButtonStyle.Link }))]
      : [];

    return buildV2Payload(withOutsideRows(previewContainer, linkRow));
  }

  if (key === 'order_created') {
    return buildV2Payload(
      cartHandler.buildOrderCreatedComponents({
        guildId: interaction.guildId,
        channelId: interaction.channelId,
        orderId: mockOrder.order_id,
      })
    );
  }

  if (key === 'cart_review') {
    return buildV2Payload(cartHandler.buildCartReviewComponents(mockOrder));
  }

  if (key === 'cart_payment') {
    return buildV2Payload(cartHandler.buildPaymentMethodsComponents(mockOrder));
  }

  if (key === 'cart_pix') {
    return await cartHandler.buildPixPaymentPayload(mockOrder);
  }

  if (key === 'delivery_cart') {
    return buildV2Payload(
      salesService.buildDeliveryCartComponents({
        order: mockOrder,
        deliveryText: 'https://t.me/exemplo_acesso_produto',
        deliveredAt: nowIso,
        serverName,
        bannerUrl: prod.banner_url || null,
        fallbackThumbnailUrl: guildIconUrl,
        dmOk: true,
      })
    );
  }

  if (key === 'delivery_dm') {
    return buildV2Payload(
      salesService.buildDeliveryApprovedContainer({
        order: mockOrder,
        deliveryText: 'https://t.me/exemplo_acesso_produto',
        deliveredAt: nowIso,
        serverName,
        bannerUrl: prod.banner_url || null,
        fallbackThumbnailUrl: guildIconUrl,
        isCartThread: false,
      })
    );
  }

  if (key === 'delivery_pending_stock') {
    const pendingContainer = createContainer({
      color: theme.colors.warning,
      title: `${getEmoji('warn')} Pagamento Confirmado — Entrega Pendente`,
      sections: [
        [
          `${getEmoji('arrow')} **Comprador:** <@${user.id}>`,
          `${getEmoji('order')} **Pedido:** ${mockOrder.order_id}`,
          `${getEmoji('notify')} **Status DM:** Também enviado na sua DM`,
        ].join('\n'),
        `${UI_EMOJI.pkg} **Conteúdo Entregue:**\n${FENCE}\nPagamento confirmado, mas o estoque de um ou mais itens esgotou no instante exato da aprovação. A equipe foi notificada para realizar sua entrega manualmente.\n${FENCE}`,
        `${getEmoji('audit')} **Protocolo SHA-256:** ${proofHash}`,
      ],
      footer: `Aguarde o atendimento da equipe | ${theme.formatDateBR(nowIso)}`,
    });

    return buildV2Payload(pendingContainer);
  }

  if (key === 'order_cancelled') {
    return buildV2Payload(
      createContainer({
        color: theme.colors.warning,
        title: `${getEmoji('warn')} Sem Estoque`,
        sections: ['Esta opção está sem estoque no momento. Tente novamente em breve.'],
      })
    );
  }

  // ---- TICKETS (VISUAL NOVO) ----
  if (key === 'ticket_panel') {
    return buildV2Payload(ticketService.buildTicketPanelContainer());
  }

  if (key === 'ticket_created') {
    const ticketUrl = `https://discord.com/channels/${interaction.guildId}/${interaction.channelId}`;
    const createdContainer = createContainer({
      color: theme.colors.success,
      title: `${UI_EMOJI.verify} Ticket Criado com Sucesso`,
      subtitle: `Seu atendimento privado foi aberto em <#${interaction.channelId}>.`,
      sections: [
        `**Resumo:**\n-# Protocolo: \`#${mockTicket.ticket_id}\`\n-# Categoria: ${mockTicket.category_label}`,
      ],
      footer: getOfficialFooter(),
    });
    return buildV2Payload(
      withOutsideRows(createdContainer, makeRedirectRow(ticketUrl, 'Ir para o ticket', 'tickets'))
    );
  }

  if (key === 'ticket_opened') {
    const storeName = getStoreName();
    const staffRoles = getSettingJson('staff_role_ids', []);
    const adminRoles = getSettingJson('admin_role_ids', []);
    const teamRoles = [...new Set([...staffRoles, ...adminRoles].filter(Boolean))];

    const container = new ContainerBuilder()
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `### ${UI_EMOJI.tickets} Central de Atendimento\nSeu atendimento foi iniciado com sucesso.`
        )
      )
      .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          [
            '**Informações do Ticket:**',
            `-# Protocolo: #${mockTicket.ticket_id}`,
            `-# Categoria: ${mockTicket.category_label}`,
            `-# Cliente: <@${user.id}>`,
            '-# Atendente: Aguardando atendimento',
            `-# Aberto em ${nowDot}`,
          ].join('\n')
        )
      )
      .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          [
            '**Como funciona:**',
            `${UI_EMOJI.chats} 1. Descreva seu problema`,
            '-# Explique detalhadamente o que aconteceu.',
            `${UI_EMOJI.image} 2. Envie evidências`,
            '-# Se necessário, envie prints ou vídeos aqui mesmo.',
            `${UI_EMOJI.members} 3. Aguarde o atendimento`,
            '-# Nossa equipe analisará sua solicitação.',
          ].join('\n')
        )
      )
      .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `-# ${getEmoji('shield', '<:escudo:1473536744954662965>')} Atendimento oficial ${storeName}. Não compartilhe senhas ou códigos.`
        )
      );

    const moreSelect = new StringSelectMenuBuilder()
      .setCustomId(`ticket_more_options_preview:${mockTicket.ticket_id}`)
      .setPlaceholder('Ver mais opções')
      .setDisabled(true)
      .addOptions(
        makeOption({ label: 'Scan do Cliente (Staff)', description: 'Consultar compras, cargos, score e MEDs', value: 'SCAN_USER', emoji: UI_EMOJI.scan }),
        makeOption({ label: 'Vincular Compra / Produto', description: 'Abrir painel com produtos comprados', value: 'LINK_ORDER', emoji: UI_EMOJI.pkg }),
        makeOption({ label: 'Status: Aguardando Staff', description: 'Alterar status do atendimento', value: 'STATUS:WAITING_STAFF', emoji: UI_EMOJI.clock }),
        makeOption({ label: 'Renomear Tópico (Staff)', description: 'Definir um nome personalizado', value: 'RENAME_THREAD', emoji: getEmoji('config') })
      );

    const row1 = new ActionRowBuilder().addComponents(
      makeButton({ customId: 'test_btn_claim', label: 'Assumir', emoji: UI_EMOJI.welcome, style: ButtonStyle.Success, disabled: true }),
      makeButton({ customId: 'test_btn_notify', label: 'Notificar DM', emoji: getEmoji('notify'), style: ButtonStyle.Primary, disabled: true })
    );
    const row2 = new ActionRowBuilder().addComponents(
      makeButton({ customId: 'test_btn_members', label: 'Membros', emoji: UI_EMOJI.members, style: ButtonStyle.Secondary, disabled: true }),
      makeButton({ customId: 'test_btn_close', label: 'Fechar', emoji: UI_EMOJI.error, style: ButtonStyle.Danger, disabled: true })
    );

    const topMention = new TextDisplayBuilder().setContent(
      teamRoles.length > 0
        ? teamRoles.map((id) => `<@&${id}>`).join(' ')
        : '-# *(Cargos de Staff/Admin configurados aparecerão mencionados aqui)*'
    );

    return buildV2Payload(
      [topMention, container, new ActionRowBuilder().addComponents(moreSelect), row1, row2],
      { allowedMentions: { parse: [] } }
    );
  }

  if (key === 'ticket_notify_dm') {
    const ticketUrl = `https://discord.com/channels/${interaction.guildId}/${interaction.channelId}`;
    const dmContainer = createContainer({
      color: theme.colors.warning,
      title: `${getEmoji('notify')} Sua Resposta é Aguardada`,
      subtitle: 'A equipe respondeu no seu atendimento e aguarda seu retorno.',
      sections: [
        [
          '**Informações do Ticket:**',
          `-# Protocolo: \`#${mockTicket.ticket_id}\``,
          `-# Categoria: ${mockTicket.category_label}`,
          `-# Atendente: <@${user.id}>`,
          `-# Notificado em ${nowDot}`,
        ].join('\n'),
      ],
      thumbnailUrl: guildIconUrl,
      footer: getOfficialFooter('Clique abaixo para acessar.'),
    });
    return buildV2Payload(
      withOutsideRows(dmContainer, makeRedirectRow(ticketUrl, 'Ir para o ticket', 'tickets'))
    );
  }

  if (key === 'ticket_rating_dm') {
    if (typeof ticketService.buildTicketRatingDmContainer === 'function') {
      return buildV2Payload(
        ticketService.buildTicketRatingDmContainer({
          ticket: mockTicket,
          serverName,
          preview: true,
        })
      );
    }

    const starEmojiRaw = getEmoji('75645star', RATING_STAR_FALLBACK);
    const rateRow = new ActionRowBuilder().addComponents(
      [1, 2, 3, 4, 5].map((star) =>
        makeButton({
          customId: `ticket_rate_preview:${mockTicket.ticket_id}:${star}`,
          label: String(star),
          emoji: starEmojiRaw,
          style: ButtonStyle.Secondary,
          disabled: true,
        })
      )
    );

    const dmContainer = new ContainerBuilder()
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          [
            '### ⭐ Avalie seu atendimento',
            '',
            `Seu ticket de **${mockTicket.category_label}** em **${serverName}** foi encerrado.`,
            'Como foi o atendimento? Escolha uma nota de **1 a 5 estrelas.**',
          ].join('\n')
        )
      )
      .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
      .addActionRowComponents(rateRow)
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          '-# Depois de escolher a nota você pode deixar um comentário (opcional).'
        )
      );

    return buildV2Payload(dmContainer);
  }

  if (key === 'ticket_closed_log') {
    const container = createContainer({
      color: null,
      title: `${UI_EMOJI.tickets} Ticket Encerrado`,
      subtitle: 'Registro completo e transcript visual anexado em HTML.',
      sections: [
        [
          '**Detalhes do Chamado:**',
          `-# Protocolo: \`#${mockTicket.ticket_id}\``,
          `-# Cliente: <@${user.id}> (\`${user.id}\`)`,
          `-# Categoria: ${mockTicket.category_label}`,
          `-# Atendente: <@${user.id}>`,
          `-# Fechado por: <@${user.id}>`,
          '-# Motivo: Atendimento concluído',
        ].join('\n'),
      ],
      thumbnailUrl: userAvatarUrl,
      footer: `${getEmoji('audit')} Transcript salvo no volume • ${nowDot}`,
    });
    return buildV2Payload(container);
  }

  // ---- LOGS DE VENDAS E ESTOQUE (VISUAL PADRÃO) ----
  if (key === 'sales_log') {
    const productDisplay =
      mockOrder.variation_name &&
      mockOrder.variation_name.toLowerCase() !== String(mockOrder.product_name || '').toLowerCase()
        ? `**1x ${mockOrder.product_name}** (${mockOrder.variation_name})`
        : `**1x ${mockOrder.product_name}**`;

    const saleDetails = [
      '**Detalhes da Venda:**',
      `-# Pedido: \`#${mockOrder.order_id}\``,
      `-# Cliente: <@${user.id}> (\`${user.id}\`)`,
      `-# Produto: ${productDisplay}`,
      `-# Valor pago: \`${theme.formatCurrency(mockOrder.amount_net_cents)}\``,
    ].join('\n');

    const paymentDetails = [
      '**Pagamento e Entrega:**',
      `-# Gateway: ${gatewayManager.getGatewayLabel(mockOrder.gateway)} • TxID: \`${mockOrder.txid}\``,
      `-# EndToEnd: \`${mockOrder.end_to_end_id}\``,
      `-# Pagador: ${mockOrder.payer_name} • Doc: \`${mockOrder.payer_document}\` • Banco: ${mockOrder.payer_bank}`,
      `-# Entrega: DM Enviada • Tópico Enviado • Cargo: Não configurado`,
      `-# Hash SHA-256: \`${proofHash.slice(0, 24)}...\``,
    ].join('\n');

    return buildV2Payload(
      createContainer({
        color: theme.colors.success,
        title: `${UI_EMOJI.delivered} Venda Aprovada e Entregue`,
        subtitle: 'Pagamento confirmado automaticamente e produto entregue ao comprador.',
        sections: [saleDetails, paymentDetails],
        thumbnailUrl: productThumb,
        footer: getOfficialFooter(`Confirmado em ${nowDot}`),
      })
    );
  }

  if (key === 'stock_alert') {
    const showVar =
      mockOrder.variation_name &&
      mockOrder.variation_name.toLowerCase() !== String(mockOrder.product_name || '').toLowerCase();

    return buildV2Payload(
      createContainer({
        color: theme.colors.warning,
        title: `${getEmoji('warn')} Alerta de Estoque Baixo`,
        subtitle: 'Um item da loja atingiu o limite mínimo configurado.',
        sections: [
          [
            '**Detalhes do Estoque:**',
            `-# Produto: **${mockOrder.product_name}**`,
            ...(showVar ? [`-# Variação: **${mockOrder.variation_name}**`] : []),
            '-# Restante: `2 unidade(s)` • Limite de alerta: `3`',
          ].join('\n'),
        ],
        thumbnailUrl: productThumb,
        footer: getOfficialFooter(`Reponha pelo /painel • ${nowDot}`),
      })
    );
  }

  throw new Error('Tela de teste não reconhecida.');
}

// -------------------- ENVIO CONFORME MODO ESCOLHIDO --------------------

async function dispatchPreviewPayloads(interaction, payloads, mode, label) {
  if (mode === 'CHANNEL') {
    if (!interaction.channel || !interaction.channel.isTextBased()) {
      throw new Error('Não foi possível enviar neste canal.');
    }
    let lastMsg = null;
    for (const payload of payloads) {
      lastMsg = await interaction.channel.send(payload);
    }
    const url = lastMsg
      ? `https://discord.com/channels/${interaction.guildId}/${interaction.channelId}/${lastMsg.id}`
      : `https://discord.com/channels/${interaction.guildId}/${interaction.channelId}`;

    await interaction.editReply(
      stripFlags(
        buildStatusPayload({
          type: 'success',
          title: `${getEmoji('check')} Teste Enviado`,
          message: `**${label}** enviado em <#${interaction.channelId}> (modo Sandbox — nada foi alterado no banco).`,
          actionRows: backWithRedirectRow('panel_nav:test', url, 'Ir para o teste', 'globe'),
          ephemeral: true,
        })
      )
    );
    return;
  }

  if (mode === 'DM') {
    try {
      for (const payload of payloads) {
        await interaction.user.send(payload);
      }
      await interaction.editReply(
        stripFlags(
          buildStatusPayload({
            type: 'success',
            title: `${getEmoji('check')} Teste Enviado na DM`,
            message: `**${label}** enviado na sua mensagem direta (modo Sandbox — nada foi alterado no banco).`,
            actionRows: backRow('panel_nav:test'),
            ephemeral: true,
          })
        )
      );
    } catch {
      await interaction.editReply(
        stripFlags(
          buildStatusPayload({
            type: 'warning',
            title: `${getEmoji('warn')} DM Fechada`,
            message: 'Não foi possível enviar na sua DM. Habilite mensagens diretas do servidor ou alterne o envio para **Neste Canal**.',
            actionRows: backRow('panel_nav:test'),
            ephemeral: true,
          })
        )
      );
    }
    return;
  }

  // Modo EPHEMERAL (só para mim)
  const [first, ...rest] = payloads;
  await interaction.editReply(stripFlags(first));
  for (const extra of rest) {
    await interaction.followUp({ ...extra, flags: (extra.flags || 0) | MessageFlags.Ephemeral });
  }
}

// -------------------- VIEWS DA ABA TESTAR --------------------

function buildTestView(userId = null) {
  const mode = userId ? getUserSendMode(userId) : 'CHANNEL';
  const modeMeta = SEND_MODE_META[mode] || SEND_MODE_META.CHANNEL;

  const infoText = [
    'Selecione abaixo qualquer tela que o cliente vê para visualizar em tempo real.',
    `**Modo Atual:** ${modeMeta.desc}`,
    '-# Os testes visuais rodam em Sandbox (não somam em vendas e não descontam estoque).',
  ].join('\n');

  const salesSelect = new StringSelectMenuBuilder()
    .setCustomId('panel_test_preview:sales')
    .setPlaceholder('Telas de Vendas e Carrinho (Cliente)')
    .addOptions([
      makeOption({ label: 'Vitrine do Produto', description: 'Card público com preço, estoque e botões', value: 'vitrine', emoji: UI_EMOJI.store }),
      makeOption({ label: 'Preview do Produto', description: 'Resposta ao clicar em Preview na vitrine', value: 'preview', emoji: getEmoji('idea') }),
      makeOption({ label: 'Pedido Criado com Sucesso', description: 'Resposta ao clicar em Comprar + link', value: 'order_created', emoji: UI_EMOJI.verify }),
      makeOption({ label: 'Carrinho — Revisão do Pedido', description: 'Etapa 1 com descrição, + / - e botões', value: 'cart_review', emoji: UI_EMOJI.delivered }),
      makeOption({ label: 'Carrinho — Forma de Pagamento', description: 'Etapa 2 com Pix, PayPal, Cartão e Binance', value: 'cart_payment', emoji: getEmoji('price') }),
      makeOption({ label: 'Carrinho — Tela Pix + QR Code', description: 'Etapa 3 com Ambiente Seguro e QR com logo', value: 'cart_pix', emoji: getEmoji('pix') }),
      makeOption({ label: 'Entrega no Carrinho (Aprovado)', description: 'Card enviado no tópico após aprovação', value: 'delivery_cart', emoji: UI_EMOJI.delivered }),
      makeOption({ label: 'Entrega na DM (Aprovado)', description: 'Card enviado no privado do cliente', value: 'delivery_dm', emoji: UI_EMOJI.pkg }),
      makeOption({ label: 'Pago — Estoque Esgotado', description: 'Aviso quando estoque zera no ato do pagamento', value: 'delivery_pending_stock', emoji: getEmoji('warn') }),
      makeOption({ label: 'Aviso — Sem Estoque', description: 'Mensagem exibida quando produto está zerado', value: 'order_cancelled', emoji: UI_EMOJI.error }),
    ]);

  const ticketsSelect = new StringSelectMenuBuilder()
    .setCustomId('panel_test_preview:tickets')
    .setPlaceholder('Telas de Tickets, Avaliações e Logs')
    .addOptions([
      makeOption({ label: 'Painel Público de Tickets', description: 'Embed principal de abertura de atendimento', value: 'ticket_panel', emoji: UI_EMOJI.tickets }),
      makeOption({ label: 'Resposta — Ticket Criado', description: 'Mensagem ao abrir um ticket + botão link', value: 'ticket_created', emoji: getEmoji('check') }),
      makeOption({ label: 'Card do Ticket Aberto', description: 'Layout novo + menu Ver mais opções e botões', value: 'ticket_opened', emoji: getEmoji('audit') }),
      makeOption({ label: 'DM — Equipe Aguarda Resposta', description: 'Notificação enviada ao clicar em Notificar DM', value: 'ticket_notify_dm', emoji: getEmoji('notify') }),
      makeOption({ label: 'DM — Avaliação (1 a 5 Estrelas)', description: 'Pesquisa enviada no privado ao fechar ticket', value: 'ticket_rating_dm', emoji: getEmoji('ranking') }),
      makeOption({ label: 'Log — Ticket Encerrado', description: 'Card salvo no canal de logs com transcript', value: 'ticket_closed_log', emoji: UI_EMOJI.tickets }),
      makeOption({ label: 'Log — Venda Aprovada', description: 'Registro completo enviado no log de vendas', value: 'sales_log', emoji: getEmoji('order') }),
      makeOption({ label: 'Alerta — Estoque Baixo', description: 'Aviso automático no log de estoque', value: 'stock_alert', emoji: getEmoji('warn') }),
    ]);

  const container = createContainer({
    color: null,
    title: `${getEmoji('idea')} Central de Testes`,
    sections: [infoText],
    footer: 'Altere o modo de envio no botão azul abaixo.',
  });

  return withOutsideRows(container, [
    new ActionRowBuilder().addComponents(salesSelect),
    new ActionRowBuilder().addComponents(ticketsSelect),
    ...pairRows([
      makeButton({ customId: 'panel_test_sim_view', label: 'Simular Aprovação', emoji: getEmoji('check'), style: ButtonStyle.Success }),
      makeButton({ customId: 'panel_test_cycle_mode', label: modeMeta.label, emoji: getEmoji(modeMeta.emojiKey), style: ButtonStyle.Primary }),
      makeButton({ customId: 'panel_test_flow_cart', label: 'Fluxo do Carrinho', emoji: UI_EMOJI.store, style: ButtonStyle.Secondary }),
      makeBackButton('panel_nav:home'),
    ]),
  ]);
}

function buildSimulateApproveView() {
  const db = getDb();
  const openOrders = db
    .prepare(
      `SELECT o.*, p.name AS product_name, v.name AS variation_name
       FROM orders o
       LEFT JOIN products p ON p.id = o.product_id
       LEFT JOIN product_variations v ON v.id = o.variation_id
       WHERE o.status IN ('CART', 'PENDING')
       ORDER BY o.created_at DESC
       LIMIT 20`
    )
    .all();

  const arrowEmoji = getEmoji('arrow', '<:setinha:1549112833642336286>');
  const listText = openOrders.length
    ? openOrders
        .slice(0, 10)
        .map(
          (o) =>
            `${arrowEmoji} **${o.order_id}** — <@${o.discord_id}> • ${o.product_name || 'Produto'} • \`${theme.formatCurrency(o.amount_net_cents)}\` (${o.status})`
        )
        .join('\n')
    : 'Nenhum carrinho aberto (`CART` ou `PENDING`) encontrado no momento.\nAbra um carrinho pela vitrine e volte aqui para simular a aprovação.';

  const outsideRows = [];
  if (openOrders.length > 0) {
    const sel = new StringSelectMenuBuilder()
      .setCustomId('panel_test_sim_run')
      .setPlaceholder('Selecione o carrinho aberto para aprovar agora')
      .addOptions(
        openOrders.slice(0, 25).map((o) =>
          makeOption({
            label: `${o.order_id} — ${theme.formatCurrency(o.amount_net_cents)}`,
            description: `${o.product_name || 'Produto'} (${o.status})`,
            value: o.order_id,
            emoji: getEmoji('check'),
          })
        )
      );
    outsideRows.push(new ActionRowBuilder().addComponents(sel));
  }

  outsideRows.push(
    ...pairRows([
      makeButton({ customId: 'panel_test_sim_view', label: 'Atualizar Lista', emoji: UI_EMOJI.loading, style: ButtonStyle.Primary }),
      makeBackButton('panel_nav:test'),
    ])
  );

  const container = createContainer({
    color: null,
    title: `${getEmoji('check')} Simular Pagamento Aprovado`,
    sections: [
      'Aprova um carrinho aberto sem pagar Pix para testar entrega no tópico, DM, cargo automático e log de vendas.\n-# Atenção: esta ação executa a entrega real no carrinho selecionado (consome estoque e registra o pedido).',
      listText,
    ],
  });

  return withOutsideRows(container, outsideRows);
}

// -------------------- ROTEADOR DE INTERACOES DE TESTE --------------------

async function handleTestInteraction(interaction) {
  const customId = interaction.customId || '';
  if (!customId.startsWith('panel_test_')) return false;

  if (interaction.isButton() && customId === 'panel_test_cycle_mode') {
    cycleUserSendMode(interaction.user.id);
    await interaction.update(buildV2UpdatePayload(buildTestView(interaction.user.id)));
    return true;
  }

  if (interaction.isButton() && customId === 'panel_test_sim_view') {
    await interaction.update(buildV2UpdatePayload(buildSimulateApproveView()));
    return true;
  }

  if (interaction.isButton() && customId === 'panel_test_flow_cart') {
    const mode = getUserSendMode(interaction.user.id);
    await interaction.reply(buildLoadingPayload('Gerando fluxo completo do carrinho (4 etapas)...'));
    try {
      const keys = ['order_created', 'cart_review', 'cart_payment', 'cart_pix'];
      const payloads = [];
      for (const k of keys) {
        payloads.push(await buildPreviewPayloadByKey(k, interaction));
      }
      await dispatchPreviewPayloads(interaction, payloads, mode, 'Fluxo Completo do Carrinho (4 telas)');
    } catch (err) {
      await interaction.editReply(
        stripFlags(
          buildStatusPayload({
            type: 'danger',
            title: `${UI_EMOJI.error} Erro no Teste`,
            message: translateError(err),
            actionRows: backRow('panel_nav:test'),
            ephemeral: true,
          })
        )
      );
    }
    return true;
  }

  if (interaction.isStringSelectMenu() && customId.startsWith('panel_test_preview:')) {
    const selectedKey = interaction.values[0];
    const mode = getUserSendMode(interaction.user.id);
    await interaction.reply(buildLoadingPayload('Montando visualização da tela...'));

    try {
      const payload = await buildPreviewPayloadByKey(selectedKey, interaction);
      await dispatchPreviewPayloads(interaction, [payload], mode, `Prévia (${selectedKey})`);
    } catch (err) {
      await interaction.editReply(
        stripFlags(
          buildStatusPayload({
            type: 'danger',
            title: `${UI_EMOJI.error} Erro ao Gerar Prévia`,
            message: translateError(err),
            actionRows: backRow('panel_nav:test'),
            ephemeral: true,
          })
        )
      );
    }
    return true;
  }

  if (interaction.isStringSelectMenu() && customId === 'panel_test_sim_run') {
    const orderId = interaction.values[0];
    await interaction.reply(buildLoadingPayload(`Aprovando pedido ${orderId} e executando entrega...`));

    try {
      const order = salesService.getOrderById(orderId);
      if (!order || !['CART', 'PENDING'].includes(order.status)) {
        throw new Error('Este pedido não está mais aberto para simulação.');
      }

      const extId = order.external_id || `TESTE-${order.order_id}`;
      const txId = order.txid || extId;
      const gw = order.gateway || getSafeActiveGatewayName();

      getDb()
        .prepare(
          `UPDATE orders
           SET status = 'PENDING',
               gateway = ?,
               external_id = ?,
               txid = ?
           WHERE order_id = ?`
        )
        .run(gw, extId, txId, order.order_id);

      const res = await salesService.processConfirmedPayment(
        interaction.client,
        {
          external_id: extId,
          txid: txId,
          end_to_end_id: `E00000000TESTE${Date.now()}`,
          payer_name: `${interaction.user.username} (Simulação)`,
          payer_document: '000.000.000-00',
          payer_bank: 'Ambiente de Testes',
          paid_at: new Date().toISOString(),
        },
        'PANEL_TEST',
        async (deliveredOrder) => {
          cartHandler.scheduleCartAutoClose(interaction.client, deliveredOrder.order_id);
          const items = salesService.getOrderItems(deliveredOrder);
          const prodIds = [...new Set(items.map((i) => Number(i.product_id)).filter(Boolean))];
          for (const pid of prodIds) {
            await cartHandler.refreshProductPanel(interaction.client, pid).catch(() => {});
          }
        }
      );

      if (res.status !== 'DELIVERED') {
        throw new Error(`Resultado inesperado na aprovação: ${res.status}`);
      }

      const delivered = res.order;
      const cartUrl = delivered.cart_channel_id
        ? `https://discord.com/channels/${interaction.guildId}/${delivered.cart_channel_id}`
        : null;

      await interaction.editReply(
        stripFlags(
          buildStatusPayload({
            type: 'success',
            title: `${getEmoji('check')} Aprovação Simulada`,
            message: [
              `**Pedido:** ${delivered.order_id}`,
              `**DM:** ${delivered.delivery_dm_ok ? 'Enviada' : 'Falhou (DM fechada)'}`,
              `**Tópico:** ${delivered.delivery_channel_ok ? 'Enviada' : 'Falhou'}`,
              `**Cargo:** ${delivered.delivery_role_ok ? 'Atribuído' : 'Não configurado / Sem alteração'}`,
            ].join('\n'),
            actionRows: backWithRedirectRow('panel_nav:test', cartUrl, 'Ir para o carrinho', 'cart'),
            ephemeral: true,
          })
        )
      );
    } catch (err) {
      await interaction.editReply(
        stripFlags(
          buildStatusPayload({
            type: 'danger',
            title: `${UI_EMOJI.error} Erro na Simulação`,
            message: translateError(err),
            actionRows: backRow('panel_nav:test'),
            ephemeral: true,
          })
        )
      );
    }
    return true;
  }

  return false;
}

module.exports = {
  buildTestView,
  handleTestInteraction,
};