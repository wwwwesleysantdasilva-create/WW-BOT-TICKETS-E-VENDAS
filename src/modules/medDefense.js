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
    dataCross.addToBlacklist({ type: 'DISCORD_ID', value: order.discord_id, reason: blReason, addedBy: actorId, orderId: order.order_id });
    if (order.payer_document) {
      dataCross.addToBlacklist({ type: 'DOCUMENT', value: order.payer_document, reason: blReason, addedBy: actorId, orderId: order.order_id });
    }
    if (order.customer_email) {
      dataCross.addToBlacklist({ type: 'EMAIL', value: order.customer_email, reason: blReason, addedBy: actorId, orderId: order.order_id });
    }
  }

  // Captura o historico do carrinho (de transcript salvo ou direto do topico aberto)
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
  const userTickets = db
    .prepare('SELECT * FROM tickets WHERE discord_id = ? ORDER BY created_at DESC LIMIT 10')
    .all(order.discord_id);

  // Captura os historicos dos tickets (salvos ou ao vivo se abertos) para embutir no mesmo HTML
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
        messagesHtml: tHtml,
      });
    }
  }

  const timelineRows = events
    .map(
      (ev) => `<tr>
        <td>${escapeHtml(theme.formatDateBR(ev.created_at))}</td>
        <td><code>${escapeHtml(ev.event_type)}</code></td>
        <td style="word-break:break-word;font-size:12px;">${escapeHtml(ev.details_json || '-')}</td>
      </tr>`
    )
    .join('');

  const ticketSummaryRows = userTickets
    .map(
      (t) => `<tr>
        <td><code>${escapeHtml(t.ticket_id)}</code></td>
        <td>${escapeHtml(t.category_label)}</td>
        <td>${escapeHtml(t.status)}</td>
        <td>${escapeHtml(theme.formatDateBR(t.created_at))}</td>
      </tr>`
    )
    .join('');

  const cartSectionHtml = cartMessagesHtml
    ? `<div class="chat-box">${cartMessagesHtml}</div>`
    : `<div class="empty-box">Historico de mensagens do carrinho nao disponivel (topico encerrado sem mensagens registradas).</div>`;

  const ticketsAnnexHtml = embeddedTickets.length
    ? embeddedTickets
        .map(
          ({ ticket: t, messagesHtml }) => `
          <div class="ticket-block">
            <div class="ticket-meta">
              <strong>Ticket <code>${escapeHtml(t.ticket_id)}</code></strong> — ${escapeHtml(t.category_label)}
              | Status: <code>${escapeHtml(t.status)}</code>
              | Aberto em: ${escapeHtml(theme.formatDateBR(t.created_at))}
            </div>
            <div class="chat-box">${messagesHtml}</div>
          </div>`
        )
        .join('\n')
    : `<div class="empty-box">Nenhum historico de ticket encontrado para este comprador.</div>`;

  const html = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${escapeHtml(companyName)} — Dossie Defesa MED ${escapeHtml(order.order_id)}</title>
