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
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  ChannelType,
  PermissionFlagsBits,
  AttachmentBuilder,
  MessageFlags,
} = require('discord.js');
const QRCode = require('qrcode');
const { getDb, getSettingBool, getSettingJson, getSettingNumber } = require('../database/db');
const theme = require('../ui/theme');
const emojis = require('../ui/emojis');
const { COMPANY_NAME } = require('../ui/brandAssets');
const { createContainer, buildV2Payload, buildV2UpdatePayload, buildStatusPayload } = require('../ui/containerHelper');
const { translateError } = require('../utils/errorTranslator');
const salesService = require('./salesService');
const dataCross = require('./dataCross');
const { logEvent } = require('./auditService');
const { generateChannelTranscript } = require('../utils/transcriptGenerator');

const scheduledCartClosures = new Map();

function getCustomerSlug(user) {
  const raw = user?.username || user?.tag || 'cliente';
  return raw.toLowerCase().replace(/[^a-z0-9._-]/g, '').slice(0, 22) || 'cliente';
}

function formatInlineCode(raw) {
  const clean = String(raw || '').replace(/`/g, '').trim();
  return clean ? `\`${clean}\`` : '`Codigo indisponivel`';
}

function formatShortStock(v) {
  if (!v || !v.stock) return '0';
  if (v.stock_type === 'UNITARIO') return String(v.stock.available);
  if (v.max_sales && v.max_sales > 0) return `${v.stock.available}/${v.max_sales}`;
  return 'Ilimitado';
}

// -------------------- PAINEL PUBLICO DE PRODUTO --------------------

function buildProductPanelContainer(product) {
  const container = new ContainerBuilder();

  // 1. Banner no topo (editavel)
  if (product.banner_url && /^https?:\/\//i.test(product.banner_url.trim())) {
    container.addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems(
        new MediaGalleryItemBuilder().setURL(product.banner_url.trim())
      )
    );
  }

  // 2. Selo Entrega Automatica (ON/OFF) + Descricao editavel
  const autoDeliveryOn =
    product.auto_delivery === undefined || product.auto_delivery === null
      ? true
      : Boolean(product.auto_delivery);

  const descContent = autoDeliveryOn
    ? `${emojis.deliveryStatusGrid}\n\n${product.description}`
    : product.description;

  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(theme.truncate(descContent, 3500))
  );

  // 3. Divisor
  container.addSeparatorComponents(
    new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small)
  );

  // 4. Valor, Estoque e Botoes (Comprar cinza + Preview azul)
  const hidePreview = String(product.preview_url || '').trim().toUpperCase() === 'OFF';
  const actionRows = [];
  let priceStockContent = '';

  if (product.variations.length === 1) {
    const v = product.variations[0];
    priceStockContent = `**${emojis.price} Valor** \`${theme.formatCurrency(v.price_cents)}\` | **${emojis.delivered}  Restam** \`${formatShortStock(v)}\`\n-# Clique em Comprar`;

    const rowButtons = [
      new ButtonBuilder()
        .setCustomId(`buy_open:${product.id}:${v.id}`)
        .setLabel('Comprar')
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(v.stock.available <= 0),
    ];

    if (!hidePreview) {
      rowButtons.push(
        new ButtonBuilder()
          .setCustomId(`buy_preview:${product.id}`)
          .setLabel('Preview')
          .setStyle(ButtonStyle.Primary)
      );
    }

    actionRows.push(new ActionRowBuilder().addComponents(rowButtons));
  } else if (product.variations.length > 1) {
    const lines = product.variations.map(
      (v) =>
        `**${v.name}** — **${emojis.price} Valor** \`${theme.formatCurrency(v.price_cents)}\` | **${emojis.delivered} Restam** \`${formatShortStock(v)}\``
    );
    priceStockContent = `${lines.join('\n')}\n-# Selecione uma opcao abaixo para comprar`;

    const select = new StringSelectMenuBuilder()
      .setCustomId(`buy_select:${product.id}`)
      .setPlaceholder('Selecione a opcao desejada para comprar')
      .addOptions(
        product.variations.slice(0, 25).map((v) =>
          new StringSelectMenuOptionBuilder()
            .setLabel(theme.truncate(`${v.name} — ${theme.formatCurrency(v.price_cents)}`, 95))
            .setDescription(theme.truncate(`Restam: ${formatShortStock(v)}`, 95))
            .setValue(String(v.id))
        )
      );
    actionRows.push(new ActionRowBuilder().addComponents(select));

    if (!hidePreview) {
      actionRows.push(
        new ActionRowBuilder().addComponents(
          new ButtonBuilder()
            .setCustomId(`buy_preview:${product.id}`)
            .setLabel('Preview')
            .setStyle(ButtonStyle.Primary)
        )
      );
    }
  } else {
    priceStockContent = `**${emojis.price} Valor** \`Em breve\` | **${emojis.delivered}  Restam** \`0\`\n-# Em breve disponivel`;
  }

  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(theme.truncate(priceStockContent, 1800))
  );

  for (const row of actionRows) {
    container.addActionRowComponents(row);
  }

  // 5. Divisor final + Termos
  container.addSeparatorComponents(
    new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small)
  );

  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(`-# Leia Nossos **Termos** - ${COMPANY_NAME}`)
  );

  return container;
}

