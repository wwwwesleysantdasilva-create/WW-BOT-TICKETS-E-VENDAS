const { SlashCommandBuilder } = require('discord.js');
const { ensureAdmin } = require('../utils/permissions');
const { buildV2Payload } = require('../ui/containerHelper');
const { buildHomeView } = require('../handlers/panelHandler');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('painel')
    .setDescription('Abre o painel administrativo completo (Gateways, Produtos, Estoque, Cupons, Tickets e Regras).'),

  async execute(interaction) {
    if (!(await ensureAdmin(interaction))) return;
    await interaction.reply(buildV2Payload(buildHomeView(), { ephemeral: true }));
  },
};
