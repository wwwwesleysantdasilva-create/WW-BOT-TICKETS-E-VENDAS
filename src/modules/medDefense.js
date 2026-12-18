const fs = require('fs');
const path = require('path');
const { AttachmentBuilder } = require('discord.js');
const { getDb, getSetting } = require('../database/db');
const { paths } = require('../config/env');
const { generateId } = require('../utils/crypto');
const theme = require('../ui/theme');
const { createContainer, buildV2Payload } = require('../ui/containerHelper');
const { COMPANY_NAME, LOGO_DATA_URI } = require('../ui/brandAssets');
const dataCross = require('./dataCross');
const { logEvent, getEventsByOrder } = require('./auditService');
const {
  generateChannelTranscript,
  extractTranscriptMessagesHtml,
  renderLiveChannelMessagesHtml,
} = require('../utils/transcriptGenerator');

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function getTelegramAccessLogsForOrder(order) {
  if (!order) return [];
  const db = getDb();
  const seen = new Set();
  const results = [];

  const pushUnique = (row) => {
    if (!row) return;
    const key = `${row.invite_link}|${row.user_id}|${row.used_at}`;
    if (seen.has(key)) return;
    seen.add(key);
    results.push(row);
  };

  try {
    const byOrder = db
      .prepare('SELECT * FROM tg_access_logs WHERE order_id = ? ORDER BY id DESC')
      .all(order.order_id);
    for (const r of byOrder) pushUnique(r);

    const links = String(order.delivery_payload_snapshot || '').match(/https?:\/\/t\.me\/[^\s<>"'`]+/gi) || [];
    for (const rawLink of links) {
      const clean = rawLink.replace(/[),.;!?]+$/, '').trim();
      const byLink = db
        .prepare('SELECT * FROM tg_access_logs WHERE invite_link = ? ORDER BY id DESC LIMIT 1')
        .get(clean);
      if (byLink) pushUnique(byLink);
    }
  } catch {
    // tabela ainda nao inicializada
  }

  return results;
}

const EVENT_LABELS = {
  CART_OPENED: 'Carrinho Aberto',
  PIX_GENERATED: 'Cobrança Pix Gerada',
  PAYMENT_CONFIRMED: 'Pagamento Confirmado',
  ORDER_DELIVERED: 'Entrega Digital Concluída',
  TELEGRAM_ACCESS_REDEEMED: 'Acesso Resgatado no Telegram (Consumo Confirmado)',
  ORDER_CANCELLED: 'Pedido Cancelado',
  CART_TRANSCRIPT_SAVED: 'Transcript do Carrinho Salvo',
  BLACKLIST_ADDED: 'Bloqueio Antifraude Aplicado',
  BLACKLIST_REMOVED: 'Bloqueio Antifraude Removido',
  MED_DEFENSE_GENERATED: 'Dossiê de Defesa MED Emitido',
  MED_REVERTED: 'Registro MED Revertido',
  TICKET_OPENED: 'Atendimento Aberto',
  TICKET_CLAIMED: 'Atendimento Assumido',
  TICKET_CLOSED: 'Atendimento Encerrado',
  TICKET_RATED: 'Avaliação Registrada',
};

const TICKET_STATUS_LABELS = {
  OPEN: 'Aberto',
  CLAIMED: 'Em Atendimento',
  WAITING_STAFF: 'Aguardando Equipe',
  WAITING_CUSTOMER: 'Aguardando Cliente',
  CLOSED: 'Encerrado',
};

const DETAIL_KEY_LABELS = {
  source: 'Origem',
  gateway: 'Gateway',
  usedFallback: 'Fallback',
  externalId: 'ID Externo',
  txid: 'TxID',
  endToEndId: 'EndToEndId',
  payerName: 'Pagador',
  payerDocument: 'Documento',
  payerBank: 'Banco',
  amountNetCents: 'Valor Líquido',
  customerEmail: 'E-mail',
  dmOk: 'Entrega DM',
  channelOk: 'Entrega Tópico',
  roleOk: 'Cargo Atribuído',
  proofHash: 'SHA-256',
  type: 'Tipo',
  value: 'Registro',
  reason: 'Motivo',
  medId: 'Laudo MED',
  protocol: 'Protocolo',
  quantity: 'Quantidade',
  inviteLink: 'Link Resgatado',
  tgUserId: 'ID Telegram',
  tgName: 'Nome Telegram',
  tgUsername: 'Username Telegram',
  productName: 'Produto',
  groupId: 'Grupo Telegram',
  usedAt: 'Acessado em',
};

function formatAuditDetails(rawJson) {
  if (!rawJson) return '—';
  try {
    const obj = JSON.parse(rawJson);
    if (!obj || typeof obj !== 'object') return escapeHtml(String(rawJson));

    const ignoreKeys = new Set([
      'transcriptPath',
      'htmlPath',
      'txtPath',
      'cartChannelId',
      'dmMsgId',
      'channelMsgId',
      'stockInsufficient',
      'autoBlacklist',
      'embeddedTickets',
    ]);
    const parts = [];

    for (const [k, v] of Object.entries(obj)) {
      if (ignoreKeys.has(k) || v === null || v === undefined || v === '') continue;
      const label = DETAIL_KEY_LABELS[k] || k;
      let formatted = v;
      if (k === 'amountNetCents' && Number.isFinite(Number(v))) {
        formatted = theme.formatCurrency(v);
      } else if (typeof v === 'boolean') {
        formatted = v ? 'Sim' : 'Não';
      } else if (typeof v === 'object') {
        formatted = JSON.stringify(v);
      }
      parts.push(`<strong>${escapeHtml(label)}:</strong> ${escapeHtml(String(formatted))}`);
    }

    return parts.length > 0 ? parts.join(' &nbsp;•&nbsp; ') : 'Registro técnico interno';
  } catch {
    return escapeHtml(String(rawJson));
  }
}

function sanitizeEmbeddedChatHtml(html) {
  if (!html) return '';
  return String(html)
    .replace(/<div class="avatar">\s*<div class="avatar-ph"><\/div>\s*<\/div>/gi, '')
    .replace(/<div class="avatar">[\s\S]*?<\/div>/gi, '')
    .replace(
      /<div class="att-img">[\s\S]*?<\/div>/gi,
      '<div class="att-note">Anexo visual (QR Code / imagem) registrado na mensagem original.</div>'
    );
}

function findOrderForMed(identifier) {
  const db = getDb();
  const q = String(identifier || '').trim();
  return db
    .prepare(
      `SELECT o.*, p.name AS product_name, v.name AS variation_name, v.stock_type
       FROM orders o
       LEFT JOIN products p ON p.id = o.product_id
       LEFT JOIN product_variations v ON v.id = o.variation_id
       WHERE o.order_id = ? COLLATE NOCASE
          OR o.txid = ? COLLATE NOCASE
          OR o.end_to_end_id = ? COLLATE NOCASE
          OR o.external_id = ? COLLATE NOCASE
       ORDER BY o.created_at DESC LIMIT 1`
    )
    .get(q, q, q, q);
}

async function generateMedDefensePackage({
  client,
  orderQuery,
  protocol = '',
  reason = 'Contestacao Pix / MED aberta pelo pagador',
  actorId = 'STAFF',
  autoBlacklist = true,
}) {
  const db = getDb();
  const order = findOrderForMed(orderQuery);
  if (!order) {
    throw new Error(`Nenhum pedido encontrado para \`${orderQuery}\`.`);
  }

  const companyName = COMPANY_NAME;
  const storeName = getSetting('store_name', COMPANY_NAME);
  const medId = generateId('MED');
  const nowIso = new Date().toISOString();
  const nowBR = theme.formatDateBR(nowIso);

  if (order.status !== 'MED') {
    db.prepare("UPDATE orders SET status = 'MED' WHERE order_id = ?").run(order.order_id);
    db.prepare('UPDATE users SET med_count = med_count + 1, risk_score = 100 WHERE discord_id = ?').run(order.discord_id);
  }

  if (autoBlacklist) {
    const blReason = `MED registrado (${medId} | Pedido ${order.order_id})`;
    dataCross.addToBlacklist({
      type: 'DISCORD_ID',
      value: order.discord_id,
      reason: blReason,
      addedBy: actorId,
      orderId: order.order_id,
    });
    if (order.payer_document) {
      dataCross.addToBlacklist({
        type: 'DOCUMENT',
        value: order.payer_document,
        reason: blReason,
        addedBy: actorId,
        orderId: order.order_id,
      });
    }
    if (order.customer_email) {
      dataCross.addToBlacklist({
        type: 'EMAIL',
        value: order.customer_email,
        reason: blReason,
        addedBy: actorId,
        orderId: order.order_id,
      });
    }
  }

  let cartTranscriptPath = order.cart_transcript_path;
  let cartMessagesHtml = extractTranscriptMessagesHtml(cartTranscriptPath);

  if (!cartMessagesHtml && order.cart_channel_id && client) {
    const cartCh = await client.channels.fetch(order.cart_channel_id).catch(() => null);
    if (cartCh && cartCh.isTextBased()) {
      const live = await renderLiveChannelMessagesHtml(cartCh).catch(() => null);
      if (live?.html) cartMessagesHtml = live.html;

      if (!cartTranscriptPath || !fs.existsSync(cartTranscriptPath)) {
        cartTranscriptPath = await generateChannelTranscript(cartCh, {
          prefix: 'cart_med',
          referenceId: order.order_id,
          title: `Carrinho ${order.order_id}`,
          metadata: { Pedido: order.order_id, Cliente: order.discord_id, Status: 'MED' },
        }).catch(() => null);
        if (cartTranscriptPath) {
          db.prepare('UPDATE orders SET cart_transcript_path = ? WHERE order_id = ?').run(cartTranscriptPath, order.order_id);
        }
      }
    }
  }

  const user = db.prepare('SELECT * FROM users WHERE discord_id = ?').get(order.discord_id) || {};
  const linkedAccounts = dataCross.findLinkedAccounts(order.discord_id);
  const events = getEventsByOrder(order.order_id, 200);
  const tgAccessLogs = getTelegramAccessLogsForOrder(order);
  const userTickets = db
    .prepare('SELECT * FROM tickets WHERE discord_id = ? ORDER BY created_at DESC LIMIT 10')
    .all(order.discord_id);

  const embeddedTickets = [];
  for (const t of userTickets.slice(0, 5)) {
    let tHtml = extractTranscriptMessagesHtml(t.transcript_path);
    if (!tHtml && t.channel_id && client) {
      const tCh = await client.channels.fetch(t.channel_id).catch(() => null);
      if (tCh && tCh.isTextBased()) {
        const live = await renderLiveChannelMessagesHtml(tCh).catch(() => null);
        if (live?.html) tHtml = live.html;
      }
    }
    if (tHtml) {
      embeddedTickets.push({
        ticket: t,
        messagesHtml: sanitizeEmbeddedChatHtml(tHtml),
      });
    }
  }

  const cleanCartHtml = sanitizeEmbeddedChatHtml(cartMessagesHtml);

  const timelineRows = events
    .map(
      (ev) => `<tr>
        <td>${escapeHtml(theme.formatDateBR(ev.created_at))}</td>
        <td><strong>${escapeHtml(EVENT_LABELS[ev.event_type] || ev.event_type)}</strong></td>
        <td class="detail-cell">${formatAuditDetails(ev.details_json)}</td>
      </tr>`
    )
    .join('');

  const tgProofHtml = tgAccessLogs.length
    ? `<table class="kv-table">
        ${tgAccessLogs
          .map(
            (tg, idx) => `
          <tr><th>Acesso Telegram #${idx + 1}</th><td><strong>CONSUMO CONFIRMADO</strong> — Convite de uso único resgatado</td></tr>
          <tr><th>Conta Telegram</th><td>${escapeHtml(tg.user_name)} (${escapeHtml(tg.username)}) • ID Telegram: <code>${escapeHtml(tg.user_id)}</code></td></tr>
          <tr><th>Grupo / Produto</th><td>${escapeHtml(tg.product_name)} (Grupo ID: <code>${escapeHtml(tg.group_id)}</code>)</td></tr>
          <tr><th>Horário Exato de Entrada</th><td><strong>${escapeHtml(tg.used_at)}</strong></td></tr>
          <tr><th>Link Resgatado</th><td><code>${escapeHtml(tg.invite_link)}</code></td></tr>`
          )
          .join('')}
       </table>`
    : `<div class="empty-box">Nenhum resgate de link registrado no módulo de rastreamento Telegram para este pedido.</div>`;

  const tgDeclAddon = tgAccessLogs.length
    ? ` Além da entrega digital, o servidor registrou tecnicamente o <strong>acesso e consumo efetivo do produto no Telegram</strong> em <strong>${escapeHtml(tgAccessLogs[0].used_at)}</strong> pela conta <code>${escapeHtml(tgAccessLogs[0].user_name)}</code> (ID Telegram <code>${escapeHtml(tgAccessLogs[0].user_id)}</code>), encerrando integralmente qualquer alegação de não recebimento.`
    : '';

  const ticketSummaryRows = userTickets
    .map(
      (t) => `<tr>
        <td><code>${escapeHtml(t.ticket_id)}</code></td>
        <td>${escapeHtml(t.category_label)}</td>
        <td>${escapeHtml(TICKET_STATUS_LABELS[t.status] || t.status)}</td>
        <td>${escapeHtml(theme.formatDateBR(t.created_at))}</td>
      </tr>`
    )
    .join('');

  const cartSectionHtml = cleanCartHtml
    ? `<div class="chat-box">${cleanCartHtml}</div>`
    : `<div class="empty-box">Histórico de mensagens do carrinho não disponível.</div>`;

  const ticketsAnnexHtml = embeddedTickets.length
    ? embeddedTickets
        .map(
          ({ ticket: t, messagesHtml }) => `
          <div class="ticket-block">
            <div class="ticket-meta">
              <strong>Ticket <code>${escapeHtml(t.ticket_id)}</code></strong> &nbsp;•&nbsp; ${escapeHtml(t.category_label)}
              &nbsp;•&nbsp; Status: <strong>${escapeHtml(TICKET_STATUS_LABELS[t.status] || t.status)}</strong>
              &nbsp;•&nbsp; Aberto em ${escapeHtml(theme.formatDateBR(t.created_at))}
            </div>
            <div class="chat-box">${messagesHtml}</div>
          </div>`
        )
        .join('\n')
    : `<div class="empty-box">Nenhum histórico de atendimento registrado para este comprador.</div>`;

  const html = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${escapeHtml(companyName)} — Relatório de Defesa MED (${escapeHtml(order.order_id)})</title>
<style>
  @page { size: A4; margin: 14mm; }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    width: 100%;
    background: #f4f4f5;
    color: #18181b;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    font-size: 13px;
    line-height: 1.5;
    -webkit-text-size-adjust: 100%;
  }
  .page { width: 100%; padding: 20px 14px; }
  .sheet {
    width: 100%;
    max-width: 820px;
    margin: 0 auto;
    background: #ffffff;
    border: 1px solid #d4d4d8;
    border-radius: 6px;
    padding: 32px;
  }
  .top {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 16px;
    padding-bottom: 18px;
    margin-bottom: 20px;
    border-bottom: 2px solid #27272a;
  }
  .brand-left { display: flex; align-items: center; gap: 14px; min-width: 0; }
  .brand-logo { width: 56px; height: 56px; object-fit: contain; flex-shrink: 0; }
  .brand-text { min-width: 0; }
  .company-name {
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 1.2px;
    text-transform: uppercase;
    color: #52525b;
    margin-bottom: 2px;
  }
  .top h1 { margin: 0 0 4px 0; font-size: 18px; font-weight: 700; letter-spacing: -0.2px; color: #18181b; }
  .top-sub { font-size: 12px; color: #52525b; overflow-wrap: anywhere; }
  .doc-badge {
    border: 1px solid #3f3f46;
    background: #f4f4f5;
    color: #18181b;
    padding: 6px 11px;
    border-radius: 4px;
    font-weight: 700;
    font-size: 10.5px;
    letter-spacing: 0.7px;
    text-transform: uppercase;
    white-space: nowrap;
    flex-shrink: 0;
  }
  .decl {
    background: #fafafa;
    border: 1px solid #e4e4e7;
    border-left: 3px solid #27272a;
    padding: 13px 15px;
    border-radius: 4px;
    font-size: 12.5px;
    color: #27272a;
    overflow-wrap: anywhere;
  }
  h2 {
    font-size: 12px;
    font-weight: 700;
    letter-spacing: 0.6px;
    text-transform: uppercase;
    color: #18181b;
    background: #f4f4f5;
    border-left: 3px solid #27272a;
    padding: 8px 12px;
    margin: 24px 0 10px 0;
    border-radius: 2px;
  }
  table { width: 100%; table-layout: fixed; border-collapse: collapse; margin-bottom: 12px; font-size: 12.5px; }
  th, td {
    border: 1px solid #e4e4e7;
    padding: 8px 10px;
    text-align: left;
    vertical-align: top;
    overflow-wrap: anywhere;
    word-break: break-word;
  }
  th { background: #f4f4f5; font-weight: 600; color: #27272a; }
  .kv-table th { width: 32%; }
  .kv-table td { width: 68%; }
  .timeline-table th:nth-child(1) { width: 22%; }
  .timeline-table th:nth-child(2) { width: 26%; }
  .timeline-table th:nth-child(3) { width: 52%; }
  .tickets-table th:nth-child(1) { width: 28%; }
  .tickets-table th:nth-child(2) { width: 26%; }
  .tickets-table th:nth-child(3) { width: 22%; }
  .tickets-table th:nth-child(4) { width: 24%; }
  .detail-cell { font-size: 12px; color: #3f3f46; }
  code {
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 11.5px;
    background: #f4f4f5;
    border: 1px solid #e4e4e7;
    padding: 1px 4px;
    border-radius: 3px;
    color: #18181b;
    overflow-wrap: anywhere;
    word-break: break-word;
  }
  .snapshot-label { font-size: 12px; font-weight: 600; color: #27272a; margin: 8px 0 4px 0; }
  pre {
    background: #fafafa;
    border: 1px solid #e4e4e7;
    padding: 11px 13px;
    border-radius: 4px;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    word-break: break-word;
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 11.5px;
    color: #18181b;
    margin: 0 0 12px 0;
  }
  .empty-box {
    padding: 12px 14px;
    background: #fafafa;
    border: 1px dashed #d4d4d8;
    border-radius: 4px;
    font-size: 12.5px;
    color: #71717a;
  }
  .ticket-block { margin-bottom: 18px; }
  .ticket-meta {
    font-size: 12px;
    background: #2b2d31;
    color: #dbdee1;
    padding: 9px 14px;
    border: 1px solid #1e1f22;
    border-bottom: 1px solid #3f4147;
    border-radius: 8px 8px 0 0;
    overflow-wrap: anywhere;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  .ticket-meta strong { color: #f2f3f5; }
  .ticket-meta code { background: #1e1f22; border: 1px solid #3f4147; color: #f2f3f5; }
  .chat-box {
    border: 1px solid #1e1f22;
    border-radius: 0 0 8px 8px;
    background: #313338;
    color: #dbdee1;
    padding: 8px 16px;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  .annex-cart .chat-box { border-radius: 8px; }
  .avatar { display: none !important; }
  .chat-box .msg { padding: 12px 0; border-bottom: 1px solid #3f4147; }
  .chat-box .msg:last-child { border-bottom: none; }
  .chat-box .msg-body { width: 100%; min-width: 0; }
  .chat-box .msg-head { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-bottom: 6px; font-size: 12.5px; }
  .chat-box .author { font-weight: 600; color: #f2f3f5; }
  .chat-box .author-id { font-size: 11px; color: #949ba4; font-family: monospace; }
  .chat-box .ts { font-size: 11px; color: #949ba4; margin-left: auto; }
  .chat-box .badge.bot { background: #5865f2; color: #ffffff; font-size: 9.5px; font-weight: 700; padding: 2px 5px; border-radius: 3px; }
  .chat-box .msg-text, .chat-box .v2-text { font-size: 12.5px; color: #dbdee1; margin-bottom: 6px; overflow-wrap: anywhere; word-break: break-word; }
  .chat-box .msg-text strong, .chat-box .v2-text strong { color: #f2f3f5; }
  .chat-box .v2-container { background: #2b2d31; border: 1px solid #3f4147; border-left-width: 4px; border-left-style: solid; border-radius: 8px; padding: 12px 14px; margin: 6px 0; overflow-wrap: anywhere; }
  .chat-box .embed { background: #2b2d31; border: 1px solid #3f4147; border-left-width: 4px; border-left-style: solid; border-radius: 4px; padding: 10px 12px; margin: 6px 0; overflow-wrap: anywhere; }
  .chat-box .embed-title, .chat-box .md-h3 { font-size: 14px; font-weight: 700; color: #f2f3f5; margin: 2px 0 6px 0; }
  .chat-box .md-sub { font-size: 11.5px; color: #949ba4; margin-top: 6px; }
  .chat-box code, .chat-box code.inline { background: #1e1f22; border: 1px solid #26282c; padding: 1px 5px; border-radius: 4px; font-size: 11.5px; color: #dbdee1; overflow-wrap: anywhere; word-break: break-all; }
  .chat-box pre { background: #232428; border: 1px solid #1e1f22; padding: 10px 12px; border-radius: 6px; color: #dbdee1; margin: 6px 0; }
  .chat-box pre code { background: transparent; border: none; padding: 0; }
  .chat-box .att-note { margin-top: 6px; font-size: 11.5px; color: #b5bac1; background: #232428; border: 1px solid #3f4147; padding: 6px 10px; border-radius: 6px; display: inline-block; }
  .chat-box .att-file { margin-top: 5px; font-size: 12px; color: #b5bac1; }
  .chat-box .att-file a { color: #00a8fc; text-decoration: none; }
  .page-break { margin-top: 24px; }
  .foot { margin-top: 28px; padding-top: 12px; border-top: 1px solid #d4d4d8; font-size: 11px; color: #52525b; text-align: center; }
  @media (max-width: 640px) {
    .page { padding: 8px; }
    .sheet { padding: 16px 14px; border-radius: 4px; }
    .top { flex-direction: column; align-items: flex-start; gap: 10px; }
    .top h1 { font-size: 16px; }
    th, td { padding: 6px 8px; font-size: 12px; }
    .kv-table th { width: 38%; }
    .kv-table td { width: 62%; }
    .timeline-table th:nth-child(1) { width: 26%; }
    .timeline-table th:nth-child(2) { width: 26%; }
    .timeline-table th:nth-child(3) { width: 48%; }
  }
  @media print {
    html, body { background: #ffffff; }
    .page { padding: 0; }
    .sheet { border: none; border-radius: 0; padding: 0; max-width: 100%; }
    h2 { break-after: avoid; }
    tr, .msg { break-inside: avoid; }
    .page-break { page-break-before: always; break-before: page; }
  }
</style>
</head>
<body>
  <div class="page">
    <div class="sheet">
      <div class="top">
        <div class="brand-left">
          <img class="brand-logo" src="${LOGO_DATA_URI}" alt="${escapeHtml(companyName)}">
          <div class="brand-text">
            <div class="company-name">${escapeHtml(companyName)}${storeName && storeName !== companyName ? ` • ${escapeHtml(storeName)}` : ''}</div>
            <h1>Relatório Técnico de Defesa — MED (Pix)</h1>
            <div class="top-sub">
              Laudo <code>${escapeHtml(medId)}</code> &nbsp;•&nbsp; Pedido <code>${escapeHtml(order.order_id)}</code> &nbsp;•&nbsp; Emitido em ${escapeHtml(nowBR)}
            </div>
          </div>
        </div>
        <div class="doc-badge">Documento Oficial</div>
      </div>

      <div class="decl">
        <strong>Declaração de Entrega Digital Integral (${escapeHtml(companyName)}):</strong><br>
        A empresa <strong>${escapeHtml(companyName)}</strong> comprova, por meio dos registros bancários, criptográficos e históricos de atendimento constantes neste relatório, que a transação Pix <code>${escapeHtml(order.end_to_end_id || order.txid || order.order_id)}</code> foi liquidada e teve o bem digital entregue integralmente ao comprador em <strong>${escapeHtml(theme.formatDateBR(order.delivered_at))}</strong>, inexistindo falha operacional ou desacordo comercial.${tgDeclAddon}
        ${protocol ? `<br><strong>Protocolo da Contestação:</strong> <code>${escapeHtml(protocol)}</code>` : ''}
        <br><strong>Motivo Registrado:</strong> ${escapeHtml(reason)}
      </div>

      <h2>1. Dados Bancários e da Transação Pix</h2>
      <table class="kv-table">
        <tr><th>Pedido Interno</th><td><code>${escapeHtml(order.order_id)}</code></td></tr>
        <tr><th>Gateway Processador</th><td>${escapeHtml(order.gateway || 'N/A')} (ID Externo: <code>${escapeHtml(order.external_id || 'N/A')}</code>)</td></tr>
        <tr><th>TxID</th><td><code>${escapeHtml(order.txid || 'N/A')}</code></td></tr>
        <tr><th>EndToEndId (E2E)</th><td><code>${escapeHtml(order.end_to_end_id || 'N/A')}</code></td></tr>
        <tr><th>Item Adquirido</th><td><strong>${escapeHtml(order.product_name || 'N/A')}</strong> — ${escapeHtml(order.variation_name || 'N/A')} (Qtd: ${escapeHtml(order.quantity)})</td></tr>
        <tr><th>Valor Pago</th><td><strong>${escapeHtml(theme.formatCurrency(order.amount_net_cents))}</strong> (Bruto: ${escapeHtml(theme.formatCurrency(order.amount_gross_cents))} • Desconto: ${escapeHtml(theme.formatCurrency(order.amount_discount_cents))})</td></tr>
        <tr><th>Pagador Pix</th><td>${escapeHtml(order.payer_name || 'N/A')} • Documento: <code>${escapeHtml(order.payer_document || 'N/A')}</code>${order.payer_bank ? ` • Banco: ${escapeHtml(order.payer_bank)}` : ''}</td></tr>
        <tr><th>Registro Temporal</th><td>Criado: ${escapeHtml(theme.formatDateBR(order.created_at))} (UTC: ${escapeHtml(theme.formatDateISO(order.created_at))})<br>Confirmado: ${escapeHtml(theme.formatDateBR(order.paid_at))} (UTC: ${escapeHtml(theme.formatDateISO(order.paid_at))})</td></tr>
      </table>

      <h2>2. Identidade Digital e Vínculo do Comprador</h2>
      <table class="kv-table">
        <tr><th>Identificador Discord</th><td><code>${escapeHtml(order.discord_id)}</code> — ${escapeHtml(user.username || 'N/A')}${user.global_name ? ` (${escapeHtml(user.global_name)})` : ''}</td></tr>
        <tr><th>Histórico da Conta</th><td>Criação: ${escapeHtml(theme.formatDateBR(user.account_created_at))} • Entrada no servidor: ${escapeHtml(theme.formatDateBR(user.joined_server_at))}</td></tr>
        <tr><th>E-mail no Checkout</th><td>${escapeHtml(order.customer_email || 'Não informado')}</td></tr>
        <tr><th>Contas Vinculadas</th><td>${linkedAccounts.length ? escapeHtml(linkedAccounts.map((a) => `${a.discord_id} (${a.type})`).join(', ')) : 'Nenhuma conta alternativa identificada'}</td></tr>
      </table>

      <h2>3. Comprovação Técnica da Entrega Automática</h2>
      <table class="kv-table">
        <tr><th>Data e Hora da Entrega</th><td>${escapeHtml(theme.formatDateBR(order.delivered_at))} (UTC: ${escapeHtml(theme.formatDateISO(order.delivered_at))})</td></tr>
        <tr><th>Entrega via Mensagem Direta</th><td>${order.delivery_dm_ok ? `<strong>Confirmada</strong> (ID da mensagem: <code>${escapeHtml(order.delivery_dm_msg_id)}</code>)` : 'DM bloqueada pelo comprador'}</td></tr>
        <tr><th>Entrega no Tópico Privado</th><td>${order.delivery_channel_ok ? `<strong>Confirmada</strong> (Tópico: <code>${escapeHtml(order.cart_channel_id)}</code> • Msg: <code>${escapeHtml(order.delivery_channel_msg_id)}</code>)` : 'Não registrada'}</td></tr>
        <tr><th>Atribuição de Cargo</th><td>${order.delivery_role_ok ? 'Atribuído automaticamente' : 'Não aplicável'}</td></tr>
        <tr><th>Hash de Integridade (SHA-256)</th><td><code>${escapeHtml(order.delivery_proof_hash || 'N/A')}</code></td></tr>
      </table>
      <div class="snapshot-label">Conteúdo Digital Entregue (Snapshot Auditável):</div>
      <pre>${escapeHtml(order.delivery_payload_snapshot || 'Sem snapshot registrado.')}</pre>

      <h2>4. Prova de Acesso e Consumo no Telegram</h2>
      ${tgProofHtml}

      <h2>5. Linha do Tempo Auditável</h2>
      <table class="timeline-table">
        <tr><th>Data / Hora (BRT)</th><th>Evento</th><th>Detalhamento</th></tr>
        ${timelineRows || '<tr><td colspan="3">Sem eventos registrados.</td></tr>'}
      </table>

      <h2>6. Resumo de Atendimentos (Tickets)</h2>
      <table class="tickets-table">
        <tr><th>Ticket ID</th><th>Categoria</th><th>Status</th><th>Abertura</th></tr>
        ${ticketSummaryRows || '<tr><td colspan="4">Nenhum ticket registrado para este comprador.</td></tr>'}
      </table>

      <div class="page-break annex-cart">
        <h2>Anexo I — Histórico do Carrinho (${escapeHtml(order.order_id)})</h2>
        ${cartSectionHtml}
      </div>

      <div class="page-break">
        <h2>Anexo II — Histórico de Atendimentos (${embeddedTickets.length})</h2>
        ${ticketsAnnexHtml}
      </div>

      <div class="foot">
        <strong>${escapeHtml(companyName)}</strong> — Relatório Técnico Unificado de Defesa de MED (${escapeHtml(medId)}) • Documento formatado para exportação em PDF.
      </div>
    </div>
  </div>
</body>
</html>`;

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const fileName = `DEFESA_MED_WW_SENSI_${order.order_id}_${stamp}.html`;
  const htmlPath = path.join(paths.medDir, fileName);

  fs.writeFileSync(htmlPath, html, 'utf8');

  db.prepare(
    `INSERT INTO med_cases (med_id, order_id, discord_id, protocol, reason, html_path, txt_path, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(medId, order.order_id, order.discord_id, protocol || null, reason, htmlPath, '', actorId);

  logEvent({
    eventType: 'MED_DEFENSE_GENERATED',
    discordId: order.discord_id,
    orderId: order.order_id,
    actorId,
    details: { medId, protocol, htmlPath, autoBlacklist, embeddedTickets: embeddedTickets.length },
  });

  const attachments = [new AttachmentBuilder(htmlPath, { name: fileName })];

  const tgSummaryLine = tgAccessLogs.length
    ? `**Acesso Telegram:** \`CONFIRMADO\` (${tgAccessLogs[0].user_name} • ID \`${tgAccessLogs[0].user_id}\` em \`${tgAccessLogs[0].used_at}\`)`
    : '**Acesso Telegram:** `Sem resgate registrado`';

  const summaryContainer = createContainer({
    color: theme.colors.danger,
    title: `${companyName} — Defesa de MED (${medId})`,
    sections: [
      [
        `**Pedido:** \`${order.order_id}\` | **Valor:** \`${theme.formatCurrency(order.amount_net_cents)}\``,
        `**Comprador:** <@${order.discord_id}> (\`${order.discord_id}\`)`,
        `**Pagador Pix:** \`${order.payer_name || 'N/A'}\` | **Doc:** \`${order.payer_document || 'N/A'}\``,
        `**TxID:** \`${order.txid || 'N/A'}\` | **EndToEndId:** \`${order.end_to_end_id || 'N/A'}\``,
        tgSummaryLine,
        `**Protocolo:** \`${protocol || 'Nao informado'}\``,
        `**Blacklist Automatica:** \`${autoBlacklist ? 'APLICADA (ID + CPF/CNPJ + E-mail)' : 'NAO APLICADA'}\``,
      ].join('\n'),
      [
        '**Arquivo Unificado Anexado (pronto para PDF):**',
        `- \`${fileName}\``,
        `- Inclui: Logo **${companyName}**, Laudo Bancario/SHA-256, Prova Telegram (${tgAccessLogs.length}), Audit Trail, Carrinho (${cleanCartHtml ? 'embutido' : 'sem mensagens'}) e \`${embeddedTickets.length}\` ticket(s).`,
      ].join('\n'),
    ],
    footer: `Salvo permanentemente no volume /data/med | ${nowBR}`,
  });

  const medChannelId = getSetting('log_med_channel_id', '');
  if (medChannelId && client) {
    const ch = await client.channels.fetch(medChannelId).catch(() => null);
    if (ch && ch.isTextBased()) {
      await ch.send(buildV2Payload(summaryContainer, { files: attachments })).catch(() => {});
    }
  }

  return {
    medId,
    order,
    htmlPath,
    txtPath: '',
    summaryContainer,
    attachments,
  };
}

function revertMedCase(medOrOrderId, actorId = 'STAFF') {
  const db = getDb();
  const q = String(medOrOrderId || '').trim();
  const medCase = db
    .prepare(
      'SELECT * FROM med_cases WHERE med_id = ? COLLATE NOCASE OR order_id = ? COLLATE NOCASE ORDER BY created_at DESC LIMIT 1'
    )
    .get(q, q);

  if (!medCase) {
    throw new Error(`Nenhum registro de MED encontrado para \`${q}\`.`);
  }

  const order = db.prepare('SELECT * FROM orders WHERE order_id = ?').get(medCase.order_id);
  const nextOrderStatus = order?.delivered_at ? 'DELIVERED' : 'PAID';

  const tx = db.transaction(() => {
    db.prepare('DELETE FROM med_cases WHERE med_id = ?').run(medCase.med_id);
    if (order) {
      db.prepare('UPDATE orders SET status = ? WHERE order_id = ?').run(nextOrderStatus, order.order_id);
    }
    db.prepare('UPDATE users SET med_count = MAX(0, med_count - 1) WHERE discord_id = ?').run(medCase.discord_id);
    db.prepare('DELETE FROM blacklist WHERE order_id = ?').run(medCase.order_id);

    const stillBlacklisted = db
      .prepare("SELECT 1 FROM blacklist WHERE type = 'DISCORD_ID' AND normalized_value = ?")
      .get(medCase.discord_id);

    if (!stillBlacklisted) {
      db.prepare('UPDATE users SET is_blacklisted = 0, blacklist_reason = NULL WHERE discord_id = ?').run(medCase.discord_id);
    }
  });

  tx();

  logEvent({
    eventType: 'MED_REVERTED',
    discordId: medCase.discord_id,
    orderId: medCase.order_id,
    actorId,
    details: { medId: medCase.med_id, restoredStatus: nextOrderStatus },
  });

  return {
    medId: medCase.med_id,
    orderId: medCase.order_id,
    discordId: medCase.discord_id,
    restoredStatus: nextOrderStatus,
  };
}

module.exports = {
  generateMedDefensePackage,
  revertMedCase,
};