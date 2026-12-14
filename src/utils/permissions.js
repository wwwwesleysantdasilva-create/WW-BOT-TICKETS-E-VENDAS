const { PermissionFlagsBits } = require('discord.js');
const { getSettingJson } = require('../database/db');
const { buildStatusPayload } = require('../ui/containerHelper');

function isAdmin(member) {
  if (!member) return false;
  if (member.permissions?.has(PermissionFlagsBits.Administrator)) return true;
  const adminRoleIds = getSettingJson('admin_role_ids', []);
  return adminRoleIds.some((id) => member.roles?.cache?.has(id));
}

function isStaff(member) {
  if (!member) return false;
  if (isAdmin(member)) return true;
  const staffRoleIds = getSettingJson('staff_role_ids', []);
  return staffRoleIds.some((id) => member.roles?.cache?.has(id));
}

async function ensureAdmin(interaction) {
  if (isAdmin(interaction.member)) return true;
  const payload = buildStatusPayload({
    type: 'danger',
    title: 'Acesso Negado',
    message: 'Voce precisa de permissao de **Administrador** para executar esta acao.',
    ephemeral: true,
  });
  if (interaction.replied || interaction.deferred) {
    await interaction.followUp(payload).catch(() => {});
  } else {
    await interaction.reply(payload).catch(() => {});
  }
  return false;
}

async function ensureStaff(interaction) {
  if (isStaff(interaction.member)) return true;
  const payload = buildStatusPayload({
    type: 'danger',
    title: 'Acesso Restrito',
    message: 'Esta acao e exclusiva para membros da **Equipe / Staff**.',
    ephemeral: true,
  });
  if (interaction.replied || interaction.deferred) {
    await interaction.followUp(payload).catch(() => {});
  } else {
    await interaction.reply(payload).catch(() => {});
  }
  return false;
}

module.exports = {
  isAdmin,
  isStaff,
  ensureAdmin,
  ensureStaff,
};