async function publishProductPanel(client, productId, channelId) {
  const product = salesService.getProductWithVariations(productId);
  if (!product) throw new Error('Produto nao encontrado.');

  const channel = await client.channels.fetch(channelId);
  if (!channel || !channel.isTextBased()) throw new Error('Canal invalido.');

  const container = buildProductPanelContainer(product);
  const msg = await channel.send(buildV2Payload(container));

  salesService.updateProduct(productId, {
    panel_channel_id: channelId,
    panel_message_id: msg.id,
  });

  return msg;
}

async function refreshProductPanel(client, productId, { strict = false } = {}) {
  try {
    const product = salesService.getProductWithVariations(productId);
    if (!product || !product.panel_channel_id || !product.panel_message_id) {
      if (strict) throw new Error('Este produto ainda nao possui uma vitrine publicada. Clique em Publicar Painel primeiro.');
      return null;
    }
    const channel = await client.channels.fetch(product.panel_channel_id).catch(() => null);
    if (!channel || !channel.isTextBased()) {
      if (strict) throw new Error('O canal onde a vitrine estava publicada nao foi encontrado.');
      return null;
    }
    const msg = await channel.messages.fetch(product.panel_message_id).catch(() => null);
    if (!msg) {
      if (strict) throw new Error('A mensagem da vitrine foi apagada no Discord. Clique em Publicar Painel para reenviar.');
      return null;
    }

    const container = buildProductPanelContainer(product);
    await msg.edit(buildV2Payload(container));
    return { channelId: product.panel_channel_id, messageId: product.panel_message_id };
  } catch (err) {
    if (strict) throw err;
    console.warn(`[PANEL] Nao foi possivel atualizar painel do produto ${productId}:`, err.message);
    return null;
  }
}

// -------------------- CONSTRUCAO DO CARRINHO --------------------

