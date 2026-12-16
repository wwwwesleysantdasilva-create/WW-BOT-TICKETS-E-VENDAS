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
  ChannelSelectMenuBuilder,
  RoleSelectMenuBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  ChannelType,
  PermissionFlagsBits,
  AuditLogEvent,
} = require('discord.js');
const {
  getSetting,
  getSettingBool,
  getSettingNumber,
  getSettingJson,
  setSetting,
} = require('../database/db');
const { generateId } = require('../utils/crypto');
const theme = require('../ui/theme');
const emojis = require('../ui/emojis');
const {
  createContainer,
  withOutsideRows,
  stripFlags,
  buildV2Payload,
  buildV2UpdatePayload,
  buildLoadingPayload,
  buildStatusPayload,
} = require('../ui/containerHelper');
const { isStaff } = require('../utils/permissions');
const { translateError } = require('../utils/errorTranslator');
const customizerService = require('./customizerService');

const MOD_LOG_CHANNEL_DEFS = [
  ['log_mod_join_leave_channel_id', '📑・log-entradas-saidas', 'Log de Entradas e Saídas'],
  ['log_mod_punishments_channel_id', '📑・log-punicoes', 'Log de Bans, Kicks e Timeouts'],
  ['log_mod_messages_channel_id', '📑・log-mensagens', 'Log de Mensagens Apagadas'],
];

const INVITE_REGEX = /(?:https?:\/\/)?(?:www\.)?(?:discord\.gg|discord\.com\/invite|discordapp\.com\/invite)\/[a-z0-9-]+/i;
const LINK_REGEX = /https?:\/\/[^\s<>]+/i;

const stickyTimers = new Map();
const stickyLocks = new Set();
const pendingChannelDeletes = new Map();
let schedulerTimer = null;
let schedulerRunning = false;

function getEmoji(key, fallback = '') {
  return (typeof emojis.get === 'function' ? emojis.get(key) : emojis[key]) || fallback;
}

const UI_EMOJI = {
  get ok() {
    return getEmoji('publish', getEmoji('check', '<:v_:1543470056304807938>'));
  },
  get edit() {
    return getEmoji('edit', '<:lapis:1582899627244523620>');
  },
  get back() {
    return getEmoji('back', '<:voltar:1582733673378218055>');
  },
  get error() {
    return getEmoji('error', '<:negative:1539069715413078106>');
  },
  get warn() {
    return getEmoji('warn', '<:warn:1539069654922952774>');
  },
  get mod() {
    return getEmoji('mod', getEmoji('hammer', '<:martelo_StorM:1530945837046435850>'));
  },
  get members() {
    return getEmoji('members', '<:gratian_membros:1582748448258523167>');
  },
  get clock() {
    return getEmoji('clock', '<:n_relogio:1571124790289244231>');
  },
  get shield() {
    return getEmoji('shield', '<:escudo:1473536744954662965>');
  },
  get plus() {
    return getEmoji('plus', '<:mais:1582405252563603526>');
  },
};

function safeEmoji(input) {
  if (!input) return undefined;
  return typeof emojis.toComponent === 'function' ? emojis.toComponent(input) : undefined;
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

function makeBackButton(customId = 'panel_nav:mod', label = 'Voltar') {
  return makeButton({ customId, label, emoji: UI_EMOJI.back, style: ButtonStyle.Secondary });
}

function pairRows(buttons) {
  const list = buttons.filter(Boolean);
  const rows = [];
  for (let i = 0; i < list.length; i += 2) {
    rows.push(new ActionRowBuilder().addComponents(list.slice(i, i + 2)));
  }
  return rows;
}

function makeOption({ label, description = '', value, emoji = null, isDefault = false }) {
  const opt = new StringSelectMenuOptionBuilder()
    .setLabel(theme.truncate(label, 95))
    .setValue(String(value))
    .setDefault(Boolean(isDefault));
  if (description) opt.setDescription(theme.truncate(description, 95));
  const parsed = emoji ? safeEmoji(emoji) : undefined;
  if (parsed) opt.setEmoji(parsed);
  return opt;
}

function getOfficialFooter(extra = '') {
  const storeName = getSetting('store_name', 'WW SENSI') || 'WW SENSI';
  return extra ? `${UI_EMOJI.shield} ${storeName} • ${extra}` : `${UI_EMOJI.shield} ${storeName}`;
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

function formatShortDateBR(input) {
  if (!input) return 'N/A';
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) return 'N/A';
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(d);
}

function getSaoPauloDateAndTime() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date());
  const map = {};
  for (const p of parts) map[p.type] = p.value;
  const hh = map.hour === '24' ? '00' : map.hour;
  return {
    dateStr: `${map.year}-${map.month}-${map.day}`,
    hhmm: `${hh}:${map.minute}`,
  };
}