<style>
  * { box-sizing: border-box; }
  body { font-family: "Segoe UI", -apple-system, BlinkMacSystemFont, Roboto, Arial, sans-serif; color: #111827; background: #f3f4f6; margin: 0; padding: 24px; line-height: 1.5; }
  .sheet { max-width: 940px; margin: 0 auto; background: #ffffff; padding: 36px; border: 1px solid #d1d5db; border-radius: 10px; box-shadow: 0 4px 20px rgba(0,0,0,0.05); }
  .top { border-bottom: 3px solid #111827; padding-bottom: 18px; margin-bottom: 22px; display: flex; justify-content: space-between; align-items: center; gap: 16px; }
  .brand-left { display: flex; align-items: center; gap: 16px; }
  .brand-logo { width: 64px; height: 64px; border-radius: 12px; object-fit: contain; background: #111214; padding: 6px; border: 1px solid #d4af37; flex-shrink: 0; }
  .company-name { font-size: 13px; font-weight: 800; letter-spacing: 1.2px; color: #9a7b1c; text-transform: uppercase; margin-bottom: 2px; }
  .top h1 { margin: 0 0 4px 0; font-size: 20px; text-transform: uppercase; letter-spacing: 0.3px; color: #111827; }
  .top-sub { font-size: 12.5px; color: #4b5563; }
  .badge-med { background: #b91c1c; color: #ffffff; padding: 7px 14px; border-radius: 6px; font-weight: 700; font-size: 12px; white-space: nowrap; letter-spacing: 0.5px; }
  h2 { font-size: 14px; background: #f8fafc; padding: 9px 14px; border-left: 4px solid #111827; margin: 26px 0 12px 0; text-transform: uppercase; letter-spacing: 0.4px; color: #111827; }
  table { width: 100%; border-collapse: collapse; margin-bottom: 14px; font-size: 13px; }
  th, td { border: 1px solid #cbd5e1; padding: 8px 11px; text-align: left; vertical-align: top; }
  th { background: #f8fafc; font-weight: 700; width: 32%; color: #1f2937; }
  pre { background: #f8fafc; border: 1px solid #cbd5e1; padding: 12px; border-radius: 6px; white-space: pre-wrap; word-break: break-word; font-size: 12px; margin: 6px 0 14px 0; }
  code { font-family: Consolas, Monaco, monospace; font-size: 12px; background: #f1f5f9; padding: 1px 5px; border-radius: 4px; color: #0f172a; }
  .decl { background: #fffbeb; border: 1px solid #d4af37; padding: 14px 16px; border-radius: 6px; font-size: 13px; color: #1f2937; }
  .empty-box { padding: 14px; background: #f8fafc; border: 1px dashed #cbd5e1; border-radius: 6px; font-size: 13px; color: #64748b; }
  .ticket-block { margin-bottom: 20px; }
  .ticket-meta { font-size: 13px; background: #f1f5f9; padding: 8px 12px; border: 1px solid #cbd5e1; border-bottom: none; border-radius: 6px 6px 0 0; }
  .chat-box { border: 1px solid #cbd5e1; border-radius: 0 0 6px 6px; background: #ffffff; padding: 8px 14px; }
  .annex-cart .chat-box { border-radius: 6px; }
  .msg { display: flex; gap: 12px; padding: 10px 0; border-bottom: 1px solid #e2e8f0; }
  .msg:last-child { border-bottom: none; }
  .avatar img, .avatar-ph { width: 34px; height: 34px; border-radius: 50%; object-fit: cover; background: #e2e8f0; flex-shrink: 0; }
  .msg-body { flex: 1; min-width: 0; }
  .msg-head { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-bottom: 4px; font-size: 12.5px; }
  .author { font-weight: 700; color: #111827; }
  .author-id { font-size: 11px; color: #64748b; font-family: monospace; }
  .ts { font-size: 11px; color: #64748b; margin-left: auto; }
  .badge.bot { background: #4f46e5; color: #fff; font-size: 9.5px; font-weight: 700; padding: 1px 5px; border-radius: 3px; }
  .msg-text, .v2-text { word-wrap: break-word; font-size: 13px; margin-bottom: 5px; color: #1f2937; }
  .v2-container { background: #f8fafc; border: 1px solid #e2e8f0; border-left: 4px solid #64748b; border-radius: 5px; padding: 10px 12px; margin: 5px 0; }
  .embed { background: #f8fafc; border: 1px solid #e2e8f0; border-left: 4px solid #4f46e5; border-radius: 5px; padding: 9px 11px; margin: 5px 0; }
  .embed-title { font-weight: 700; margin-bottom: 3px; color: #111827; }
  .embed-field { margin-top: 5px; }
  .md-h3 { font-size: 14px; font-weight: 700; color: #111827; margin: 3px 0; }
  .md-sub { font-size: 11.5px; color: #64748b; margin-top: 3px; }
  code.inline { background: #e2e8f0; padding: 1px 4px; border-radius: 3px; font-size: 12px; color: #0f172a; }
  .att-img img { max-width: 280px; max-height: 240px; border-radius: 5px; margin-top: 5px; border: 1px solid #cbd5e1; }
  .att-file { margin-top: 5px; font-size: 12px; }
  .att-file a { color: #2563eb; }
  .page-break { margin-top: 28px; }
  .foot { margin-top: 32px; padding-top: 14px; border-top: 1px solid #cbd5e1; font-size: 11.5px; color: #4b5563; text-align: center; }
  @media print {
    body { background: #ffffff; padding: 0; }
    .sheet { border: none; border-radius: 0; box-shadow: none; padding: 0; max-width: 100%; }
    h2 { break-after: avoid; }
    tr, .msg { break-inside: avoid; }
    .page-break { page-break-before: always; break-before: page; }
  }
</style>
</head>
<body>
  <div class="sheet">
    <div class="top">
      <div class="brand-left">
        <img class="brand-logo" src="${LOGO_DATA_URI}" alt="${escapeHtml(companyName)}">
        <div>
          <div class="company-name">${escapeHtml(companyName)}${storeName && storeName !== companyName ? ` — ${escapeHtml(storeName)}` : ''}</div>
          <h1>Dossie Unificado de Defesa Pix (MED)</h1>
          <div class="top-sub">
            Laudo: <code>${escapeHtml(medId)}</code> | Pedido: <code>${escapeHtml(order.order_id)}</code> | Emitido em: ${escapeHtml(nowBR)}
          </div>
        </div>
      </div>
      <div class="badge-med">DEFESA DE MED</div>
    </div>

    <div class="decl">
      <strong>Declaracao Oficial de Entrega Digital Integral (${escapeHtml(companyName)}):</strong><br>
      A empresa <strong>${escapeHtml(companyName)}</strong> comprova por meio dos registros bancarios, criptograficos e conversas anexas neste documento unico que a transacao Pix <code>${escapeHtml(order.end_to_end_id || order.txid || order.order_id)}</code> foi devidamente liquidada e teve o bem digital entregue automaticamente ao comprador em <strong>${escapeHtml(theme.formatDateBR(order.delivered_at))}</strong>, inexistindo falha na entrega ou desacordo comercial.
      ${protocol ? `<br><strong>Protocolo da Contestacao:</strong> <code>${escapeHtml(protocol)}</code>` : ''}
      <br><strong>Motivo Registrado:</strong> ${escapeHtml(reason)}
    </div>

    <h2>1. Dados Bancarios e da Transacao Pix</h2>
    <table>
      <tr><th>Pedido Interno (Order ID)</th><td><code>${escapeHtml(order.order_id)}</code></td></tr>
      <tr><th>Gateway Processador</th><td>${escapeHtml(order.gateway || 'N/A')} (ID Externo: <code>${escapeHtml(order.external_id || 'N/A')}</code>)</td></tr>
      <tr><th>TxID</th><td><code>${escapeHtml(order.txid || 'N/A')}</code></td></tr>
      <tr><th>EndToEndId (E2E)</th><td><code>${escapeHtml(order.end_to_end_id || 'N/A')}</code></td></tr>
      <tr><th>Produto / Variacao</th><td><strong>${escapeHtml(order.product_name || 'N/A')}</strong> — ${escapeHtml(order.variation_name || 'N/A')} (Qtd: ${escapeHtml(order.quantity)})</td></tr>
      <tr><th>Valor Pago</th><td><strong>${escapeHtml(theme.formatCurrency(order.amount_net_cents))}</strong> (Bruto: ${escapeHtml(theme.formatCurrency(order.amount_gross_cents))} | Desconto: ${escapeHtml(theme.formatCurrency(order.amount_discount_cents))})</td></tr>
      <tr><th>Pagador (Nome / Documento / Banco)</th><td>${escapeHtml(order.payer_name || 'N/A')} | Doc: <code>${escapeHtml(order.payer_document || 'N/A')}</code> | Banco: ${escapeHtml(order.payer_bank || 'N/A')}</td></tr>
      <tr><th>Timestamps (Criacao / Confirmacao)</th><td>Criado: ${escapeHtml(theme.formatDateBR(order.created_at))} (UTC: ${escapeHtml(theme.formatDateISO(order.created_at))})<br>Confirmado: ${escapeHtml(theme.formatDateBR(order.paid_at))} (UTC: ${escapeHtml(theme.formatDateISO(order.paid_at))})</td></tr>
    </table>

    <h2>2. Prova de Vinculo e Identidade Digital do Comprador</h2>
    <table>
      <tr><th>Discord ID / Usuario</th><td><code>${escapeHtml(order.discord_id)}</code> — ${escapeHtml(user.username || 'N/A')} (${escapeHtml(user.global_name || 'N/A')})</td></tr>
      <tr><th>Criacao da Conta / Entrada no Servidor</th><td>Conta criada: ${escapeHtml(theme.formatDateBR(user.account_created_at))} | Entrada no servidor: ${escapeHtml(theme.formatDateBR(user.joined_server_at))}</td></tr>
      <tr><th>E-mail no Checkout</th><td>${escapeHtml(order.customer_email || 'Nao informado')}</td></tr>
      <tr><th>Contas Alternativas Cruzadas</th><td>${linkedAccounts.length ? escapeHtml(linkedAccounts.map((a) => `${a.discord_id} (${a.type})`).join(', ')) : 'Nenhuma'}</td></tr>
    </table>

    <h2>3. Log Tecnico Auditavel da Entrega Automatica</h2>
    <table>
      <tr><th>Data/Hora Exata da Entrega</th><td>${escapeHtml(theme.formatDateBR(order.delivered_at))} (UTC: ${escapeHtml(theme.formatDateISO(order.delivered_at))})</td></tr>
      <tr><th>Entrega na DM do Comprador</th><td>${order.delivery_dm_ok ? `<strong>CONFIRMADA</strong> (Message ID: <code>${escapeHtml(order.delivery_dm_msg_id)}</code>)` : 'DM bloqueada pelo usuario'}</td></tr>
      <tr><th>Entrega no Topico Privado</th><td>${order.delivery_channel_ok ? `<strong>CONFIRMADA</strong> (Topico: <code>${escapeHtml(order.cart_channel_id)}</code> | Message ID: <code>${escapeHtml(order.delivery_channel_msg_id)}</code>)` : 'Nao registrada'}</td></tr>
      <tr><th>Cargo Automatico no Servidor</th><td>${order.delivery_role_ok ? 'Atribuido com sucesso' : 'Nao aplicavel'}</td></tr>
      <tr><th>Hash de Integridade (SHA-256)</th><td><code>${escapeHtml(order.delivery_proof_hash || 'N/A')}</code></td></tr>
    </table>
    <div style="font-size:13px;font-weight:700;margin-bottom:4px;">Snapshot do Conteudo Entregue:</div>
    <pre>${escapeHtml(order.delivery_payload_snapshot || 'Sem snapshot registrado.')}</pre>

    <h2>4. Linha do Tempo Cronologica (Audit Trail)</h2>
    <table>
      <tr><th style="width:22%;">Data/Hora (BRT)</th><th style="width:24%;">Evento</th><th>Detalhes Tecnicos</th></tr>
      ${timelineRows || '<tr><td colspan="3">Sem eventos registrados.</td></tr>'}
    </table>

    <h2>5. Resumo de Atendimentos (Tickets)</h2>
    <table>
      <tr><th>Ticket ID</th><th>Categoria</th><th>Status</th><th>Data de Abertura</th></tr>
      ${ticketSummaryRows || '<tr><td colspan="4">Nenhum ticket registrado para este usuario.</td></tr>'}
    </table>

    <div class="page-break annex-cart">
      <h2>Anexo I — Historico Completo do Carrinho (${escapeHtml(order.order_id)})</h2>
      ${cartSectionHtml}
    </div>

    <div class="page-break">
      <h2>Anexo II — Historico Completo de Tickets do Comprador (${embeddedTickets.length})</h2>
      ${ticketsAnnexHtml}
    </div>

    <div class="foot">
      <strong>${escapeHtml(companyName)}</strong> — Documento Unificado de Defesa de MED (${escapeHtml(medId)}) | Pronto para salvar/imprimir em PDF (Ctrl+P / Compartilhar &gt; Imprimir).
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

  // Apenas 1 unico arquivo completo enviado no Discord
  const attachments = [new AttachmentBuilder(htmlPath, { name: fileName })];

  const summaryContainer = createContainer({
    color: theme.colors.danger,
    title: `${companyName} — Defesa de MED (${medId})`,
    sections: [
      [
        `**Pedido:** \`${order.order_id}\` | **Valor:** \`${theme.formatCurrency(order.amount_net_cents)}\``,
        `**Comprador:** <@${order.discord_id}> (\`${order.discord_id}\`)`,
        `**Pagador Pix:** \`${order.payer_name || 'N/A'}\` | **Doc:** \`${order.payer_document || 'N/A'}\``,
        `**TxID:** \`${order.txid || 'N/A'}\` | **EndToEndId:** \`${order.end_to_end_id || 'N/A'}\``,
        `**Protocolo:** \`${protocol || 'Nao informado'}\``,
        `**Blacklist Automatica:** \`${autoBlacklist ? 'APLICADA (ID + CPF/CNPJ + E-mail)' : 'NAO APLICADA'}\``,
      ].join('\n'),
      [
        '**Arquivo Unificado Anexado (pronto para PDF):**',
        `- \`${fileName}\``,
        `- Inclui: Logo **${companyName}**, Laudo Bancario/SHA-256, Audit Trail, Carrinho (${cartMessagesHtml ? 'embutido' : 'sem mensagens'}) e \`${embeddedTickets.length}\` ticket(s).`,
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
    .prepare('SELECT * FROM med_cases WHERE med_id = ? COLLATE NOCASE OR order_id = ? COLLATE NOCASE ORDER BY created_at DESC LIMIT 1')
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