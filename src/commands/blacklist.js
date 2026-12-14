const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const { ensureStaff } = require('../utils/permissions');
const theme = require('../ui/theme');
const { createContainer, buildV2Payload, buildStatusPayload } = require('../ui/containerHelper');
const { translateError } = require('../utils/errorTranslator');
const dataCross = require('../modules/dataCross');

function resolveBlacklistTarget(user, rawIdentifier) {
  if (user) {
    return {
      type: 'DISCORD_ID',
      value: user.id,
      display: `<@${user.id}> (\`${user.id}\`)`,
    };
  }

  const clean = String(rawIdentifier || '').trim();
  if (!clean) return null;

  if (clean.includes('@')) {
    return {
      type: 'EMAIL',
      value: clean.toLowerCase(),
      display: `\`${clean.toLowerCase()}\``,
    };
  }

  if (/^\d{17,20}$/.test(clean)) {
    return {
      type: 'DISCORD_ID',
      value: clean,
      display: `<@${clean}> (\`${clean}\`)`,
    };
  }

  return {
    type: 'DOCUMENT',
    value: clean,
    display: `\`${clean}\``,
  };
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('blacklist')
    .setDescription('Gerencia a blacklist antifraude por membro do Discord, CPF/CNPJ ou E-mail.')
    .addSubcommand((sub) =>
      sub
        .setName('adicionar')
        .setDescription('Adiciona um usuario, CPF/CNPJ ou E-mail na blacklist.')
        .addStringOption((opt) => opt.setName('motivo').setDescription('Motivo do bloqueio').setRequired(true))
        .addUserOption((opt) => opt.setName('usuario').setDescription('Selecione o membro do Discord').setRequired(false))
        .addStringOption((opt) =>
          opt.setName('identificador').setDescription('Ou informe CPF/CNPJ ou E-mail').setRequired(false)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('remover')
        .setDescription('Remove um usuario, CPF/CNPJ ou E-mail da blacklist.')
        .addUserOption((opt) => opt.setName('usuario').setDescription('Selecione o membro do Discord').setRequired(false))
        .addStringOption((opt) =>
          opt.setName('identificador').setDescription('Ou informe CPF/CNPJ ou E-mail').setRequired(false)
        )
    )
    .addSubcommand((sub) => sub.setName('listar').setDescription('Lista os registros mais recentes da blacklist.')),

  async execute(interaction) {
    if (!(await ensureStaff(interaction))) return;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const sub = interaction.options.getSubcommand();

    try {
      if (sub === 'adicionar') {
        const reason = interaction.options.getString('motivo', true);
        const user = interaction.options.getUser('usuario');
        const identifier = interaction.options.getString('identificador');
        const target = resolveBlacklistTarget(user, identifier);

        if (!target) {
          return interaction.editReply(
            buildStatusPayload({
              type: 'warning',
              title: 'Parametro Ausente',
              message: 'Selecione um `usuario` no Discord ou informe um `identificador` (CPF/CNPJ ou E-mail).',
              ephemeral: true,
            })
          );
        }

        dataCross.addToBlacklist({
          type: target.type,
          value: target.value,
          reason,
          addedBy: interaction.user.id,
        });

        return interaction.editReply(
          buildStatusPayload({
            type: 'danger',
            title: 'Adicionado a Blacklist',
            message: `**Tipo:** \`${target.type}\`\n**Alvo:** ${target.display}\n**Motivo:** \`${reason}\``,
            ephemeral: true,
          })
        );
      }

      if (sub === 'remover') {
        const user = interaction.options.getUser('usuario');
        const identifier = interaction.options.getString('identificador');
        const target = resolveBlacklistTarget(user, identifier);

        if (!target) {
          return interaction.editReply(
            buildStatusPayload({
              type: 'warning',
              title: 'Parametro Ausente',
              message: 'Selecione um `usuario` no Discord ou informe um `identificador` (CPF/CNPJ ou E-mail).',
              ephemeral: true,
            })
          );
        }

        const removed = dataCross.removeFromBlacklist({
          type: target.type,
          value: target.value,
          actorId: interaction.user.id,
        });

        return interaction.editReply(
          buildStatusPayload({
            type: removed ? 'success' : 'warning',
            title: removed ? 'Removido da Blacklist' : 'Registro Nao Encontrado',
            message: removed
              ? `${target.display} removido da blacklist com sucesso.`
              : `Nenhum registro encontrado para ${target.display}.`,
            ephemeral: true,
          })
        );
      }

      const rows = dataCross.listBlacklist(20);
      const lines = rows.length
        ? rows
            .map((r) => {
              const label = r.type === 'DISCORD_ID' ? `<@${r.value}> (\`${r.value}\`)` : `**${r.value}**`;
              return `- \`${r.type}\` ${label} — ${r.reason} (\`${theme.formatDateBR(r.created_at)}\`)`;
            })
            .join('\n')
        : '`A blacklist esta vazia.`';

      const container = createContainer({
        color: rows.length ? theme.colors.danger : null,
        title: `Blacklist Antifraude (${rows.length})`,
        sections: [lines],
      });
      return interaction.editReply(buildV2Payload(container, { ephemeral: true }));
    } catch (err) {
      return interaction.editReply(
        buildStatusPayload({
          type: 'danger',
          title: 'Erro na Blacklist',
          message: translateError(err),
          ephemeral: true,
        })
      );
    }
  },
};