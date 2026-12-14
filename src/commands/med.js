const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const { ensureStaff } = require('../utils/permissions');
const { buildV2Payload, buildStatusPayload } = require('../ui/containerHelper');
const { translateError } = require('../utils/errorTranslator');
const medDefense = require('../modules/medDefense');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('med')
    .setDescription('Gera ou reverte pacotes de provas para Defesa de MED.')
    .addSubcommand((sub) =>
      sub
        .setName('gerar')
        .setDescription('Gera o pacote completo de provas (HTML pronto p/ PDF + TXT + Transcripts).')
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
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('reverter')
        .setDescription('Reverte um MED registrado por engano e desbloqueia o cliente.')
        .addStringOption((opt) =>
          opt.setName('identificador').setDescription('ID do MED (MED-...) ou ID do Pedido (PED-...)').setRequired(true)
        )
    ),

  async execute(interaction) {
    if (!(await ensureStaff(interaction))) return;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const sub = interaction.options.getSubcommand();

    try {
      if (sub === 'reverter') {
        const identificador = interaction.options.getString('identificador', true);
        const reverted = medDefense.revertMedCase(identificador, interaction.user.id);

        return interaction.editReply(
          buildStatusPayload({
            type: 'success',
            title: 'MED Revertido',
            message: `Registro \`${reverted.medId}\` removido, pedido \`${reverted.orderId}\` restaurado para \`${reverted.restoredStatus}\` e bloqueios de <@${reverted.discordId}> limpos.`,
            ephemeral: true,
          })
        );
      }

      const pedido = interaction.options.getString('pedido', true);
      const protocolo = interaction.options.getString('protocolo') || '';
      const motivo = interaction.options.getString('motivo') || 'Contestacao Pix / MED';
      const autoBlacklist = interaction.options.getBoolean('blacklist_automatica') ?? true;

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
          title: 'Erro no Comando MED',
          message: translateError(err),
          ephemeral: true,
        })
      );
    }
  },
};