function buildCartContainer(order) {
  const product = salesService.getProductWithVariations(order.product_id);
  const variation = salesService.getVariationById(order.variation_id);
  const requireEmail = getSettingBool('require_email', false);

  const infoLines = [
    `${emojis.order} **Pedido:** \`${order.order_id}\``,
    `${emojis.arrow} **Comprador:** <@${order.discord_id}>`,
    `${emojis.products} **Produto:** **${product?.name || order.product_name}**`,
    `${emojis.arrow} **Variacao:** \`${variation?.name || order.variation_name}\` (${variation?.stock_type || 'UNITARIO'})`,
    `${emojis.stock} **Quantidade:** \`${order.quantity}\` | **Estoque Disponivel:** \`${variation?.stock.label || 'N/A'}\``,
    `${emojis.price} **Subtotal:** \`${theme.formatCurrency(order.amount_gross_cents)}\``,
  ];

  if (order.coupon_code) {
    infoLines.push(`${emojis.coupons} **Cupom Aplicado:** \`${order.coupon_code}\` (-\`${theme.formatCurrency(order.amount_discount_cents)}\`)`);
  }

  infoLines.push(`${emojis.balance} **Total a Pagar:** \`${theme.formatCurrency(order.amount_net_cents)}\``);

  if (requireEmail) {
    infoLines.push(`**E-mail:** ${order.customer_email ? `\`${order.customer_email}\`` : '`Sera solicitado ao gerar o Pix`'}`);
  }

  const actionRows = [];

  if (product && product.variations.length > 1) {
    const varSelect = new StringSelectMenuBuilder()
      .setCustomId(`cart_change_var:${order.order_id}`)
      .setPlaceholder('Alterar variacao do produto')
      .addOptions(
        product.variations.slice(0, 25).map((v) =>
          new StringSelectMenuOptionBuilder()
            .setLabel(theme.truncate(`${v.name} — ${theme.formatCurrency(v.price_cents)}`, 95))
            .setDescription(theme.truncate(`Estoque: ${v.stock.label}`, 95))
            .setEmoji(emojis.toComponent(emojis.order))
            .setValue(String(v.id))
            .setDefault(v.id === order.variation_id)
        )
      );
    actionRows.push(new ActionRowBuilder().addComponents(varSelect));
  }

  const buttons = [
    new ButtonBuilder()
      .setCustomId(`cart_pay:${order.order_id}`)
      .setLabel('Gerar Pix e Pagar')
      .setEmoji(emojis.toComponent(emojis.pix))
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`cart_coupon:${order.order_id}`)
      .setLabel(order.coupon_code ? 'Trocar Cupom' : 'Aplicar Cupom')
      .setEmoji(emojis.toComponent(emojis.coupons))
      .setStyle(ButtonStyle.Primary),
  ];

  if (variation?.stock_type === 'UNITARIO') {
    buttons.push(
      new ButtonBuilder()
        .setCustomId(`cart_qty:${order.order_id}`)
        .setLabel('Alterar Qtd')
        .setEmoji(emojis.toComponent(emojis.order))
        .setStyle(ButtonStyle.Secondary)
    );
  }

  buttons.push(
    new ButtonBuilder()
      .setCustomId(`cart_cancel:${order.order_id}`)
      .setLabel('Cancelar Carrinho')
      .setEmoji(emojis.toComponent(emojis.error))
      .setStyle(ButtonStyle.Danger)
  );

  actionRows.push(new ActionRowBuilder().addComponents(buttons));

  return createContainer({
    color: null,
    title: `${emojis.cart} Carrinho de Compra`,
    sections: [infoLines.join('\n')],
    actionRows,
    footer: 'Revise os dados e clique em Gerar Pix e Pagar para concluir.',
  });
}

async function buildPixPaymentPayload(order) {
  const qrBuffer = await QRCode.toBuffer(order.pix_copy_paste, {
    type: 'png',
    width: 360,
    margin: 2,
  });

  const fileName = `pix_${order.order_id}.png`;
  const attachment = new AttachmentBuilder(qrBuffer, { name: fileName });

  const infoLines = [
    `${emojis.order} **Pedido:** \`${order.order_id}\``,
    `${emojis.products} **Produto:** **${order.product_name}** — \`${order.variation_name}\` (Qtd: \`${order.quantity}\`)`,
    `${emojis.price} **Valor:** \`${theme.formatCurrency(order.amount_net_cents)}\``,
    `${emojis.clock} **Expira em:** \`${theme.formatDateBR(order.expires_at)}\``,
    `${emojis.pix} **Status:** \`AGUARDANDO PAGAMENTO\``,
  ];

  const copyPasteSection = [
    `${emojis.pix} **Pix Copia e Cola (toque no codigo para copiar):**`,
    formatInlineCode(order.pix_copy_paste),
    'Apos o pagamento, a confirmacao e a entrega acontecem automaticamente em poucos segundos.',
  ].join('\n');

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`cart_copy_pix:${order.order_id}`)
      .setLabel('Copiar Codigo Pix')
      .setEmoji(emojis.toComponent(emojis.pix))
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(`cart_cancel:${order.order_id}`)
      .setLabel('Cancelar Pedido')
      .setEmoji(emojis.toComponent(emojis.error))
      .setStyle(ButtonStyle.Danger)
  );

  const container = createContainer({
    color: null,
    title: `${emojis.pix} Pagamento Pix Gerado`,
    sections: [infoLines.join('\n'), copyPasteSection],
    imageUrl: `attachment://${fileName}`,
    actionRows: [row],
    footer: `Gateway: ${order.gateway} | TxID: ${order.txid || order.external_id}`,
  });

  return buildV2Payload(container, { files: [attachment] });
}

// -------------------- ABERTURA E INTERACOES DO CARRINHO --------------------

