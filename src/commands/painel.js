const { SlashCommandBuilder } = require('discord.js');
const { ensureAdmin } = require('../utils/permissions');
const {
  buildV2Payload,
  buildLoadingPayload,
  stripFlags,
} = require('../ui/containerHelper');
const { buildHomeViewAsync } = require('../handlers/panelHandler');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('painel')
    .setDescription('Abre o painel administrativo completo (Gateways, Produtos, Estoque, Cupons, Tickets e Regras).'),

  async execute(interaction) {
    if (!(await ensureAdmin(interaction))) return;

    await interaction.reply(buildLoadingPayload('Carregando dashboard...', true));
    const view = await buildHomeViewAsync(interaction.guild);
    await interaction.editReply(stripFlags(buildV2Payload(view, { ephemeral: true })));
  },
};