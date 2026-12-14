const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const { ensureStaff } = require('../utils/permissions');
const { buildV2Payload, buildStatusPayload } = require('../ui/containerHelper');
const { translateError } = require('../utils/errorTranslator');
const dataCross = require('../modules/dataCross');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('dossie')
    .setDescription('Cruza todos os dados de um cliente (compras, contas alt, Pix, tickets e risco).')
    .addUserOption((opt) => opt.setName('usuario').setDescription('Selecione o usuario no Discord').setRequired(false))
    .addStringOption((opt) =>
      opt.setName('busca').setDescription('Ou busque por CPF/CNPJ, E-mail, Pedido, TxID ou EndToEndId').setRequired(false)
    ),

  async execute(interaction) {
    if (!(await ensureStaff(interaction))) return;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    try {
      const targetUser = interaction.options.getUser('usuario');
      const query = targetUser ? targetUser.id : interaction.options.getString('busca');

      if (!query) {
        return interaction.editReply(
          buildStatusPayload({
            type: 'warning',
            title: 'Parametro Ausente',
            message: 'Selecione um `usuario` ou informe um termo em `busca` (CPF/CNPJ, e-mail, Pedido, TxID ou EndToEndId).',
            ephemeral: true,
          })
        );
      }

      if (targetUser) {
        const member = await interaction.guild?.members.fetch(targetUser.id).catch(() => null);
        dataCross.upsertDiscordUser(targetUser, member);
      }

      const dossier = dataCross.buildDossierData(query);
      if (!dossier) {
        return interaction.editReply(
          buildStatusPayload({
            type: 'neutral',
            title: 'Nenhum Registro Encontrado',
            message: `Nao foram encontrados registros vinculados a \`${query}\`.`,
            ephemeral: true,
          })
        );
      }

      return interaction.editReply(buildV2Payload(dataCross.formatDossierContainer(dossier), { ephemeral: true }));
    } catch (err) {
      return interaction.editReply(
        buildStatusPayload({
          type: 'danger',
          title: 'Erro ao Consultar Dossie',
          message: translateError(err),
          ephemeral: true,
        })
      );
    }
  },
};