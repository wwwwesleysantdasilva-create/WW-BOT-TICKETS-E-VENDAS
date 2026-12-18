const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const { getDb, getSetting, getSettingNumber } = require('../database/db');
const { normalizeIdentifier } = require('../utils/crypto');
const theme = require('../ui/theme');
const { createContainer, buildV2Payload } = require('../ui/containerHelper');
const { logEvent } = require('./auditService');

function upsertDiscordUser(user, member = null) {
  if (!user || !user.id) return null;
  const db = getDb();
  const createdAt = user.createdAt ? user.createdAt.toISOString() : null;
  const joinedAt = member?.joinedAt ? member.joinedAt.toISOString() : null;

  db.prepare(
    `INSERT INTO users (discord_id, username, global_name, account_created_at, joined_server_at, first_seen_at, last_seen_at)
     VALUES (?, ?, ?, ?, ?, datetime('now'), datetime('now'))
     ON CONFLICT(discord_id) DO UPDATE SET
       username = COALESCE(excluded.username, users.username),
       global_name = COALESCE(excluded.global_name, users.global_name),
       account_created_at = COALESCE(excluded.account_created_at, users.account_created_at),
       joined_server_at = COALESCE(excluded.joined_server_at, users.joined_server_at),
       last_seen_at = datetime('now')`
  ).run(
    user.id,
    user.username || null,
    user.globalName || user.displayName || null,
    createdAt,
    joinedAt
  );

  return db.prepare('SELECT * FROM users WHERE discord_id = ?').get(user.id);
}

function recordIdentifier(discordId, type, rawValue) {
  if (!discordId || !rawValue || !String(rawValue).trim()) return;
  const normalized = normalizeIdentifier(type, rawValue);
  if (!normalized) return;

  const db = getDb();
  db.prepare(
    `INSERT INTO user_identifiers (discord_id, type, value, normalized_value, first_seen_at, last_seen_at)
     VALUES (?, ?, ?, ?, datetime('now'), datetime('now'))
     ON CONFLICT(discord_id, type, normalized_value) DO UPDATE SET
       value = excluded.value,
       last_seen_at = datetime('now')`
  ).run(discordId, type, String(rawValue).trim(), normalized);
}

function addToBlacklist({ type, value, reason, addedBy = 'SYSTEM', orderId = null }) {
  const db = getDb();
  const normalized = type === 'DISCORD_ID' ? String(value).trim() : normalizeIdentifier(type, value);
  if (!normalized) throw new Error('Valor invalido para blacklist.');

  db.prepare(
    `INSERT INTO blacklist (type, value, normalized_value, reason, added_by, order_id)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(type, normalized_value) DO UPDATE SET
       reason = excluded.reason,
       added_by = excluded.added_by,
       order_id = COALESCE(excluded.order_id, blacklist.order_id)`
  ).run(type, String(value).trim(), normalized, reason || 'Sem motivo especificado', addedBy, orderId);

  if (type === 'DISCORD_ID') {
    db.prepare(
      `UPDATE users SET is_blacklisted = 1, blacklist_reason = ?, risk_score = MAX(risk_score, 100) WHERE discord_id = ?`
    ).run(reason || 'Blacklist', normalized);
  }

  logEvent({
    eventType: 'BLACKLIST_ADDED',
    discordId: type === 'DISCORD_ID' ? normalized : null,
    orderId,
    actorId: addedBy,
    details: { type, value, reason },
  });
}

function removeFromBlacklist({ type, value, actorId = 'SYSTEM' }) {
  const db = getDb();
  const normalized = type === 'DISCORD_ID' ? String(value).trim() : normalizeIdentifier(type, value);
  const res = db
    .prepare('DELETE FROM blacklist WHERE type = ? AND normalized_value = ?')
    .run(type, normalized);

  if (type === 'DISCORD_ID') {
    db.prepare('UPDATE users SET is_blacklisted = 0, blacklist_reason = NULL WHERE discord_id = ?').run(normalized);
  }

  logEvent({
    eventType: 'BLACKLIST_REMOVED',
    discordId: type === 'DISCORD_ID' ? normalized : null,
    actorId,
    details: { type, value, removed: res.changes > 0 },
  });

  return res.changes > 0;
}

