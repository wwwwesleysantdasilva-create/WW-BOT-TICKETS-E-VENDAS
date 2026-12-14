const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const { ensureStaff } = require('../utils/permissions');
const { getDb } = require('../database/db');
const theme = require('../ui/theme');
const { createContainer, buildV2Payload, buildStatusPayload } = require('../ui/containerHelper');
const { translateError } = require('../utils/errorTranslator');
const dataCross = require('../modules/dataCross');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('buscar_pix')
    .setDescription('Busca transacoes Pix por cliente, TxID, EndToEndId, CPF/CNPJ, nome ou pedido.')
    .addUserOption((opt) =>
      opt.setName('usuario').setDescription('Selecione o cliente no Discord').setRequired(false)
    )
    .addStringOption((opt) =>
      opt.setName('termo').setDescription('Ou busque por TxID, EndToEndId, CPF/CNPJ, nome ou Order ID').setRequired(false)
    ),

  async execute(interaction) {
    if (!(await ensureStaff(interaction))) return;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    try {
      const targetUser = interaction.options.getUser('usuario');
      const termo = interaction.options.getString('termo');

      if (!targetUser && !termo) {
        return interaction.editReply(
          buildStatusPayload({
            type: 'warning',
            title: 'Parametro Ausente',
            message: 'Selecione um `usuario` ou digite um `termo` (TxID, EndToEndId, CPF/CNPJ, nome ou Order ID).',
            ephemeral: true,
          })
        );
      }

      const results = targetUser
        ? getDb()
            .prepare(
              `SELECT o.*, p.name AS product_name, v.name AS variation_name
               FROM orders o
               LEFT JOIN products p ON p.id = o.product_id
               LEFT JOIN product_variations v ON v.id = o.variation_id
               WHERE o.discord_id = ?
               ORDER BY o.created_at DESC
               LIMIT 10`
            )
            .all(targetUser.id)
        : dataCross.searchPixTransactions(termo, 10);

      const searchLabel = targetUser ? `${targetUser.username} (${targetUser.id})` : termo;

      if (results.length === 0) {
        return interaction.editReply(
          buildStatusPayload({
            type: 'neutral',
            title: 'Busca Pix — Sem Resultados',
            message: `Nenhuma transacao encontrada para \`${searchLabel}\`.`,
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
        color: null,
        title: `Resultados da Busca Pix (${results.length})`,
        sections: [lines],
        footer: `Filtro: ${searchLabel}`,
      });

      return interaction.editReply(buildV2Payload(container, { ephemeral: true }));
    } catch (err) {
      return interaction.editReply(
        buildStatusPayload({
          type: 'danger',
          title: 'Erro na Busca Pix',
          message: translateError(err),
          ephemeral: true,
        })
      );
    }
  },
};