async function openCartChannel(interaction, productId, variationId) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const member = interaction.member;
  const user = interaction.user;
  dataCross.upsertDiscordUser(user, member);

  const risk = dataCross.evaluateUserRisk({
    discordId: user.id,
    accountCreatedAt: user.createdAt?.toISOString(),
  });

  if (risk.isBlacklisted) {
    await dataCross.sendSecurityAlert(interaction.client, {
      title: 'Tentativa de Compra Bloqueada (Blacklist)',
      severity: 'danger',
      details: `**Usuario:** <@${user.id}> (\`${user.id}\`)\n**Flags:** ${risk.flags.join(' | ')}`,
    });
    return interaction.editReply(
      buildStatusPayload({
        type: 'danger',
        title: `${emojis.error} Compra Nao Autorizada`,
        message: 'Sua conta nao esta autorizada a realizar compras neste servidor. Caso acredite ser um engano, abra um ticket.',
        ephemeral: true,
      })
    );
  }

  const existing = salesService.getActiveCartForUserProduct(user.id, productId);
  if (existing && existing.cart_channel_id) {
    const ch = await interaction.guild.channels.fetch(existing.cart_channel_id).catch(() => null);
    if (ch && !ch.archived) {
      return interaction.editReply(
        buildStatusPayload({
          type: 'warning',
          title: `${emojis.warn} Carrinho Ja Aberto`,
          message: `Voce ja possui um carrinho aberto para este produto: <#${ch.id}> (\`${existing.order_id}\`).`,
          ephemeral: true,
        })
      );
    }
    salesService.cancelOrder(existing.order_id, 'Topico de carrinho anterior encerrado');
  }

  const variation = salesService.getVariationById(variationId);
  if (!variation || variation.stock.available <= 0) {
    return interaction.editReply(
      buildStatusPayload({
        type: 'warning',
        title: `${emojis.warn} Sem Estoque`,
        message: 'Esta opcao esta sem estoque no momento. Tente novamente em breve.',
        ephemeral: true,
      })
    );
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
        message: 'Nao foi possivel identificar o canal da vitrine para abrir o carrinho.',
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

  const safeSlug = getCustomerSlug(user);
  const threadType =
    parentChannel.type === ChannelType.GuildText
      ? ChannelType.PrivateThread
      : ChannelType.PublicThread;

  const thread = await parentChannel.threads.create({
    name: `🛒・carrinho-${safeSlug}`,
    autoArchiveDuration: 1440,
    type: threadType,
    invitable: false,
    reason: `Carrinho de compra de ${user.tag} (${user.id})`,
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

  const order = salesService.createCartOrder({
    discordId: user.id,
    productId: Number(productId),
    variationId: Number(variationId),
    quantity: 1,
    cartChannelId: thread.id,
  });

  const cartMsg = await thread.send(buildV2Payload(buildCartContainer(order)));
  getDb()
    .prepare('UPDATE orders SET cart_message_id = ? WHERE order_id = ?')
    .run(cartMsg.id, order.order_id);

  if (risk.flags.length > 0) {
    await dataCross.sendSecurityAlert(interaction.client, {
      title: `Abertura de Carrinho com Sinal de Risco (${order.order_id})`,
      severity: risk.riskScore >= 70 ? 'danger' : 'warning',
      details: [
        `**Usuario:** <@${user.id}> (\`${user.id}\`)`,
        `**Carrinho:** <#${thread.id}> | **Pedido:** \`${order.order_id}\``,
        `**Score:** \`${risk.riskScore}/100\``,
        `**Flags:** ${risk.flags.map((f) => `\`${f}\``).join(' | ')}`,
      ].join('\n'),
    });
  }

  return interaction.editReply(
    buildStatusPayload({
      type: 'neutral',
      title: `${emojis.cart} Carrinho Criado`,
      message: `Seu carrinho privado foi aberto em <#${thread.id}>.\n**Pedido:** \`${order.order_id}\``,
      ephemeral: true,
    })
  );
}

async function finalizeAndCloseCartChannel(client, orderId, reason = 'Encerrado') {
  if (scheduledCartClosures.has(orderId)) {
    clearTimeout(scheduledCartClosures.get(orderId));
    scheduledCartClosures.delete(orderId);
  }

  const order = salesService.getOrderById(orderId);
  if (!order || !order.cart_channel_id) return;

  const channel = await client.channels.fetch(order.cart_channel_id).catch(() => null);
  if (!channel) return;

  try {
    const transcriptPath = await generateChannelTranscript(channel, {
      prefix: 'cart',
      referenceId: order.order_id,
      title: `Carrinho ${order.order_id}`,
      metadata: {
        Pedido: order.order_id,
        Cliente: order.discord_id,
        Produto: `${order.product_name} - ${order.variation_name}`,
        Status: order.status,
        Motivo: reason,
      },
    });

    getDb()
      .prepare('UPDATE orders SET cart_transcript_path = ? WHERE order_id = ?')
      .run(transcriptPath, order.order_id);

    logEvent({
      eventType: 'CART_TRANSCRIPT_SAVED',
      discordId: order.discord_id,
      orderId: order.order_id,
      details: { transcriptPath, reason },
    });
  } catch (err) {
    console.error(`[CART] Falha ao salvar transcript do carrinho ${orderId}:`, err.message);
  }

  await channel.delete(`Carrinho ${orderId}: ${reason}`).catch(async () => {
    await channel.setLocked(true).catch(() => {});
    await channel.setArchived(true).catch(() => {});
  });
}

function scheduleCartAutoClose(client, orderId) {
  const minutes = Math.max(1, getSettingNumber('cart_close_after_delivery_minutes', 10));
  if (scheduledCartClosures.has(orderId)) {
    clearTimeout(scheduledCartClosures.get(orderId));
  }
  const timer = setTimeout(() => {
    finalizeAndCloseCartChannel(client, orderId, 'Fechamento automatico pos-entrega').catch(() => {});
  }, minutes * 60 * 1000);
  scheduledCartClosures.set(orderId, timer);
}

async function executePixGeneration(interaction, orderId, customerEmail = null) {
  if (!interaction.deferred && !interaction.replied) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  }

  try {
    const { order } = await salesService.generatePixForOrder({ orderId, customerEmail });
    const pixPayload = await buildPixPaymentPayload(order);

    const channel = interaction.channel;
    if (order.cart_message_id && channel) {
      const oldMsg = await channel.messages.fetch(order.cart_message_id).catch(() => null);
      if (oldMsg) {
        await oldMsg.edit(pixPayload).catch(async () => {
          const newMsg = await channel.send(pixPayload);
          getDb().prepare('UPDATE orders SET cart_message_id = ? WHERE order_id = ?').run(newMsg.id, order.order_id);
        });
      } else {
        const newMsg = await channel.send(pixPayload);
        getDb().prepare('UPDATE orders SET cart_message_id = ? WHERE order_id = ?').run(newMsg.id, order.order_id);
      }
    }

    await interaction.editReply(
      buildStatusPayload({
        type: 'neutral',
        title: `${emojis.pix} Pix Gerado`,
        message: 'QR Code e codigo Copia e Cola atualizados no carrinho acima.',
        ephemeral: true,
      })
    );
  } catch (err) {
    await interaction.editReply(
      buildStatusPayload({
        type: 'danger',
        title: `${emojis.error} Erro ao Gerar Pix`,
        message: `Nao foi possivel gerar a cobranca Pix: \`${translateError(err)}\``,
        ephemeral: true,
      })
    );
  }
}

