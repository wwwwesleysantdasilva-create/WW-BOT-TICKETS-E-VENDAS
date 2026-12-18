const {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelSelectMenuBuilder,
  ChannelType,
  MessageFlags,
  ModalBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  TextInputBuilder,
  TextInputStyle,
} = require('discord.js');
const { getDb, setSetting } = require('../database/db');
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
const { translateError } = require('../utils/errorTranslator');
const telegramService = require('../modules/telegramService');
const salesService = require('../modules/salesService');
const cartHandler = require('../modules/cartHandler');
const customizerService = require('../modules/customizerService');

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
  get back() {
    return emojis.back || '<:voltar:1582733673378218055>';
  },
  get cancel() {
    return emojis.cancel || emojis.error || '<:x_:1582929244214792396>';
  },
  get loading() {
    return emojis.loading || '<a:loading:1562856824267472906>';
  },
  get link() {
    return emojis.link || '🔗';
  },
  get stock() {
    return emojis.stock || '<:package1:1571125254733041725>';
  },
  get audit() {
    return emojis.audit || '<:Auditoria:1571124517693300852>';
  },
  get roles() {
    return emojis.roles || '<:gratian_membros:1582748448258523167>';
  },
};

function safeEmoji(input) {
  if (!input) return undefined;
  if (typeof emojis.toComponent === 'function') {
    const parsed = emojis.toComponent(input);
    if (parsed) return parsed;
  }
  const raw = typeof emojis[input] === 'string' ? emojis[input] : String(input || '');
  const trimmed = raw.trim();
  const match = trimmed.match(/^<(a?):([a-zA-Z0-9_]+):(\d+)>$/);
  if (match) return { animated: match[1] === 'a', name: match[2], id: match[3] };
  if (trimmed && trimmed.length <= 14 && /[^\x00-\x7F]/.test(trimmed)) return { name: trimmed };
  return undefined;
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
  return makeButton({ customId, label, style: ButtonStyle.Secondary, emoji: UI_EMOJI.back });
}

function pairRows(buttons, perRow = 2) {
  const list = buttons.filter(Boolean);
  const rows = [];
  for (let i = 0; i < list.length; i += perRow) {
    rows.push(new ActionRowBuilder().addComponents(list.slice(i, i + perRow)));
  }
  return rows;
}

function makeTextInput({ customId, label, style = TextInputStyle.Short, placeholder = '', value = '', required = false, maxLength = null }) {
  const input = new TextInputBuilder()
    .setCustomId(customId)
    .setLabel(theme.truncate(String(label || 'Campo'), 45))
    .setStyle(style)
    .setRequired(Boolean(required));
  if (String(placeholder || '').trim()) input.setPlaceholder(theme.truncate(String(placeholder).trim(), 98));
  if (String(value ?? '').trim()) input.setValue(theme.truncate(String(value).trim(), maxLength || 3900));
  if (maxLength && Number.isFinite(maxLength)) input.setMaxLength(maxLength);
  return new ActionRowBuilder().addComponents(input);
}

function resolveChannelLabel(guild, channelId) {
  if (!channelId) return 'Automático';
  const ch = guild?.channels?.cache?.get(channelId);
  return ch ? `#${ch.name}` : `ID ${String(channelId).slice(-6)}`;
}

async function getDashSafe(options = {}) {
  try {
    return await panelDashboard.renderDashboardAttachment('config', options);
  } catch (err) {
    console.warn('[TG-PANEL] Falha ao renderizar dashboard:', err.message);
    return null;
  }
}

function buildRawOrFallback(dash, outsideRows, fallbackTitle = 'Telegram') {
  if (dash?.url) return panelDashboard.buildRawDashboardView(dash, outsideRows);
  const fallback = createContainer({
    color: customizerService.getAccentColor('global', null),
    title: fallbackTitle,
  });
  return withOutsideRows(fallback, outsideRows);
}

function stripFlags(payload) {
  if (!payload || typeof payload !== 'object') return payload;
  const { flags: _ignored, ...rest } = payload;
  return rest;
}

function buildLoadingPayload(text = 'Processando...') {
  const container = createContainer({
    color: null,
    sections: [`${UI_EMOJI.loading} **${text}**`],
  });
  return buildV2Payload(container, { ephemeral: true });
}