function listBlacklist(limit = 50) {
  const db = getDb();
  return db.prepare('SELECT * FROM blacklist ORDER BY id DESC LIMIT ?').all(limit);
}

function checkBlacklist({ discordId = null, document = null, email = null }) {
  const db = getDb();
  const matches = [];

  if (discordId) {
    const row = db
      .prepare('SELECT * FROM blacklist WHERE type = ? AND normalized_value = ?')
      .get('DISCORD_ID', String(discordId).trim());
    if (row) matches.push(row);

    const userRow = db
      .prepare('SELECT is_blacklisted, blacklist_reason FROM users WHERE discord_id = ?')
      .get(String(discordId).trim());
    if (userRow?.is_blacklisted && !row) {
      matches.push({
        type: 'DISCORD_ID',
        value: discordId,
        reason: userRow.blacklist_reason || 'Usuario bloqueado',
      });
    }
  }

  if (document) {
    const normDoc = normalizeIdentifier('DOCUMENT', document);
    if (normDoc) {
      const row = db
        .prepare('SELECT * FROM blacklist WHERE type = ? AND normalized_value = ?')
        .get('DOCUMENT', normDoc);
      if (row) matches.push(row);
    }
  }

  if (email) {
    const normEmail = normalizeIdentifier('EMAIL', email);
    if (normEmail) {
      const row = db
        .prepare('SELECT * FROM blacklist WHERE type = ? AND normalized_value = ?')
        .get('EMAIL', normEmail);
      if (row) matches.push(row);
    }
  }

  if (discordId) {
    const known = db
      .prepare("SELECT type, normalized_value FROM user_identifiers WHERE discord_id = ? AND type IN ('DOCUMENT', 'EMAIL')")
      .all(discordId);
    for (const item of known) {
      const row = db
        .prepare('SELECT * FROM blacklist WHERE type = ? AND normalized_value = ?')
        .get(item.type, item.normalized_value);
      if (row && !matches.some((m) => m.type === row.type && m.normalized_value === row.normalized_value)) {
        matches.push(row);
      }
    }
  }

  return matches;
}