async function handleCartInteraction(interaction) {
  const customId = interaction.customId || '';

  if (interaction.isButton() && customId.startsWith('buy_preview:')) {
    const productId = Number(customId.split(':')[1]);
    const product = salesService.getProductWithVariations(productId);
    if (!product) {
      await interaction.reply(
        buildStatusPayload({ type: 'danger', title: `${emojis.error} Produto Nao Encontrado`, message: 'Este produto nao esta mais disponivel.', ephemeral: true })
      );
      return true;
    }

    const preview = String(product.preview_url || '').trim();
    if (!preview || preview.toUpperCase() === 'OFF') {
      await interaction.reply(
        buildStatusPayload({
          type: 'neutral',
          title: `${emojis.preview} Preview — ${product.name}`,
          message: 'Nenhuma preview cadastrada para este produto ainda.',
          ephemeral: true,
        })
      );
      return true;
    }

    const isImage = /^https?:\/\/\S+\.(png|jpe?g|gif|webp)(\?\S*)?$/i.test(preview);
    const isLink = /^https?:\/\/\S+$/i.test(preview);

    const previewContainer = createContainer({
      color: null,
      title: `${emojis.preview} Preview — ${product.name}`,
      sections: isImage ? ['Confira a previa do produto abaixo:'] : [preview],
      imageUrl: isImage ? preview : null,
      actionRows: isLink
        ? [
            new ActionRowBuilder().addComponents(
              new ButtonBuilder().setLabel('Abrir Preview').setStyle(ButtonStyle.Link).setURL(preview)
            ),
          ]
        : [],
      footer: COMPANY_NAME,
    });

    await interaction.reply(buildV2Payload(previewContainer, { ephemeral: true }));
    return true;
  }

  if (interaction.isButton() && customId.startsWith('buy_open:')) {
    const [, productId, variationId] = customId.split(':');
    return openCartChannel(interaction, Number(productId), Number(variationId));
  }

  if (interaction.isStringSelectMenu() && customId.startsWith('buy_select:')) {
    const [, productId] = customId.split(':');
    const variationId = Number(interaction.values[0]);
    return openCartChannel(interaction, Number(productId), variationId);
  }

  if (interaction.isStringSelectMenu() && customId.startsWith('cart_change_var:')) {
    const [, orderId] = customId.split(':');
    const variationId = Number(interaction.values[0]);
    try {
      const updated = salesService.recalculateOrderTotals(orderId, { variationId });
      await interaction.update(buildV2UpdatePayload(buildCartContainer(updated)));
    } catch (err) {
      await interaction.reply(
        buildStatusPayload({ type: 'danger', title: `${emojis.error} Erro`, message: translateError(err), ephemeral: true })
      );
    }
    return true;
  }

  if (interaction.isButton() && customId.startsWith('cart_')) {
    const [action, orderId] = customId.split(':');
    const order = salesService.getOrderById(orderId);

    if (!order) {
      await interaction.reply(
        buildStatusPayload({ type: 'danger', title: `${emojis.error} Pedido Nao Encontrado`, message: 'Este carrinho ja foi encerrado.', ephemeral: true })
      );
      return true;
    }

    if (action === 'cart_qty') {
      const modal = new ModalBuilder()
        .setCustomId(`cart_modal_qty:${orderId}`)
        .setTitle('Alterar Quantidade');
      modal.addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('qty')
            .setLabel('Quantidade desejada (1 a 25)')
            .setStyle(TextInputStyle.Short)
            .setValue(String(order.quantity))
            .setRequired(true)
        )
      );
      await interaction.showModal(modal);
      return true;
    }

    if (action === 'cart_coupon') {
      const modal = new ModalBuilder()
        .setCustomId(`cart_modal_coupon:${orderId}`)
        .setTitle('Aplicar Cupom de Desconto');
      modal.addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('code')
            .setLabel('Codigo do cupom (deixe vazio para remover)')
            .setStyle(TextInputStyle.Short)
            .setValue(order.coupon_code || '')
            .setRequired(false)
        )
      );
      await interaction.showModal(modal);
      return true;
    }

    if (action === 'cart_pay') {
      const requireEmail = getSettingBool('require_email', false);
      if (requireEmail && !order.customer_email) {
        const modal = new ModalBuilder()
          .setCustomId(`cart_modal_email:${orderId}`)
          .setTitle('Informe seu E-mail');
        modal.addComponents(
          new ActionRowBuilder().addComponents(
            new TextInputBuilder()
              .setCustomId('email')
              .setLabel('E-mail valido para recibo e garantia')
              .setPlaceholder('exemplo@email.com')
              .setStyle(TextInputStyle.Short)
              .setRequired(true)
          )
        );
        await interaction.showModal(modal);
        return true;
      }
      await executePixGeneration(interaction, orderId, order.customer_email || null);
      return true;
    }

    if (action === 'cart_copy_pix') {
      await interaction.reply(
        buildStatusPayload({
          type: 'neutral',
          title: `${emojis.pix} Pix Copia e Cola`,
          message: formatInlineCode(order.pix_copy_paste),
          footer: 'Toque no codigo acima para copiar.',
          ephemeral: true,
        })
      );
      return true;
    }

    if (action === 'cart_cancel') {
      if (['PAID', 'DELIVERED', 'MED'].includes(order.status)) {
        await interaction.reply(
          buildStatusPayload({
            type: 'warning',
            title: `${emojis.warn} Pedido ja Pago`,
            message: 'Este pedido ja foi pago e nao pode ser cancelado.',
            ephemeral: true,
          })
        );
        return true;
      }
      salesService.cancelOrder(orderId, 'Cancelado pelo cliente', interaction.user.id);
      await interaction.reply(
        buildStatusPayload({
          type: 'neutral',
          title: `${emojis.cart} Carrinho Cancelado`,
          message: 'Salvando registro e encerrando este topico em 3 segundos...',
          ephemeral: true,
        })
      );
      setTimeout(() => {
        finalizeAndCloseCartChannel(interaction.client, orderId, 'Cancelado pelo cliente').catch(() => {});
      }, 3000);
      return true;
    }

    if (action === 'cart_close_delivered') {
      await interaction.reply(
        buildStatusPayload({
          type: 'success',
          title: `${emojis.delivered} Encerrando Carrinho`,
          message: 'Salvando transcript de entrega e fechando o topico...',
          ephemeral: true,
        })
      );
      setTimeout(() => {
        finalizeAndCloseCartChannel(interaction.client, orderId, 'Fechado pelo cliente apos entrega').catch(() => {});
      }, 2500);
      return true;
    }
  }

  if (interaction.isModalSubmit() && customId.startsWith('cart_modal_')) {
    const [action, orderId] = customId.split(':');

    if (action === 'cart_modal_qty') {
      const qty = Number(interaction.fields.getTextInputValue('qty'));
      if (!Number.isInteger(qty) || qty < 1 || qty > 25) {
        await interaction.reply(
          buildStatusPayload({ type: 'danger', title: `${emojis.error} Quantidade Invalida`, message: 'Informe um numero inteiro entre 1 e 25.', ephemeral: true })
        );
        return true;
      }
      try {
        const updated = salesService.recalculateOrderTotals(orderId, { quantity: qty });
        const msg = updated.cart_message_id
          ? await interaction.channel.messages.fetch(updated.cart_message_id).catch(() => null)
          : null;
        if (msg) await msg.edit(buildV2Payload(buildCartContainer(updated)));
        await interaction.reply(
          buildStatusPayload({ type: 'success', title: `${emojis.check} Quantidade Atualizada`, message: `Nova quantidade: \`${qty}\`.`, ephemeral: true })
        );
      } catch (err) {
        await interaction.reply(
          buildStatusPayload({ type: 'danger', title: `${emojis.error} Erro`, message: translateError(err), ephemeral: true })
        );
      }
      return true;
    }

    if (action === 'cart_modal_coupon') {
      const code = interaction.fields.getTextInputValue('code').trim();
      try {
        const updated = salesService.recalculateOrderTotals(orderId, { couponCode: code || null });
        const msg = updated.cart_message_id
          ? await interaction.channel.messages.fetch(updated.cart_message_id).catch(() => null)
          : null;
        if (msg) await msg.edit(buildV2Payload(buildCartContainer(updated)));
        await interaction.reply(
          buildStatusPayload({
            type: 'success',
            title: code ? `${emojis.coupons} Cupom Aplicado` : `${emojis.coupons} Cupom Removido`,
            message: code
              ? `Cupom \`${updated.coupon_code}\` aplicado! Desconto: \`${theme.formatCurrency(updated.amount_discount_cents)}\`.`
              : 'Cupom removido do carrinho.',
            ephemeral: true,
          })
        );
      } catch (err) {
        await interaction.reply(
          buildStatusPayload({ type: 'danger', title: `${emojis.error} Cupom Invalido`, message: translateError(err), ephemeral: true })
        );
      }
      return true;
    }

    if (action === 'cart_modal_email') {
      const email = interaction.fields.getTextInputValue('email').trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        await interaction.reply(
          buildStatusPayload({ type: 'danger', title: `${emojis.error} E-mail Invalido`, message: 'Digite um endereco de e-mail valido.', ephemeral: true })
        );
        return true;
      }
      await executePixGeneration(interaction, orderId, email);
      return true;
    }
  }

  return false;
}

module.exports = {
  buildProductPanelContainer,
  publishProductPanel,
  refreshProductPanel,
  finalizeAndCloseCartChannel,
  scheduleCartAutoClose,
  handleCartInteraction,
};