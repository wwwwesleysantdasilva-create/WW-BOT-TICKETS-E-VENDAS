const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const { ensureStaff } = require('../utils/permissions');
const { buildV2Payload, buildStatusPayload } = require('../ui/containerHelper');
const medDefense = require('../modules/medDefense');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('med')
    .setDescription('Gera o pacote completo de provas (HTML pronto p/ PDF + TXT + Transcripts) para Defesa de MED.')
    .addStringOption((opt) =>
      opt.setName('pedido').setDescription('Order ID, TxID ou EndToEndId da transacao contestada').setRequired(true)
    )
    .addStringOption((opt) =>
      opt.setName('protocolo').setDescription('Numero do protocolo MED informado pelo banco/gateway (opcional)').setRequired(false)
    )
    .addStringOption((opt) =>
      opt.setName('motivo').setDescription('Descricao/motivo da contestacao (opcional)').setRequired(false)
    )
    .addBooleanOption((opt) =>
      opt.setName('blacklist_automatica').setDescription('Bloquear automaticamente ID, CPF e E-mail do comprador? (Padrao: Sim)').setRequired(false)
    ),

  async execute(interaction) {
    if (!(await ensureStaff(interaction))) return;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const pedido = interaction.options.getString('pedido', true);
    const protocolo = interaction.options.getString('protocolo') || '';
    const motivo = interaction.options.getString('motivo') || 'Contestacao Pix / MED';
    const autoBlacklist = interaction.options.getBoolean('blacklist_automatica') ?? true;

    try {
      const result = await medDefense.generateMedDefensePackage({
        client: interaction.client,
        orderQuery: pedido,
        protocol: protocolo,
        reason: motivo,
        actorId: interaction.user.id,
        autoBlacklist,
      });

      return interaction.editReply(
        buildV2Payload(result.summaryContainer, { ephemeral: true, files: result.attachments })
      );
    } catch (err) {
      return interaction.editReply(
        buildStatusPayload({
          type: 'danger',
          title: 'Erro ao Gerar Defesa de MED',
          message: err.message,
          ephemeral: true,
        })
      );
    }
  },
};
