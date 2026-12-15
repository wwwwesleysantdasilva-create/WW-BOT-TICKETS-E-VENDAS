const {
  ContainerBuilder,
  TextDisplayBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  MessageFlags,
} = require('discord.js');
const { getDb, getSetting, getSettingNumber } = require('../database/db');
const { sha256 } = require('../utils/crypto');
const theme = require('../ui/theme');
const emojis = require('../ui/emojis');
const {
  createContainer,
  withOutsideRows,
  buildV2Payload,
  buildV2UpdatePayload,
  buildStatusPayload,
} = require('../ui/containerHelper');
const { translateError } = require('../utils/errorTranslator');
const gatewayManager = require('../gateways/gatewayManager');
const salesService = require('../modules/salesService');
const cartHandler = require('../modules/cartHandler');
const ticketService = require('../modules/ticketService');

const FENCE = '`'.repeat(3);
const SAMPLE_PIX_CODE =
  '00020126580014BR.GOV.BCB.PIX0114+5548999999999520400005303986540510.005802BR5908WW SENSI6008CRICIUMA62150511PEDTESTE0016304E9D0';

const UI_EMOJI = {
  loading: emojis.loading || '<a:loading:1562856824267472906>',
  verify: emojis.verify || '<:v_:1543470056304807938>',
  delivered: emojis.delivered || '<:pedidoentregue:1582187978262843422>',
  store: emojis.store || '<:1398472286310367282:1530944535876862165>',
  pkg: emojis.stock || '<:package1:1571125254733041725>',
  error: emojis.error || '<:negative:1539069715413078106>',
  pixWhite: emojis.gateways || '<:pixbranco:1582192664453976244>',
  coupon: emojis.coupons || '<:cupom:1582193252205858989>',
  plus: emojis.plus || '<:mais:1582405252563603526>',
};