async function respondView(interaction, payload) {
  const msgIsV2 = Boolean(interaction.message?.flags?.has(MessageFlags.IsComponentsV2));
  const hasAttachments = Boolean(interaction.message?.attachments?.size > 0);
  const canUpdate =
    typeof interaction.update === 'function' &&
    Boolean(interaction.message) &&
    (interaction.isMessageComponent?.() || interaction.isFromMessage?.());

  if (canUpdate && msgIsV2) {
    const updateData = buildV2UpdatePayload(payload);
    if (hasAttachments || (Array.isArray(updateData.files) && updateData.files.length > 0)) {
      updateData.attachments = [];
    }
    await interaction.update(updateData);
    return;
  }

  await interaction.reply(buildV2Payload(payload, { ephemeral: true }));
}

// -------------------- VIEWS DO TELEGRAM --------------------

async function buildTelegramHomeView(guild = null) {
  const stats = telegramService.getTelegramStats();
  const recentLogs = telegramService.getRecentAccessLogs(2);

  const tableRows = recentLogs.length
    ? recentLogs.map((l) => ({
        tag: 'LOG',
        icon: 'ecommerce',
        title: theme.truncate(l.product_name || 'Grupo', 28),
        subtitle: theme.truncate(`${l.user_name} (${l.username})`, 34),
        col1: l.order_id ? `#${String(l.order_id).slice(-8)}` : 'Externo',
        col2: String(l.used_at || '').slice(0, 16),
        statusLabel: 'Acessado',
        statusColor: '#22C55E',
        trend: [3, 4, 5, 6, 7, 8],
      }))
    : [
        {
          tag: 'TG',
          icon: 'config',
          title: `${stats.groupsCount} grupo(s) sincronizado(s)`,
          subtitle: `${stats.linkedVarsCount} variação(ões) vinculada(s) no Discord`,
          col1: `${stats.linksGenerated} links`,
          col2: `${stats.accessesLogged} acessos`,
          statusLabel: stats.online ? 'Online' : 'Standby',
          statusColor: stats.online ? '#22C55E' : '#FACC15',
          trend: [2, 3, 4, 5, 6, 7],
        },
      ];

  const dash = await getDashSafe({
    guild,
    headerTitle: 'Gestão Telegram',
    subtitle: stats.botUsername,
    heroLine2: '& Estoque Automático',
    badge: stats.online ? 'Bot Online' : 'Em Standby',
    highlightLabel: 'Grupos / Vínculos',
    highlightValue: `${stats.groupsCount} / ${stats.linkedVarsCount}`,
    highlightDelta: `${stats.accessesLogged} acesso(s) rastreados • ${stats.adminsCount} admin(s)`,
    tableTitle: recentLogs.length ? 'Últimos Acessos Resgatados' : 'Resumo do Módulo Telegram',
    tableCols: ['Produto / Grupo', 'Pedido', 'Horário', 'Status', 'Tendência'],
    tableRows,
  });

  const controls = pairRows([
    makeButton({ customId: 'panel_tg_link_menu', label: 'Vincular Produto', emoji: UI_EMOJI.link, style: ButtonStyle.Success }),
    makeButton({ customId: 'panel_tg_batch_menu', label: 'Gerar Lote Links', emoji: UI_EMOJI.add, style: ButtonStyle.Primary }),
    makeButton({ customId: 'panel_tg_track_modal', label: 'Rastrear Acesso', emoji: UI_EMOJI.audit, style: ButtonStyle.Primary }),
    makeButton({ customId: 'panel_tg_groups_menu', label: 'Grupos', emoji: UI_EMOJI.stock, style: ButtonStyle.Secondary }),
    makeButton({ customId: 'panel_tg_admins_menu', label: 'Admins & Logs', emoji: UI_EMOJI.roles, style: ButtonStyle.Secondary }),
    makeBackButton('panel_nav:home'),
  ]);

  return buildRawOrFallback(dash, controls, `${UI_EMOJI.link} Gestão Telegram`);
}