function findLinkedAccounts(discordId) {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT DISTINCT ui2.discord_id, ui2.type, ui2.value, u.username, u.med_count, u.is_blacklisted, u.total_orders
       FROM user_identifiers ui1
       JOIN user_identifiers ui2
         ON ui1.type = ui2.type
        AND ui1.normalized_value = ui2.normalized_value
        AND ui1.discord_id != ui2.discord_id
       LEFT JOIN users u ON u.discord_id = ui2.discord_id
       WHERE ui1.discord_id = ?
         AND (
           ui1.type IN ('DOCUMENT', 'EMAIL')
           OR (ui1.type = 'PAYER_NAME' AND INSTR(TRIM(ui1.normalized_value), ' ') > 0)
         )`
    )
    .all(discordId);

  return rows;
}

function evaluateUserRisk({ discordId, document = null, email = null, accountCreatedAt = null }) {
  const db = getDb();
  const minAgeDays = getSettingNumber('min_account_age_days', 7);
  const user = db.prepare('SELECT * FROM users WHERE discord_id = ?').get(discordId);
  const blacklistMatches = checkBlacklist({ discordId, document, email });
  const linkedAccounts = findLinkedAccounts(discordId);

  const flags = [];
  let riskScore = 0;

  if (blacklistMatches.length > 0) {
    riskScore += 100;
    flags.push(`BLACKLIST (${blacklistMatches.map((m) => `${m.type}: ${m.reason}`).join(' | ')})`);
  }

  if (user?.med_count > 0) {
    riskScore += 80;
    flags.push(`HISTORICO DE MED (${user.med_count} contestacao(oes))`);
  }

  const createdRaw = accountCreatedAt || user?.account_created_at;
  let accountAgeDays = null;
  if (createdRaw) {
    const createdDate = theme.parseDate(createdRaw);
    if (createdDate) {
      accountAgeDays = Math.floor((Date.now() - createdDate.getTime()) / (1000 * 60 * 60 * 24));
      if (accountAgeDays < minAgeDays) {
        riskScore += 35;
        flags.push(`CONTA NOVA (${accountAgeDays} dia(s) | minimo: ${minAgeDays}d)`);
      }
    }
  }

  if (linkedAccounts.length > 0) {
    const riskyAlts = linkedAccounts.filter((a) => a.med_count > 0 || a.is_blacklisted);
    if (riskyAlts.length > 0) {
      riskScore += 90;
      flags.push(`CONTA ALT LIGADA A MED/BLACKLIST (${riskyAlts.map((a) => a.discord_id).join(', ')})`);
    } else {
      riskScore += 20;
      flags.push(`MULTICONTA DETECTADA (${linkedAccounts.length} vinculo(s) por dados comuns)`);
    }
  }

  riskScore = Math.min(100, riskScore);

  if (user) {
    db.prepare('UPDATE users SET risk_score = ? WHERE discord_id = ?').run(riskScore, discordId);
  }

  return {
    riskScore,
    flags,
    isBlacklisted: blacklistMatches.length > 0,
    blacklistMatches,
    linkedAccounts,
    accountAgeDays,
  };
}

async function sendSecurityAlert(client, { title, details, severity = 'warning' }) {
  try {
    const channelId = getSetting('log_security_channel_id', '');
    if (!channelId || !client) return;
    const channel = await client.channels.fetch(channelId).catch(() => null);
    if (!channel || !channel.isTextBased()) return;

    const color = severity === 'danger' ? theme.colors.danger : theme.colors.warning;
    const container = createContainer({
      color,
      title: `Alerta Antifraude — ${title}`,
      sections: [details],
      footer: `Monitoramento Automatico | ${theme.formatDateBR(new Date())}`,
    });

    await channel.send(buildV2Payload(container));
  } catch (err) {
    console.error('[SECURITY] Erro ao enviar alerta:', err.message);
  }
}

function searchPixTransactions(term, limit = 15) {
  const db = getDb();
  const clean = String(term || '').trim();
  const like = `%${clean}%`;
  const digits = clean.replace(/\D/g, '');
  const likeDigits = digits ? `%${digits}%` : like;

  return db
    .prepare(
      `SELECT o.*, p.name AS product_name, v.name AS variation_name, u.username
       FROM orders o
       LEFT JOIN products p ON p.id = o.product_id
       LEFT JOIN product_variations v ON v.id = o.variation_id
       LEFT JOIN users u ON u.discord_id = o.discord_id
       WHERE o.order_id LIKE ?
          OR o.external_id LIKE ?
          OR o.txid LIKE ?
          OR o.end_to_end_id LIKE ?
          OR o.payer_name LIKE ?
          OR o.payer_document LIKE ?
          OR REPLACE(REPLACE(REPLACE(COALESCE(o.payer_document, ''), '.', ''), '-', ''), '/', '') LIKE ?
          OR o.customer_email LIKE ?
       ORDER BY o.created_at DESC
       LIMIT ?`
    )
    .all(like, like, like, like, like, like, likeDigits, like, limit);
}

function getTelegramAccessesForDiscordId(discordId, limit = 8) {
  try {
    const db = getDb();
    return db
      .prepare('SELECT * FROM tg_access_logs WHERE discord_id = ? ORDER BY id DESC LIMIT ?')
      .all(String(discordId), Number(limit));
  } catch {
    return [];
  }
}

function resolveDiscordIdFromQuery(rawQuery) {
  const db = getDb();
  const q = String(rawQuery || '').trim();
  if (!q) return null;

  const mentionMatch = q.match(/^<@!?(\d{17,20})>$/);
  const directId = mentionMatch ? mentionMatch[1] : /^\d{17,20}$/.test(q) ? q : null;
  if (directId) {
    const u = db.prepare('SELECT discord_id FROM users WHERE discord_id = ?').get(directId);
    return u ? u.discord_id : directId;
  }

  const orderRow = db
    .prepare(
      `SELECT discord_id FROM orders
       WHERE order_id = ? COLLATE NOCASE
          OR txid = ? COLLATE NOCASE
          OR end_to_end_id = ? COLLATE NOCASE
          OR external_id = ? COLLATE NOCASE
       ORDER BY created_at DESC LIMIT 1`
    )
    .get(q, q, q, q);
  if (orderRow) return orderRow.discord_id;

  // Busca por link do Telegram (t.me/+...) ou Telegram User ID
  try {
    const tgLinkMatch = q.match(/https?:\/\/t\.me\/[^\s]+/i);
    if (tgLinkMatch) {
      const cleanLink = tgLinkMatch[0].trim();
      const logRow = db
        .prepare('SELECT discord_id FROM tg_access_logs WHERE invite_link = ? AND discord_id IS NOT NULL ORDER BY id DESC LIMIT 1')
        .get(cleanLink);
      if (logRow?.discord_id) return logRow.discord_id;

      const invRow = db
        .prepare('SELECT discord_id FROM tg_invite_links WHERE invite_link = ? AND discord_id IS NOT NULL LIMIT 1')
        .get(cleanLink);
      if (invRow?.discord_id) return invRow.discord_id;

      const ordByLink = db
        .prepare("SELECT discord_id FROM orders WHERE delivery_payload_snapshot LIKE '%' || ? || '%' ORDER BY created_at DESC LIMIT 1")
        .get(cleanLink);
      if (ordByLink?.discord_id) return ordByLink.discord_id;
    }

    if (/^\d{5,15}$/.test(q)) {
      const tgUserRow = db
        .prepare('SELECT discord_id FROM tg_access_logs WHERE user_id = ? AND discord_id IS NOT NULL ORDER BY id DESC LIMIT 1')
        .get(q);
      if (tgUserRow?.discord_id) return tgUserRow.discord_id;
    }
  } catch {
    // tabelas tg ainda nao criadas
  }

  const normEmail = normalizeIdentifier('EMAIL', q);
  const normDoc = normalizeIdentifier('DOCUMENT', q);
  const normName = normalizeIdentifier('PAYER_NAME', q);

  const idRow = db
    .prepare(
      `SELECT discord_id FROM user_identifiers
       WHERE normalized_value IN (?, ?, ?)
          OR value LIKE ?
       ORDER BY last_seen_at DESC LIMIT 1`
    )
    .get(normEmail, normDoc, normName, `%${q}%`);
  if (idRow) return idRow.discord_id;

  const userRow = db
    .prepare('SELECT discord_id FROM users WHERE username LIKE ? OR global_name LIKE ? LIMIT 1')
    .get(`%${q}%`, `%${q}%`);
  if (userRow) return userRow.discord_id;

  const pixMatches = searchPixTransactions(q, 1);
  if (pixMatches.length > 0) return pixMatches[0].discord_id;

  return null;
}

function buildDossierData(rawQuery) {
  const db = getDb();
  const discordId = resolveDiscordIdFromQuery(rawQuery);
  if (!discordId) return null;

  const user = db.prepare('SELECT * FROM users WHERE discord_id = ?').get(discordId) || {
    discord_id: discordId,
    username: 'Desconhecido',
    global_name: null,
    account_created_at: null,
    joined_server_at: null,
    total_spent_cents: 0,
    total_orders: 0,
    med_count: 0,
    risk_score: 0,
    is_blacklisted: 0,
    blacklist_reason: null,
  };

  const identifiers = db
    .prepare('SELECT type, value, first_seen_at, last_seen_at FROM user_identifiers WHERE discord_id = ? ORDER BY type, last_seen_at DESC')
    .all(discordId);

  const paidOrders = db
    .prepare(
      `SELECT o.*, p.name AS product_name, v.name AS variation_name
       FROM orders o
       LEFT JOIN products p ON p.id = o.product_id
       LEFT JOIN product_variations v ON v.id = o.variation_id
       WHERE o.discord_id = ? AND o.status IN ('PAID', 'DELIVERED', 'MED')
       ORDER BY o.paid_at DESC, o.created_at DESC
       LIMIT 10`
    )
    .all(discordId);

  const cartCounts =
    db
      .prepare(
        `SELECT
           SUM(CASE WHEN status = 'CANCELLED' THEN 1 ELSE 0 END) AS cancelled,
           SUM(CASE WHEN status IN ('CART', 'PENDING') THEN 1 ELSE 0 END) AS open_carts
         FROM orders
         WHERE discord_id = ?`
      )
      .get(discordId) || { cancelled: 0, open_carts: 0 };

  const tickets = db
    .prepare('SELECT * FROM tickets WHERE discord_id = ? ORDER BY created_at DESC LIMIT 8')
    .all(discordId);

  const medCases = db
    .prepare('SELECT * FROM med_cases WHERE discord_id = ? ORDER BY created_at DESC LIMIT 10')
    .all(discordId);

  const telegramAccesses = getTelegramAccessesForDiscordId(discordId, 8);
  const risk = evaluateUserRisk({ discordId });

  return {
    discordId,
    user,
    identifiers,
    paidOrders,
    cartCounts: {
      cancelled: Number(cartCounts.cancelled || 0),
      open_carts: Number(cartCounts.open_carts || 0),
    },
    tickets,
    medCases,
    telegramAccesses,
    risk,
  };
}

function formatDossierContainer(dossier) {
  const { discordId, user, identifiers, paidOrders, cartCounts, tickets, medCases, telegramAccesses = [], risk } = dossier;

  const docs = identifiers.filter((i) => i.type === 'DOCUMENT').map((i) => `\`${i.value}\``);
  const emails = identifiers.filter((i) => i.type === 'EMAIL').map((i) => `\`${i.value}\``);
  const names = identifiers.filter((i) => i.type === 'PAYER_NAME').map((i) => `\`${i.value}\``);

  const profileLines = [
    `**Usuario:** <@${discordId}> (\`${discordId}\`)`,
    `**Tag / Nome:** \`${user.username || 'N/A'}\` | **Exibicao:** \`${user.global_name || 'N/A'}\``,
    `**Conta Criada:** \`${theme.formatDateBR(user.account_created_at)}\` (${risk.accountAgeDays !== null ? `${risk.accountAgeDays} dias` : 'N/A'})`,
    `**Entrada no Servidor:** \`${theme.formatDateBR(user.joined_server_at)}\``,
    `**Score de Risco:** \`${risk.riskScore}/100\` | **Blacklist:** \`${risk.isBlacklisted ? 'SIM' : 'NAO'}\` | **MEDs:** \`${user.med_count || 0}\``,
    `**Total Gasto:** \`${theme.formatCurrency(user.total_spent_cents)}\` em \`${user.total_orders || 0}\` compra(s) aprovada(s)`,
    `**Carrinhos Nao Concluidos:** \`${cartCounts.open_carts}\` aberto(s) | \`${cartCounts.cancelled}\` cancelado(s)`,
  ];

  if (risk.flags.length > 0) {
    profileLines.push(`**Alertas Ativos:** ${risk.flags.map((f) => `\`${f}\``).join(' | ')}`);
  }

  const crossLines = [
    `**CPFs/CNPJs Vinculados:** ${docs.length ? docs.slice(0, 5).join(', ') : '`Nenhum`'}`,
    `**Pagadores Pix:** ${names.length ? names.slice(0, 5).join(', ') : '`Nenhum`'}`,
    `**E-mails Registrados:** ${emails.length ? emails.slice(0, 5).join(', ') : '`Nenhum`'}`,
  ];

  if (risk.linkedAccounts.length > 0) {
    const altsText = risk.linkedAccounts
      .slice(0, 6)
      .map(
        (a) =>
          `- <@${a.discord_id}> (\`${a.discord_id}\`) via \`${a.type}\` | Compras: \`${a.total_orders || 0}\` | MED: \`${a.med_count || 0}\`${a.is_blacklisted ? ' | **BLACKLIST**' : ''}`
      )
      .join('\n');
    crossLines.push(`**Contas Alternativas Cruzadas:**\n${altsText}`);
  } else {
    crossLines.push('**Contas Alternativas Cruzadas:** `Nenhuma conta vinculada encontrada`');
  }

  const statusPt = {
    PAID: 'PAGO',
    DELIVERED: 'ENTREGUE',
    MED: 'MED / CONTESTADO',
  };

  const ordersText = paidOrders.length
    ? paidOrders
        .slice(0, 6)
        .map(
          (o) =>
            `- \`${o.order_id}\` | **${o.product_name || 'Produto'}** (${o.variation_name || '-'}) | \`${theme.formatCurrency(o.amount_net_cents)}\` | \`${statusPt[o.status] || o.status}\` | Pagador: \`${o.payer_name || '-'}\` | ${theme.formatDateBR(o.paid_at || o.created_at)}`
        )
        .join('\n')
    : '`Nenhuma compra aprovada registrada.`';

  const ticketsText = tickets.length
    ? tickets
        .slice(0, 5)
        .map(
          (t) =>
            `- \`${t.ticket_id}\` | **${t.category_label}** | Status: \`${t.status}\` | Nota: \`${t.rating ? `${t.rating}/5` : 'N/A'}\` | ${theme.formatDateBR(t.created_at)}`
        )
        .join('\n')
    : '`Nenhum ticket registrado.`';

  const tgText = telegramAccesses.length
    ? telegramAccesses
        .slice(0, 5)
        .map(
          (tg) =>
            `- **${tg.product_name}** | TG: \`${tg.user_name}\` (\`${tg.user_id}\`)${tg.order_id ? ` | Pedido \`${tg.order_id}\`` : ''} | ${tg.used_at}`
        )
        .join('\n')
    : '';

  const medText = medCases.length
    ? medCases
        .map((m) => `- \`${m.med_id}\` | Pedido \`${m.order_id}\` | Protocolo: \`${m.protocol || 'N/A'}\` | ${theme.formatDateBR(m.created_at)}`)
        .join('\n')
    : '';

  const sections = [
    profileLines.join('\n'),
    crossLines.join('\n'),
    `**Compras Aprovadas (ultimas 6):**\n${ordersText}`,
    `**Historico de Tickets (ultimos 5):**\n${ticketsText}`,
  ];
  if (tgText) {
    sections.push(`**Acessos Resgatados no Telegram (ultimos 5):**\n${tgText}`);
  }
  if (medText) {
    sections.push(`**Casos de MED Registrados:**\n${medText}`);
  }

  const latestEligibleOrder = paidOrders.find((o) => ['PAID', 'DELIVERED'].includes(o.status));
  const buttons = [];

  if (latestEligibleOrder) {
    buttons.push(
      new ButtonBuilder()
        .setCustomId(`med_quick:${latestEligibleOrder.order_id}`)
        .setLabel(`Gerar Defesa MED (${latestEligibleOrder.order_id.slice(-6)})`)
        .setStyle(ButtonStyle.Danger)
    );
  }

  if (medCases.length > 0) {
    buttons.push(
      new ButtonBuilder()
        .setCustomId(`med_revert:${medCases[0].med_id}`)
        .setLabel(`Reverter MED (${medCases[0].med_id.slice(-6)})`)
        .setStyle(ButtonStyle.Secondary)
    );
  }

  buttons.push(
    new ButtonBuilder()
      .setCustomId(risk.isBlacklisted ? `bl_quick_remove:${discordId}` : `bl_quick_add:${discordId}`)
      .setLabel(risk.isBlacklisted ? 'Remover da Blacklist' : 'Adicionar na Blacklist')
      .setStyle(risk.isBlacklisted ? ButtonStyle.Success : ButtonStyle.Secondary)
  );

  const actionRows = buttons.length > 0 ? [new ActionRowBuilder().addComponents(buttons)] : [];

  const accentColor =
    risk.riskScore >= 70
      ? theme.colors.danger
      : risk.riskScore >= 30
        ? theme.colors.warning
        : null;

  return createContainer({
    color: accentColor,
    title: `Dossie de Cruzamento de Dados — ${user.username || discordId}`,
    sections,
    actionRows,
    footer: `Consulta gerada em ${theme.formatDateBR(new Date())}`,
  });
}

module.exports = {
  upsertDiscordUser,
  recordIdentifier,
  addToBlacklist,
  removeFromBlacklist,
  listBlacklist,
  checkBlacklist,
  findLinkedAccounts,
  evaluateUserRisk,
  sendSecurityAlert,
  searchPixTransactions,
  resolveDiscordIdFromQuery,
  buildDossierData,
  formatDossierContainer,
};