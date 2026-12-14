const { getDb, getSettingNumber } = require('../database/db');
const theme = require('../ui/theme');
const { createContainer, buildV2Payload } = require('../ui/containerHelper');
const ticketService = require('../modules/ticketService');

let intervalHandle = null;

async function checkInactiveTickets(client) {
  const inactivityHours = getSettingNumber('ticket_inactivity_hours', 24);
  const graceHours = getSettingNumber('ticket_inactivity_grace_hours', 6);
  if (inactivityHours <= 0) return;

  const db = getDb();
  const openTickets = db.prepare("SELECT * FROM tickets WHERE status != 'CLOSED'").all();
  const now = Date.now();

  for (const ticket of openTickets) {
    try {
      const lastMsgDate = theme.parseDate(ticket.last_message_at || ticket.created_at);
      if (!lastMsgDate) continue;

      const idleHours = (now - lastMsgDate.getTime()) / (1000 * 60 * 60);

      // Se ja foi avisado, verifica tempo de tolerancia
      if (ticket.inactivity_warned_at) {
        const warnedDate = theme.parseDate(ticket.inactivity_warned_at);
        const hoursSinceWarn = warnedDate ? (now - warnedDate.getTime()) / (1000 * 60 * 60) : 0;
        if (hoursSinceWarn >= graceHours) {
          await ticketService.closeTicketById(client, ticket.ticket_id, {
            closedBy: 'SYSTEM',
            reason: `Fechamento automatico por inatividade (${inactivityHours}h + ${graceHours}h de tolerancia)`,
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

        const warnContainer = createContainer({
          color: theme.colors.warning,
          title: 'Aviso de Inatividade',
          sections: [
            `<@${ticket.discord_id}>, este ticket esta sem novas mensagens ha mais de **${inactivityHours} hora(s)**.\nEnvie uma mensagem para manter o atendimento aberto, caso contrario ele sera encerrado automaticamente em **${graceHours} hora(s)** com salvamento do transcript.`,
          ],
          footer: `Ticket ${ticket.ticket_id}`,
        });

        await channel.send(buildV2Payload(warnContainer)).catch(() => {});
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
