const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const { ensureStaff } = require('../utils/permissions');
const theme = require('../ui/theme');
const { createContainer, buildV2Payload, buildStatusPayload } = require('../ui/containerHelper');
const dataCross = require('../modules/dataCross');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('buscar_pix')
    .setDescription('Busca transacoes Pix por TxID, EndToEndId, CPF/CNPJ, nome do pagador, e-mail ou pedido.')
    .addStringOption((opt) =>
      opt.setName('termo').setDescription('TxID, EndToEndId, CPF/CNPJ, nome ou Order ID').setRequired(true)
    ),

  async execute(interaction) {
    if (!(await ensureStaff(interaction))) return;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const termo = interaction.options.getString('termo', true);
    const results = dataCross.searchPixTransactions(termo, 10);

    if (results.length === 0) {
      return interaction.editReply(
        buildStatusPayload({
          type: 'neutral',
          title: 'Busca Pix — Sem Resultados',
          message: `Nenhuma transacao encontrada para \`${termo}\`.`,
          ephemeral: true,
        })
      );
    }

    const lines = results
      .map(
        (o) =>
          `- \`${o.order_id}\` | **${o.status}** | \`${theme.formatCurrency(o.amount_net_cents)}\` | Cliente: <@${o.discord_id}>\n  Pagador: \`${o.payer_name || 'N/A'}\` | Doc: \`${o.payer_document || 'N/A'}\` | TxID: \`${o.txid || 'N/A'}\` | E2E: \`${o.end_to_end_id || 'N/A'}\``
      )
      .join('\n');

    const container = createContainer({
      color: theme.colors.primary,
      title: `Resultados da Busca Pix (${results.length})`,
      sections: [lines],
      footer: `Termo pesquisado: ${termo}`,
    });

    return interaction.editReply(buildV2Payload(container, { ephemeral: true }));
  },
};
