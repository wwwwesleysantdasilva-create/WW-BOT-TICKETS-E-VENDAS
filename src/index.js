const fs = require('fs');
const path = require('path');
const {
  Client,
  Collection,
  GatewayIntentBits,
  Partials,
  Events,
  ModalBuilder,
  ActionRowBuilder,
  TextInputBuilder,
  TextInputStyle,
} = require('discord.js');

const { validateEnv, ensureStorageDirectories, env } = require('./config/env');
const { initDatabase, closeDatabase } = require('./database/db');
const { deploySlashCommands } = require('./deploy-commands');
const { startWebhookServer, stopWebhookServer } = require('./server/webhookServer');
const { startPaymentPoller, stopPaymentPoller } = require('./jobs/paymentPoller');
const { startTicketInactivityJob, stopTicketInactivityJob } = require('./jobs/ticketInactivity');
const { startAutoBackupJob, stopAutoBackupJob } = require('./jobs/autoBackup');
const emojis = require('./ui/emojis');
const { createContainer, buildV2Payload, buildStatusPayload } = require('./ui/containerHelper');
const { ensureStaff } = require('./utils/permissions');
const { translateError } = require('./utils/errorTranslator');
const { ensureAllAutoLogChannels } = require('./utils/logChannelManager');
const dataCross = require('./modules/dataCross');
const salesService = require('./modules/salesService');
const cartHandler = require('./modules/cartHandler');
const ticketService = require('./modules/ticketService');
const medDefense = require('./modules/medDefense');
const customizerService = require('./modules/customizerService');
const modService = require('./modules/modService');
const telegramService = require('./modules/telegramService');
const { createGenBridge } = require('./modules/gen/genBridge');
const { handlePanelInteraction } = require('./handlers/panelHandler');

validateEnv();
ensureStorageDirectories();
initDatabase();

let genHandle = null;
let genBridge = null;

function buildLoadingPayload(text = 'Carregando...', ephemeral = true) {
  const loadingEmoji = emojis.loading || '<a:loading:1562856824267472906>';
  const container = createContainer({
    color: null,
    sections: [`${loadingEmoji} **${text}**`],
  });
  return buildV2Payload(container, { ephemeral });
}

function stripFlags(payload) {
  if (!payload || typeof payload !== 'object') return payload;
  const { flags: _ignored, ...rest } = payload;
  return rest;
}

const emojiIntent = GatewayIntentBits.GuildExpressions ?? GatewayIntentBits.GuildEmojisAndStickers;

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildModeration,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.DirectMessages,
    ...(emojiIntent ? [emojiIntent] : []),
  ],
  partials: [Partials.Channel, Partials.Message, Partials.User, Partials.GuildMember],
});

client.commands = new Collection();
const commandsDir = path.join(__dirname, 'commands');
for (const file of fs.readdirSync(commandsDir).filter((f) => f.endsWith('.js'))) {
  const cmd = require(path.join(commandsDir, file));
  if (cmd?.data?.name && typeof cmd.execute === 'function') {
    client.commands.set(cmd.data.name, cmd);
  }
}