function parseTimesList(raw) {
  const tokens = String(raw || '')
    .split(/[,;\n\s]+/)
    .map((t) => t.trim())
    .filter(Boolean);

  const valid = [];
  for (const token of tokens) {
    const m = token.match(/^(\d{1,2})(?:[:h](\d{2}))?$/i);
    if (!m) continue;
    const h = Number(m[1]);
    const min = Number(m[2] ?? 0);
    if (h >= 0 && h <= 23 && min >= 0 && min <= 59) {
      const formatted = `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
      if (!valid.includes(formatted)) valid.push(formatted);
    }
  }
  return valid.sort();
}

// -------------------- CONFIGURAÇÕES DO MÓDULO MODERADOR --------------------

function getModConfig() {
  return {
    joinLeaveChannelId: String(getSetting('log_mod_join_leave_channel_id', '') || '').trim(),
    punishmentsChannelId: String(getSetting('log_mod_punishments_channel_id', '') || '').trim(),
    messagesChannelId: String(getSetting('log_mod_messages_channel_id', '') || '').trim(),
    autoroleIds: getSettingJson('mod_autorole_ids', []),
    antiInviteEnabled: getSettingBool('mod_anti_invite_enabled', false),
    antiLinkEnabled: getSettingBool('mod_anti_link_enabled', false),
    antiLinkAllowedChannels: getSettingJson('mod_anti_link_allowed_channels', []),
  };
}

function getScheduledAnnouncements() {
  const raw = getSettingJson('mod_scheduled_announcements', []);
  return Array.isArray(raw) ? raw : [];
}

function saveScheduledAnnouncements(list) {
  setSetting('mod_scheduled_announcements', Array.isArray(list) ? list : []);
}

function getStickyMessages() {
  const raw = getSettingJson('mod_sticky_messages', []);
  return Array.isArray(raw) ? raw : [];
}

function saveStickyMessages(list) {
  setSetting('mod_sticky_messages', Array.isArray(list) ? list : []);
}

async function sendModLog(client, channelId, container) {
  if (!client || !channelId) return false;
  try {
    const ch = await client.channels.fetch(channelId).catch(() => null);
    if (!ch || !ch.isTextBased()) return false;
    await ch.send(buildV2Payload(container));
    return true;
  } catch (err) {
    console.warn('[MOD-LOG] Falha ao enviar log:', err.message);
    return false;
  }
}

async function fetchRecentAuditEntry(guild, type, targetId) {
  if (!guild) return null;
  try {
    const me = guild.members.me || (await guild.members.fetchMe().catch(() => null));
    if (!me?.permissions?.has(PermissionFlagsBits.ViewAuditLog)) return null;
    const logs = await guild.fetchAuditLogs({ type, limit: 6 }).catch(() => null);
    if (!logs) return null;
    const now = Date.now();
    return (
      logs.entries.find(
        (e) =>
          String(e.target?.id || '') === String(targetId) &&
          now - e.createdTimestamp < 15000
      ) || null
    );
  } catch {
    return null;
  }
}

// -------------------- EVENTOS AUTOMÁTICOS DE MODERAÇÃO --------------------

async function handleGuildMemberAdd(member) {
  if (!member?.guild || member.user?.bot) return;
  const cfg = getModConfig();

  // 1. Autorole
  if (Array.isArray(cfg.autoroleIds) && cfg.autoroleIds.length > 0) {
    for (const roleId of cfg.autoroleIds) {
      if (member.guild.roles.cache.has(roleId)) {
        await member.roles.add(roleId, 'Autorole automático WW BOT').catch(() => {});
      }
    }
  }

  // 2. Log de Entrada com miniatura + perfil + alerta de conta fake
  if (!cfg.joinLeaveChannelId) return;

  const minAgeDays = getSettingNumber('min_account_age_days', 7);
  const ageDays = member.user.createdTimestamp
    ? Math.floor((Date.now() - member.user.createdTimestamp) / (1000 * 60 * 60 * 24))
    : 0;
  const isSuspicious = minAgeDays > 0 && ageDays < minAgeDays;
  const avatarUrl = member.user.displayAvatarURL({ extension: 'png', size: 256 });

  const accent = isSuspicious
    ? theme.colors.warning
    : customizerService.getAccentColor('logs_mod', theme.colors.success);

  const profileLines = [
    '**Perfil do Membro:**',
    `-# Usuário: <@${member.id}> (\`${member.user.tag || member.user.username}\`)`,
    `-# ID: \`${member.id}\``,
    `-# Conta criada: ${formatShortDateBR(member.user.createdAt)} (\`${ageDays} dia(s)\`)`,
    `-# Membros no servidor: \`${member.guild.memberCount}\``,
    ...(cfg.autoroleIds.length ? [`-# Autorole: ${cfg.autoroleIds.map((r) => `<@&${r}>`).join(', ')}`] : []),
    ...(isSuspicious ? [`-# ${UI_EMOJI.warn} **Alerta:** Conta abaixo da idade mínima (${minAgeDays} dias).`] : []),
  ].join('\n');

  const container = createContainer({
    color: accent,
    title: isSuspicious ? `${UI_EMOJI.warn} Nova Entrada (Conta Recente)` : `${getEmoji('welcome')} Novo Membro Entrou`,
    subtitle: `Um usuário ingressou em **${member.guild.name}**.`,
    sections: [profileLines],
    thumbnailUrl: avatarUrl,
    footer: getOfficialFooter(formatDotDateBR(new Date())),
  });

  await sendModLog(member.client, cfg.joinLeaveChannelId, container);
}

async function handleGuildMemberRemove(member) {
  if (!member?.guild || member.user?.bot) return;
  const cfg = getModConfig();
  const avatarUrl = member.user?.displayAvatarURL?.({ extension: 'png', size: 256 }) || null;

  // Verifica se foi Kick pelo Audit Log
  const kickEntry = await fetchRecentAuditEntry(member.guild, AuditLogEvent.MemberKick, member.id);

  if (kickEntry && cfg.punishmentsChannelId) {
    const kickContainer = createContainer({
      color: customizerService.getAccentColor('logs_mod', theme.colors.warning),
      title: `${UI_EMOJI.mod} Membro Expulso (Kick)`,
      subtitle: `Um usuário foi removido pela moderação.`,
      sections: [
        [
          '**Detalhes da Expulsão:**',
          `-# Usuário: <@${member.id}> (\`${member.user?.tag || member.id}\`)`,
          `-# Moderador: ${kickEntry.executor ? `<@${kickEntry.executor.id}>` : 'Não identificado'}`,
          `-# Motivo: ${kickEntry.reason || 'Sem motivo informado'}`,
        ].join('\n'),
      ],
      thumbnailUrl: avatarUrl,
      footer: getOfficialFooter(formatDotDateBR(new Date())),
    });
    await sendModLog(member.client, cfg.punishmentsChannelId, kickContainer);
  }

  // Log de Saída
  if (!cfg.joinLeaveChannelId) return;

  const rolesList = member.roles?.cache
    ? member.roles.cache
        .filter((r) => r.id !== member.guild.id)
        .sort((a, b) => b.position - a.position)
        .map((r) => `<@&${r.id}>`)
    : [];
  const rolesText = rolesList.length
    ? `${rolesList.slice(0, 8).join(' ')}${rolesList.length > 8 ? ` (+${rolesList.length - 8})` : ''}`
    : 'Nenhum cargo';

  const container = createContainer({
    color: customizerService.getAccentColor('logs_mod', theme.colors.danger),
    title: `${UI_EMOJI.error} Membro Saiu do Servidor`,
    subtitle: kickEntry ? 'Saída registrada após expulsão (Kick).' : `Um usuário deixou **${member.guild.name}**.`,
    sections: [
      [
        '**Perfil do Membro:**',
        `-# Usuário: <@${member.id}> (\`${member.user?.tag || member.id}\`)`,
        `-# ID: \`${member.id}\``,
        `-# Entrou em: ${member.joinedAt ? formatShortDateBR(member.joinedAt) : 'Indisponível'}`,
        `-# Cargos: ${rolesText}`,
        `-# Membros restantes: \`${member.guild.memberCount}\``,
      ].join('\n'),
    ],
    thumbnailUrl: avatarUrl,
    footer: getOfficialFooter(formatDotDateBR(new Date())),
  });

  await sendModLog(member.client, cfg.joinLeaveChannelId, container);
}

async function handleGuildBanAdd(ban) {
  if (!ban?.guild || !ban.user) return;
  const cfg = getModConfig();
  if (!cfg.punishmentsChannelId) return;

  const audit = await fetchRecentAuditEntry(ban.guild, AuditLogEvent.MemberBanAdd, ban.user.id);
  const avatarUrl = ban.user.displayAvatarURL?.({ extension: 'png', size: 256 }) || null;
  const reason = audit?.reason || ban.reason || 'Sem motivo informado';
  const executor = audit?.executor ? `<@${audit.executor.id}> (\`${audit.executor.id}\`)` : 'Não identificado';

  const container = createContainer({
    color: customizerService.getAccentColor('logs_mod', theme.colors.danger),
    title: `${UI_EMOJI.mod} Usuário Banido`,
    subtitle: 'Banimento registrado no servidor.',
    sections: [
      [
        '**Detalhes do Banimento:**',
        `-# Banido: <@${ban.user.id}> (\`${ban.user.tag || ban.user.username}\`)`,
        `-# ID: \`${ban.user.id}\``,
        `-# Responsável: ${executor}`,
        `-# Motivo: ${reason}`,
      ].join('\n'),
    ],
    thumbnailUrl: avatarUrl,
    footer: getOfficialFooter(formatDotDateBR(new Date())),
  });

  await sendModLog(ban.client, cfg.punishmentsChannelId, container);
}

async function handleGuildBanRemove(ban) {
  if (!ban?.guild || !ban.user) return;
  const cfg = getModConfig();
  if (!cfg.punishmentsChannelId) return;

  const audit = await fetchRecentAuditEntry(ban.guild, AuditLogEvent.MemberBanRemove, ban.user.id);
  const avatarUrl = ban.user.displayAvatarURL?.({ extension: 'png', size: 256 }) || null;
  const executor = audit?.executor ? `<@${audit.executor.id}> (\`${audit.executor.id}\`)` : 'Não identificado';

  const container = createContainer({
    color: customizerService.getAccentColor('logs_mod', theme.colors.success),
    title: `${UI_EMOJI.ok} Usuário Desbanido`,
    subtitle: 'Banimento revogado no servidor.',
    sections: [
      [
        '**Detalhes do Desbanimento:**',
        `-# Usuário: <@${ban.user.id}> (\`${ban.user.tag || ban.user.username}\`)`,
        `-# ID: \`${ban.user.id}\``,
        `-# Responsável: ${executor}`,
      ].join('\n'),
    ],
    thumbnailUrl: avatarUrl,
    footer: getOfficialFooter(formatDotDateBR(new Date())),
  });

  await sendModLog(ban.client, cfg.punishmentsChannelId, container);
}

async function handleGuildMemberUpdate(oldMember, newMember) {
  if (!newMember?.guild || newMember.user?.bot) return;
  const cfg = getModConfig();
  if (!cfg.punishmentsChannelId) return;

  const oldTs = oldMember?.communicationDisabledUntilTimestamp || 0;
  const newTs = newMember?.communicationDisabledUntilTimestamp || 0;
  if (oldTs === newTs) return;

  const now = Date.now();
  const isTimedOut = newTs > now;
  const audit = await fetchRecentAuditEntry(newMember.guild, AuditLogEvent.MemberUpdate, newMember.id);
  const avatarUrl = newMember.user.displayAvatarURL?.({ extension: 'png', size: 256 }) || null;
  const executor = audit?.executor ? `<@${audit.executor.id}>` : 'Não identificado';

  const container = createContainer({
    color: customizerService.getAccentColor('logs_mod', isTimedOut ? theme.colors.warning : theme.colors.success),
    title: isTimedOut ? `${UI_EMOJI.clock} Timeout Aplicado` : `${UI_EMOJI.ok} Timeout Removido`,
    subtitle: isTimedOut ? 'Membro colocado de castigo temporário.' : 'Castigo removido manualmente.',
    sections: [
      [
        '**Detalhes:**',
        `-# Usuário: <@${newMember.id}> (\`${newMember.id}\`)`,
        `-# Moderador: ${executor}`,
        ...(isTimedOut ? [`-# Expira em: <t:${Math.floor(newTs / 1000)}:R>`] : []),
        `-# Motivo: ${audit?.reason || 'Sem motivo informado'}`,
      ].join('\n'),
    ],
    thumbnailUrl: avatarUrl,
    footer: getOfficialFooter(formatDotDateBR(new Date())),
  });

  await sendModLog(newMember.client, cfg.punishmentsChannelId, container);
}

async function handleMessageDelete(message) {
  if (!message?.guild || message.author?.bot) return;
  const cfg = getModConfig();
  if (!cfg.messagesChannelId) return;
  if (message.channelId === cfg.messagesChannelId) return;

  const content = String(message.content || '').trim();
  const attachments = message.attachments?.size
    ? [...message.attachments.values()].map((a) => a.name || a.url).join(', ')
    : '';
  if (!content && !attachments) return;

  const avatarUrl = message.author?.displayAvatarURL?.({ extension: 'png', size: 256 }) || null;

  const container = createContainer({
    color: customizerService.getAccentColor('logs_mod', theme.colors.warning),
    title: `${UI_EMOJI.error} Mensagem Apagada`,
    subtitle: `Registro capturado em <#${message.channelId}>.`,
    sections: [
      [
        '**Detalhes:**',
        `-# Autor: ${message.author ? `<@${message.author.id}> (\`${message.author.id}\`)` : 'Desconhecido'}`,
        `-# Canal: <#${message.channelId}>`,
        ...(content ? [`-# Conteúdo: ${theme.truncate(content.replace(/\n+/g, ' '), 600)}`] : []),
        ...(attachments ? [`-# Anexos: ${theme.truncate(attachments, 300)}`] : []),
      ].join('\n'),
    ],
    thumbnailUrl: avatarUrl,
    footer: getOfficialFooter(formatDotDateBR(new Date())),
  });

  await sendModLog(message.client, cfg.messagesChannelId, container);
}

// -------------------- ANTI-LINK / ANTI-INVITE + STICKY MESSAGE --------------------

function buildAutoMessageContainer(item, accentFallback = null) {
  const resolvedTitle = emojis.resolveText(item.title || 'Aviso Oficial');
  const resolvedContent = emojis.resolveText(item.content || '');
  const accent = customizerService.getAccentColor('logs_mod', accentFallback);

  const container = new ContainerBuilder();
  if (accent !== null) container.setAccentColor(accent);

  if (item.imageUrl && /^https?:\/\/\S+$/i.test(item.imageUrl.trim())) {
    container
      .addMediaGalleryComponents(
        new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(item.imageUrl.trim()))
      )
      .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
  }

  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(`### ${resolvedTitle}\n\n${theme.truncate(resolvedContent, 2500)}`)
  );

  container
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# ${getOfficialFooter()}`));

  return container;
}

