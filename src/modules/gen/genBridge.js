const path = require('path');
const { getDb, getSetting, getSettingJson } = require('../../database/db');
const { paths } = require('../../config/env');
const theme = require('../../ui/theme');
const { ensureLogChannel, grantBotAccessToAutoLogChannels } = require('../../utils/logChannelManager');
const dataCross = require('../dataCross');
const ticketService = require('../ticketService');
const telegramService = require('../telegramService');

function getGenDataDir() {
  return process.env.LEARNING_DATA_DIR || path.join(paths.dataDir, 'gen');
}

function getTeamRoleIds() {
  const staff = getSettingJson('staff_role_ids', []);
  const admin = getSettingJson('admin_role_ids', []);
  const envStaff = String(process.env.STAFF_ROLE_ID || '').trim();
  const list = [...(Array.isArray(staff) ? staff : []), ...(Array.isArray(admin) ? admin : [])];
  if (envStaff) list.push(envStaff);
  return [...new Set(list.filter(Boolean).map(String))];
}

function getPrimaryStaffRoleId() {
  const envStaff = String(process.env.STAFF_ROLE_ID || '').trim();
  if (envStaff) return envStaff;
  const staff = getSettingJson('staff_role_ids', []);
  if (Array.isArray(staff) && staff.length > 0) return String(staff[0]);
  const admin = getSettingJson('admin_role_ids', []);
  if (Array.isArray(admin) && admin.length > 0) return String(admin[0]);
  return '';
}

function isTeamMember(member) {
  if (!member) return false;
  const teamIds = getTeamRoleIds();
  if (teamIds.some((id) => member.roles?.cache?.has(id))) return true;
  if (member.permissions?.has?.('ManageMessages') || member.permissions?.has?.('Administrator')) return true;
  return false;
}

function isKnownTicketThread(channel, envSupportIds = []) {
  if (!channel?.isThread?.()) return false;
  if (envSupportIds.includes(channel.parentId)) return true;

  const panelChId = String(getSetting('ticket_panel_channel_id', '') || '').trim();
  if (panelChId && channel.parentId === panelChId) return true;

  try {
    const row = getDb().prepare('SELECT 1 FROM tickets WHERE channel_id = ? LIMIT 1').get(channel.id);
    if (row) return true;
  } catch {}
  return false;
}

function isKnownSalesThread(channel, envSalesIds = []) {
  if (!channel?.isThread?.()) return false;
  if (envSalesIds.includes(channel.parentId)) return true;

  try {
    const db = getDb();
    const cartRow = db.prepare('SELECT 1 FROM orders WHERE cart_channel_id = ? LIMIT 1').get(channel.id);
    if (cartRow) return true;

    if (channel.parentId) {
      const prodRow = db
        .prepare('SELECT 1 FROM products WHERE panel_channel_id = ? AND is_active = 1 LIMIT 1')
        .get(channel.parentId);
      if (prodRow) return true;
    }
  } catch {}
  return false;
}

function getScheduleStatus() {
  const now = new Date();
  const parts = new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    weekday: 'long',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(now);

  const getPart = (type) => parts.find((p) => p.type === type)?.value || '';
  const weekday = getPart('weekday');
  const day = getPart('day');
  const month = getPart('month');
  const year = getPart('year');
  let hour = parseInt(getPart('hour') || '0', 10);
  if (hour === 24) hour = 0;
  const minute = getPart('minute') || '00';

  const hoursEval = ticketService.evaluateTicketBusinessHours();
  const isSunday = weekday.toLowerCase().includes('domingo');
  const fallbackInHours = !isSunday && hour >= 10 && hour < 20;
  const inHours = hoursEval.enabled ? hoursEval.isOpen : fallbackInHours;

  const saudacao =
    hour >= 5 && hour < 12 ? 'Bom dia' : hour >= 12 && hour < 18 ? 'Boa tarde' : 'Boa noite';

  const hoursText = hoursEval.enabled
    ? `Segunda a sexta das ${hoursEval.config.start} às ${hoursEval.config.end} (Finais de semana: ${hoursEval.config.weekend})`
    : 'Segunda a sábado, das 10:00 às 20:00';

  return {
    inHours,
    saudacao,
    weekday,
    dateStr: `${day}/${month}/${year}`,
    timeStr: `${String(hour).padStart(2, '0')}:${minute}`,
    hoursText,
  };
}

function getCartDeliveryModeFromDb(channelId) {
  if (!channelId) return null;
  try {
    const row = getDb()
      .prepare(
        `SELECT p.auto_delivery
         FROM orders o
         JOIN products p ON p.id = o.product_id
         WHERE o.cart_channel_id = ?
         ORDER BY o.created_at DESC
         LIMIT 1`
      )
      .get(String(channelId));
    if (!row) return null;
    return Number(row.auto_delivery) === 0 ? 'manual' : 'automatic';
  } catch {
    return null;
  }
}