async function handleQuickDossierInteractions(interaction) {
  const customId = interaction.customId || '';

  if (interaction.isButton() && customId.startsWith('med_quick:')) {
    if (!(await ensureStaff(interaction))) return true;
    const orderId = customId.split(':')[1];
    const modal = new ModalBuilder()
      .setCustomId(`med_quick_modal:${orderId}`)
      .setTitle(`Defesa MED — ${orderId.slice(-8)}`);

    modal.addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('protocol')
          .setLabel('Protocolo do Banco / MED (opcional)')
          .setPlaceholder('Ex: 20261214998877')
          .setStyle(TextInputStyle.Short)
          .setRequired(false)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('reason')
          .setLabel('Motivo da contestacao')
          .setValue('Contestacao Pix / MED aberta pelo pagador')
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('auto_blacklist')
          .setLabel('Aplicar Blacklist automatica? (SIM ou NAO)')
          .setValue('SIM')
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
      )
    );

    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && customId.startsWith('med_quick_modal:')) {
    if (!(await ensureStaff(interaction))) return true;
    const orderId = customId.split(':')[1];
    const protocol = interaction.fields.getTextInputValue('protocol').trim();
    const reason = interaction.fields.getTextInputValue('reason').trim() || 'Contestacao Pix / MED aberta pelo pagador';
    const autoBlacklist = interaction.fields.getTextInputValue('auto_blacklist').trim().toUpperCase() !== 'NAO';

    await interaction.reply(buildLoadingPayload('Gerando pacote de defesa MED...', true));
    try {
      const res = await medDefense.generateMedDefensePackage({
        client: interaction.client,
        orderQuery: orderId,
        protocol,
        reason,
        actorId: interaction.user.id,
        autoBlacklist,
      });
      await interaction.editReply(
        stripFlags(buildV2Payload(res.summaryContainer, { ephemeral: true, files: res.attachments }))
      );
    } catch (err) {
      await interaction.editReply(
        stripFlags(
          buildStatusPayload({ type: 'danger', title: 'Erro na Defesa MED', message: translateError(err), ephemeral: true })
        )
      );
    }
    return true;
  }

  if (interaction.isButton() && customId.startsWith('med_revert:')) {
    if (!(await ensureStaff(interaction))) return true;
    const medId = customId.split(':')[1];
    try {
      const reverted = medDefense.revertMedCase(medId, interaction.user.id);
      const dossier = dataCross.buildDossierData(reverted.discordId);
      await interaction.update({ components: [dataCross.formatDossierContainer(dossier)] });
      await interaction.followUp(
        buildStatusPayload({
          type: 'success',
          title: 'MED Revertido',
          message: `Registro \`${reverted.medId}\` removido, pedido \`${reverted.orderId}\` restaurado para \`${reverted.restoredStatus}\` e bloqueios vinculados limpos.`,
          ephemeral: true,
        })
      );
    } catch (err) {
      await interaction.reply(
        buildStatusPayload({ type: 'danger', title: 'Erro ao Reverter MED', message: translateError(err), ephemeral: true })
      );
    }
    return true;
  }

  if (interaction.isButton() && customId.startsWith('bl_quick_add:')) {
    if (!(await ensureStaff(interaction))) return true;
    const targetId = customId.split(':')[1];
    dataCross.addToBlacklist({
      type: 'DISCORD_ID',
      value: targetId,
      reason: 'Bloqueio rapido via /dossie',
      addedBy: interaction.user.id,
    });
    const dossier = dataCross.buildDossierData(targetId);
    await interaction.update({ components: [dataCross.formatDossierContainer(dossier)] });
    return true;
  }

  if (interaction.isButton() && customId.startsWith('bl_quick_remove:')) {
    if (!(await ensureStaff(interaction))) return true;
    const targetId = customId.split(':')[1];
    dataCross.removeFromBlacklist({ type: 'DISCORD_ID', value: targetId, actorId: interaction.user.id });
    const dossier = dataCross.buildDossierData(targetId);
    await interaction.update({ components: [dataCross.formatDossierContainer(dossier)] });
    return true;
  }

  return false;
}

client.once(Events.ClientReady, async (readyClient) => {
  console.log(`[BOT] Online como ${readyClient.user.tag} (${readyClient.user.id})`);

  customizerService.applySavedBotPresence(readyClient);

  try {
    const syncedCount = await emojis.syncFromClient(readyClient, { force: true });
    console.log(`[EMOJIS] ${syncedCount} emoji(s) sincronizado(s) automaticamente.`);
  } catch (err) {
    console.warn('[EMOJIS] Aviso ao sincronizar emojis na inicializacao:', err.message);
  }

  try {
    await deploySlashCommands();
  } catch (err) {
    console.error('[DEPLOY] Aviso ao registrar comandos na inicializacao:', err.message);
  }

  // Cria automaticamente os canais de log extras (acessos-telegram, aprendizado-ia, logs-ia)
  await ensureAllAutoLogChannels(readyClient).catch((err) => {
    console.warn('[LOG-CHANNELS] Aviso ao inicializar canais automaticos:', err.message);
  });

  startWebhookServer({
    client: readyClient,
    onPaymentConfirmed: async (paymentInfo, source) => {
      await salesService.processConfirmedPayment(readyClient, paymentInfo, source, async (deliveredOrder) => {
        await cartHandler.refreshProductPanel(readyClient, deliveredOrder.product_id);
        cartHandler.scheduleCartAutoClose(readyClient, deliveredOrder.order_id);
      });
    },
  });

  startPaymentPoller(readyClient, 20000);
  startTicketInactivityJob(readyClient, 15 * 60 * 1000);
  startAutoBackupJob(6 * 60 * 60 * 1000);

  ticketService.startTicketScheduleWatcher(readyClient);
  await ticketService.syncTicketScheduleAnnouncement(readyClient, { force: false }).catch((err) => {
    console.warn('[TICKET-HOURS] Aviso na checagem inicial de expediente:', err.message);
  });

  modService.startModSchedulers(readyClient);

  telegramService.startTelegramBot(readyClient).catch((err) => {
    console.warn('[TELEGRAM] Aviso ao iniciar bot Telegram:', err.message);
  });

  // Inicializa o módulo Gen (IA) integrado ao WW BOT
  try {
    genBridge = createGenBridge(readyClient);
    const { startGenModule } = await import('./modules/gen/genCore.mjs');
    genHandle = await startGenModule({ mainClient: readyClient, bridge: genBridge });

    if (genHandle) {
      ticketService.setTicketLifecycleHooks({
        onClaimed: ({ channelId, staffId }) => {
          genHandle?.silenceThread?.(channelId, staffId);
        },
        onClosed: async (info) => {
          await genHandle?.onTicketBeforeClose?.(info);
        },
      });
    }
  } catch (err) {
    console.error('[GEN] Erro ao inicializar modulo Gen:', err);
  }
});