async function refreshStickyInChannel(channel, stickyId) {
  if (!channel || !channel.isTextBased()) return;
  if (stickyLocks.has(channel.id)) return;
  stickyLocks.add(channel.id);

  try {
    const list = getStickyMessages();
    const item = list.find((s) => s.id === stickyId && s.enabled && s.channelId === channel.id);
    if (!item) return;

    if (item.lastMessageId) {
      const oldMsg = await channel.messages.fetch(item.lastMessageId).catch(() => null);
      if (oldMsg && oldMsg.deletable) {
        await oldMsg.delete().catch(() => {});
      }
    }

    const sent = await channel.send(buildV2Payload(buildAutoMessageContainer(item, null)));
    item.lastMessageId = sent.id;
    saveStickyMessages(list);
  } catch (err) {
    console.warn(`[MOD-STICKY] Falha no canal ${channel.id}:`, err.message);
  } finally {
    stickyLocks.delete(channel.id);
  }
}

async function handleMessageCreate(message) {
  if (!message?.guild || message.author?.bot) return;

  const cfg = getModConfig();
  const memberIsStaff = isStaff(message.member);

  // 1. Anti-Invite / Anti-Link
  if (!memberIsStaff && (cfg.antiInviteEnabled || cfg.antiLinkEnabled)) {
    const allowedChannels = Array.isArray(cfg.antiLinkAllowedChannels) ? cfg.antiLinkAllowedChannels : [];
    const parentId = message.channel?.isThread?.() ? message.channel.parentId : null;
    const isAllowedChannel =
      allowedChannels.includes(message.channelId) || (parentId && allowedChannels.includes(parentId));

    if (!isAllowedChannel) {
      const content = String(message.content || '');
      const hitInvite = cfg.antiInviteEnabled && INVITE_REGEX.test(content);
      const hitLink = cfg.antiLinkEnabled && LINK_REGEX.test(content);

      if (hitInvite || hitLink) {
        if (message.deletable) {
          await message.delete().catch(() => {});
        }
        const warnContainer = createContainer({
          color: theme.colors.danger,
          title: `${UI_EMOJI.shield} Mensagem Bloqueada`,
          subtitle: `<@${message.author.id}>, o envio de **${hitInvite ? 'convites de servidores' : 'links externos'}** não é permitido neste canal.`,
        });
        const warnMsg = await message.channel.send(buildV2Payload(warnContainer)).catch(() => null);
        if (warnMsg) {
          setTimeout(() => warnMsg.delete().catch(() => {}), 7000);
        }

        if (cfg.messagesChannelId) {
          const logContainer = createContainer({
            color: theme.colors.warning,
            title: `${UI_EMOJI.shield} Anti-Divulgação Acionado`,
            subtitle: `Mensagem removida automaticamente em <#${message.channelId}>.`,
            sections: [
              [
                '**Detalhes:**',
                `-# Autor: <@${message.author.id}> (\`${message.author.id}\`)`,
                `-# Regra: ${hitInvite ? 'Convite Discord' : 'Link Externo'}`,
                `-# Conteúdo: ${theme.truncate(content.replace(/\n+/g, ' '), 400)}`,
              ].join('\n'),
            ],
            thumbnailUrl: message.author.displayAvatarURL?.({ extension: 'png', size: 256 }) || null,
            footer: getOfficialFooter(formatDotDateBR(new Date())),
          });
          await sendModLog(message.client, cfg.messagesChannelId, logContainer);
        }
        return;
      }
    }
  }

  // 2. Sticky Message (com debounce de 4s)
  const stickies = getStickyMessages();
  const sticky = stickies.find((s) => s.enabled && s.channelId === message.channelId);
  if (sticky) {
    if (stickyTimers.has(message.channelId)) {
      clearTimeout(stickyTimers.get(message.channelId));
    }
    const timer = setTimeout(() => {
      stickyTimers.delete(message.channelId);
      refreshStickyInChannel(message.channel, sticky.id).catch(() => {});
    }, 4000);
    stickyTimers.set(message.channelId, timer);
  }
}

// -------------------- AGENDADOR DE ANÚNCIOS FIXOS POR HORÁRIO --------------------

async function dispatchScheduledAnnouncement(client, item, { force = false } = {}) {
  const ch = await client.channels.fetch(item.channelId).catch(() => null);
  if (!ch || !ch.isTextBased()) {
    if (force) throw new Error('Canal do anúncio não foi encontrado.');
    return null;
  }

  if (item.deletePrevious && item.lastMessageId) {
    const oldMsg = await ch.messages.fetch(item.lastMessageId).catch(() => null);
    if (oldMsg && oldMsg.deletable) {
      await oldMsg.delete().catch(() => {});
    }
  }

  const sent = await ch.send(buildV2Payload(buildAutoMessageContainer(item, null)));
  return sent;
}

async function checkScheduledAnnouncements(client) {
  if (!client || schedulerRunning) return;
  schedulerRunning = true;
  try {
    const list = getScheduledAnnouncements();
    if (list.length === 0) return;

    const { dateStr, hhmm } = getSaoPauloDateAndTime();
    const sentKey = `${dateStr}_${hhmm}`;
    let changed = false;

    for (const item of list) {
      if (!item.enabled || !item.channelId) continue;
      const times = Array.isArray(item.times) ? item.times : [];
      if (!times.includes(hhmm)) continue;
      if (item.lastSentKey === sentKey) continue;

      const sent = await dispatchScheduledAnnouncement(client, item, { force: false }).catch(() => null);
      if (sent) {
        item.lastMessageId = sent.id;
        item.lastSentKey = sentKey;
        changed = true;
      }
    }

    if (changed) saveScheduledAnnouncements(list);
  } finally {
    schedulerRunning = false;
  }
}

function startModSchedulers(client) {
  if (!client || schedulerTimer) return;
  schedulerTimer = setInterval(() => {
    checkScheduledAnnouncements(client).catch(() => {});
  }, 30 * 1000);
  if (typeof schedulerTimer.unref === 'function') schedulerTimer.unref();
}

function stopModSchedulers() {
  if (schedulerTimer) {
    clearInterval(schedulerTimer);
    schedulerTimer = null;
  }
  for (const timer of stickyTimers.values()) clearTimeout(timer);
  stickyTimers.clear();
}

// -------------------- AÇÕES DE LOCK / UNLOCK E CLEAR --------------------

async function toggleChannelLock(channel, lock, actorUser) {
  if (!channel || !channel.guild || !channel.permissionOverwrites) {
    throw new Error('Selecione um canal de texto válido para alterar o bloqueio.');
  }

  const me = channel.guild.members.me || (await channel.guild.members.fetchMe());
  if (!me.permissions.has(PermissionFlagsBits.ManageChannels)) {
    throw new Error('O bot precisa da permissão **Gerenciar Canais** para trancar/destrancar.');
  }

  await channel.permissionOverwrites.edit(channel.guild.roles.everyone, {
    SendMessages: lock ? false : null,
    SendMessagesInThreads: lock ? false : null,
  });

  const notice = createContainer({
    color: lock ? theme.colors.danger : theme.colors.success,
    title: lock ? `${UI_EMOJI.shield} Canal Trancado` : `${UI_EMOJI.ok} Canal Destrancado`,
    subtitle: lock
      ? 'O envio de mensagens foi temporariamente bloqueado pela moderação.'
      : 'O envio de mensagens foi liberado novamente.',
    footer: getOfficialFooter(`Ação por ${actorUser?.username || 'Staff'}`),
  });
  await channel.send(buildV2Payload(notice)).catch(() => {});

  const cfg = getModConfig();
  if (cfg.punishmentsChannelId && cfg.punishmentsChannelId !== channel.id) {
    const logCard = createContainer({
      color: customizerService.getAccentColor('logs_mod', lock ? theme.colors.warning : theme.colors.success),
      title: lock ? `${UI_EMOJI.shield} Canal Trancado (Lock)` : `${UI_EMOJI.ok} Canal Destrancado (Unlock)`,
      subtitle: `Alteração de permissão aplicada em <#${channel.id}>.`,
      sections: [`**Detalhes:**\n-# Canal: <#${channel.id}>\n-# Moderador: <@${actorUser.id}>`],
      footer: getOfficialFooter(formatDotDateBR(new Date())),
    });
    await sendModLog(channel.client, cfg.punishmentsChannelId, logCard);
  }
}

// -------------------- VIEWS DA ABA MODERADOR --------------------