const SEND_MODES = ['CHANNEL', 'EPHEMERAL', 'DM'];
const SEND_MODE_META = {
  CHANNEL: { label: 'Envio: Neste Canal', desc: 'Envia direto neste canal (ideal para #rascunhos)', emoji: emojis.globe },
  EPHEMERAL: { label: 'Envio: Só para Mim', desc: 'Envia em mensagem privada (efêmera)', emoji: emojis.audit },
  DM: { label: 'Envio: Minha DM', desc: 'Envia na sua mensagem direta (DM)', emoji: emojis.notify },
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
  const raw = typeof emojis[input] === 'string' ? emojis[input] : String(input || '');
  const match = raw.trim().match(/^<(a?):([a-zA-Z0-9_]+):(\d+)>$/);
  if (!match) return undefined;
  return {
    animated: match[1] === 'a',
    name: match[2],
    id: match[3],
  };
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

function buildLoadingPayload(text = 'Gerando visualização de teste...') {
  const container = createContainer({
    color: null,
    sections: [`${UI_EMOJI.loading} **${text}**`],
  });
  return buildV2Payload(container, { ephemeral: true });
}

function stripFlags(payload) {
  if (!payload || typeof payload !== 'object') return payload;
  const { flags: _ignored, ...rest } = payload;
  return rest;
}

// -------------------- DADOS FICTICIOS (SANDBOX — ZERO EFEITO NO BANCO) --------------------

function getSampleProduct() {
  const active = salesService.listProducts(true);
  if (active.length > 0) {
    const full = salesService.getProductWithVariations(active[0].id);
    if (full && full.variations.length > 0) return full;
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
    ticket_id: 'TKT-TESTE-0001',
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

  // ---- VENDAS E CARRINHO ----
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
      footer: getSetting('store_name', 'WW SENSI'),
    });

    const linkRow = isLink
      ? [new ActionRowBuilder().addComponents(makeButton({ url: preview, label: 'Abrir Preview', style: ButtonStyle.Link }))]
      : [];

    return buildV2Payload(withOutsideRows(previewContainer, linkRow));
  }

  if (key === 'order_created') {
    if (typeof cartHandler.buildOrderCreatedComponents === 'function') {
      return buildV2Payload(
        cartHandler.buildOrderCreatedComponents({
          guildId: interaction.guildId,
          channelId: interaction.channelId,
          orderId: mockOrder.order_id,
        })
      );
    }
    const goToCartRow = new ActionRowBuilder().addComponents(
      makeButton({
        url: `https://discord.com/channels/${interaction.guildId}/${interaction.channelId}`,
        label: 'Ir para o carrinho',
        style: ButtonStyle.Link,
      })
    );
    const createdContainer = new ContainerBuilder().addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `### ${UI_EMOJI.verify} Seu pedido foi criado com sucesso\nCarrinho aberto em <#${interaction.channelId}>\n\n-# ID do Pedido \`${mockOrder.order_id}\``
      )
    );
    return buildV2Payload(withOutsideRows(createdContainer, [goToCartRow]));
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
    const closeRow = new ActionRowBuilder().addComponents(
      makeButton({
        customId: `cart_close_delivered:${mockOrder.order_id}`,
        label: 'Já salvei meu produto / Fechar',
        emoji: emojis.check,
        style: ButtonStyle.Secondary,
      })
    );

    const cartDeliveryContainer = createContainer({
      color: theme.colors.success,
      title: `${UI_EMOJI.delivered} Entrega Automática Concluída`,
      sections: [
        [
          `${emojis.arrow} **Comprador:** <@${user.id}>`,
          `${emojis.order} **Pedido:** ${mockOrder.order_id}`,
          `${emojis.notify} **Status DM:** Também enviado na sua DM`,
          `\n${emojis.deliveryStatusGrid}`,
        ].join('\n'),
        `${UI_EMOJI.pkg} **Conteúdo Entregue:**\n${FENCE}\nhttps://t.me/exemplo_acesso_produto\nCHAVE-EXEMPLO-24K-XXXX\n${FENCE}`,
        `${emojis.audit} **Protocolo SHA-256:** ${proofHash}`,
      ],
      footer: `Este tópico será encerrado automaticamente em ${getSettingNumber('cart_close_after_delivery_minutes', 10)} minuto(s).`,
    });

    return buildV2Payload(withOutsideRows(cartDeliveryContainer, [closeRow]));
  }

  if (key === 'delivery_dm') {
    const productsSummary = `1x ${mockOrder.product_name} (${mockOrder.variation_name})`;
    const deliveryContainer = createContainer({
      color: theme.colors.success,
      title: `${UI_EMOJI.delivered} Pagamento Aprovado — Produto Entregue`,
      sections: [
        [
          `${emojis.order} **Pedido:** ${mockOrder.order_id}`,
          `${emojis.products} **Produtos:** ${productsSummary}`,
          `${emojis.price} **Valor:** \`${theme.formatCurrency(mockOrder.amount_net_cents)}\``,
          `\n${emojis.deliveryStatusGrid}`,
        ].join('\n'),
        `${UI_EMOJI.pkg} **Conteúdo Entregue:**\n${FENCE}\nhttps://t.me/exemplo_acesso_produto\nCHAVE-EXEMPLO-24K-XXXX\n${FENCE}`,
        `${emojis.audit} **Recibo Criptográfico (SHA-256):** ${proofHash}`,
      ],
      footer: `Guarde seu produto com segurança | ${theme.formatDateBR(nowIso)}`,
    });

    return buildV2Payload(deliveryContainer);
  }

  if (key === 'delivery_pending_stock') {
    const pendingContainer = createContainer({
      color: theme.colors.warning,
      title: `${emojis.warn} Pagamento Confirmado — Entrega Pendente`,
      sections: [
        [
          `${emojis.arrow} **Comprador:** <@${user.id}>`,
          `${emojis.order} **Pedido:** ${mockOrder.order_id}`,
          `${emojis.notify} **Status DM:** Também enviado na sua DM`,
        ].join('\n'),
        `${UI_EMOJI.pkg} **Conteúdo Entregue:**\n${FENCE}\nPagamento confirmado, mas o estoque de um ou mais itens esgotou no instante exato da aprovação. A equipe foi notificada para realizar sua entrega manualmente.\n${FENCE}`,
        `${emojis.audit} **Protocolo SHA-256:** ${proofHash}`,
      ],
      footer: `Aguarde o atendimento da equipe | ${theme.formatDateBR(nowIso)}`,
    });

    return buildV2Payload(pendingContainer);
  }

  if (key === 'order_cancelled') {
    return buildV2Payload(
      createContainer({
        color: theme.colors.warning,
        title: `${emojis.warn} Sem Estoque`,
        sections: ['Esta opção está sem estoque no momento. Tente novamente em breve.'],
      })
    );
  }

  // ---- TICKETS E LOGS ----
  if (key === 'ticket_panel') {
    return buildV2Payload(ticketService.buildTicketPanelContainer());
  }

  if (key === 'ticket_created') {
    return buildV2Payload(
      createContainer({
        color: null,
        title: `${emojis.tickets} Ticket Criado`,
        sections: [`Seu ticket privado foi aberto em <#${interaction.channelId}> (${mockTicket.ticket_id}).`],
      })
    );
  }

  if (key === 'ticket_opened') {
    const infoLines = [
      `**Ticket:** ${mockTicket.ticket_id}`,
      `**Categoria:** ${mockTicket.category_label}`,
      `**Cliente:** <@${user.id}> (${user.id})`,
      `**Status:** Aberto (Aguardando Staff)`,
      `**Atendente:** Aguardando Claim`,
    ];

    const dossierSummary = [
      '**Resumo Rápido do Cliente**',
      `**Compras:** 3 • **Total Gasto:** \`${theme.formatCurrency(5970)}\``,
      '**Score de Risco:** 0/100 • **MEDs:** 0 • **Blacklist:** NÃO',
      '**Alertas:** Nenhum alerta ativo',
    ].join('\n');

    const row1 = new ActionRowBuilder().addComponents(
      makeButton({ customId: `ticket_claim:${mockTicket.ticket_id}`, label: 'Assumir', emoji: emojis.check, style: ButtonStyle.Success }),
      makeButton({ customId: `ticket_notify:${mockTicket.ticket_id}`, label: 'Notificar DM', emoji: emojis.notify, style: ButtonStyle.Primary }),
      makeButton({ customId: `ticket_members:${mockTicket.ticket_id}`, label: 'Membros', emoji: emojis.roles, style: ButtonStyle.Secondary }),
      makeButton({ customId: `ticket_close:${mockTicket.ticket_id}`, label: 'Fechar', emoji: UI_EMOJI.error, style: ButtonStyle.Danger })
    );

    const statusSelect = new StringSelectMenuBuilder()
      .setCustomId(`ticket_status:${mockTicket.ticket_id}`)
      .setPlaceholder('Alterar status / renomear tópico (Staff)')
      .addOptions(
        new StringSelectMenuOptionBuilder().setLabel('Aguardando Staff').setValue('WAITING_STAFF'),
        new StringSelectMenuOptionBuilder().setLabel('Em Atendimento').setValue('CLAIMED'),
        new StringSelectMenuOptionBuilder().setLabel('Aguardando Cliente').setValue('WAITING_CUSTOMER')
      );

    const container = createContainer({
      color: null,
      title: `${emojis.tickets} Atendimento #${mockTicket.ticket_id}`,
      sections: [infoLines.join('\n'), dossierSummary],
      footer: `Aberto em ${theme.formatDateBR(nowIso)}`,
    });

    return buildV2Payload(withOutsideRows(container, [row1, new ActionRowBuilder().addComponents(statusSelect)]));
  }

  if (key === 'ticket_notify_dm') {
    const linkBtn = new ActionRowBuilder().addComponents(
      makeButton({
        url: `https://discord.com/channels/${interaction.guildId}/${interaction.channelId}`,
        label: 'Ir para o Ticket',
        style: ButtonStyle.Link,
      })
    );
    const container = createContainer({
      color: theme.colors.warning,
      title: 'Sua Resposta é Aguardada no Ticket',
      sections: [
        `A equipe respondeu o seu ticket ${mockTicket.ticket_id} (**${mockTicket.category_label}**). Clique abaixo para acessar.`,
      ],
    });
    return buildV2Payload(withOutsideRows(container, [linkBtn]));
  }

  if (key === 'ticket_rating_dm') {
    const rateRow = new ActionRowBuilder().addComponents(
      [1, 2, 3, 4, 5].map((star) =>
        makeButton({
          customId: `ticket_rate:${mockTicket.ticket_id}:${star}`,
          label: `${star} Estrela${star > 1 ? 's' : ''}`,
          style: star >= 4 ? ButtonStyle.Success : star === 3 ? ButtonStyle.Primary : ButtonStyle.Secondary,
        })
      )
    );
    const dmContainer = createContainer({
      color: null,
      title: `Avalie seu Atendimento — ${mockTicket.ticket_id}`,
      sections: [
        `Seu ticket na categoria **${mockTicket.category_label}** foi encerrado.\n**Motivo:** Problema resolvido`,
        'Como você avalia o atendimento recebido? Clique em uma nota abaixo (1 a 5 estrelas).',
      ],
      footer: 'Sua avaliação ajuda a melhorar nosso suporte.',
    });
    return buildV2Payload(withOutsideRows(dmContainer, [rateRow]));
  }

  if (key === 'ticket_closed_log') {
    const container = createContainer({
      color: null,
      title: `${emojis.tickets} Ticket Encerrado — ${mockTicket.ticket_id}`,
      sections: [
        [
          `**Cliente:** <@${user.id}> (${user.id})`,
          `**Categoria:** ${mockTicket.category_label}`,
          `**Atendente:** <@${user.id}>`,
          `**Fechado por:** <@${user.id}>`,
          '**Motivo:** Atendimento concluído',
        ].join('\n'),
      ],
      footer: `Transcript visual anexado em HTML | ${theme.formatDateBR(nowIso)}`,
    });
    return buildV2Payload(container);
  }

  if (key === 'sales_log') {
    const lines = [
      `${emojis.order} **Pedido:** ${mockOrder.order_id}`,
      `${emojis.arrow} **Cliente:** <@${user.id}> (${user.id})`,
      `${emojis.products} **Produtos:** 1x ${mockOrder.product_name} (${mockOrder.variation_name})`,
      `${emojis.price} **Valor Pago:** \`${theme.formatCurrency(mockOrder.amount_net_cents)}\``,
      `${emojis.pix} **Gateway:** ${gatewayManager.getGatewayLabel(mockOrder.gateway)} • **TxID:** ${mockOrder.txid}`,
      `${emojis.audit} **EndToEndId:** ${mockOrder.end_to_end_id}`,
      `${emojis.arrow} **Pagador:** ${mockOrder.payer_name} • **Doc:** ${mockOrder.payer_document} • **Banco:** ${mockOrder.payer_bank}`,
      `${UI_EMOJI.delivered} **Entrega:** DM: Enviada • Tópico: Enviada • Cargo: Não configurado`,
      `${emojis.audit} **Hash Prova (SHA-256):** ${proofHash}`,
    ];
    return buildV2Payload(
      createContainer({
        color: theme.colors.success,
        title: `${UI_EMOJI.delivered} Venda Aprovada e Entregue`,
        sections: [lines.join('\n')],
        footer: `Confirmado em ${theme.formatDateBR(nowIso)}`,
      })
    );
  }

  if (key === 'stock_alert') {
    return buildV2Payload(
      createContainer({
        color: theme.colors.warning,
        title: `${emojis.warn} Alerta de Estoque Baixo`,
        sections: [
          `${emojis.products} **Produto:** ${mockOrder.product_name}\n${emojis.arrow} **Variação:** ${mockOrder.variation_name}\n${UI_EMOJI.pkg} **Restante:** 2 (Limite de alerta: 3)`,
        ],
        footer: `Reponha pelo comando /painel | ${theme.formatDateBR(nowIso)}`,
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
    for (const payload of payloads) {
      await interaction.channel.send(payload);
    }
    await interaction.editReply(
      stripFlags(
        buildStatusPayload({
          type: 'success',
          title: `${emojis.check} Teste Enviado`,
          message: `**${label}** enviado em <#${interaction.channelId}> (modo Sandbox — nada foi alterado no banco).`,
          actionRows: [new ActionRowBuilder().addComponents(makeButton({ customId: 'panel_nav:test', label: 'Voltar', style: ButtonStyle.Secondary }))],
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
            title: `${emojis.check} Teste Enviado na DM`,
            message: `**${label}** enviado na sua mensagem direta (modo Sandbox — nada foi alterado no banco).`,
            actionRows: [new ActionRowBuilder().addComponents(makeButton({ customId: 'panel_nav:test', label: 'Voltar', style: ButtonStyle.Secondary }))],
            ephemeral: true,
          })
        )
      );
    } catch {
      await interaction.editReply(
        stripFlags(
          buildStatusPayload({
            type: 'warning',
            title: `${emojis.warn} DM Fechada`,
            message: 'Não foi possível enviar na sua DM. Habilite mensagens diretas do servidor ou alterne o envio para **Neste Canal**.',
            actionRows: [new ActionRowBuilder().addComponents(makeButton({ customId: 'panel_nav:test', label: 'Voltar', style: ButtonStyle.Secondary }))],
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
      makeOption({ label: 'Preview do Produto', description: 'Resposta ao clicar em Preview na vitrine', value: 'preview', emoji: emojis.idea }),
      makeOption({ label: 'Pedido Criado com Sucesso', description: 'Resposta ao clicar em Comprar + link', value: 'order_created', emoji: UI_EMOJI.verify }),
      makeOption({ label: 'Carrinho — Revisão do Pedido', description: 'Etapa 1 com descrição, + / - e botões', value: 'cart_review', emoji: UI_EMOJI.delivered }),
      makeOption({ label: 'Carrinho — Forma de Pagamento', description: 'Etapa 2 com Pix, PayPal, Cartão e Binance', value: 'cart_payment', emoji: emojis.price }),
      makeOption({ label: 'Carrinho — Tela Pix + QR Code', description: 'Etapa 3 com Ambiente Seguro e QR com logo', value: 'cart_pix', emoji: emojis.pix }),
      makeOption({ label: 'Entrega no Carrinho (Aprovado)', description: 'Card enviado no tópico após aprovação', value: 'delivery_cart', emoji: UI_EMOJI.delivered }),
      makeOption({ label: 'Entrega na DM (Aprovado)', description: 'Card enviado no privado do cliente', value: 'delivery_dm', emoji: UI_EMOJI.pkg }),
      makeOption({ label: 'Pago — Estoque Esgotado', description: 'Aviso quando estoque zera no ato do pagamento', value: 'delivery_pending_stock', emoji: emojis.warn }),
      makeOption({ label: 'Aviso — Sem Estoque', description: 'Mensagem exibida quando produto está zerado', value: 'order_cancelled', emoji: UI_EMOJI.error }),
    ]);

  const ticketsSelect = new StringSelectMenuBuilder()
    .setCustomId('panel_test_preview:tickets')
    .setPlaceholder('Telas de Tickets, Avaliações e Logs')
    .addOptions([
      makeOption({ label: 'Painel Público de Tickets', description: 'Embed principal de abertura de atendimento', value: 'ticket_panel', emoji: emojis.tickets }),
      makeOption({ label: 'Resposta — Ticket Criado', description: 'Mensagem ao abrir um ticket privado', value: 'ticket_created', emoji: emojis.check }),
      makeOption({ label: 'Card do Ticket Aberto', description: 'Resumo do cliente, status e botões internos', value: 'ticket_opened', emoji: emojis.audit }),
      makeOption({ label: 'DM — Equipe Aguarda Resposta', description: 'Notificação enviada ao clicar em Notificar DM', value: 'ticket_notify_dm', emoji: emojis.notify }),
      makeOption({ label: 'DM — Avaliação (1 a 5 Estrelas)', description: 'Pesquisa enviada no privado ao fechar ticket', value: 'ticket_rating_dm', emoji: emojis.ranking }),
      makeOption({ label: 'Log — Ticket Encerrado', description: 'Card salvo no canal de logs com transcript', value: 'ticket_closed_log', emoji: emojis.tickets }),
      makeOption({ label: 'Log — Venda Aprovada', description: 'Registro completo enviado no log de vendas', value: 'sales_log', emoji: emojis.order }),
      makeOption({ label: 'Alerta — Estoque Baixo', description: 'Aviso automático no log de estoque', value: 'stock_alert', emoji: emojis.warn }),
    ]);

  const container = createContainer({
    color: null,
    title: `${emojis.idea} Central de Testes`,
    sections: [infoText],
    footer: 'Altere o modo de envio no botão azul abaixo.',
  });

  return withOutsideRows(container, [
    new ActionRowBuilder().addComponents(salesSelect),
    new ActionRowBuilder().addComponents(ticketsSelect),
    ...pairRows([
      makeButton({ customId: 'panel_test_sim_view', label: 'Simular Aprovação', emoji: emojis.check, style: ButtonStyle.Success }),
      makeButton({ customId: 'panel_test_cycle_mode', label: modeMeta.label, emoji: modeMeta.emoji, style: ButtonStyle.Primary }),
      makeButton({ customId: 'panel_test_flow_cart', label: 'Fluxo do Carrinho', emoji: UI_EMOJI.store, style: ButtonStyle.Secondary }),
      makeButton({ customId: 'panel_nav:home', label: 'Voltar', style: ButtonStyle.Secondary }),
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

  const listText = openOrders.length
    ? openOrders
        .slice(0, 10)
        .map(
          (o) =>
            `${emojis.arrow} **${o.order_id}** — <@${o.discord_id}> • ${o.product_name || 'Produto'} • \`${theme.formatCurrency(o.amount_net_cents)}\` (${o.status})`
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
            emoji: emojis.check,
          })
        )
      );
    outsideRows.push(new ActionRowBuilder().addComponents(sel));
  }

  outsideRows.push(
    ...pairRows([
      makeButton({ customId: 'panel_test_sim_view', label: 'Atualizar Lista', emoji: emojis.arrow, style: ButtonStyle.Primary }),
      makeButton({ customId: 'panel_nav:test', label: 'Voltar', style: ButtonStyle.Secondary }),
    ])
  );

  const container = createContainer({
    color: null,
    title: `${emojis.check} Simular Pagamento Aprovado`,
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
            actionRows: [new ActionRowBuilder().addComponents(makeButton({ customId: 'panel_nav:test', label: 'Voltar', style: ButtonStyle.Secondary }))],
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
            actionRows: [new ActionRowBuilder().addComponents(makeButton({ customId: 'panel_nav:test', label: 'Voltar', style: ButtonStyle.Secondary }))],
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
      await interaction.editReply(
        stripFlags(
          buildStatusPayload({
            type: 'success',
            title: `${emojis.check} Aprovação Simulada`,
            message: [
              `**Pedido:** ${delivered.order_id}`,
              `**DM:** ${delivered.delivery_dm_ok ? 'Enviada' : 'Falhou (DM fechada)'}`,
              `**Tópico:** ${delivered.delivery_channel_ok ? 'Enviada' : 'Falhou'}`,
              `**Cargo:** ${delivered.delivery_role_ok ? 'Atribuído' : 'Não configurado / Sem alteração'}`,
            ].join('\n'),
            actionRows: [new ActionRowBuilder().addComponents(makeButton({ customId: 'panel_nav:test', label: 'Voltar', style: ButtonStyle.Secondary }))],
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
            actionRows: [new ActionRowBuilder().addComponents(makeButton({ customId: 'panel_nav:test', label: 'Voltar', style: ButtonStyle.Secondary }))],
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