async function buildTelegramLinkMenuView(guild = null) {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT v.id AS variation_id, v.name AS variation_name, v.price_cents, v.telegram_group_id, v.delivery_mode,
              p.name AS product_name
       FROM product_variations v
       JOIN products p ON p.id = v.product_id
       WHERE p.is_active = 1 AND v.is_active = 1
       ORDER BY p.id DESC, v.id ASC`
    )
    .all();

  const groups = telegramService.listTelegramGroups();
  const groupMap = new Map(groups.map((g) => [String(g.group_id), g.name]));
  const linkedCount = rows.filter((r) => r.telegram_group_id).length;

  const dash = await getDashSafe({
    guild,
    headerTitle: 'Vincular Produtos',
    subtitle: 'Telegram Automático',
    heroLine2: '& Entrega Instantânea',
    badge: `${linkedCount} Vínculo(s)`,
    highlightLabel: 'Grupos Disponíveis',
    highlightValue: String(groups.length),
    highlightDelta: `${rows.length} variação(ões) ativa(s) na loja`,
  });

  const controls = [];
  if (rows.length > 0) {
    const varSelect = new StringSelectMenuBuilder()
      .setCustomId('panel_tg_link_pick_var')
      .setPlaceholder('Escolha a variação do Discord para vincular/desvincular')
      .addOptions(
        rows.slice(0, 25).map((r) => {
          const title =
            r.variation_name && r.variation_name.toLowerCase() !== r.product_name.toLowerCase()
              ? `${r.product_name} — ${r.variation_name}`
              : r.product_name;
          const grpName = r.telegram_group_id ? groupMap.get(String(r.telegram_group_id)) || r.telegram_group_id : null;
          return new StringSelectMenuOptionBuilder()
            .setLabel(theme.truncate(`${grpName ? '[TG] ' : ''}${title}`, 95))
            .setDescription(
              theme.truncate(
                grpName ? `Vinculado a: ${grpName}` : `Sem grupo Telegram (${theme.formatCurrency(r.price_cents)})`,
                95
              )
            )
            .setValue(String(r.variation_id));
        })
      );
    controls.push(new ActionRowBuilder().addComponents(varSelect));
  }

  controls.push(new ActionRowBuilder().addComponents(makeBackButton('panel_tg_home')));
  return buildRawOrFallback(dash, controls, `${UI_EMOJI.link} Vincular Produto ao Telegram`);
}

async function buildTelegramLinkPickGroupView(variationId, guild = null) {
  const v = salesService.getVariationById(variationId);
  if (!v) return buildTelegramLinkMenuView(guild);

  const db = getDb();
  const prod = db.prepare('SELECT name FROM products WHERE id = ?').get(v.product_id);
  const groups = telegramService.listTelegramGroups();

  const currentGroup = v.telegram_group_id
    ? groups.find((g) => String(g.group_id) === String(v.telegram_group_id))
    : null;

  const container = createContainer({
    color: customizerService.getAccentColor('global', null),
    title: `${UI_EMOJI.link} Vincular Grupo Telegram`,
    sections: [
      [
        `**Produto:** ${prod?.name || `#${v.product_id}`}`,
        `**Variação:** ${v.name} (\`${theme.formatCurrency(v.price_cents)}\`)`,
        `**Grupo Atual:** ${currentGroup ? `**${currentGroup.name}** (\`${currentGroup.group_id}\`)` : '`Nenhum`'}`,
        '',
        'Ao vincular, toda aprovação de Pix nessa variação gera automaticamente um convite único (`member_limit: 1`) para o grupo selecionado.',
      ].join('\n'),
    ],
    footer: groups.length
      ? 'Selecione o grupo abaixo ou remova o vínculo.'
      : 'Adicione o @Wwkeysbot como Admin em um grupo do Telegram e envie uma mensagem lá para sincronizar.',
  });

  const controls = [];
  if (groups.length > 0) {
    const grpSelect = new StringSelectMenuBuilder()
      .setCustomId(`panel_tg_link_apply:${v.id}`)
      .setPlaceholder('Selecionar grupo do Telegram')
      .addOptions([
        ...groups.slice(0, 24).map((g) =>
          new StringSelectMenuOptionBuilder()
            .setLabel(theme.truncate(g.name, 95))
            .setDescription(`ID: ${g.group_id}`)
            .setValue(g.id)
            .setDefault(String(v.telegram_group_id || '') === String(g.group_id))
        ),
        new StringSelectMenuOptionBuilder()
          .setLabel('Desvincular (voltar ao estoque normal)')
          .setDescription('Remove o vínculo com o Telegram nesta variação')
          .setValue('NONE'),
      ]);
    controls.push(new ActionRowBuilder().addComponents(grpSelect));
  }

  controls.push(new ActionRowBuilder().addComponents(makeBackButton('panel_tg_link_menu')));
  return withOutsideRows(container, controls);
}

async function buildTelegramBatchView(selectedGroupKey = null, selectedQty = 25, guild = null) {
  const groups = telegramService.listTelegramGroups();
  const chosen = selectedGroupKey
    ? groups.find((g) => g.id === selectedGroupKey || String(g.group_id) === String(selectedGroupKey))
    : groups[0] || null;
  const qty = [10, 25, 50, 100].includes(Number(selectedQty)) ? Number(selectedQty) : 25;

  const dash = await getDashSafe({
    guild,
    headerTitle: 'Gerar Lote de Links',
    subtitle: chosen ? chosen.name : 'Nenhum Grupo',
    heroLine2: `& Exportar .TXT (${qty})`,
    badge: `${groups.length} Grupo(s)`,
    highlightLabel: 'Lote Selecionado',
    highlightValue: `${qty} link(s)`,
    highlightDelta: chosen ? `ID: ${chosen.group_id}` : 'Adicione o bot como Admin em um grupo',
  });

  const controls = [];
  if (groups.length > 0) {
    const grpSelect = new StringSelectMenuBuilder()
      .setCustomId(`panel_tg_batch_group:${qty}`)
      .setPlaceholder('1. Escolher grupo do Telegram')
      .addOptions(
        groups.slice(0, 25).map((g) =>
          new StringSelectMenuOptionBuilder()
            .setLabel(theme.truncate(g.name, 95))
            .setDescription(`ID: ${g.group_id}`)
            .setValue(g.id)
            .setDefault(Boolean(chosen && g.id === chosen.id))
        )
      );

    const qtySelect = new StringSelectMenuBuilder()
      .setCustomId(`panel_tg_batch_qty:${chosen.id}`)
      .setPlaceholder('2. Quantidade de links únicos')
      .addOptions(
        [10, 25, 50, 100].map((n) =>
          new StringSelectMenuOptionBuilder()
            .setLabel(`${n} links únicos (uso único)`)
            .setDescription('Entrega em arquivo .txt efêmero pronto para copiar')
            .setValue(String(n))
            .setDefault(n === qty)
        )
      );

    controls.push(
      new ActionRowBuilder().addComponents(grpSelect),
      new ActionRowBuilder().addComponents(qtySelect)
    );
  }

  controls.push(
    ...pairRows([
      makeButton({
        customId: chosen ? `panel_tg_batch_run:${chosen.id}:${qty}` : 'panel_tg_batch_noop',
        label: chosen ? `Gerar ${qty} Links Agora` : 'Sem Grupo Sincronizado',
        emoji: UI_EMOJI.ok,
        style: ButtonStyle.Success,
        disabled: !chosen,
      }),
      makeBackButton('panel_tg_home'),
    ])
  );

  return buildRawOrFallback(dash, controls, `${UI_EMOJI.add} Gerar Lote de Links`);
}

async function buildTelegramGroupsView(guild = null) {
  const groups = telegramService.listTelegramGroups();

  const container = createContainer({
    color: customizerService.getAccentColor('global', null),
    title: `${UI_EMOJI.stock} Grupos Sincronizados (${groups.length})`,
    sections: [
      groups.length
        ? groups.map((g, i) => `${i + 1}. **${g.name}** — ID \`${g.group_id}\``).join('\n')
        : 'Nenhum grupo detectado ainda. Adicione o bot como **Administrador** (com permissão de convidar via link) no grupo do Telegram e mande uma mensagem lá.',
    ],
    footer: 'Renomeie para facilitar a identificação ou remova grupos antigos.',
  });

  const controls = [];
  if (groups.length > 0) {
    const renameSel = new StringSelectMenuBuilder()
      .setCustomId('panel_tg_group_pick_rename')
      .setPlaceholder('Selecionar grupo para RENOMEAR')
      .addOptions(
        groups.slice(0, 25).map((g) =>
          new StringSelectMenuOptionBuilder()
            .setLabel(theme.truncate(`Renomear: ${g.name}`, 95))
            .setDescription(`ID: ${g.group_id}`)
            .setValue(g.id)
        )
      );

    const delSel = new StringSelectMenuBuilder()
      .setCustomId('panel_tg_group_pick_delete')
      .setPlaceholder('Selecionar grupo para REMOVER')
      .addOptions(
        groups.slice(0, 25).map((g) =>
          new StringSelectMenuOptionBuilder()
            .setLabel(theme.truncate(`Remover: ${g.name}`, 95))
            .setDescription(`Desvincula variações e remove da lista`)
            .setValue(g.id)
        )
      );

    controls.push(
      new ActionRowBuilder().addComponents(renameSel),
      new ActionRowBuilder().addComponents(delSel)
    );
  }

  controls.push(new ActionRowBuilder().addComponents(makeBackButton('panel_tg_home')));
  return withOutsideRows(container, controls);
}