function buildModHomeView() {
  const cfg = getModConfig();
  const scheduled = getScheduledAnnouncements();
  const stickies = getStickyMessages();

  const summary = [
    '**Status da Moderação:**',
    `-# Log Entradas/Saídas: ${cfg.joinLeaveChannelId ? `<#${cfg.joinLeaveChannelId}>` : 'Não definido'}`,
    `-# Log Punições (Ban/Kick/Timeout): ${cfg.punishmentsChannelId ? `<#${cfg.punishmentsChannelId}>` : 'Não definido'}`,
    `-# Log Mensagens Apagadas: ${cfg.messagesChannelId ? `<#${cfg.messagesChannelId}>` : 'Não definido'}`,
    `-# Autorole: ${cfg.autoroleIds.length ? cfg.autoroleIds.map((r) => `<@&${r}>`).join(', ') : 'Desativado'}`,
    `-# Anti-Invite: **${cfg.antiInviteEnabled ? 'ON' : 'OFF'}** • Anti-Link: **${cfg.antiLinkEnabled ? 'ON' : 'OFF'}**`,
    `-# Mensagens Automáticas: **${scheduled.length}** agendada(s) • **${stickies.length}** fixa(s)`,
  ].join('\n');

  const container = createContainer({
    color: customizerService.getAccentColor('logs_mod', null),
    title: `${UI_EMOJI.mod} Moderador`,
    subtitle: 'Gerencie logs, proteção, mensagens automáticas, lock/unlock e limpeza de canais.',
    sections: [summary],
    footer: getOfficialFooter('Painel de Moderação'),
  });

  return withOutsideRows(
    container,
    pairRows([
      makeButton({ customId: 'panel_mod_view:logs', label: 'Logs Moderação', emoji: getEmoji('audit'), style: ButtonStyle.Primary }),
      makeButton({ customId: 'panel_mod_view:automsg', label: 'Msgs Automáticas', emoji: UI_EMOJI.clock, style: ButtonStyle.Primary }),
      makeButton({ customId: 'panel_mod_view:autorole', label: 'Autorole', emoji: getEmoji('roles'), style: ButtonStyle.Secondary }),
      makeButton({ customId: 'panel_mod_view:lock', label: 'Lock / Clear', emoji: UI_EMOJI.shield, style: ButtonStyle.Secondary }),
      makeButton({ customId: 'panel_mod_view:protection', label: 'Anti-Link', emoji: UI_EMOJI.warn, style: ButtonStyle.Secondary }),
      makeButton({ customId: 'panel_mod_view:delete', label: 'Deletar Canais', emoji: UI_EMOJI.error, style: ButtonStyle.Danger }),
      makeBackButton('panel_nav:home'),
    ])
  );
}

function buildModLogsView() {
  const cfg = getModConfig();
  const lines = [
    `**1. Entradas e Saídas:** ${cfg.joinLeaveChannelId ? `<#${cfg.joinLeaveChannelId}>` : 'Não definido'}`,
    `**2. Punições (Ban/Kick/Timeout):** ${cfg.punishmentsChannelId ? `<#${cfg.punishmentsChannelId}>` : 'Não definido'}`,
    `**3. Mensagens Apagadas / Anti-Link:** ${cfg.messagesChannelId ? `<#${cfg.messagesChannelId}>` : 'Não definido'}`,
  ].join('\n');

  const selJoin = new ChannelSelectMenuBuilder()
    .setCustomId('panel_mod_set_log:log_mod_join_leave_channel_id')
    .setPlaceholder('1. Canal de Log — Entradas e Saídas')
    .setChannelTypes([ChannelType.GuildText]);

  const selPunish = new ChannelSelectMenuBuilder()
    .setCustomId('panel_mod_set_log:log_mod_punishments_channel_id')
    .setPlaceholder('2. Canal de Log — Bans, Kicks e Timeouts')
    .setChannelTypes([ChannelType.GuildText]);

  const selMsgs = new ChannelSelectMenuBuilder()
    .setCustomId('panel_mod_set_log:log_mod_messages_channel_id')
    .setPlaceholder('3. Canal de Log — Mensagens Apagadas')
    .setChannelTypes([ChannelType.GuildText]);

  const container = createContainer({
    color: customizerService.getAccentColor('logs_mod', null),
    title: `${getEmoji('audit')} Logs de Moderação`,
    subtitle: 'Selecione os canais ou crie automaticamente com o prefixo `📑`.',
    sections: [lines],
  });

  return withOutsideRows(container, [
    new ActionRowBuilder().addComponents(selJoin),
    new ActionRowBuilder().addComponents(selPunish),
    new ActionRowBuilder().addComponents(selMsgs),
    ...pairRows([
      makeButton({ customId: 'panel_mod_auto_logs', label: 'Criar Logs (📑)', emoji: UI_EMOJI.ok, style: ButtonStyle.Success }),
      makeBackButton('panel_nav:mod'),
    ]),
  ]);
}

function buildModAutoroleView() {
  const cfg = getModConfig();
  const rolesText = cfg.autoroleIds.length
    ? cfg.autoroleIds.map((r) => `<@&${r}>`).join(', ')
    : 'Nenhum cargo configurado.';

  const roleSelect = new RoleSelectMenuBuilder()
    .setCustomId('panel_mod_set_autorole')
    .setPlaceholder('Selecionar cargo(s) entregues automaticamente na entrada')
    .setMinValues(1)
    .setMaxValues(5);

  const container = createContainer({
    color: customizerService.getAccentColor('logs_mod', null),
    title: `${getEmoji('roles')} Autorole`,
    subtitle: 'Cargos aplicados automaticamente assim que um novo membro entra no servidor.',
    sections: [`**Cargos Ativos:**\n${rolesText}\n-# O cargo do bot precisa estar acima dos cargos selecionados.`],
  });

  return withOutsideRows(container, [
    new ActionRowBuilder().addComponents(roleSelect),
    ...pairRows([
      makeButton({ customId: 'panel_mod_clear_autorole', label: 'Desativar Autorole', emoji: UI_EMOJI.error, style: ButtonStyle.Danger, disabled: cfg.autoroleIds.length === 0 }),
      makeBackButton('panel_nav:mod'),
    ]),
  ]);
}

function buildModProtectionView() {
  const cfg = getModConfig();
  const allowedText = cfg.antiLinkAllowedChannels.length
    ? cfg.antiLinkAllowedChannels.map((c) => `<#${c}>`).join(', ')
    : 'Nenhum canal liberado (vale para todos os canais públicos).';

  const chSelect = new ChannelSelectMenuBuilder()
    .setCustomId('panel_mod_set_allowed_links')
    .setPlaceholder('Selecionar canais liberados para enviar links')
    .setChannelTypes([ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildForum])
    .setMinValues(1)
    .setMaxValues(10);

  const container = createContainer({
    color: customizerService.getAccentColor('logs_mod', null),
    title: `${UI_EMOJI.shield} Proteção — Anti-Invite e Anti-Link`,
    subtitle: 'Staff e Admin são sempre ignorados automaticamente.',
    sections: [
      [
        `**Anti-Invite (discord.gg):** ${cfg.antiInviteEnabled ? 'Ativado' : 'Desativado'}`,
        `**Anti-Link (qualquer URL):** ${cfg.antiLinkEnabled ? 'Ativado' : 'Desativado'}`,
        `**Canais Liberados:** ${allowedText}`,
      ].join('\n'),
    ],
  });

  return withOutsideRows(container, [
    new ActionRowBuilder().addComponents(chSelect),
    ...pairRows([
      makeButton({
        customId: 'panel_mod_toggle:anti_invite',
        label: `Anti-Invite: ${cfg.antiInviteEnabled ? 'ON' : 'OFF'}`,
        emoji: cfg.antiInviteEnabled ? UI_EMOJI.ok : UI_EMOJI.error,
        style: cfg.antiInviteEnabled ? ButtonStyle.Success : ButtonStyle.Secondary,
      }),
      makeButton({
        customId: 'panel_mod_toggle:anti_link',
        label: `Anti-Link: ${cfg.antiLinkEnabled ? 'ON' : 'OFF'}`,
        emoji: cfg.antiLinkEnabled ? UI_EMOJI.ok : UI_EMOJI.error,
        style: cfg.antiLinkEnabled ? ButtonStyle.Success : ButtonStyle.Secondary,
      }),
      makeButton({
        customId: 'panel_mod_clear_allowed_links',
        label: 'Limpar Canais Liberados',
        emoji: UI_EMOJI.error,
        style: ButtonStyle.Danger,
        disabled: cfg.antiLinkAllowedChannels.length === 0,
      }),
      makeBackButton('panel_nav:mod'),
    ]),
  ]);
}

function buildModLockClearView(currentChannelId) {
  const selLock = new ChannelSelectMenuBuilder()
    .setCustomId('panel_mod_lock_pick')
    .setPlaceholder('Trancar (Lock) um canal específico')
    .setChannelTypes([ChannelType.GuildText, ChannelType.GuildAnnouncement]);

  const selUnlock = new ChannelSelectMenuBuilder()
    .setCustomId('panel_mod_unlock_pick')
    .setPlaceholder('Destrancar (Unlock) um canal específico')
    .setChannelTypes([ChannelType.GuildText, ChannelType.GuildAnnouncement]);

  const container = createContainer({
    color: customizerService.getAccentColor('logs_mod', null),
    title: `${UI_EMOJI.shield} Lock / Unlock e Limpar Chat`,
    subtitle: `Canal atual: <#${currentChannelId}>`,
    sections: [
      '-# Selecione um canal nos menus abaixo ou use os botões rápidos para o canal onde você abriu este painel.',
    ],
  });

  return withOutsideRows(container, [
    new ActionRowBuilder().addComponents(selLock),
    new ActionRowBuilder().addComponents(selUnlock),
    ...pairRows([
      makeButton({ customId: 'panel_mod_lock_here', label: 'Trancar Aqui', emoji: UI_EMOJI.error, style: ButtonStyle.Danger }),
      makeButton({ customId: 'panel_mod_unlock_here', label: 'Destrancar Aqui', emoji: UI_EMOJI.ok, style: ButtonStyle.Success }),
      makeButton({ customId: 'panel_mod_clear_modal', label: 'Limpar Chat (Aqui)', emoji: UI_EMOJI.mod, style: ButtonStyle.Primary }),
      makeBackButton('panel_nav:mod'),
    ]),
  ]);
}