function getTelegramAccessForOrder(order) {
  if (!order) return null;
  try {
    const byOrder = telegramService.getAccessLogsByOrderId(order.order_id);
    if (byOrder && byOrder.length > 0) return byOrder[0];

    const links = String(order.delivery_payload_snapshot || '').match(/https?:\/\/t\.me\/[^\s<>"'`]+/gi) || [];
    for (const raw of links) {
      const clean = raw.replace(/[),.;!?]+$/, '').trim();
      const byLink = telegramService.getAccessLogByInviteLink(clean);
      if (byLink) return byLink;
    }
  } catch {}
  return null;
}

function buildStaffSystemContextBlock({ channelId, mode, speakerDiscordId, messageText = '' }) {
  const db = getDb();
  let ticket = null;
  let cartOrder = null;
  let customerDiscordId = speakerDiscordId;

  try {
    if (mode === 'ticket') {
      ticket = ticketService.getTicketByChannelId(channelId);
      if (ticket?.discord_id) customerDiscordId = ticket.discord_id;
    } else if (mode === 'sales') {
      cartOrder = db
        .prepare(
          `SELECT o.*, p.name AS product_name, p.auto_delivery, v.name AS variation_name
           FROM orders o
           LEFT JOIN products p ON p.id = o.product_id
           LEFT JOIN product_variations v ON v.id = o.variation_id
           WHERE o.cart_channel_id = ?
           ORDER BY o.created_at DESC
           LIMIT 1`
        )
        .get(String(channelId));
      if (cartOrder?.discord_id) customerDiscordId = cartOrder.discord_id;
    }
  } catch {}

  if (!customerDiscordId) return '';

  const dossier = dataCross.buildDossierData(customerDiscordId);
  const lines = [];

  lines.push('[DADOS REAIS DO SISTEMA — CONSULTA DE STAFF EM TEMPO REAL]');
  lines.push(
    '- Você TEM acesso de leitura em tempo real aos dados abaixo (exclusivamente do titular deste atendimento). Use-os para responder com precisão sobre status de pedido, pagamento, entrega, acesso no Telegram e MED.'
  );
  lines.push(
    '- SEGURANÇA: nunca revele CPF/documentos, e-mails completos, score interno de risco ou dados de terceiros. Nunca gere nem reenvie links de produto no chat.'
  );
  lines.push(
    '- Se o cliente pedir para encerrar o ticket agora ou confirmar que resolveu tudo e quiser fechar, você pode incluir [ENCERRAR_TICKET] junto com [CONCLUIDO] para o sistema gerar o transcript HTML e fechar o tópico.'
  );

  if (ticket) {
    lines.push(
      `- Ticket atual: #${ticket.ticket_id} | Categoria: ${ticket.category_label} | Status: ${ticket.status}${ticket.linked_order_id ? ` | Pedido vinculado: #${ticket.linked_order_id}` : ''}`
    );
  }

  if (cartOrder) {
    lines.push(
      `- Carrinho atual: #${cartOrder.order_id} | Produto: ${cartOrder.product_name || 'N/A'}${cartOrder.variation_name ? ` (${cartOrder.variation_name})` : ''} | Valor: ${theme.formatCurrency(cartOrder.amount_net_cents)} | Status: ${cartOrder.status}`
    );
  }

  if (dossier) {
    lines.push(
      `- Cliente: ${dossier.user.username || customerDiscordId} | Compras aprovadas: ${dossier.user.total_orders || 0} | Total gasto: ${theme.formatCurrency(dossier.user.total_spent_cents || 0)} | Blacklist: ${dossier.risk.isBlacklisted ? 'SIM' : 'NAO'} | Casos MED: ${dossier.user.med_count || 0}`
    );
  }

  // Pedidos recentes do titular (incluindo pendentes/cancelados recentes)
  let recentOrders = [];
  try {
    recentOrders = db
      .prepare(
        `SELECT o.*, p.name AS product_name, v.name AS variation_name
         FROM orders o
         LEFT JOIN products p ON p.id = o.product_id
         LEFT JOIN product_variations v ON v.id = o.variation_id
         WHERE o.discord_id = ?
         ORDER BY o.created_at DESC
         LIMIT 6`
      )
      .all(customerDiscordId);
  } catch {}

  // Se o cliente citou um PED-XXXX específico na mensagem, confere se pertence a ele
  const mentionedOrders = String(messageText || '').match(/\bPED-[A-Z0-9-]+\b/gi) || [];
  for (const rawPed of mentionedOrders.slice(0, 2)) {
    const cleanPed = rawPed.toUpperCase();
    if (recentOrders.some((o) => String(o.order_id).toUpperCase() === cleanPed)) continue;
    try {
      const found = db
        .prepare(
          `SELECT o.*, p.name AS product_name, v.name AS variation_name
           FROM orders o
           LEFT JOIN products p ON p.id = o.product_id
           LEFT JOIN product_variations v ON v.id = o.variation_id
           WHERE o.order_id = ? COLLATE NOCASE LIMIT 1`
        )
        .get(cleanPed);
      if (found) {
        if (found.discord_id === customerDiscordId) {
          recentOrders.unshift(found);
        } else {
          lines.push(`- Pedido citado (${cleanPed}): pertence a OUTRA conta Discord (não revelar dados desse pedido).`);
        }
      } else {
        lines.push(`- Pedido citado (${cleanPed}): NÃO encontrado no banco de dados.`);
      }
    } catch {}
  }

  if (recentOrders.length > 0) {
    lines.push('- Pedidos do cliente:');
    for (const o of recentOrders.slice(0, 6)) {
      const tgAccess = getTelegramAccessForOrder(o);
      const deliveryInfo =
        o.status === 'DELIVERED'
          ? `DM: ${o.delivery_dm_ok ? 'enviada' : 'bloqueada'}, Tópico: ${o.delivery_channel_ok ? 'enviado' : 'falhou'}, Cargo: ${o.delivery_role_ok ? 'sim' : 'nao'}`
          : o.status === 'PAID'
            ? 'PAGO MAS ENTREGA PENDENTE (estoque/convite esgotou na hora — escalar para equipe)'
            : o.status === 'PENDING'
              ? 'Pix gerado aguardando pagamento'
              : o.status === 'MED'
                ? 'PEDIDO EM DISPUTA MED'
                : o.status;

      const tgInfo = tgAccess
        ? ` | TELEGRAM: LINK JÁ RESGATADO em ${tgAccess.used_at} pela conta "${tgAccess.user_name}" (${tgAccess.username}, ID ${tgAccess.user_id}) — GARANTIA ENCERRADA`
        : o.status === 'DELIVERED'
          ? ' | TELEGRAM: sem registro de entrada ainda'
          : '';

      lines.push(
        `  * ${o.order_id} | ${o.product_name || 'Produto'}${o.variation_name ? ` (${o.variation_name})` : ''} | ${theme.formatCurrency(o.amount_net_cents)} | Status: ${o.status} | ${deliveryInfo}${tgInfo}`
      );
    }
  } else {
    lines.push('- Pedidos do cliente: nenhuma compra registrada nesta conta.');
  }

  if (dossier?.medCases?.length > 0) {
    lines.push('- Registros de MED do cliente:');
    for (const m of dossier.medCases.slice(0, 4)) {
      lines.push(
        `  * ${m.med_id} | Pedido ${m.order_id} | Protocolo: ${m.protocol || 'N/A'} | Motivo: ${m.reason || 'MED'}`
      );
    }
  }

  // Lista resumida de acessos Telegram gerais do cliente (caso tenha resgatado via estoque manual)
  if (dossier?.telegramAccesses?.length > 0) {
    lines.push('- Acessos recentes no Telegram vinculados a esta conta:');
    for (const tg of dossier.telegramAccesses.slice(0, 4)) {
      lines.push(
        `  * ${tg.product_name} | Conta TG: "${tg.user_name}" (${tg.username}, ID ${tg.user_id}) | Usado em: ${tg.used_at}${tg.order_id ? ` | Pedido: ${tg.order_id}` : ''}`
      );
    }
  }

  return lines.join('\n');
}

function createGenBridge(mainClient) {
  let genBotUserId = null;

  return {
    mainClient,
    getGenDataDir,
    getTeamRoleIds,
    getPrimaryStaffRoleId,
    isTeamMember,
    isKnownTicketThread,
    isKnownSalesThread,
    getScheduleStatus,
    getCartDeliveryModeFromDb,
    buildStaffSystemContextBlock,

    async setGenBotUserId(uid) {
      genBotUserId = uid ? String(uid) : null;
      if (genBotUserId && mainClient) {
        await grantBotAccessToAutoLogChannels(mainClient, genBotUserId).catch(() => {});
      }
    },

    async getLearningChannel(targetClient = null) {
      const ch = await ensureLogChannel(mainClient, 'log_gen_learning_channel_id', {
        extraUserIds: genBotUserId ? [genBotUserId] : [],
      });
      if (!ch) return null;
      if (targetClient && targetClient !== mainClient) {
        return targetClient.channels.fetch(ch.id).catch(() => ch);
      }
      return ch;
    },

    async getModLogChannel(targetClient = null) {
      const ch = await ensureLogChannel(mainClient, 'log_gen_mod_channel_id', {
        extraUserIds: genBotUserId ? [genBotUserId] : [],
      });
      if (!ch) return null;
      if (targetClient && targetClient !== mainClient) {
        return targetClient.channels.fetch(ch.id).catch(() => ch);
      }
      return ch;
    },

    getLearningChannelId() {
      return String(getSetting('log_gen_learning_channel_id', '') || process.env.LEARNING_CHANNEL_ID || '').trim();
    },

    async closeTicketWithTranscript(channelId, { closedBy = 'GEN', reason = 'Atendimento concluído pela IA', sendRatingDm = true } = {}) {
      return ticketService.closeTicketByChannelId(mainClient, channelId, {
        closedBy,
        reason,
        sendRatingDm,
      });
    },
  };
}

module.exports = {
  createGenBridge,
  getGenDataDir,
};