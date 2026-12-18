const { ChannelType, PermissionFlagsBits } = require('discord.js');
const { getSetting, getSettingJson, setSetting } = require('../database/db');

const AUTO_LOG_CHANNELS = {
  log_telegram_access_channel_id: {
    name: '♻️・acessos-telegram',
    topic: 'Logs automáticas de acesso e resgate de links nos grupos do Telegram.',
  },
  log_gen_learning_channel_id: {
    name: '🧠・aprendizado-ia',
    topic: 'Aprovação de lições aprendidas, revisão diária e comandos da Gen (!ensinar, !licoes, !remover, !revisar).',
  },
  log_gen_mod_channel_id: {
    name: '🛡️・logs-ia',
    topic: 'Logs de moderação de feedbacks, castigos e ações automáticas da Gen.',
  },
};

const EXISTING_LOG_SETTING_KEYS = [
  'log_sales_channel_id',
  'log_tickets_channel_id',
  'log_med_channel_id',
  'log_security_channel_id',
  'log_stock_channel_id',
  'log_ratings_channel_id',
];

function normalizeName(str = '') {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/gi, '')
    .toLowerCase();
}

function getTeamRoleIds() {
  const staff = getSettingJson('staff_role_ids', []);
  const admin = getSettingJson('admin_role_ids', []);
  const envStaff = String(process.env.STAFF_ROLE_ID || '').trim();
  const list = [...(Array.isArray(staff) ? staff : []), ...(Array.isArray(admin) ? admin : [])];
  if (envStaff) list.push(envStaff);
  return [...new Set(list.filter(Boolean).map(String))];
}

function buildPrivateOverwrites(guild, extraUserIds = []) {
  const overwrites = [
    {
      id: guild.id,
      deny: [PermissionFlagsBits.ViewChannel],
    },
  ];

  const botAllow = [
    PermissionFlagsBits.ViewChannel,
    PermissionFlagsBits.SendMessages,
    PermissionFlagsBits.ReadMessageHistory,
    PermissionFlagsBits.EmbedLinks,
    PermissionFlagsBits.AttachFiles,
    PermissionFlagsBits.ManageMessages,
  ];

  const teamAllow = [
    PermissionFlagsBits.ViewChannel,
    PermissionFlagsBits.SendMessages,
    PermissionFlagsBits.ReadMessageHistory,
    PermissionFlagsBits.EmbedLinks,
    PermissionFlagsBits.AttachFiles,
  ];

  const meId = guild.members?.me?.id || guild.client?.user?.id;
  if (meId) {
    overwrites.push({ id: meId, allow: botAllow });
  }

  for (const uid of extraUserIds.filter(Boolean).map(String)) {
    if (uid === meId) continue;
    overwrites.push({ id: uid, allow: botAllow });
  }

  for (const roleId of getTeamRoleIds()) {
    if (guild.roles?.cache?.has(roleId)) {
      overwrites.push({ id: roleId, allow: teamAllow });
    }
  }

  return overwrites;
}

async function resolveLogsCategory(guild, extraUserIds = []) {
  for (const key of EXISTING_LOG_SETTING_KEYS) {
    const chId = String(getSetting(key, '') || '').trim();
    if (!chId) continue;
    const ch = await guild.channels.fetch(chId).catch(() => null);
    if (ch?.parentId) {
      return ch.parentId;
    }
  }

  const allChannels = await guild.channels.fetch().catch(() => null);
  if (allChannels) {
    const existingCat = allChannels.find(
      (c) =>
        c &&
        c.type === ChannelType.GuildCategory &&
        /(logs|auditoria|registro)/i.test(normalizeName(c.name))
    );
    if (existingCat) return existingCat.id;
  }

  try {
    const createdCat = await guild.channels.create({
      name: '📁・LOGS & AUDITORIA',
      type: ChannelType.GuildCategory,
      permissionOverwrites: buildPrivateOverwrites(guild, extraUserIds),
      reason: 'Categoria automática de logs do WW BOT',
    });
    console.log(`[LOG-CHANNELS] Categoria criada automaticamente: ${createdCat.name} (${createdCat.id})`);
    return createdCat.id;
  } catch (err) {
    console.warn('[LOG-CHANNELS] Não foi possível criar categoria de logs:', err.message);
    return null;
  }
}

async function grantUsersOnChannel(channel, extraUserIds = []) {
  if (!channel || !Array.isArray(extraUserIds) || extraUserIds.length === 0) return;
  for (const uid of extraUserIds.filter(Boolean).map(String)) {
    await channel.permissionOverwrites
      .edit(uid, {
        ViewChannel: true,
        SendMessages: true,
        ReadMessageHistory: true,
        EmbedLinks: true,
        AttachFiles: true,
        ManageMessages: true,
      })
      .catch(() => {});
  }
}

async function ensureLogChannel(client, settingKey, { guild = null, extraUserIds = [] } = {}) {
  if (!client) return null;
  const spec = AUTO_LOG_CHANNELS[settingKey];
  if (!spec) return null;

  const targetGuild = guild || client.guilds?.cache?.first() || null;
  if (!targetGuild) return null;

  const savedId = String(getSetting(settingKey, '') || '').trim();
  if (savedId) {
    const existing = await targetGuild.channels.fetch(savedId).catch(() => null);
    if (existing && existing.isTextBased()) {
      await grantUsersOnChannel(existing, extraUserIds);
      return existing;
    }
  }

  const categoryId = await resolveLogsCategory(targetGuild, extraUserIds);
  const allChannels = await targetGuild.channels.fetch().catch(() => null);
  const wantedNorm = normalizeName(spec.name);

  if (allChannels) {
    const matched = allChannels.find(
      (c) =>
        c &&
        c.type === ChannelType.GuildText &&
        normalizeName(c.name) === wantedNorm &&
        (!categoryId || c.parentId === categoryId)
    );
    if (matched) {
      setSetting(settingKey, matched.id);
      await grantUsersOnChannel(matched, extraUserIds);
      return matched;
    }
  }

  try {
    const created = await targetGuild.channels.create({
      name: spec.name,
      type: ChannelType.GuildText,
      parent: categoryId || undefined,
      topic: spec.topic,
      permissionOverwrites: buildPrivateOverwrites(targetGuild, extraUserIds),
      reason: `Canal de log automático criado pelo WW BOT (${settingKey})`,
    });

    setSetting(settingKey, created.id);
    console.log(`[LOG-CHANNELS] Canal criado automaticamente: #${created.name} (${created.id})`);
    return created;
  } catch (err) {
    console.error(`[LOG-CHANNELS] Falha ao criar canal ${spec.name}:`, err.message);
    return null;
  }
}

async function ensureAllAutoLogChannels(client, { extraUserIds = [] } = {}) {
  const result = {};
  for (const key of Object.keys(AUTO_LOG_CHANNELS)) {
    result[key] = await ensureLogChannel(client, key, { extraUserIds });
  }
  return result;
}

async function grantBotAccessToAutoLogChannels(client, botUserId) {
  if (!client || !botUserId) return;
  for (const key of Object.keys(AUTO_LOG_CHANNELS)) {
    await ensureLogChannel(client, key, { extraUserIds: [String(botUserId)] }).catch(() => {});
  }
}

module.exports = {
  AUTO_LOG_CHANNELS,
  ensureLogChannel,
  ensureAllAutoLogChannels,
  grantBotAccessToAutoLogChannels,
};