const {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelSelectMenuBuilder,
  ChannelType,
  MessageFlags,
  ModalBuilder,
  RoleSelectMenuBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  TextInputBuilder,
  TextInputStyle,
} = require('discord.js');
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
const customizerService = require('../modules/customizerService');
const genConfig = require('../modules/gen/genConfig');

const GEMINI_MODEL_OPTIONS = [
  { value: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash (Recomendado)', desc: 'Rápido, preciso e ideal para atendimento' },
  { value: 'gemini-2.5-flash-lite', label: 'Gemini 2.5 Flash-Lite', desc: 'Mais econômico e leve' },
  { value: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro', desc: 'Raciocínio mais profundo (mais lento)' },
  { value: 'gemini-2.0-flash', label: 'Gemini 2.0 Flash', desc: 'Versão anterior estável' },
];

const DELIVERY_CYCLE = ['auto', 'automatic', 'manual'];
const DELIVERY_LABELS = {
  auto: 'Auto (Produto)',
  automatic: 'Sempre Automática',
  manual: 'Sempre Manual',
};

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
  get config() {
    return emojis.config || '<:configuracao:1571125536418299965>';
  },
  get audit() {
    return emojis.audit || '<:Auditoria:1571124517693300852>';
  },
  get roles() {
    return emojis.roles || '<:gratian_membros:1582748448258523167>';
  },
  get chats() {
    return emojis.chats || '<:chats:1582772657420771370>';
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

function resolveRoleLabel(guild, roleId) {
  if (!roleId) return 'Não definido';
  const role = guild?.roles?.cache?.get(roleId);
  return role ? `@${role.name}` : `ID ${String(roleId).slice(-6)}`;
}

async function getDashSafe(options = {}) {
  try {
    return await panelDashboard.renderDashboardAttachment('config', options);
  } catch (err) {
    console.warn('[GEN-PANEL] Falha ao renderizar dashboard:', err.message);
    return null;
  }
}

function buildRawOrFallback(dash, outsideRows, fallbackTitle = 'IA (Gen)') {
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

// -------------------- VIEWS DA IA (GEN) --------------------

async function buildGenHomeView(guild = null) {
  const cfg = genConfig.getGenSettings();
  const stats = genConfig.getGenStatsSummary();

  const dash = await getDashSafe({
    guild,
    headerTitle: 'IA — Gen Suporte & Vendas',
    subtitle: stats.activeModel,
    heroLine2: '& Controle Total ao Vivo',
    badge: !stats.online ? 'Standby' : cfg.enabled ? 'Ativa' : 'Pausada',
    highlightLabel: 'Lições / Revisão',
    highlightValue: `${stats.approvedLessons} ativa(s)`,
    highlightDelta: `${stats.pendingLessons} pendente(s) • ${stats.pendingSessions} atendimento(s) na fila`,
    tableTitle: 'Status dos Módulos da Gen',
    tableCols: ['Módulo', 'Escopo', 'Detalhe', 'Status', 'Tendência'],
    tableRows: [
      {
        tag: 'SUP',
        icon: 'tickets',
        title: `Suporte: ${cfg.supportEnabled ? 'ON' : 'OFF'} | Vendas: ${cfg.salesEnabled ? 'ON' : 'OFF'}`,
        subtitle: `Mod Feedbacks: ${cfg.feedbackModEnabled ? 'ON' : 'OFF'} • Staff silencia: ${cfg.silenceOnStaff ? 'ON' : 'OFF'}`,
        col1: DELIVERY_LABELS[cfg.deliveryModeOverride] || 'Auto',
        col2: `${stats.knowledgeChars} chars`,
        statusLabel: cfg.enabled ? 'Ligada' : 'Pausada',
        statusColor: cfg.enabled ? '#22C55E' : '#FACC15',
        trend: [4, 5, 6, 7, 7, 8],
      },
      {
        tag: 'LRN',
        icon: 'status',
        title: `Aprendizado: ${stats.approvedLessons} ativa(s)`,
        subtitle: `Última revisão diária: ${stats.lastDailyReviewDate}`,
        col1: `${stats.pendingSessions} na fila`,
        col2: stats.isSeparateBot ? 'Bot Próprio' : 'WW BOT',
        statusLabel: cfg.dailyReviewEnabled ? 'Auto ON' : 'Manual',
        statusColor: cfg.dailyReviewEnabled ? '#22C55E' : '#FACC15',
        trend: [3, 4, 5, 5, 7, 8],
      },
    ],
  });

  const controls = pairRows([
    makeButton({
      customId: 'panel_gen_toggle_home:gen_enabled',
      label: `Gen Geral: ${cfg.enabled ? 'ON' : 'OFF'}`,
      emoji: cfg.enabled ? UI_EMOJI.ok : UI_EMOJI.cancel,
      style: cfg.enabled ? ButtonStyle.Success : ButtonStyle.Danger,
    }),
    makeButton({ customId: 'panel_gen_features', label: 'Funções & Modos', emoji: UI_EMOJI.config, style: ButtonStyle.Primary }),
    makeButton({ customId: 'panel_gen_channels', label: 'Canais & Cargos', emoji: UI_EMOJI.roles, style: ButtonStyle.Primary }),
    makeButton({ customId: 'panel_gen_kb:conhecimento', label: 'Conhecimento (.txt)', emoji: UI_EMOJI.edit, style: ButtonStyle.Primary }),
    makeButton({ customId: 'panel_gen_rules', label: 'Regras & Modelo', emoji: UI_EMOJI.chats, style: ButtonStyle.Secondary }),
    makeButton({ customId: 'panel_gen_learning', label: 'Aprendizado', emoji: UI_EMOJI.audit, style: ButtonStyle.Secondary }),
    makeBackButton('panel_nav:home'),
  ]);

  return buildRawOrFallback(dash, controls, `${UI_EMOJI.config} IA — Gen`);
}

async function buildGenFeaturesView(guild = null) {
  const cfg = genConfig.getGenSettings();

  const container = createContainer({
    color: customizerService.getAccentColor('global', null),
    title: `${UI_EMOJI.config} Funções & Modos da Gen`,
    sections: [
      [
        'Clique nos botões abaixo para ligar ou desligar cada comportamento **em tempo real** (sem reiniciar o bot):',
        '',
        `**Suporte em Tickets:** ${cfg.supportEnabled ? 'ON' : 'OFF'} • **Vendas em Carrinhos:** ${cfg.salesEnabled ? 'ON' : 'OFF'}`,
        `**Moderação de Feedbacks:** ${cfg.feedbackModEnabled ? 'ON' : 'OFF'} • **Print sem texto:** ${cfg.allowImageOnlyFeedback ? 'Permitir' : 'Bloquear'}`,
        `**Silenciar quando Staff falar:** ${cfg.silenceOnStaff ? 'ON' : 'OFF'} • **Fechar com Transcript HTML:** ${cfg.autoCloseTranscript ? 'ON' : 'OFF'}`,
        `**Revisão Diária Automática:** ${cfg.dailyReviewEnabled ? 'ON' : 'OFF'} • **Divulgar Cupons Ativos:** ${cfg.discloseCoupons ? 'Público' : 'Protegido'}`,
        `**Modo Entrega Carrinho:** \`${DELIVERY_LABELS[cfg.deliveryModeOverride] || 'Auto'}\``,
      ].join('\n'),
    ],
    footer: 'Todas as alterações entram em vigor imediatamente.',
  });

  const controls = pairRows([
    makeButton({
      customId: 'panel_gen_toggle_feat:gen_support_enabled',
      label: `Suporte Tickets: ${cfg.supportEnabled ? 'ON' : 'OFF'}`,
      style: cfg.supportEnabled ? ButtonStyle.Success : ButtonStyle.Secondary,
    }),
    makeButton({
      customId: 'panel_gen_toggle_feat:gen_sales_enabled',
      label: `Vendas Carrinho: ${cfg.salesEnabled ? 'ON' : 'OFF'}`,
      style: cfg.salesEnabled ? ButtonStyle.Success : ButtonStyle.Secondary,
    }),
    makeButton({
      customId: 'panel_gen_toggle_feat:gen_feedback_mod_enabled',
      label: `Mod Feedbacks: ${cfg.feedbackModEnabled ? 'ON' : 'OFF'}`,
      style: cfg.feedbackModEnabled ? ButtonStyle.Success : ButtonStyle.Secondary,
    }),
    makeButton({
      customId: 'panel_gen_toggle_feat:gen_feedback_allow_image_only',
      label: `Print s/ Texto: ${cfg.allowImageOnlyFeedback ? 'ON' : 'OFF'}`,
      style: cfg.allowImageOnlyFeedback ? ButtonStyle.Success : ButtonStyle.Secondary,
    }),
    makeButton({
      customId: 'panel_gen_toggle_feat:gen_silence_on_staff',
      label: `Silenciar c/ Staff: ${cfg.silenceOnStaff ? 'ON' : 'OFF'}`,
      style: cfg.silenceOnStaff ? ButtonStyle.Success : ButtonStyle.Secondary,
    }),
    makeButton({
      customId: 'panel_gen_toggle_feat:gen_auto_close_transcript',
      label: `Fechar c/ HTML: ${cfg.autoCloseTranscript ? 'ON' : 'OFF'}`,
      style: cfg.autoCloseTranscript ? ButtonStyle.Success : ButtonStyle.Secondary,
    }),
    makeButton({
      customId: 'panel_gen_toggle_feat:gen_daily_review_enabled',
      label: `Revisão Diária: ${cfg.dailyReviewEnabled ? 'ON' : 'OFF'}`,
      style: cfg.dailyReviewEnabled ? ButtonStyle.Success : ButtonStyle.Secondary,
    }),
    makeButton({
      customId: 'panel_gen_toggle_feat:gen_disclose_coupons',
      label: `Cupons: ${cfg.discloseCoupons ? 'Públicos' : 'Protegidos'}`,
      style: cfg.discloseCoupons ? ButtonStyle.Primary : ButtonStyle.Secondary,
    }),
    makeButton({
      customId: 'panel_gen_cycle_delivery',
      label: `Entrega: ${DELIVERY_LABELS[cfg.deliveryModeOverride] || 'Auto'}`,
      style: ButtonStyle.Primary,
    }),
    makeBackButton('panel_gen_home'),
  ]);

  return withOutsideRows(container, controls);
}

async function buildGenChannelsView(guild = null) {
  const cfg = genConfig.getGenSettings();

  const container = createContainer({
    color: customizerService.getAccentColor('global', null),
    title: `${UI_EMOJI.roles} Canais & Cargos da Gen`,
    sections: [
      [
        `**Canal de Feedbacks:** ${cfg.feedbackChannelId ? `<#${cfg.feedbackChannelId}>` : resolveChannelLabel(guild, cfg.feedbackChannelId)}`,
        `**Canal de Aprendizado:** ${cfg.learningChannelId ? `<#${cfg.learningChannelId}>` : 'Automático (`aprendizado-ia`)'}`,
        `**Canal de Logs IA:** ${cfg.modLogChannelId ? `<#${cfg.modLogChannelId}>` : 'Automático (`logs-ia`)'}`,
        `**Cargo de Cliente:** ${cfg.clientRoleId ? `<@&${cfg.clientRoleId}>` : resolveRoleLabel(guild, cfg.clientRoleId)}`,
        `**Canais Extras:** ${cfg.supportChannelIds.length} suporte • ${cfg.salesChannelIds.length} vendas`,
      ].join('\n'),
    ],
    footer: 'Tickets e carrinhos do WW BOT já são detectados automaticamente pelo banco.',
  });

  const selFeedback = new ChannelSelectMenuBuilder()
    .setCustomId('panel_gen_set_ch:gen_feedback_channel_id')
    .setPlaceholder('1. Canal de Feedbacks (moderação IA)')
    .setChannelTypes([ChannelType.GuildText]);

  const selLearning = new ChannelSelectMenuBuilder()
    .setCustomId('panel_gen_set_ch:log_gen_learning_channel_id')
    .setPlaceholder('2. Canal de Aprendizado (!ensinar / cards)')
    .setChannelTypes([ChannelType.GuildText]);

  const selModLog = new ChannelSelectMenuBuilder()
    .setCustomId('panel_gen_set_ch:log_gen_mod_channel_id')
    .setPlaceholder('3. Canal de Logs da IA (feedbacks e castigos)')
    .setChannelTypes([ChannelType.GuildText]);

  const selClientRole = new RoleSelectMenuBuilder()
    .setCustomId('panel_gen_set_role:gen_client_role_id')
    .setPlaceholder('4. Cargo de Cliente (diferencia cliente de membro)')
    .setMinValues(1)
    .setMaxValues(1);

  const controls = [
    new ActionRowBuilder().addComponents(selFeedback),
    new ActionRowBuilder().addComponents(selLearning),
    new ActionRowBuilder().addComponents(selModLog),
    new ActionRowBuilder().addComponents(selClientRole),
    ...pairRows([
      makeButton({ customId: 'panel_gen_extra_channels', label: 'Canais Extras', emoji: UI_EMOJI.edit, style: ButtonStyle.Primary }),
      makeBackButton('panel_gen_home'),
    ]),
  ];

  return withOutsideRows(container, controls);
}

async function buildGenExtraChannelsView(guild = null) {
  const cfg = genConfig.getGenSettings();

  const fmtList = (ids) => (ids.length ? ids.map((id) => `<#${id}>`).join(', ') : '`Automático pelo banco`');

  const container = createContainer({
    color: customizerService.getAccentColor('global', null),
    title: `${UI_EMOJI.edit} Canais Extras (Suporte & Vendas)`,
    sections: [
      [
        `**Canais Extras de Suporte:** ${fmtList(cfg.supportChannelIds)}`,
        `**Canais Extras de Vendas:** ${fmtList(cfg.salesChannelIds)}`,
        '',
        '-# Opcional: os painéis de tickets e produtos cadastrados no WW BOT já são reconhecidos automaticamente.',
      ].join('\n'),
    ],
  });

  const selSup = new ChannelSelectMenuBuilder()
    .setCustomId('panel_gen_set_multi_ch:gen_support_channel_ids')
    .setPlaceholder('Selecionar canal(is) extras de Suporte')
    .setChannelTypes([ChannelType.GuildText])
    .setMinValues(1)
    .setMaxValues(10);

  const selSales = new ChannelSelectMenuBuilder()
    .setCustomId('panel_gen_set_multi_ch:gen_sales_channel_ids')
    .setPlaceholder('Selecionar canal(is) extras de Vendas')
    .setChannelTypes([ChannelType.GuildText])
    .setMinValues(1)
    .setMaxValues(10);

  const controls = [
    new ActionRowBuilder().addComponents(selSup),
    new ActionRowBuilder().addComponents(selSales),
    new ActionRowBuilder().addComponents(
      makeButton({
        customId: 'panel_gen_clear_multi_ch:gen_support_channel_ids',
        label: 'Limpar Suporte',
        emoji: UI_EMOJI.cancel,
        style: ButtonStyle.Secondary,
        disabled: cfg.supportChannelIds.length === 0,
      }),
      makeButton({
        customId: 'panel_gen_clear_multi_ch:gen_sales_channel_ids',
        label: 'Limpar Vendas',
        emoji: UI_EMOJI.cancel,
        style: ButtonStyle.Secondary,
        disabled: cfg.salesChannelIds.length === 0,
      }),
      makeBackButton('panel_gen_channels')
    ),
  ];

  return withOutsideRows(container, controls);
}

async function buildGenKnowledgeView(kind = 'conhecimento', guild = null) {
  const safeKind = kind === 'vendas' ? 'vendas' : 'conhecimento';
  const otherKind = safeKind === 'vendas' ? 'conhecimento' : 'vendas';
  const text = genConfig.getKnowledgeText(safeKind);
  const parsed = genConfig.parseKnowledgeSections(text);
  const isCustom = genConfig.hasKnowledgeOverride(safeKind);

  const sectionListPreview = parsed.sections.length
    ? parsed.sections
        .slice(0, 14)
        .map((s, i) => `${i + 1}. **${theme.truncate(s.title, 48)}** (\`${s.body.length}\` chars)`)
        .join('\n')
    : '`Nenhuma seção ## encontrada (use Baixar / Importar .txt ou Nova Seção).`';

  const container = createContainer({
    color: customizerService.getAccentColor('global', null),
    title: `${UI_EMOJI.edit} Base de Conhecimento — ${safeKind}.txt`,
    sections: [
      [
        `**Origem ativa:** ${isCustom ? 'Editado no `/data/gen` (Persistente)' : 'Arquivo padrão do repositório'}`,
        `**Tamanho:** \`${text.length}\` caracteres • **Seções (\`##\`):** \`${parsed.sections.length}\``,
        '',
        '**Seções detectadas:**',
        sectionListPreview,
        ...(parsed.sections.length > 14 ? [`-# ... e mais ${parsed.sections.length - 14} seção(ões).`] : []),
      ].join('\n'),
    ],
    footer: 'Edite por seção no modal ou use Baixar/Importar .txt para alterações grandes.',
  });

  const controls = [];
  if (parsed.sections.length > 0) {
    const editSel = new StringSelectMenuBuilder()
      .setCustomId(`panel_gen_kb_edit_pick:${safeKind}`)
      .setPlaceholder(`Editar seção de ${safeKind}.txt`)
      .addOptions(
        parsed.sections.slice(0, 25).map((s) =>
          new StringSelectMenuOptionBuilder()
            .setLabel(theme.truncate(`${s.index + 1}. ${s.title}`, 95))
            .setDescription(theme.truncate(`${s.body.length} caracteres${s.body.length > 3900 ? ' (use Importar .txt)' : ''}`, 95))
            .setValue(String(s.index))
        )
      );

    const delSel = new StringSelectMenuBuilder()
      .setCustomId(`panel_gen_kb_del_pick:${safeKind}`)
      .setPlaceholder(`Remover seção de ${safeKind}.txt`)
      .addOptions(
        parsed.sections.slice(0, 25).map((s) =>
          new StringSelectMenuOptionBuilder()
            .setLabel(theme.truncate(`Remover: ${s.title}`, 95))
            .setValue(String(s.index))
        )
      );

    controls.push(
      new ActionRowBuilder().addComponents(editSel),
      new ActionRowBuilder().addComponents(delSel)
    );
  }

  controls.push(
    new ActionRowBuilder().addComponents(
      makeButton({
        customId: `panel_gen_kb:${otherKind}`,
        label: `Trocar p/ ${otherKind}.txt`,
        style: ButtonStyle.Primary,
      }),
      makeButton({
        customId: `panel_gen_kb_add:${safeKind}`,
        label: 'Nova Seção',
        emoji: UI_EMOJI.add,
        style: ButtonStyle.Success,
      }),
      makeButton({
        customId: `panel_gen_kb_download:${safeKind}`,
        label: 'Baixar .txt',
        emoji: UI_EMOJI.audit,
        style: ButtonStyle.Secondary,
      })
    ),
    new ActionRowBuilder().addComponents(
      makeButton({
        customId: `panel_gen_kb_import:${safeKind}`,
        label: 'Importar .txt',
        emoji: UI_EMOJI.ok,
        style: ButtonStyle.Success,
      }),
      makeButton({
        customId: `panel_gen_kb_reset:${safeKind}`,
        label: 'Restaurar Padrão',
        emoji: UI_EMOJI.cancel,
        style: ButtonStyle.Danger,
        disabled: !isCustom,
      }),
      makeBackButton('panel_gen_home')
    )
  );

  return withOutsideRows(container, controls);
}

async function buildGenRulesView(guild = null) {
  const cfg = genConfig.getGenSettings();

  const container = createContainer({
    color: customizerService.getAccentColor('global', null),
    title: `${UI_EMOJI.chats} Regras Extras, Modelo & Tempos`,
    sections: [
      [
        `**Modelo Gemini:** \`${cfg.model}\``,
        `**Lembrete Inatividade:** \`${cfg.reminderSeconds}s\` • **Conclusão:** \`${cfg.conclusionMinutes} min\` • **Ausência:** \`${cfg.absenceMinutes} min\``,
        `**Limite Respostas IA:** \`${cfg.maxRepliesTicket}\` (ticket) • \`${cfg.maxRepliesCart}\` (carrinho)`,
        '',
        `**Regras Extras (Suporte):** ${cfg.extraRulesSupport ? `\n${theme.truncate(cfg.extraRulesSupport, 350)}` : '`Nenhuma`'}`,
        `**Regras Extras (Vendas):** ${cfg.extraRulesSales ? `\n${theme.truncate(cfg.extraRulesSales, 350)}` : '`Nenhuma`'}`,
      ].join('\n'),
    ],
    footer: 'Regras extras são injetadas imediatamente no prompt da Gen.',
  });

  const modelSel = new StringSelectMenuBuilder()
    .setCustomId('panel_gen_set_model')
    .setPlaceholder(`Modelo atual: ${cfg.model}`)
    .addOptions(
      GEMINI_MODEL_OPTIONS.map((m) =>
        new StringSelectMenuOptionBuilder()
          .setLabel(m.label)
          .setDescription(m.desc)
          .setValue(m.value)
          .setDefault(cfg.model === m.value)
      )
    );

  const controls = [
    new ActionRowBuilder().addComponents(modelSel),
    ...pairRows([
      makeButton({ customId: 'panel_gen_modal_rules:support', label: 'Regras Suporte', emoji: UI_EMOJI.edit, style: ButtonStyle.Primary }),
      makeButton({ customId: 'panel_gen_modal_rules:sales', label: 'Regras Vendas', emoji: UI_EMOJI.edit, style: ButtonStyle.Primary }),
      makeButton({ customId: 'panel_gen_modal_timers', label: 'Tempos & Limites', emoji: UI_EMOJI.config, style: ButtonStyle.Secondary }),
      makeBackButton('panel_gen_home'),
    ]),
  ];

  return withOutsideRows(container, controls);
}

async function buildGenLearningView(guild = null) {
  const stats = genConfig.getGenStatsSummary();
  const approved = genConfig.listLessons('approved');
  const pending = genConfig.listLessons('pending');

  const approvedPreview = approved.length
    ? approved
        .slice(-8)
        .reverse()
        .map((l) => `\`${l.id}\` **[${l.scope}]** ${theme.truncate(l.title, 45)} — ${theme.truncate(l.rule, 90)}`)
        .join('\n')
    : '`Nenhuma lição aprovada ainda.`';

  const container = createContainer({
    color: customizerService.getAccentColor('global', null),
    title: `${UI_EMOJI.audit} Aprendizado & Revisão Diária`,
    sections: [
      [
        `**Lições Ativas:** \`${approved.length}\` • **Pendentes:** \`${pending.length}\``,
        `**Atendimentos na fila da revisão diária:** \`${stats.pendingSessions}\` • **Última revisão:** \`${stats.lastDailyReviewDate}\``,
        '',
        '**Últimas Lições Ativas:**',
        approvedPreview,
      ].join('\n'),
    ],
    footer: 'Você também pode usar !ensinar, !licoes, !remover e !revisar no canal aprendizado-ia.',
  });

  const controls = [];

  if (pending.length > 0) {
    const pendSel = new StringSelectMenuBuilder()
      .setCustomId('panel_gen_learn_review_pending')
      .setPlaceholder(`Revisar ${pending.length} lição(ões) pendente(s)`)
      .addOptions(
        pending.slice(0, 12).flatMap((l) => [
          new StringSelectMenuOptionBuilder()
            .setLabel(theme.truncate(`Aprovar ${l.id}: ${l.title}`, 95))
            .setDescription(theme.truncate(l.rule, 95))
            .setValue(`APPROVE:${l.id}`),
          new StringSelectMenuOptionBuilder()
            .setLabel(theme.truncate(`Rejeitar ${l.id}: ${l.title}`, 95))
            .setDescription(theme.truncate(l.rule, 95))
            .setValue(`REJECT:${l.id}`),
        ])
      );
    controls.push(new ActionRowBuilder().addComponents(pendSel));
  }

  if (approved.length > 0) {
    const remSel = new StringSelectMenuBuilder()
      .setCustomId('panel_gen_learn_remove_pick')
      .setPlaceholder('Remover uma lição ativa da memória')
      .addOptions(
        approved
          .slice(-25)
          .reverse()
          .map((l) =>
            new StringSelectMenuOptionBuilder()
              .setLabel(theme.truncate(`Remover ${l.id} [${l.scope}]: ${l.title}`, 95))
              .setDescription(theme.truncate(l.rule, 95))
              .setValue(l.id)
          )
      );
    controls.push(new ActionRowBuilder().addComponents(remSel));
  }

  controls.push(
    ...pairRows([
      makeButton({ customId: 'panel_gen_learn_add_modal', label: 'Ensinar Nova Regra', emoji: UI_EMOJI.add, style: ButtonStyle.Success }),
      makeButton({ customId: 'panel_gen_learn_run_daily', label: 'Rodar Revisão Diária', emoji: UI_EMOJI.ok, style: ButtonStyle.Primary }),
      makeButton({ customId: 'panel_gen_learn_export', label: 'Ver Todas Lições', emoji: UI_EMOJI.audit, style: ButtonStyle.Secondary }),
      makeBackButton('panel_gen_home'),
    ])
  );

  return withOutsideRows(container, controls);
}

// -------------------- ROTEADOR DE INTERAÇÕES (panel_gen_*) --------------------

async function handleGenPanelInteraction(interaction) {
  const customId = interaction.customId || '';
  if (!customId.startsWith('panel_gen_')) return false;

  const guild = interaction.guild;

  if (interaction.isButton() && customId === 'panel_gen_home') {
    await respondView(interaction, await buildGenHomeView(guild));
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_gen_toggle_home:')) {
    const key = customId.split(':')[1];
    genConfig.toggleGenBool(key, true);
    await respondView(interaction, await buildGenHomeView(guild));
    return true;
  }

  // ---- FUNÇÕES & MODOS ----
  if (interaction.isButton() && customId === 'panel_gen_features') {
    await respondView(interaction, await buildGenFeaturesView(guild));
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_gen_toggle_feat:')) {
    const key = customId.split(':')[1];
    const defaultVal = key !== 'gen_disclose_coupons';
    genConfig.toggleGenBool(key, defaultVal);
    await respondView(interaction, await buildGenFeaturesView(guild));
    return true;
  }

  if (interaction.isButton() && customId === 'panel_gen_cycle_delivery') {
    const curr = genConfig.getGenSettings().deliveryModeOverride;
    const next = DELIVERY_CYCLE[(DELIVERY_CYCLE.indexOf(curr) + 1) % DELIVERY_CYCLE.length];
    genConfig.updateGenSetting('gen_delivery_mode_override', next);
    await respondView(interaction, await buildGenFeaturesView(guild));
    return true;
  }

  // ---- CANAIS & CARGOS ----
  if (interaction.isButton() && customId === 'panel_gen_channels') {
    await respondView(interaction, await buildGenChannelsView(guild));
    return true;
  }

  if (interaction.isButton() && customId === 'panel_gen_extra_channels') {
    await respondView(interaction, await buildGenExtraChannelsView(guild));
    return true;
  }

  if (interaction.isChannelSelectMenu() && customId.startsWith('panel_gen_set_ch:')) {
    const key = customId.split(':')[1];
    genConfig.updateGenSetting(key, interaction.values[0]);
    await respondView(interaction, await buildGenChannelsView(guild));
    return true;
  }

  if (interaction.isRoleSelectMenu() && customId.startsWith('panel_gen_set_role:')) {
    const key = customId.split(':')[1];
    genConfig.updateGenSetting(key, interaction.values[0]);
    await respondView(interaction, await buildGenChannelsView(guild));
    return true;
  }

  if (interaction.isChannelSelectMenu() && customId.startsWith('panel_gen_set_multi_ch:')) {
    const key = customId.split(':')[1];
    genConfig.updateGenSetting(key, interaction.values);
    await respondView(interaction, await buildGenExtraChannelsView(guild));
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_gen_clear_multi_ch:')) {
    const key = customId.split(':')[1];
    genConfig.updateGenSetting(key, []);
    await respondView(interaction, await buildGenExtraChannelsView(guild));
    return true;
  }

  // ---- CONHECIMENTO (.txt) ----
  if (interaction.isButton() && customId.startsWith('panel_gen_kb:')) {
    const kind = customId.split(':')[1];
    await respondView(interaction, await buildGenKnowledgeView(kind, guild));
    return true;
  }

  if (interaction.isStringSelectMenu() && customId.startsWith('panel_gen_kb_edit_pick:')) {
    const kind = customId.split(':')[1];
    const idx = Number(interaction.values[0]);
    const parsed = genConfig.parseKnowledgeSections(genConfig.getKnowledgeText(kind));
    const sec = parsed.sections[idx];
    if (!sec) return true;

    if (sec.body.length > 3900) {
      await interaction.reply(
        buildStatusPayload({
          type: 'warning',
          title: 'Seção Grande Demais para Modal',
          message: `A seção **${sec.title}** tem \`${sec.body.length}\` caracteres (limite do Discord: 4000). Use **Baixar .txt**, edite no celular e clique em **Importar .txt**.`,
          ephemeral: true,
        })
      );
      return true;
    }

    const modal = new ModalBuilder()
      .setCustomId(`panel_gen_kb_modal_edit:${kind}:${idx}`)
      .setTitle(theme.truncate(`Editar — ${sec.title}`, 45));
    modal.addComponents(
      makeTextInput({ customId: 'title', label: 'Título da seção (sem ##)', value: sec.title, required: true, maxLength: 100 }),
      makeTextInput({ customId: 'body', label: 'Conteúdo da seção', style: TextInputStyle.Paragraph, value: sec.body, required: true, maxLength: 3900 })
    );
    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && customId.startsWith('panel_gen_kb_modal_edit:')) {
    const [, kind, idxRaw] = customId.split(':');
    genConfig.updateKnowledgeSection(
      kind,
      Number(idxRaw),
      interaction.fields.getTextInputValue('title'),
      interaction.fields.getTextInputValue('body')
    );
    await respondView(interaction, await buildGenKnowledgeView(kind, guild));
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_gen_kb_add:')) {
    const kind = customId.split(':')[1];
    const modal = new ModalBuilder()
      .setCustomId(`panel_gen_kb_modal_add:${kind}`)
      .setTitle(`Nova Seção — ${kind}.txt`);
    modal.addComponents(
      makeTextInput({ customId: 'title', label: 'Título da nova seção (sem ##)', placeholder: 'Ex: PROMOÇÕES E GARANTIAS', required: true, maxLength: 100 }),
      makeTextInput({ customId: 'body', label: 'Conteúdo da seção', style: TextInputStyle.Paragraph, required: true, maxLength: 3900 })
    );
    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && customId.startsWith('panel_gen_kb_modal_add:')) {
    const kind = customId.split(':')[1];
    genConfig.addKnowledgeSection(
      kind,
      interaction.fields.getTextInputValue('title'),
      interaction.fields.getTextInputValue('body')
    );
    await respondView(interaction, await buildGenKnowledgeView(kind, guild));
    return true;
  }

  if (interaction.isStringSelectMenu() && customId.startsWith('panel_gen_kb_del_pick:')) {
    const kind = customId.split(':')[1];
    genConfig.deleteKnowledgeSection(kind, Number(interaction.values[0]));
    await respondView(interaction, await buildGenKnowledgeView(kind, guild));
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_gen_kb_download:')) {
    const kind = customId.split(':')[1];
    const text = genConfig.getKnowledgeText(kind);
    const file = new AttachmentBuilder(Buffer.from(text || '(vazio)\n', 'utf8'), { name: `${kind}.txt` });
    const container = createContainer({
      color: theme.colors.success,
      title: `${UI_EMOJI.audit} Arquivo ${kind}.txt`,
      sections: [`Base atual anexada (\`${text.length}\` caracteres). Para subir alterações, clique em **Importar .txt**.`],
    });
    await interaction.reply(buildV2Payload(container, { ephemeral: true, files: [file] }));
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_gen_kb_reset:')) {
    const kind = customId.split(':')[1];
    genConfig.resetKnowledgeToDefault(kind);
    await respondView(interaction, await buildGenKnowledgeView(kind, guild));
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_gen_kb_import:')) {
    const kind = customId.split(':')[1];
    const channel = interaction.channel;
    if (!channel?.createMessageCollector) {
      await interaction.reply(
        buildStatusPayload({ type: 'danger', title: 'Canal Indisponível', message: 'Não consigo aguardar arquivo neste canal.', ephemeral: true })
      );
      return true;
    }

    await interaction.reply(
      buildStatusPayload({
        type: 'neutral',
        title: `${UI_EMOJI.ok} Enviar novo ${kind}.txt`,
        message: `Envie o arquivo **\`.txt\`** aqui neste chat nos próximos **60 segundos**.\n-# A mensagem será apagada automaticamente após importar e a Gen recarrega na hora.`,
        ephemeral: true,
      })
    );

    const collector = channel.createMessageCollector({
      filter: (m) => m.author.id === interaction.user.id && m.attachments.size > 0,
      max: 1,
      time: 60_000,
    });

    collector.on('collect', async (m) => {
      const att = [...m.attachments.values()].find((a) => /\.txt$/i.test(a.name || '') || (a.contentType || '').startsWith('text/'));
      if (!att) {
        await interaction.followUp(
          buildStatusPayload({ type: 'danger', title: 'Arquivo Inválido', message: 'Envie um arquivo com extensão `.txt`.', ephemeral: true })
        ).catch(() => {});
        return;
      }

      try {
        const res = await fetch(att.url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const content = await res.text();
        if (!content.trim()) throw new Error('O arquivo enviado está vazio.');
        genConfig.saveKnowledgeText(kind, content);
        if (m.deletable) await m.delete().catch(() => {});

        await interaction.followUp(
          buildStatusPayload({
            type: 'success',
            title: `${UI_EMOJI.ok} ${kind}.txt Importado`,
            message: `Salvo no volume (\`${content.length}\` caracteres) e recarregado na Gen em tempo real.`,
            ephemeral: true,
          })
        ).catch(() => {});
      } catch (err) {
        await interaction.followUp(
          buildStatusPayload({ type: 'danger', title: 'Erro ao Importar', message: translateError(err), ephemeral: true })
        ).catch(() => {});
      }
    });

    return true;
  }

  // ---- REGRAS, MODELO & TEMPOS ----
  if (interaction.isButton() && customId === 'panel_gen_rules') {
    await respondView(interaction, await buildGenRulesView(guild));
    return true;
  }

  if (interaction.isStringSelectMenu() && customId === 'panel_gen_set_model') {
    genConfig.updateGenSetting('gen_model', interaction.values[0]);
    await respondView(interaction, await buildGenRulesView(guild));
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_gen_modal_rules:')) {
    const scope = customId.split(':')[1];
    const cfg = genConfig.getGenSettings();
    const isSales = scope === 'sales';
    const modal = new ModalBuilder()
      .setCustomId(`panel_gen_save_rules:${scope}`)
      .setTitle(isSales ? 'Regras Extras — Vendas' : 'Regras Extras — Suporte');
    modal.addComponents(
      makeTextInput({
        customId: 'rules',
        label: 'Instruções adicionais (vazio = limpar)',
        placeholder: 'Ex: Sempre lembrar que o PACK 24K está com desconto nesta semana.',
        style: TextInputStyle.Paragraph,
        value: isSales ? cfg.extraRulesSales : cfg.extraRulesSupport,
        maxLength: 3500,
      })
    );
    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && customId.startsWith('panel_gen_save_rules:')) {
    const scope = customId.split(':')[1];
    const key = scope === 'sales' ? 'gen_extra_rules_sales' : 'gen_extra_rules_support';
    genConfig.updateGenSetting(key, interaction.fields.getTextInputValue('rules').trim());
    await respondView(interaction, await buildGenRulesView(guild));
    return true;
  }

  if (interaction.isButton() && customId === 'panel_gen_modal_timers') {
    const cfg = genConfig.getGenSettings();
    const modal = new ModalBuilder().setCustomId('panel_gen_save_timers').setTitle('Tempos e Limites da Gen');
    modal.addComponents(
      makeTextInput({ customId: 'reminder_sec', label: 'Lembrete de inatividade (segundos)', value: String(cfg.reminderSeconds), required: true }),
      makeTextInput({ customId: 'conclusion_min', label: 'Espera após conclusão (minutos)', value: String(cfg.conclusionMinutes), required: true }),
      makeTextInput({ customId: 'absence_min', label: 'Fechar por ausência (minutos)', value: String(cfg.absenceMinutes), required: true }),
      makeTextInput({ customId: 'max_ticket', label: 'Máx. respostas por ticket', value: String(cfg.maxRepliesTicket), required: true }),
      makeTextInput({ customId: 'max_cart', label: 'Máx. respostas por carrinho', value: String(cfg.maxRepliesCart), required: true })
    );
    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && customId === 'panel_gen_save_timers') {
    const map = [
      ['reminder_sec', 'gen_reminder_seconds', 15],
      ['conclusion_min', 'gen_conclusion_minutes', 1],
      ['absence_min', 'gen_absence_minutes', 3],
      ['max_ticket', 'gen_max_replies_ticket', 5],
      ['max_cart', 'gen_max_replies_cart', 5],
    ];
    for (const [field, key, minVal] of map) {
      const n = Number(interaction.fields.getTextInputValue(field));
      if (Number.isFinite(n) && n >= minVal) genConfig.updateGenSetting(key, String(Math.round(n)));
    }
    await respondView(interaction, await buildGenRulesView(guild));
    return true;
  }

  // ---- APRENDIZADO ----
  if (interaction.isButton() && customId === 'panel_gen_learning') {
    await respondView(interaction, await buildGenLearningView(guild));
    return true;
  }

  if (interaction.isButton() && customId === 'panel_gen_learn_add_modal') {
    const modal = new ModalBuilder().setCustomId('panel_gen_learn_save').setTitle('Ensinar Nova Regra à Gen');
    modal.addComponents(
      makeTextInput({ customId: 'scope', label: 'Escopo: ambos, suporte ou vendas', value: 'ambos', required: true, maxLength: 20 }),
      makeTextInput({ customId: 'category', label: 'Categoria curta (ex: iOS, vendas)', value: 'manual', required: true, maxLength: 30 }),
      makeTextInput({ customId: 'title', label: 'Título curto (opcional)', placeholder: 'Resumo da lição', maxLength: 70 }),
      makeTextInput({ customId: 'rule', label: 'Regra / aprendizado (até 400 chars)', style: TextInputStyle.Paragraph, required: true, maxLength: 400 })
    );
    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && customId === 'panel_gen_learn_save') {
    try {
      genConfig.addManualLesson({
        scope: interaction.fields.getTextInputValue('scope'),
        category: interaction.fields.getTextInputValue('category'),
        title: interaction.fields.getTextInputValue('title'),
        rule: interaction.fields.getTextInputValue('rule'),
        authorTag: interaction.user.tag,
      });
      await respondView(interaction, await buildGenLearningView(guild));
    } catch (err) {
      await interaction.reply(
        buildStatusPayload({ type: 'danger', title: 'Erro ao Salvar Lição', message: translateError(err), ephemeral: true })
      );
    }
    return true;
  }

  if (interaction.isStringSelectMenu() && customId === 'panel_gen_learn_review_pending') {
    const [op, lessonId] = interaction.values[0].split(':');
    genConfig.setLessonStatus(lessonId, op === 'APPROVE' ? 'approved' : 'rejected', interaction.user.tag);
    await respondView(interaction, await buildGenLearningView(guild));
    return true;
  }

  if (interaction.isStringSelectMenu() && customId === 'panel_gen_learn_remove_pick') {
    genConfig.removeLessonById(interaction.values[0]);
    await respondView(interaction, await buildGenLearningView(guild));
    return true;
  }

  if (interaction.isButton() && customId === 'panel_gen_learn_export') {
    const approved = genConfig.listLessons('approved');
    if (!approved.length) {
      await interaction.reply(
        buildStatusPayload({ type: 'neutral', title: 'Sem Lições Ativas', message: 'Nenhuma lição aprovada ainda.', ephemeral: true })
      );
      return true;
    }

    const lines = approved.map((l) => `${l.id} [${l.scope} | ${l.category}] ${l.title}\n${l.rule}`).join('\n\n');
    const file = new AttachmentBuilder(Buffer.from(lines + '\n', 'utf8'), { name: 'licoes-gen.txt' });
    const container = createContainer({
      color: theme.colors.success,
      title: `${UI_EMOJI.audit} Lições Ativas (${approved.length})`,
      sections: [theme.truncate(approved.map((l) => `\`${l.id}\` **[${l.scope}]** ${l.title}`).join('\n'), 1800)],
      footer: 'Lista completa anexada em licoes-gen.txt.',
    });
    await interaction.reply(buildV2Payload(container, { ephemeral: true, files: [file] }));
    return true;
  }

  if (interaction.isButton() && customId === 'panel_gen_learn_run_daily') {
    const rt = genConfig.getGenRuntime();
    if (!rt?.runDailyReviewNow) {
      await interaction.reply(
        buildStatusPayload({ type: 'warning', title: 'Gen em Standby', message: 'A Gen não está ativa para rodar a revisão agora.', ephemeral: true })
      );
      return true;
    }

    await interaction.reply(buildLoadingPayload('Rodando revisão diária dos atendimentos...'));
    try {
      const res = await rt.runDailyReviewNow();
      await interaction.editReply(
        stripFlags(
          buildStatusPayload({
            type: 'success',
            title: `${UI_EMOJI.ok} Revisão Diária Concluída`,
            message: `**Atendimentos revisados:** \`${res?.reviewed || 0}\`\n**Novas lições sugeridas:** \`${res?.created || 0}\``,
            ephemeral: true,
          })
        )
      );
    } catch (err) {
      await interaction.editReply(
        stripFlags(
          buildStatusPayload({ type: 'danger', title: 'Erro na Revisão', message: translateError(err), ephemeral: true })
        )
      );
    }
    return true;
  }

  return false;
}

module.exports = {
  buildGenHomeView,
  handleGenPanelInteraction,
};