// Garante que a Gen (se rodando com token separado) entre automaticamente nos tópicos privados de ticket/carrinho
client.on(Events.ThreadCreate, async (thread, newlyCreated) => {
  if (!newlyCreated || !genHandle?.isSeparateBot || !genHandle?.botUserId || !genBridge) return;
  if (genHandle.botUserId === client.user?.id) return;

  const isRelevant =
    genBridge.isKnownTicketThread(thread, []) || genBridge.isKnownSalesThread(thread, []);
  if (!isRelevant) return;

  await thread.members.add(genHandle.botUserId).catch(() => {});
});

for (const ev of [Events.GuildEmojiCreate, Events.GuildEmojiUpdate, Events.GuildEmojiDelete]) {
  client.on(ev, () => {
    emojis.syncFromClient(client, { force: true }).catch(() => {});
  });
}

// Eventos de Moderação (Logs, Autorole, Anti-Link e Sticky Messages)
client.on(Events.GuildMemberAdd, (member) => {
  modService.handleGuildMemberAdd(member).catch((err) => console.warn('[MOD] GuildMemberAdd:', err.message));
});

client.on(Events.GuildMemberRemove, (member) => {
  modService.handleGuildMemberRemove(member).catch((err) => console.warn('[MOD] GuildMemberRemove:', err.message));
});

client.on(Events.GuildMemberUpdate, (oldMember, newMember) => {
  modService.handleGuildMemberUpdate(oldMember, newMember).catch((err) => console.warn('[MOD] GuildMemberUpdate:', err.message));
});

client.on(Events.GuildBanAdd, (ban) => {
  modService.handleGuildBanAdd(ban).catch((err) => console.warn('[MOD] GuildBanAdd:', err.message));
});

client.on(Events.GuildBanRemove, (ban) => {
  modService.handleGuildBanRemove(ban).catch((err) => console.warn('[MOD] GuildBanRemove:', err.message));
});

client.on(Events.MessageDelete, (message) => {
  modService.handleMessageDelete(message).catch((err) => console.warn('[MOD] MessageDelete:', err.message));
});

client.on(Events.MessageCreate, (message) => {
  if (!message.guild || message.author?.bot) return;
  ticketService.recordTicketMessageActivity(message.channelId);
  modService.handleMessageCreate(message).catch((err) => console.warn('[MOD] MessageCreate:', err.message));
});

client.on(Events.InteractionCreate, async (interaction) => {
  try {
    if (interaction.user) {
      dataCross.upsertDiscordUser(interaction.user, interaction.member || null);
    }

    if (interaction.isChatInputCommand()) {
      const cmd = client.commands.get(interaction.commandName);
      if (!cmd) return;
      await cmd.execute(interaction);
      return;
    }

    if (genHandle && (await genHandle.handleInteraction(interaction))) return;
    if (await handlePanelInteraction(interaction)) return;
    if (await cartHandler.handleCartInteraction(interaction)) return;
    if (await ticketService.handleTicketInteraction(interaction)) return;
    if (await handleQuickDossierInteractions(interaction)) return;
  } catch (err) {
    console.error('[INTERACTION] Erro nao tratado:', err);
    const errorPayload = buildStatusPayload({
      type: 'danger',
      title: 'Erro Interno',
      message: `Ocorreu um erro ao processar sua solicitacao: \`${translateError(err)}\``,
      ephemeral: true,
    });
    if (interaction.replied || interaction.deferred) {
      await interaction.followUp(errorPayload).catch(() => {});
    } else {
      await interaction.reply(errorPayload).catch(() => {});
    }
  }
});

// Protecao global contra quedas
process.on('unhandledRejection', (reason) => {
  console.error('[PROCESS] unhandledRejection:', reason);
});

process.on('uncaughtException', (err) => {
  console.error('[PROCESS] uncaughtException:', err);
});

async function gracefulShutdown(signal) {
  console.log(`[SHUTDOWN] Recebido ${signal}. Encerrando servicos...`);
  stopPaymentPoller();
  stopTicketInactivityJob();
  stopAutoBackupJob();
  modService.stopModSchedulers();
  telegramService.stopTelegramBot();
  genHandle?.stop?.();
  await stopWebhookServer();
  try {
    client.destroy();
  } catch {}
  closeDatabase();
  process.exit(0);
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

client.login(env.discordToken);