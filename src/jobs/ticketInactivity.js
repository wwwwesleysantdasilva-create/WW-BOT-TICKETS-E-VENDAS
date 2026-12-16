const { TextDisplayBuilder } = require('discord.js');
const { getDb, getSetting, getSettingNumber } = require('../database/db');
const theme = require('../ui/theme');
const emojis = require('../ui/emojis');
const { createContainer, buildV2Payload } = require('../ui/containerHelper');
const ticketService = require('../modules/ticketService');

let intervalHandle = null;

function getEmoji(key, fallback = '') {
  return (typeof emojis.get === 'function' ? emojis.get(key) : emojis[key]) || fallback;
}

async function checkInactiveTickets(client) {
  const inactivityHours = getSettingNumber('ticket_inactivity_hours', 24);
  const graceHours = getSettingNumber('ticket_inactivity_grace_hours', 6);
  if (inactivityHours <= 0) return;

  // Pausa o aviso/encerramento automático fora do horário de expediente
  if (typeof ticketService.evaluateTicketBusinessHours === 'function') {
    const hoursEval = ticketService.evaluateTicketBusinessHours();
    if (hoursEval.enabled && !hoursEval.isOpen) return;
  }

  const db = getDb();
  const openTickets = db.prepare("SELECT * FROM tickets WHERE status != 'CLOSED'").all();
  const now = Date.now();
  const storeName = getSetting('store_name', 'WW SENSI');
  const clockEmoji = getEmoji('clock', '<:n_relogio:1571124790289244231>');
  const shieldEmoji = getEmoji('shield', '<:escudo:1473536744954662965>');

  for (const ticket of openTickets) {
    try {
      const lastMsgDate = theme.parseDate(ticket.last_message_at || ticket.created_at);
      if (!lastMsgDate) continue;

      const idleHours = (now - lastMsgDate.getTime()) / (1000 * 60 * 60);

      if (ticket.inactivity_warned_at) {
        const warnedDate = theme.parseDate(ticket.inactivity_warned_at);
        const hoursSinceWarn = warnedDate ? (now - warnedDate.getTime()) / (1000 * 60 * 60) : 0;
        if (hoursSinceWarn >= graceHours) {
          await ticketService.closeTicketById(client, ticket.ticket_id, {
            closedBy: 'SYSTEM',
            reason: `Fechamento automático por inatividade (${inactivityHours}h + ${graceHours}h de tolerância)`,
          });
        }
        continue;
      }

      if (idleHours >= inactivityHours && ticket.channel_id) {
        const channel = await client.channels.fetch(ticket.channel_id).catch(() => null);
        if (!channel) {
          db.prepare("UPDATE tickets SET status = 'CLOSED', closed_at = datetime('now') WHERE ticket_id = ?").run(ticket.ticket_id);
          continue;
        }

        const guildIconUrl = channel.guild?.iconURL?.({ extension: 'png', size: 256 }) || null;
        const mentionTop = new TextDisplayBuilder().setContent(`<@${ticket.discord_id}>`);

        const warnContainer = createContainer({
          color: theme.colors.warning,
          title: `${clockEmoji} Aviso de Inatividade`,
          subtitle: `Este atendimento está sem novas mensagens há mais de **${inactivityHours} hora(s)**.`,
          sections: [
            [
              '**Informações do Ticket:**',
              `-# Protocolo: \`#${ticket.ticket_id}\``,
              `-# Titular: <@${ticket.discord_id}>`,
              `-# Caso não haja resposta em **${graceHours} hora(s)**, o tópico será encerrado automaticamente com transcript salvo.`,
            ].join('\n'),
          ],
          thumbnailUrl: guildIconUrl,
          footer: `${shieldEmoji} Atendimento oficial ${storeName}. Envie uma mensagem para manter aberto.`,
        });

        await channel
          .send(
            buildV2Payload([mentionTop, warnContainer], {
              allowedMentions: { users: [ticket.discord_id] },
            })
          )
          .catch(() => {});

        db.prepare("UPDATE tickets SET inactivity_warned_at = datetime('now') WHERE ticket_id = ?").run(ticket.ticket_id);
      }
    } catch (err) {
      console.warn(`[INACTIVITY] Erro ao checar ticket ${ticket.ticket_id}:`, err.message);
    }
  }
}

function startTicketInactivityJob(client, intervalMs = 15 * 60 * 1000) {
  if (intervalHandle) clearInterval(intervalHandle);
  intervalHandle = setInterval(() => {
    checkInactiveTickets(client).catch((err) => console.error('[INACTIVITY] Erro geral:', err.message));
  }, intervalMs);
  console.log('[JOB] Monitoramento de inatividade de tickets iniciado (15 min).');
}

function stopTicketInactivityJob() {
  if (intervalHandle) {
    clearInterval(intervalHandle);
    intervalHandle = null;
  }
}

module.exports = {
  startTicketInactivityJob,
  stopTicketInactivityJob,
};