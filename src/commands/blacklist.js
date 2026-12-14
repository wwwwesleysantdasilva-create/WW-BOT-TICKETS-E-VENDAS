const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const { ensureStaff } = require('../utils/permissions');
const theme = require('../ui/theme');
const { createContainer, buildV2Payload, buildStatusPayload } = require('../ui/containerHelper');
const dataCross = require('../modules/dataCross');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('blacklist')
    .setDescription('Gerencia a blacklist antifraude por Discord ID, CPF/CNPJ ou E-mail.')
    .addSubcommand((sub) =>
      sub
        .setName('adicionar')
        .setDescription('Adiciona uma entidade na blacklist.')
        .addStringOption((opt) =>
          opt
            .setName('tipo')
            .setDescription('Tipo do identificador')
            .setRequired(true)
            .addChoices(
              { name: 'Discord ID', value: 'DISCORD_ID' },
              { name: 'CPF / CNPJ', value: 'DOCUMENT' },
              { name: 'E-mail', value: 'EMAIL' }
            )
        )
        .addStringOption((opt) => opt.setName('valor').setDescription('ID, CPF/CNPJ ou E-mail').setRequired(true))
        .addStringOption((opt) => opt.setName('motivo').setDescription('Motivo do bloqueio').setRequired(true))
    )
    .addSubcommand((sub) =>
      sub
        .setName('remover')
        .setDescription('Remove uma entidade da blacklist.')
        .addStringOption((opt) =>
          opt
            .setName('tipo')
            .setDescription('Tipo do identificador')
            .setRequired(true)
            .addChoices(
              { name: 'Discord ID', value: 'DISCORD_ID' },
              { name: 'CPF / CNPJ', value: 'DOCUMENT' },
              { name: 'E-mail', value: 'EMAIL' }
            )
        )
        .addStringOption((opt) => opt.setName('valor').setDescription('ID, CPF/CNPJ ou E-mail').setRequired(true))
    )
    .addSubcommand((sub) => sub.setName('listar').setDescription('Lista os registros mais recentes da blacklist.')),

  async execute(interaction) {
    if (!(await ensureStaff(interaction))) return;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const sub = interaction.options.getSubcommand();

    if (sub === 'adicionar') {
      const type = interaction.options.getString('tipo', true);
      const value = interaction.options.getString('valor', true);
      const reason = interaction.options.getString('motivo', true);

      dataCross.addToBlacklist({ type, value, reason, addedBy: interaction.user.id });
      return interaction.editReply(
        buildStatusPayload({
          type: 'danger',
          title: 'Adicionado a Blacklist',
          message: `**Tipo:** \`${type}\`\n**Valor:** \`${value}\`\n**Motivo:** \`${reason}\``,
          ephemeral: true,
        })
      );
    }

    if (sub === 'remover') {
      const type = interaction.options.getString('tipo', true);
      const value = interaction.options.getString('valor', true);
      const removed = dataCross.removeFromBlacklist({ type, value, actorId: interaction.user.id });
      return interaction.editReply(
        buildStatusPayload({
          type: removed ? 'success' : 'warning',
          title: removed ? 'Removido da Blacklist' : 'Registro Nao Encontrado',
          message: removed ? `\`${type}: ${value}\` removido com sucesso.` : `Nenhum registro encontrado para \`${type}: ${value}\`.`,
          ephemeral: true,
        })
      );
    }

    const rows = dataCross.listBlacklist(20);
    const lines = rows.length
      ? rows
          .map(
            (r) =>
              `- \`${r.type}\` **${r.value}** — ${r.reason} (\`${theme.formatDateBR(r.created_at)}\`)`
          )
          .join('\n')
      : '`A blacklist esta vazia.`';

    const container = createContainer({
      color: theme.colors.danger,
      title: `Blacklist Antifraude (${rows.length})`,
      sections: [lines],
    });
    return interaction.editReply(buildV2Payload(container, { ephemeral: true }));
  },
};