function buildModAutoMsgView() {
  const scheduled = getScheduledAnnouncements();
  const stickies = getStickyMessages();

  const schedLines = scheduled.length
    ? scheduled
        .slice(0, 8)
        .map(
          (a) =>
            `-# • **${theme.truncate(a.title, 35)}** em <#${a.channelId}> — \`${(a.times || []).join(', ')}\` (${a.enabled ? 'ON' : 'OFF'})`
        )
        .join('\n')
    : '-# Nenhum anúncio fixo agendado.';

  const stickyLines = stickies.length
    ? stickies
        .slice(0, 8)
        .map((s) => `-# • **${theme.truncate(s.title, 35)}** em <#${s.channelId}> (${s.enabled ? 'ON' : 'OFF'})`)
        .join('\n')
    : '-# Nenhuma mensagem fixa (sticky) configurada.';

  const outsideRows = [];

  if (scheduled.length > 0) {
    outsideRows.push(
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId('panel_mod_sched_manage')
          .setPlaceholder('Gerenciar Anúncio Agendado (Testar / ON-OFF / Excluir)')
          .addOptions(
            scheduled.slice(0, 25).map((a) =>
              makeOption({
                label: `${a.title} (${(a.times || []).join(', ')})`,
                description: `Status: ${a.enabled ? 'Ativado' : 'Pausado'}`,
                value: a.id,
                emoji: UI_EMOJI.clock,
              })
            )
          )
      )
    );
  }

  if (stickies.length > 0) {
    outsideRows.push(
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId('panel_mod_sticky_manage')
          .setPlaceholder('Gerenciar Sticky Message (ON-OFF / Excluir)')
          .addOptions(
            stickies.slice(0, 25).map((s) =>
              makeOption({
                label: s.title,
                description: `Canal ${s.channelId} • ${s.enabled ? 'Ativada' : 'Pausada'}`,
                value: s.id,
                emoji: getEmoji('notify'),
              })
            )
          )
      )
    );
  }

  outsideRows.push(
    ...pairRows([
      makeButton({ customId: 'panel_mod_sched_pick_ch', label: '+ Anúncio por Horário', emoji: UI_EMOJI.plus, style: ButtonStyle.Success }),
      makeButton({ customId: 'panel_mod_sticky_pick_ch', label: '+ Mensagem Fixa (Sticky)', emoji: UI_EMOJI.plus, style: ButtonStyle.Primary }),
      makeBackButton('panel_nav:mod'),
    ])
  );

  const container = createContainer({
    color: customizerService.getAccentColor('logs_mod', null),
    title: `${UI_EMOJI.clock} Mensagens Automáticas`,
    subtitle: 'Anúncios fixos disparados em horários de Brasília e mensagens fixas que acompanham o chat.',
    sections: [`**Anúncios por Horário (${scheduled.length}):**\n${schedLines}`, `**Mensagens Fixas / Sticky (${stickies.length}):**\n${stickyLines}`],
  });

  return withOutsideRows(container, outsideRows);
}

function buildScheduledItemManageView(id) {
  const item = getScheduledAnnouncements().find((a) => a.id === id);
  if (!item) return buildModAutoMsgView();

  const preview = buildAutoMessageContainer(item, null);
  preview
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `-# Canal: <#${item.channelId}> • Horários: \`${(item.times || []).join(', ')}\` • Apagar anterior: **${item.deletePrevious ? 'SIM' : 'NÃO'}** • Status: **${item.enabled ? 'ON' : 'OFF'}**`
      )
    );

  return withOutsideRows(
    preview,
    pairRows([
      makeButton({ customId: `panel_mod_sched_send_now:${item.id}`, label: 'Postar Agora', emoji: UI_EMOJI.ok, style: ButtonStyle.Success }),
      makeButton({ customId: `panel_mod_sched_edit:${item.id}`, label: 'Editar Anúncio', emoji: UI_EMOJI.edit, style: ButtonStyle.Primary }),
      makeButton({
        customId: `panel_mod_sched_toggle:${item.id}`,
        label: item.enabled ? 'Pausar (OFF)' : 'Ativar (ON)',
        emoji: item.enabled ? UI_EMOJI.error : UI_EMOJI.ok,
        style: item.enabled ? ButtonStyle.Secondary : ButtonStyle.Success,
      }),
      makeButton({ customId: `panel_mod_sched_del:${item.id}`, label: 'Excluir', emoji: UI_EMOJI.error, style: ButtonStyle.Danger }),
      makeBackButton('panel_mod_view:automsg'),
    ])
  );
}

function buildStickyItemManageView(id) {
  const item = getStickyMessages().find((s) => s.id === id);
  if (!item) return buildModAutoMsgView();

  const preview = buildAutoMessageContainer(item, null);
  preview
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`-# Canal: <#${item.channelId}> • Status: **${item.enabled ? 'Ativada' : 'Pausada'}**`)
    );

  return withOutsideRows(
    preview,
    pairRows([
      makeButton({ customId: `panel_mod_sticky_post:${item.id}`, label: 'Reenviar Agora', emoji: UI_EMOJI.ok, style: ButtonStyle.Success }),
      makeButton({ customId: `panel_mod_sticky_edit:${item.id}`, label: 'Editar Sticky', emoji: UI_EMOJI.edit, style: ButtonStyle.Primary }),
      makeButton({
        customId: `panel_mod_sticky_toggle:${item.id}`,
        label: item.enabled ? 'Pausar (OFF)' : 'Ativar (ON)',
        emoji: item.enabled ? UI_EMOJI.error : UI_EMOJI.ok,
        style: item.enabled ? ButtonStyle.Secondary : ButtonStyle.Success,
      }),
      makeButton({ customId: `panel_mod_sticky_del:${item.id}`, label: 'Excluir', emoji: UI_EMOJI.error, style: ButtonStyle.Danger }),
      makeBackButton('panel_mod_view:automsg'),
    ])
  );
}

function buildModDeleteView() {
  const catSelect = new ChannelSelectMenuBuilder()
    .setCustomId('panel_mod_del_pick_cat')
    .setPlaceholder('1. Selecionar CATEGORIA para excluir (só ela ou com canais)')
    .setChannelTypes([ChannelType.GuildCategory]);

  const chSelect = new ChannelSelectMenuBuilder()
    .setCustomId('panel_mod_del_pick_chs')
    .setPlaceholder('2. Selecionar CANAL(IS) específico(s) para excluir')
    .setChannelTypes([
      ChannelType.GuildText,
      ChannelType.GuildVoice,
      ChannelType.GuildAnnouncement,
      ChannelType.GuildForum,
      ChannelType.GuildStageVoice,
    ])
    .setMinValues(1)
    .setMaxValues(10);

  const container = createContainer({
    color: theme.colors.danger,
    title: `${UI_EMOJI.error} Deletar Categorias e Canais`,
    subtitle: 'Todas as exclusões exigem uma segunda confirmação antes de apagar.',
    sections: [
      [
        '**Opções disponíveis:**',
        '-# • Selecionar uma **Categoria** permite apagar **apenas a categoria** (mantendo os canais) ou **categoria + todos os canais dentro dela**.',
        '-# • Selecionar **Canais** permite apagar até 10 canais de uma só vez.',
      ].join('\n'),
    ],
    footer: getOfficialFooter('Atenção: canais excluídos não podem ser recuperados'),
  });

  return withOutsideRows(container, [
    new ActionRowBuilder().addComponents(catSelect),
    new ActionRowBuilder().addComponents(chSelect),
    new ActionRowBuilder().addComponents(makeBackButton('panel_nav:mod')),
  ]);
}

// -------------------- ROTEADOR DE INTERAÇÕES (panel_mod_*) --------------------