async function buildTelegramAdminsView(guild = null) {
  const admins = telegramService.listTelegramAdmins();
  const stats = telegramService.getTelegramStats();

  const container = createContainer({
    color: customizerService.getAccentColor('global', null),
    title: `${UI_EMOJI.roles} Admins Telegram & Canal de Logs`,
    sections: [
      [
        `**Admin Master:** \`${admins.masterId}\``,
        `**Admins Extras:** ${admins.extraIds.length ? admins.extraIds.map((id) => `\`${id}\``).join(', ') : '`Nenhum`'}`,
        `**Canal de Acessos (Discord):** ${stats.accessChannelId ? `<#${stats.accessChannelId}>` : resolveChannelLabel(guild, stats.accessChannelId)}`,
      ].join('\n'),
    ],
    footer: 'Você também pode usar /start no privado do @Wwkeysbot no Telegram.',
  });

  const channelSelect = new ChannelSelectMenuBuilder()
    .setCustomId('panel_tg_set_log_channel')
    .setPlaceholder('Alterar canal de logs de acesso do Telegram')
    .setChannelTypes([ChannelType.GuildText]);

  const controls = [new ActionRowBuilder().addComponents(channelSelect)];

  if (admins.extraIds.length > 0) {
    const remSelect = new StringSelectMenuBuilder()
      .setCustomId('panel_tg_admin_remove_pick')
      .setPlaceholder('Remover admin extra do Telegram')
      .addOptions(
        admins.extraIds.slice(0, 25).map((id) =>
          new StringSelectMenuOptionBuilder()
            .setLabel(`Remover Admin ${id}`)
            .setValue(String(id))
        )
      );
    controls.push(new ActionRowBuilder().addComponents(remSelect));
  }

  controls.push(
    ...pairRows([
      makeButton({ customId: 'panel_tg_admin_add_modal', label: 'Adicionar Admin', emoji: UI_EMOJI.add, style: ButtonStyle.Success }),
      makeBackButton('panel_tg_home'),
    ])
  );

  return withOutsideRows(container, controls);
}

// -------------------- ROTEADOR DE INTERAÇÕES (panel_tg_*) --------------------

async function handleTelegramPanelInteraction(interaction) {
  const customId = interaction.customId || '';
  if (!customId.startsWith('panel_tg_')) return false;

  const guild = interaction.guild;

  if (interaction.isButton() && customId === 'panel_tg_home') {
    await respondView(interaction, await buildTelegramHomeView(guild));
    return true;
  }

  if (interaction.isButton() && customId === 'panel_tg_link_menu') {
    await respondView(interaction, await buildTelegramLinkMenuView(guild));
    return true;
  }

  if (interaction.isStringSelectMenu() && customId === 'panel_tg_link_pick_var') {
    const varId = Number(interaction.values[0]);
    await respondView(interaction, await buildTelegramLinkPickGroupView(varId, guild));
    return true;
  }

  if (interaction.isStringSelectMenu() && customId.startsWith('panel_tg_link_apply:')) {
    const varId = Number(customId.split(':')[1]);
    const picked = interaction.values[0];
    const v = salesService.getVariationById(varId);
    if (!v) {
      await respondView(interaction, await buildTelegramLinkMenuView(guild));
      return true;
    }

    if (picked === 'NONE') {
      telegramService.linkVariationToGroup(varId, null);
    } else {
      const grp = telegramService.getTelegramGroupByKeyOrId(picked);
      if (grp) telegramService.linkVariationToGroup(varId, grp.group_id);
    }

    cartHandler.refreshProductPanel(interaction.client, v.product_id).catch(() => {});
    await respondView(interaction, await buildTelegramLinkPickGroupView(varId, guild));
    return true;
  }

  // ---- GERAR LOTE DE LINKS ----
  if (interaction.isButton() && customId === 'panel_tg_batch_menu') {
    await respondView(interaction, await buildTelegramBatchView(null, 25, guild));
    return true;
  }

  if (interaction.isStringSelectMenu() && customId.startsWith('panel_tg_batch_group:')) {
    const qty = Number(customId.split(':')[1]) || 25;
    await respondView(interaction, await buildTelegramBatchView(interaction.values[0], qty, guild));
    return true;
  }

  if (interaction.isStringSelectMenu() && customId.startsWith('panel_tg_batch_qty:')) {
    const grpKey = customId.split(':')[1];
    const qty = Number(interaction.values[0]) || 25;
    await respondView(interaction, await buildTelegramBatchView(grpKey, qty, guild));
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_tg_batch_run:')) {
    const [, grpKey, qtyRaw] = customId.split(':');
    const qty = Number(qtyRaw) || 25;
    const grp = telegramService.getTelegramGroupByKeyOrId(grpKey);
    if (!grp) {
      await interaction.reply(
        buildStatusPayload({ type: 'danger', title: 'Grupo Não Encontrado', message: 'Sincronize o grupo novamente.', ephemeral: true })
      );
      return true;
    }

    await interaction.reply(buildLoadingPayload(`Gerando ${qty} link(s) únicos para ${grp.name}...`));
    try {
      const res = await telegramService.generateBatchInviteLinks(grp.group_id, qty);
      if (!res.links.length) {
        await interaction.editReply(
          stripFlags(
            buildStatusPayload({
              type: 'danger',
              title: 'Falha ao Gerar Links',
              message: res.fatalError
                ? `Erro do Telegram: \`${res.fatalError}\``
                : 'Verifique se o bot é administrador do grupo com permissão de convidar via link.',
              ephemeral: true,
            })
          )
        );
        return true;
      }

      const txtBuffer = Buffer.from(res.links.join('\n') + '\n', 'utf8');
      const safeName = String(grp.name || 'links')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 32) || 'links';
      const file = new AttachmentBuilder(txtBuffer, { name: `${safeName}_${res.links.length}_links.txt` });

      const previewBlock = res.links.slice(0, 15).join('\n');
      const extraNote =
        res.links.length > 15 ? `\n-# Mostrando 15 de ${res.links.length}. Todos estão no arquivo .txt anexado acima.` : '';
      const incompleteNote =
        res.links.length < res.requested
          ? `\n**Aviso:** Lote parcial (${res.links.length}/${res.requested})${res.fatalError ? ` — ${res.fatalError}` : ''}.`
          : '';

      const container = createContainer({
        color: theme.colors.success,
        title: `${UI_EMOJI.ok} Lote Gerado — ${grp.name}`,
        sections: [
          `Gerados **${res.links.length}** link(s) de uso único em \`${res.secs}s\`.${incompleteNote}\n\`\`\`\n${previewBlock}\n\`\`\`${extraNote}`,
        ],
        footer: 'Arquivo .txt anexado para copiar ou colar direto no estoque.',
      });

      await interaction.editReply(stripFlags(buildV2Payload(container, { ephemeral: true, files: [file] })));
    } catch (err) {
      await interaction.editReply(
        stripFlags(
          buildStatusPayload({ type: 'danger', title: 'Erro ao Gerar Lote', message: translateError(err), ephemeral: true })
        )
      );
    }
    return true;
  }

  // ---- RASTREAR ACESSO (LOG + IMAGEM ALL BLACK) ----
  if (interaction.isButton() && customId === 'panel_tg_track_modal') {
    const modal = new ModalBuilder().setCustomId('panel_tg_modal_track').setTitle('Rastrear Acesso no Telegram');
    modal.addComponents(
      makeTextInput({
        customId: 'query',
        label: 'Link t.me/+..., Pedido PED-... ou ID',
        placeholder: 'https://t.me/+... ou PED-...',
        required: true,
      })
    );
    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && customId === 'panel_tg_modal_track') {
    const query = interaction.fields.getTextInputValue('query').trim();
    const log = telegramService.findAccessLogByQuery(query);
    if (!log) {
      await interaction.reply(
        buildStatusPayload({
          type: 'warning',
          title: 'Nenhum Acesso Encontrado',
          message: `Não há registro de resgate para \`${theme.truncate(query, 80)}\`. Verifique se o cliente já entrou no grupo com esse link.`,
          ephemeral: true,
        })
      );
      return true;
    }

    await interaction.reply(buildLoadingPayload('Gerando comprovante visual de acesso...'));
    const files = [];
    try {
      const imgBuf = await telegramService.generateAccessLogImage(log);
      files.push(new AttachmentBuilder(imgBuf, { name: 'rastreamento-telegram.png' }));
    } catch {}

    const details = [
      `**Produto/Grupo:** \`${log.product_name}\``,
      `**Usuário Telegram:** \`${log.user_name}\` (${log.username})`,
      `**ID Telegram:** \`${log.user_id}\``,
      `**Horário de Entrada:** \`${log.used_at}\``,
      ...(log.order_id ? [`**Pedido Discord:** \`#${log.order_id}\``] : []),
      ...(log.discord_id ? [`**Comprador Discord:** <@${log.discord_id}> (\`${log.discord_id}\`)`] : []),
      `**Link Utilizado:** \`${log.invite_link}\``,
    ].join('\n');

    const container = createContainer({
      color: theme.colors.success,
      title: `${UI_EMOJI.audit} Acesso Localizado no Telegram`,
      sections: [details],
      footer: 'Prova de acesso registrada no SQLite e pronta para defesa MED.',
    });

    await interaction.editReply(stripFlags(buildV2Payload(container, { ephemeral: true, files })));
    return true;
  }

  // ---- GRUPOS ----
  if (interaction.isButton() && customId === 'panel_tg_groups_menu') {
    await respondView(interaction, await buildTelegramGroupsView(guild));
    return true;
  }

  if (interaction.isStringSelectMenu() && customId === 'panel_tg_group_pick_rename') {
    const grpKey = interaction.values[0];
    const grp = telegramService.getTelegramGroupByKeyOrId(grpKey);
    if (!grp) return true;
    const modal = new ModalBuilder()
      .setCustomId(`panel_tg_modal_rename:${grp.id}`)
      .setTitle('Renomear Grupo Telegram');
    modal.addComponents(
      makeTextInput({ customId: 'name', label: 'Novo nome exibido', value: grp.name, required: true, maxLength: 80 })
    );
    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && customId.startsWith('panel_tg_modal_rename:')) {
    const grpKey = customId.split(':')[1];
    const newName = interaction.fields.getTextInputValue('name').trim();
    telegramService.renameTelegramGroup(grpKey, newName);
    await respondView(interaction, await buildTelegramGroupsView(guild));
    return true;
  }

  if (interaction.isStringSelectMenu() && customId === 'panel_tg_group_pick_delete') {
    const grpKey = interaction.values[0];
    telegramService.deleteTelegramGroup(grpKey);
    await respondView(interaction, await buildTelegramGroupsView(guild));
    return true;
  }

  // ---- ADMINS & LOGS ----
  if (interaction.isButton() && customId === 'panel_tg_admins_menu') {
    await respondView(interaction, await buildTelegramAdminsView(guild));
    return true;
  }

  if (interaction.isChannelSelectMenu() && customId === 'panel_tg_set_log_channel') {
    setSetting('log_telegram_access_channel_id', interaction.values[0]);
    await respondView(interaction, await buildTelegramAdminsView(guild));
    return true;
  }

  if (interaction.isButton() && customId === 'panel_tg_admin_add_modal') {
    const modal = new ModalBuilder().setCustomId('panel_tg_modal_admin_add').setTitle('Adicionar Admin no Telegram');
    modal.addComponents(
      makeTextInput({
        customId: 'tg_id',
        label: 'ID numérico do usuário no Telegram',
        placeholder: 'Ex: 1234567890',
        required: true,
        maxLength: 20,
      })
    );
    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && customId === 'panel_tg_modal_admin_add') {
    try {
      telegramService.addTelegramAdmin(interaction.fields.getTextInputValue('tg_id'));
      await respondView(interaction, await buildTelegramAdminsView(guild));
    } catch (err) {
      await interaction.reply(
        buildStatusPayload({ type: 'danger', title: 'ID Inválido', message: translateError(err), ephemeral: true })
      );
    }
    return true;
  }

  if (interaction.isStringSelectMenu() && customId === 'panel_tg_admin_remove_pick') {
    try {
      telegramService.removeTelegramAdmin(interaction.values[0]);
      await respondView(interaction, await buildTelegramAdminsView(guild));
    } catch (err) {
      await interaction.reply(
        buildStatusPayload({ type: 'danger', title: 'Erro', message: translateError(err), ephemeral: true })
      );
    }
    return true;
  }

  return false;
}

module.exports = {
  buildTelegramHomeView,
  handleTelegramPanelInteraction,
};