async function handleModInteraction(interaction) {
  const customId = interaction.customId || '';
  if (!customId.startsWith('panel_mod_')) return false;

  // Navegação interna da aba Moderador
  if (interaction.isButton() && customId.startsWith('panel_mod_view:')) {
    const sub = customId.split(':')[1];
    if (sub === 'logs') await interaction.update(buildV2UpdatePayload(buildModLogsView()));
    else if (sub === 'autorole') await interaction.update(buildV2UpdatePayload(buildModAutoroleView()));
    else if (sub === 'protection') await interaction.update(buildV2UpdatePayload(buildModProtectionView()));
    else if (sub === 'lock') await interaction.update(buildV2UpdatePayload(buildModLockClearView(interaction.channelId)));
    else if (sub === 'automsg') await interaction.update(buildV2UpdatePayload(buildModAutoMsgView()));
    else if (sub === 'delete') await interaction.update(buildV2UpdatePayload(buildModDeleteView()));
    else await interaction.update(buildV2UpdatePayload(buildModHomeView()));
    return true;
  }

  // ---- LOGS ----
  if (interaction.isChannelSelectMenu() && customId.startsWith('panel_mod_set_log:')) {
    const key = customId.split(':')[1];
    setSetting(key, interaction.values[0]);
    await interaction.update(buildV2UpdatePayload(buildModLogsView()));
    return true;
  }

  if (interaction.isButton() && customId === 'panel_mod_auto_logs') {
    await interaction.reply(buildLoadingPayload('Criando canais de logs de moderação com 📑...'));
    try {
      const guild = interaction.guild;
      const me = guild.members.me || (await guild.members.fetchMe());
      if (!me.permissions.has(PermissionFlagsBits.ManageChannels)) {
        throw new Error('O bot precisa da permissão **Gerenciar Canais**.');
      }

      const staffRoles = getSettingJson('staff_role_ids', []);
      const adminRoles = getSettingJson('admin_role_ids', []);
      const allowedRoleIds = [...new Set([...staffRoles, ...adminRoles])].filter((r) => guild.roles.cache.has(r));

      const privateOverwrites = [
        { id: guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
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
        ...allowedRoleIds.map((r) => ({ id: r, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory] })),
      ];

      let logsCat = guild.channels.cache.find(
        (c) => c.type === ChannelType.GuildCategory && c.name === '📁・LOGS WW BOT'
      );
      if (!logsCat) {
        logsCat = await guild.channels.create({
          name: '📁・LOGS WW BOT',
          type: ChannelType.GuildCategory,
          permissionOverwrites: privateOverwrites,
        });
      }

      const lines = [];
      for (const [key, chName, label] of MOD_LOG_CHANNEL_DEFS) {
        const existingId = getSetting(key, '');
        const existing = existingId ? guild.channels.cache.get(existingId) : null;
        if (existing && existing.isTextBased()) {
          lines.push(`-# • ${label}: <#${existing.id}> *(já existia)*`);
          continue;
        }
        const created = await guild.channels.create({
          name: chName,
          type: ChannelType.GuildText,
          parent: logsCat.id,
          permissionOverwrites: privateOverwrites,
        });
        setSetting(key, created.id);
        lines.push(`-# • ${label}: <#${created.id}> *(criado)*`);
      }

      await interaction.editReply(
        stripFlags(
          buildStatusPayload({
            type: 'success',
            title: `${UI_EMOJI.ok} Logs de Moderação Criados`,
            message: lines.join('\n'),
            actionRows: [new ActionRowBuilder().addComponents(makeBackButton('panel_mod_view:logs'))],
            ephemeral: true,
          })
        )
      );
    } catch (err) {
      await interaction.editReply(
        stripFlags(
          buildStatusPayload({
            type: 'danger',
            title: `${UI_EMOJI.error} Erro`,
            message: translateError(err),
            actionRows: [new ActionRowBuilder().addComponents(makeBackButton('panel_mod_view:logs'))],
            ephemeral: true,
          })
        )
      );
    }
    return true;
  }

  // ---- AUTOROLE ----
  if (interaction.isRoleSelectMenu() && customId === 'panel_mod_set_autorole') {
    setSetting('mod_autorole_ids', interaction.values);
    await interaction.update(buildV2UpdatePayload(buildModAutoroleView()));
    return true;
  }

  if (interaction.isButton() && customId === 'panel_mod_clear_autorole') {
    setSetting('mod_autorole_ids', []);
    await interaction.update(buildV2UpdatePayload(buildModAutoroleView()));
    return true;
  }

  // ---- PROTEÇÃO (ANTI-INVITE / ANTI-LINK) ----
  if (interaction.isButton() && customId.startsWith('panel_mod_toggle:')) {
    const target = customId.split(':')[1];
    if (target === 'anti_invite') {
      const next = !getSettingBool('mod_anti_invite_enabled', false);
      setSetting('mod_anti_invite_enabled', next ? 'true' : 'false');
    } else if (target === 'anti_link') {
      const next = !getSettingBool('mod_anti_link_enabled', false);
      setSetting('mod_anti_link_enabled', next ? 'true' : 'false');
    }
    await interaction.update(buildV2UpdatePayload(buildModProtectionView()));
    return true;
  }

  if (interaction.isChannelSelectMenu() && customId === 'panel_mod_set_allowed_links') {
    setSetting('mod_anti_link_allowed_channels', interaction.values);
    await interaction.update(buildV2UpdatePayload(buildModProtectionView()));
    return true;
  }

  if (interaction.isButton() && customId === 'panel_mod_clear_allowed_links') {
    setSetting('mod_anti_link_allowed_channels', []);
    await interaction.update(buildV2UpdatePayload(buildModProtectionView()));
    return true;
  }

  // ---- LOCK / UNLOCK / CLEAR ----
  if (interaction.isChannelSelectMenu() && (customId === 'panel_mod_lock_pick' || customId === 'panel_mod_unlock_pick')) {
    const lock = customId === 'panel_mod_lock_pick';
    const targetChannel = await interaction.guild.channels.fetch(interaction.values[0]).catch(() => null);
    try {
      await toggleChannelLock(targetChannel, lock, interaction.user);
      await interaction.reply(
        buildStatusPayload({
          type: 'success',
          title: `${UI_EMOJI.ok} ${lock ? 'Canal Trancado' : 'Canal Destrancado'}`,
          message: `Ação aplicada em <#${targetChannel.id}>.`,
          ephemeral: true,
        })
      );
    } catch (err) {
      await interaction.reply(
        buildStatusPayload({ type: 'danger', title: `${UI_EMOJI.error} Erro`, message: translateError(err), ephemeral: true })
      );
    }
    return true;
  }

  if (interaction.isButton() && (customId === 'panel_mod_lock_here' || customId === 'panel_mod_unlock_here')) {
    const lock = customId === 'panel_mod_lock_here';
    try {
      await toggleChannelLock(interaction.channel, lock, interaction.user);
      await interaction.reply(
        buildStatusPayload({
          type: 'success',
          title: `${UI_EMOJI.ok} ${lock ? 'Canal Trancado' : 'Canal Destrancado'}`,
          message: `Ação aplicada em <#${interaction.channelId}>.`,
          ephemeral: true,
        })
      );
    } catch (err) {
      await interaction.reply(
        buildStatusPayload({ type: 'danger', title: `${UI_EMOJI.error} Erro`, message: translateError(err), ephemeral: true })
      );
    }
    return true;
  }

  if (interaction.isButton() && customId === 'panel_mod_clear_modal') {
    const modal = new ModalBuilder().setCustomId('panel_mod_clear_submit').setTitle('Limpar Mensagens do Canal');
    modal.addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('amount')
          .setLabel('Quantidade de mensagens para apagar (1 a 100)')
          .setValue('20')
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
      )
    );
    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && customId === 'panel_mod_clear_submit') {
    const qty = Math.round(Number(interaction.fields.getTextInputValue('amount')));
    if (!Number.isFinite(qty) || qty < 1 || qty > 100) {
      await interaction.reply(
        buildStatusPayload({
          type: 'danger',
          title: `${UI_EMOJI.error} Quantidade Inválida`,
          message: 'Informe um número entre **1** e **100**.',
          ephemeral: true,
        })
      );
      return true;
    }

    await interaction.reply(buildLoadingPayload(`Limpando até ${qty} mensagem(ns)...`));
    try {
      const deleted = await interaction.channel.bulkDelete(qty, true);
      await interaction.editReply(
        stripFlags(
          buildStatusPayload({
            type: 'success',
            title: `${UI_EMOJI.ok} Chat Limpo`,
            message: `Foram apagadas **${deleted.size}** mensagem(ns) em <#${interaction.channelId}>.\n-# Mensagens com mais de 14 dias são ignoradas pelo Discord.`,
            ephemeral: true,
          })
        )
      );
    } catch (err) {
      await interaction.editReply(
        stripFlags(
          buildStatusPayload({ type: 'danger', title: `${UI_EMOJI.error} Erro ao Limpar`, message: translateError(err), ephemeral: true })
        )
      );
    }
    return true;
  }

  // ---- MENSAGENS AUTOMÁTICAS (AGENDADAS E STICKY) ----
  if (interaction.isButton() && customId === 'panel_mod_sched_pick_ch') {
    const chSel = new ChannelSelectMenuBuilder()
      .setCustomId('panel_mod_sched_ch_chosen')
      .setPlaceholder('Selecione o canal onde o anúncio será postado')
      .setChannelTypes([ChannelType.GuildText, ChannelType.GuildAnnouncement]);
    const container = createContainer({
      color: customizerService.getAccentColor('logs_mod', null),
      title: `${UI_EMOJI.clock} Novo Anúncio por Horário`,
      sections: ['Escolha o canal de destino abaixo para abrir o formulário de horários e texto.'],
    });
    await interaction.update(
      buildV2UpdatePayload(withOutsideRows(container, [new ActionRowBuilder().addComponents(chSel), new ActionRowBuilder().addComponents(makeBackButton('panel_mod_view:automsg'))]))
    );
    return true;
  }

  if (interaction.isChannelSelectMenu() && customId === 'panel_mod_sched_ch_chosen') {
    const chId = interaction.values[0];
    const modal = new ModalBuilder().setCustomId(`panel_mod_sched_create:${chId}`).setTitle('Novo Anúncio por Horário');
    modal.addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('title').setLabel('Título do Anúncio').setPlaceholder('Ex: Loja Online 24h').setStyle(TextInputStyle.Short).setRequired(true)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('content').setLabel('Conteúdo da Mensagem').setStyle(TextInputStyle.Paragraph).setRequired(true)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('times').setLabel('Horários (Brasília, separados por vírgula)').setPlaceholder('Ex: 10:00, 15:00, 20:00').setStyle(TextInputStyle.Short).setRequired(true)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('image_url').setLabel('URL da Imagem / Banner (opcional)').setStyle(TextInputStyle.Short).setRequired(false)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('delete_prev').setLabel('Apagar anúncio anterior? (SIM ou NAO)').setValue('SIM').setStyle(TextInputStyle.Short).setRequired(true)
      )
    );
    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && customId.startsWith('panel_mod_sched_create:')) {
    const chId = customId.split(':')[1];
    const title = interaction.fields.getTextInputValue('title').trim();
    const content = interaction.fields.getTextInputValue('content').trim();
    const times = parseTimesList(interaction.fields.getTextInputValue('times'));
    const imageUrl = interaction.fields.getTextInputValue('image_url').trim() || null;
    const deletePrevious = interaction.fields.getTextInputValue('delete_prev').trim().toUpperCase() !== 'NAO';

    if (times.length === 0) {
      await interaction.reply(
        buildStatusPayload({
          type: 'danger',
          title: `${UI_EMOJI.error} Horário Inválido`,
          message: 'Informe pelo menos um horário válido no formato `HH:MM` (ex: `10:00, 18:00`).',
          ephemeral: true,
        })
      );
      return true;
    }

    if (typeof emojis.learnFromText === 'function') emojis.learnFromText(`${title} ${content}`);

    const list = getScheduledAnnouncements();
    const item = {
      id: generateId('AN'),
      channelId: chId,
      title,
      content,
      imageUrl,
      times,
      deletePrevious,
      lastMessageId: null,
      lastSentKey: null,
      enabled: true,
    };
    list.push(item);
    saveScheduledAnnouncements(list);

    await interaction.reply(buildV2Payload(buildScheduledItemManageView(item.id), { ephemeral: true }));
    return true;
  }

  if (interaction.isStringSelectMenu() && customId === 'panel_mod_sched_manage') {
    await interaction.update(buildV2UpdatePayload(buildScheduledItemManageView(interaction.values[0])));
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_mod_sched_send_now:')) {
    const id = customId.split(':')[1];
    const list = getScheduledAnnouncements();
    const item = list.find((a) => a.id === id);
    if (!item) return true;
    await interaction.reply(buildLoadingPayload('Postando anúncio no canal...'));
    try {
      const sent = await dispatchScheduledAnnouncement(interaction.client, item, { force: true });
      if (sent) {
        item.lastMessageId = sent.id;
        saveScheduledAnnouncements(list);
      }
      const url = sent ? `https://discord.com/channels/${interaction.guildId}/${item.channelId}/${sent.id}` : null;
      await interaction.editReply(
        stripFlags(
          buildStatusPayload({
            type: 'success',
            title: `${UI_EMOJI.ok} Anúncio Postado`,
            message: `Enviado em <#${item.channelId}>.`,
            actionRows: url
              ? [new ActionRowBuilder().addComponents(makeButton({ url, label: 'Ir para o anúncio', style: ButtonStyle.Link }))]
              : [],
            ephemeral: true,
          })
        )
      );
    } catch (err) {
      await interaction.editReply(
        stripFlags(buildStatusPayload({ type: 'danger', title: `${UI_EMOJI.error} Erro`, message: translateError(err), ephemeral: true }))
      );
    }
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_mod_sched_edit:')) {
    const id = customId.split(':')[1];
    const item = getScheduledAnnouncements().find((a) => a.id === id);
    if (!item) return true;
    const modal = new ModalBuilder().setCustomId(`panel_mod_sched_update:${id}`).setTitle('Editar Anúncio por Horário');
    modal.addComponents(
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('title').setLabel('Título').setValue(item.title).setStyle(TextInputStyle.Short).setRequired(true)),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('content').setLabel('Conteúdo').setValue(item.content).setStyle(TextInputStyle.Paragraph).setRequired(true)),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('times').setLabel('Horários (ex: 10:00, 18:00)').setValue((item.times || []).join(', ')).setStyle(TextInputStyle.Short).setRequired(true)),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('image_url').setLabel('URL da Imagem (opcional)').setValue(item.imageUrl || '').setStyle(TextInputStyle.Short).setRequired(false)),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('delete_prev').setLabel('Apagar anterior? (SIM ou NAO)').setValue(item.deletePrevious ? 'SIM' : 'NAO').setStyle(TextInputStyle.Short).setRequired(true))
    );
    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && customId.startsWith('panel_mod_sched_update:')) {
    const id = customId.split(':')[1];
    const list = getScheduledAnnouncements();
    const item = list.find((a) => a.id === id);
    if (!item) return true;
    const times = parseTimesList(interaction.fields.getTextInputValue('times'));
    if (times.length === 0) {
      await interaction.reply(buildStatusPayload({ type: 'danger', title: `${UI_EMOJI.error} Horário Inválido`, message: 'Use formato `HH:MM`.', ephemeral: true }));
      return true;
    }
    item.title = interaction.fields.getTextInputValue('title').trim();
    item.content = interaction.fields.getTextInputValue('content').trim();
    item.times = times;
    item.imageUrl = interaction.fields.getTextInputValue('image_url').trim() || null;
    item.deletePrevious = interaction.fields.getTextInputValue('delete_prev').trim().toUpperCase() !== 'NAO';
    if (typeof emojis.learnFromText === 'function') emojis.learnFromText(`${item.title} ${item.content}`);
    saveScheduledAnnouncements(list);
    await interaction.reply(buildV2Payload(buildScheduledItemManageView(item.id), { ephemeral: true }));
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_mod_sched_toggle:')) {
    const id = customId.split(':')[1];
    const list = getScheduledAnnouncements();
    const item = list.find((a) => a.id === id);
    if (item) {
      item.enabled = !item.enabled;
      saveScheduledAnnouncements(list);
    }
    await interaction.update(buildV2UpdatePayload(buildScheduledItemManageView(id)));
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_mod_sched_del:')) {
    const id = customId.split(':')[1];
    saveScheduledAnnouncements(getScheduledAnnouncements().filter((a) => a.id !== id));
    await interaction.update(buildV2UpdatePayload(buildModAutoMsgView()));
    return true;
  }

  // ---- STICKY MESSAGE ----
  if (interaction.isButton() && customId === 'panel_mod_sticky_pick_ch') {
    const chSel = new ChannelSelectMenuBuilder()
      .setCustomId('panel_mod_sticky_ch_chosen')
      .setPlaceholder('Selecione o canal da Mensagem Fixa (Sticky)')
      .setChannelTypes([ChannelType.GuildText, ChannelType.GuildAnnouncement]);
    const container = createContainer({
      color: customizerService.getAccentColor('logs_mod', null),
      title: `${getEmoji('notify')} Nova Mensagem Fixa (Sticky)`,
      sections: ['Essa mensagem se mantém sempre no final do canal enquanto os membros conversam.'],
    });
    await interaction.update(
      buildV2UpdatePayload(withOutsideRows(container, [new ActionRowBuilder().addComponents(chSel), new ActionRowBuilder().addComponents(makeBackButton('panel_mod_view:automsg'))]))
    );
    return true;
  }

  if (interaction.isChannelSelectMenu() && customId === 'panel_mod_sticky_ch_chosen') {
    const chId = interaction.values[0];
    const modal = new ModalBuilder().setCustomId(`panel_mod_sticky_create:${chId}`).setTitle('Nova Mensagem Fixa (Sticky)');
    modal.addComponents(
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('title').setLabel('Título').setStyle(TextInputStyle.Short).setRequired(true)),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('content').setLabel('Mensagem').setStyle(TextInputStyle.Paragraph).setRequired(true)),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('image_url').setLabel('URL da Imagem (opcional)').setStyle(TextInputStyle.Short).setRequired(false))
    );
    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && customId.startsWith('panel_mod_sticky_create:')) {
    const chId = customId.split(':')[1];
    const title = interaction.fields.getTextInputValue('title').trim();
    const content = interaction.fields.getTextInputValue('content').trim();
    const imageUrl = interaction.fields.getTextInputValue('image_url').trim() || null;
    if (typeof emojis.learnFromText === 'function') emojis.learnFromText(`${title} ${content}`);

    const list = getStickyMessages().filter((s) => s.channelId !== chId);
    const item = { id: generateId('ST'), channelId: chId, title, content, imageUrl, lastMessageId: null, enabled: true };
    list.push(item);
    saveStickyMessages(list);

    const ch = await interaction.client.channels.fetch(chId).catch(() => null);
    if (ch) await refreshStickyInChannel(ch, item.id);

    await interaction.reply(buildV2Payload(buildStickyItemManageView(item.id), { ephemeral: true }));
    return true;
  }

  if (interaction.isStringSelectMenu() && customId === 'panel_mod_sticky_manage') {
    await interaction.update(buildV2UpdatePayload(buildStickyItemManageView(interaction.values[0])));
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_mod_sticky_post:')) {
    const id = customId.split(':')[1];
    const item = getStickyMessages().find((s) => s.id === id);
    if (!item) return true;
    const ch = await interaction.client.channels.fetch(item.channelId).catch(() => null);
    if (ch) await refreshStickyInChannel(ch, item.id);
    await interaction.reply(buildStatusPayload({ type: 'success', title: `${UI_EMOJI.ok} Sticky Atualizada`, message: `Reenviada em <#${item.channelId}>.`, ephemeral: true }));
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_mod_sticky_edit:')) {
    const id = customId.split(':')[1];
    const item = getStickyMessages().find((s) => s.id === id);
    if (!item) return true;
    const modal = new ModalBuilder().setCustomId(`panel_mod_sticky_update:${id}`).setTitle('Editar Sticky Message');
    modal.addComponents(
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('title').setLabel('Título').setValue(item.title).setStyle(TextInputStyle.Short).setRequired(true)),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('content').setLabel('Mensagem').setValue(item.content).setStyle(TextInputStyle.Paragraph).setRequired(true)),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('image_url').setLabel('URL da Imagem (opcional)').setValue(item.imageUrl || '').setStyle(TextInputStyle.Short).setRequired(false))
    );
    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && customId.startsWith('panel_mod_sticky_update:')) {
    const id = customId.split(':')[1];
    const list = getStickyMessages();
    const item = list.find((s) => s.id === id);
    if (!item) return true;
    item.title = interaction.fields.getTextInputValue('title').trim();
    item.content = interaction.fields.getTextInputValue('content').trim();
    item.imageUrl = interaction.fields.getTextInputValue('image_url').trim() || null;
    if (typeof emojis.learnFromText === 'function') emojis.learnFromText(`${item.title} ${item.content}`);
    saveStickyMessages(list);
    await interaction.reply(buildV2Payload(buildStickyItemManageView(item.id), { ephemeral: true }));
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_mod_sticky_toggle:')) {
    const id = customId.split(':')[1];
    const list = getStickyMessages();
    const item = list.find((s) => s.id === id);
    if (item) {
      item.enabled = !item.enabled;
      saveStickyMessages(list);
    }
    await interaction.update(buildV2UpdatePayload(buildStickyItemManageView(id)));
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_mod_sticky_del:')) {
    const id = customId.split(':')[1];
    saveStickyMessages(getStickyMessages().filter((s) => s.id !== id));
    await interaction.update(buildV2UpdatePayload(buildModAutoMsgView()));
    return true;
  }

  // ---- DELETAR CATEGORIAS E CANAIS (COM CONFIRMAÇÃO EM 2 ETAPAS) ----
  if (interaction.isChannelSelectMenu() && customId === 'panel_mod_del_pick_cat') {
    const catId = interaction.values[0];
    const cat = await interaction.guild.channels.fetch(catId).catch(() => null);
    if (!cat || cat.type !== ChannelType.GuildCategory) {
      await interaction.reply(buildStatusPayload({ type: 'danger', title: `${UI_EMOJI.error} Categoria Inválida`, message: 'Categoria não encontrada.', ephemeral: true }));
      return true;
    }

    const children = interaction.guild.channels.cache.filter((c) => c.parentId === cat.id);
    const childList = children.size
      ? children
          .first(10)
          .map((c) => `-# • <#${c.id}> (\`${c.name}\`)`)
          .join('\n') + (children.size > 10 ? `\n-# ... e mais ${children.size - 10} canal(is)` : '')
      : '-# Nenhum canal dentro desta categoria.';

    const container = createContainer({
      color: theme.colors.danger,
      title: `${UI_EMOJI.warn} Confirmar Exclusão de Categoria`,
      subtitle: `Categoria selecionada: **${cat.name}** (\`${cat.id}\`)`,
      sections: [`**Canais dentro da categoria (${children.size}):**\n${childList}`],
      footer: getOfficialFooter('Escolha abaixo o modo de exclusão'),
    });

    await interaction.update(
      buildV2UpdatePayload(
        withOutsideRows(
          container,
          pairRows([
            makeButton({ customId: `panel_mod_del_cat_only:${cat.id}`, label: 'Excluir Só Categoria', emoji: UI_EMOJI.warn, style: ButtonStyle.Secondary }),
            makeButton({ customId: `panel_mod_del_cat_all:${cat.id}`, label: `Excluir Tudo (${children.size + 1})`, emoji: UI_EMOJI.error, style: ButtonStyle.Danger }),
            makeBackButton('panel_mod_view:delete', 'Cancelar'),
          ])
        )
      )
    );
    return true;
  }

  if (interaction.isButton() && (customId.startsWith('panel_mod_del_cat_only:') || customId.startsWith('panel_mod_del_cat_all:'))) {
    const deleteAll = customId.startsWith('panel_mod_del_cat_all:');
    const catId = customId.split(':')[1];
    await interaction.reply(buildLoadingPayload(deleteAll ? 'Excluindo categoria e todos os canais...' : 'Excluindo categoria...'));

    try {
      const cat = await interaction.guild.channels.fetch(catId).catch(() => null);
      if (!cat) throw new Error('Categoria não encontrada.');
      const catName = cat.name;
      let removedChannels = 0;

      if (deleteAll) {
        const children = [...interaction.guild.channels.cache.filter((c) => c.parentId === cat.id).values()];
        for (const ch of children) {
          if (ch.id === interaction.channelId) continue; // protege o canal onde o comando está aberto para responder antes
          await ch.delete(`Exclusão em massa da categoria ${catName} por ${interaction.user.tag}`).catch(() => {});
          removedChannels += 1;
        }
      }

      const selfWasInside = deleteAll && interaction.channel?.parentId === cat.id;
      if (!selfWasInside) {
        await cat.delete(`Exclusão de categoria por ${interaction.user.tag}`);
      }

      await interaction.editReply(
        stripFlags(
          buildStatusPayload({
            type: 'success',
            title: `${UI_EMOJI.ok} Exclusão Concluída`,
            message: deleteAll
              ? `Categoria **${catName}** e **${removedChannels}** canal(is) excluídos.${selfWasInside ? '\n-# Este canal atual também pertence à categoria e será removido em 3s.' : ''}`
              : `Categoria **${catName}** excluída (os canais internos foram preservados).`,
            actionRows: selfWasInside ? [] : [new ActionRowBuilder().addComponents(makeBackButton('panel_mod_view:delete'))],
            ephemeral: true,
          })
        )
      );

      if (selfWasInside) {
        setTimeout(async () => {
          await interaction.channel.delete(`Exclusão da categoria ${catName}`).catch(() => {});
          await cat.delete(`Exclusão da categoria ${catName}`).catch(() => {});
        }, 3000);
      }
    } catch (err) {
      await interaction.editReply(
        stripFlags(buildStatusPayload({ type: 'danger', title: `${UI_EMOJI.error} Erro na Exclusão`, message: translateError(err), ephemeral: true }))
      );
    }
    return true;
  }

  if (interaction.isChannelSelectMenu() && customId === 'panel_mod_del_pick_chs') {
    const token = generateId('DEL');
    const channelIds = [...interaction.values];
    pendingChannelDeletes.set(token, { userId: interaction.user.id, channelIds, createdAt: Date.now() });

    // Limpa tokens expirados (> 10 min)
    for (const [k, v] of pendingChannelDeletes.entries()) {
      if (Date.now() - v.createdAt > 10 * 60 * 1000) pendingChannelDeletes.delete(k);
    }

    const lines = channelIds.map((id) => `-# • <#${id}> (\`${id}\`)`).join('\n');
    const container = createContainer({
      color: theme.colors.danger,
      title: `${UI_EMOJI.warn} Confirmar Exclusão de Canais`,
      subtitle: `Você selecionou **${channelIds.length}** canal(is) para apagar permanentemente.`,
      sections: [`**Canais selecionados:**\n${lines}`],
      footer: getOfficialFooter('Essa ação não pode ser desfeita'),
    });

    await interaction.update(
      buildV2UpdatePayload(
        withOutsideRows(
          container,
          pairRows([
            makeButton({ customId: `panel_mod_del_chs_exec:${token}`, label: `Confirmar Exclusão (${channelIds.length})`, emoji: UI_EMOJI.error, style: ButtonStyle.Danger }),
            makeBackButton('panel_mod_view:delete', 'Cancelar'),
          ])
        )
      )
    );
    return true;
  }

  if (interaction.isButton() && customId.startsWith('panel_mod_del_chs_exec:')) {
    const token = customId.split(':')[1];
    const pending = pendingChannelDeletes.get(token);
    if (!pending || pending.userId !== interaction.user.id) {
      await interaction.reply(
        buildStatusPayload({ type: 'warning', title: `${UI_EMOJI.warn} Sessão Expirada`, message: 'Selecione os canais novamente.', ephemeral: true })
      );
      return true;
    }

    pendingChannelDeletes.delete(token);
    await interaction.reply(buildLoadingPayload(`Excluindo ${pending.channelIds.length} canal(is)...`));

    let count = 0;
    let includesSelf = false;
    for (const chId of pending.channelIds) {
      if (chId === interaction.channelId) {
        includesSelf = true;
        continue;
      }
      const ch = await interaction.guild.channels.fetch(chId).catch(() => null);
      if (ch) {
        await ch.delete(`Exclusão pelo painel Moderador por ${interaction.user.tag}`).catch(() => {});
        count += 1;
      }
    }

    await interaction.editReply(
      stripFlags(
        buildStatusPayload({
          type: 'success',
          title: `${UI_EMOJI.ok} Canais Excluídos`,
          message: `**${count}** canal(is) excluído(s) com sucesso.${includesSelf ? '\n-# O canal atual também foi marcado e será removido em 3s.' : ''}`,
          actionRows: includesSelf ? [] : [new ActionRowBuilder().addComponents(makeBackButton('panel_mod_view:delete'))],
          ephemeral: true,
        })
      )
    );

    if (includesSelf) {
      setTimeout(() => {
        interaction.channel.delete(`Exclusão pelo painel Moderador por ${interaction.user.tag}`).catch(() => {});
      }, 3000);
    }
    return true;
  }

  return false;
}

module.exports = {
  MOD_LOG_CHANNEL_DEFS,
  getModConfig,
  startModSchedulers,
  stopModSchedulers,
  handleGuildMemberAdd,
  handleGuildMemberRemove,
  handleGuildMemberUpdate,
  handleGuildBanAdd,
  handleGuildBanRemove,
  handleMessageCreate,
  handleMessageDelete,
  buildModHomeView,
  handleModInteraction,
};