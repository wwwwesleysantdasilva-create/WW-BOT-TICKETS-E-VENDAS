const fs = require('fs');
const path = require('path');
const { AttachmentBuilder } = require('discord.js');
const { getDb, getSetting } = require('../database/db');
const { paths } = require('../config/env');
const { generateId } = require('../utils/crypto');
const theme = require('../ui/theme');
const { createContainer, buildV2Payload } = require('../ui/containerHelper');
const dataCross = require('./dataCross');
const { logEvent, getEventsByOrder } = require('./auditService');
const { generateChannelTranscript } = require('../utils/transcriptGenerator');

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

  const storeName = getSetting('store_name', 'Central de Vendas');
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

  // Gera transcript ao vivo do carrinho caso ainda esteja aberto
  let cartTranscriptPath = order.cart_transcript_path;
  if ((!cartTranscriptPath || !fs.existsSync(cartTranscriptPath)) && order.cart_channel_id && client) {
    const cartCh = await client.channels.fetch(order.cart_channel_id).catch(() => null);
    if (cartCh && cartCh.isTextBased()) {
      cartTranscriptPath = await generateChannelTranscript(cartCh, {
        prefix: 'cart_med',
        referenceId: order.order_id,
        title: `Carrinho ${order.order_id}`,
        metadata: {
          Pedido: order.order_id,
          Cliente: order.discord_id,
          Status: 'MED',
        },
      }).catch(() => null);
      if (cartTranscriptPath) {
        db.prepare('UPDATE orders SET cart_transcript_path = ? WHERE order_id = ?').run(cartTranscriptPath, order.order_id);
      }
    }
  }

  const user = db.prepare('SELECT * FROM users WHERE discord_id = ?').get(order.discord_id) || {};
  const linkedAccounts = dataCross.findLinkedAccounts(order.discord_id);
  const events = getEventsByOrder(order.order_id, 200);
  const userTickets = db
    .prepare('SELECT * FROM tickets WHERE discord_id = ? ORDER BY created_at DESC LIMIT 10')
    .all(order.discord_id);

  // Gera transcript ao vivo para tickets ainda abertos
  const resolvedTicketFiles = [];
  for (const t of userTickets.slice(0, 3)) {
    let tPath = t.transcript_path;
    if ((!tPath || !fs.existsSync(tPath)) && t.channel_id && client) {
      const tCh = await client.channels.fetch(t.channel_id).catch(() => null);
      if (tCh && tCh.isTextBased()) {
        tPath = await generateChannelTranscript(tCh, {
          prefix: 'ticket_med',
          referenceId: t.ticket_id,
          title: `Ticket ${t.ticket_id} — ${t.category_label}`,
          metadata: {
            Ticket: t.ticket_id,
            Cliente: t.discord_id,
            Categoria: t.category_label,
            Status: t.status,
          },
        }).catch(() => null);
      }
    }
    if (tPath && fs.existsSync(tPath)) {
      t._resolved_transcript = tPath;
      resolvedTicketFiles.push({ ticketId: t.ticket_id, filePath: tPath });
    }
  }

  const txtLines = [
    '========================================================================',
    `DOSSIE TECNICO DE DEFESA DE MED (MECANISMO ESPECIAL DE DEVOLUCAO - PIX)`,
    '========================================================================',
    `Estabelecimento: ${storeName}`,
    `ID do Dossie MED: ${medId}`,
    `Protocolo Informado: ${protocol || 'Nao informado'}`,
    `Motivo da Contestacao: ${reason}`,
    `Data de Geracao do Laudo: ${nowBR} (UTC: ${nowIso})`,
    '',
    '1. DECLARACAO DE ENTREGA DIGITAL INTEGRAL',
    '------------------------------------------------------------------------',
    'Declaramos que o produto/servico digital adquirido foi disponibilizado de',
    'forma automatica, integral e imediata ao comprador imediatamente apos a',
    'confirmacao bancaria da transacao Pix abaixo identificada, nao havendo',
    'falha na prestacao do servico ou desacordo comercial.',
    '',
    '2. DADOS BANCARIOS E DA TRANSACAO PIX',
    '------------------------------------------------------------------------',
    `Pedido Interno (Order ID): ${order.order_id}`,
    `Gateway Processador: ${order.gateway || 'N/A'}`,
    `ID Externo Gateway: ${order.external_id || 'N/A'}`,
    `TxID: ${order.txid || 'N/A'}`,
    `EndToEndId (E2E): ${order.end_to_end_id || 'N/A'}`,
    `Produto / Variacao: ${order.product_name || 'N/A'} — ${order.variation_name || 'N/A'} (Qtd: ${order.quantity})`,
    `Valor Bruto: ${theme.formatCurrency(order.amount_gross_cents)}`,
    `Desconto: ${theme.formatCurrency(order.amount_discount_cents)} (Cupom: ${order.coupon_code || 'Nenhum'})`,
    `Valor Liquido Pago: ${theme.formatCurrency(order.amount_net_cents)}`,
    `Nome do Pagador: ${order.payer_name || 'Nao retornado pela API'}`,
    `CPF/CNPJ do Pagador: ${order.payer_document || 'Nao retornado pela API'}`,
    `Banco / Instituicao Pagadora: ${order.payer_bank || 'Nao retornado pela API'}`,
    `Criacao da Cobranca: ${theme.formatDateBR(order.created_at)} (UTC: ${theme.formatDateISO(order.created_at)})`,
    `Confirmacao do Pagamento: ${theme.formatDateBR(order.paid_at)} (UTC: ${theme.formatDateISO(order.paid_at)})`,
    '',
    '3. PROVA DE VINCULO E IDENTIDADE DIGITAL DO COMPRADOR',
    '------------------------------------------------------------------------',
    `Discord ID: ${order.discord_id}`,
    `Username / Tag: ${user.username || 'N/A'} | Nome de Exibicao: ${user.global_name || 'N/A'}`,
    `Criacao da Conta Discord: ${theme.formatDateBR(user.account_created_at)}`,
    `Entrada no Servidor: ${theme.formatDateBR(user.joined_server_at)}`,
    `E-mail Informado no Checkout: ${order.customer_email || 'Nao solicitado / Nao informado'}`,
    `Total Historico de Compras do Usuario: ${user.total_orders || 0} (${theme.formatCurrency(user.total_spent_cents || 0)})`,
    `Contas Alternativas Cruzadas: ${linkedAccounts.length ? linkedAccounts.map((a) => `${a.discord_id} via ${a.type}`).join(', ') : 'Nenhuma'}`,
    '',
    '4. LOG TECNICO AUDITAVEL DA ENTREGA AUTOMATICA',
    '------------------------------------------------------------------------',
    `Data/Hora da Entrega: ${theme.formatDateBR(order.delivered_at)} (UTC: ${theme.formatDateISO(order.delivered_at)})`,
    `Entrega via DM Discord: ${order.delivery_dm_ok ? `ENTREGUE (Message ID: ${order.delivery_dm_msg_id})` : 'NAO ENTREGUE NA DM (DM bloqueada pelo usuario)'}`,
    `Entrega no Topico Privado do Carrinho: ${order.delivery_channel_ok ? `ENTREGUE (Canal: ${order.cart_channel_id} | Message ID: ${order.delivery_channel_msg_id})` : 'NAO REGISTRADA'}`,
    `Atribuicao Automatica de Cargo: ${order.delivery_role_ok ? 'ATRIBUIDO COM SUCESSO' : 'NAO APLICAVEL / NAO CONFIGURADO'}`,
    `Hash Criptografico de Integridade (SHA-256): ${order.delivery_proof_hash || 'N/A'}`,
    'Conteudo Exato Entregue (Snapshot):',
    '--- INICIO SNAPSHOT ---',
    order.delivery_payload_snapshot || 'Sem snapshot registrado',
    '--- FIM SNAPSHOT ---',
    '',
    '5. LINHA DO TEMPO CRONOLOGICA (AUDIT TRAIL)',
    '------------------------------------------------------------------------',
    ...(events.length
      ? events.map((ev) => `[${theme.formatDateBR(ev.created_at)} | UTC ${theme.formatDateISO(ev.created_at)}] ${ev.event_type} — ${ev.details_json || '{}'}`)
      : ['Nenhum evento adicional registrado.']),
    '',
    '6. PROVAS ANEXAS (TRANSCRIPTS DE CARRINHO E TICKETS)',
    '------------------------------------------------------------------------',
    `Transcript HTML do Carrinho: ${cartTranscriptPath ? path.basename(cartTranscriptPath) : 'Nao disponivel'}`,
    'Tickets Vinculados ao Comprador:',
    ...(userTickets.length
      ? userTickets.map((t) => `- ${t.ticket_id} | ${t.category_label} | Status: ${t.status} | Criado: ${theme.formatDateBR(t.created_at)} | Transcript: ${t._resolved_transcript ? path.basename(t._resolved_transcript) : 'N/A'}`)
      : ['- Nenhum ticket aberto por este usuario.']),
  ];

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const baseName = `MED_${order.order_id}_${stamp}`;
  const txtPath = path.join(paths.medDir, `${baseName}.txt`);
  const htmlPath = path.join(paths.medDir, `${baseName}.html`);

  fs.writeFileSync(txtPath, txtLines.join('\n'), 'utf8');

  const timelineRows = events
    .map(
      (ev) => `<tr>
        <td>${escapeHtml(theme.formatDateBR(ev.created_at))}</td>
        <td><code>${escapeHtml(ev.event_type)}</code></td>
        <td style="word-break:break-word;font-size:12px;">${escapeHtml(ev.details_json || '-')}</td>
      </tr>`
    )
    .join('');

  const ticketRows = userTickets
    .map(
      (t) => `<tr>
        <td><code>${escapeHtml(t.ticket_id)}</code></td>
        <td>${escapeHtml(t.category_label)}</td>
        <td>${escapeHtml(t.status)}</td>
        <td>${escapeHtml(theme.formatDateBR(t.created_at))}</td>
        <td>${escapeHtml(t._resolved_transcript ? path.basename(t._resolved_transcript) : 'N/A')}</td>
      </tr>`
    )
    .join('');

  const html = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="UTF-8">
<title>Dossie Defesa MED — ${escapeHtml(order.order_id)}</title>
<style>
  body { font-family: "Segoe UI", Arial, sans-serif; color: #1a1a1a; background: #f4f5f7; margin: 0; padding: 24px; }
  .sheet { max-width: 900px; margin: 0 auto; background: #ffffff; padding: 32px; border: 1px solid #d0d7de; border-radius: 8px; }
  .top { border-bottom: 3px solid #111; padding-bottom: 16px; margin-bottom: 20px; display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; }
  .top h1 { margin: 0 0 6px 0; font-size: 20px; text-transform: uppercase; letter-spacing: 0.4px; }
  .badge { background: #b91c1c; color: #fff; padding: 6px 12px; border-radius: 4px; font-weight: 700; font-size: 12px; white-space: nowrap; }
  h2 { font-size: 15px; background: #f1f5f9; padding: 8px 12px; border-left: 4px solid #111; margin: 22px 0 10px 0; text-transform: uppercase; }
  table { width: 100%; border-collapse: collapse; margin-bottom: 12px; font-size: 13px; }
  th, td { border: 1px solid #cbd5e1; padding: 7px 10px; text-align: left; vertical-align: top; }
  th { background: #f8fafc; font-weight: 700; width: 32%; }
  pre { background: #f8fafc; border: 1px solid #cbd5e1; padding: 12px; border-radius: 4px; white-space: pre-wrap; word-break: break-word; font-size: 12px; }
  code { font-family: Consolas, monospace; font-size: 12px; background: #f1f5f9; padding: 1px 4px; border-radius: 3px; }
  .decl { background: #fefce8; border: 1px solid #eab308; padding: 12px 14px; border-radius: 4px; font-size: 13px; }
  .foot { margin-top: 28px; padding-top: 12px; border-top: 1px solid #cbd5e1; font-size: 11px; color: #475569; text-align: center; }
  @media print {
    body { background: #fff; padding: 0; }
    .sheet { border: none; border-radius: 0; padding: 0; max-width: 100%; }
    h2 { break-after: avoid; }
    tr { break-inside: avoid; }
  }
</style>
</head>
<body>
  <div class="sheet">
    <div class="top">
      <div>
        <h1>Dossie de Defesa de Contestacao Pix (MED)</h1>
        <div style="font-size:13px;color:#475569;">
          Estabelecimento: <strong>${escapeHtml(storeName)}</strong> | Laudo: <code>${escapeHtml(medId)}</code> | Gerado em: ${escapeHtml(nowBR)}
        </div>
      </div>
      <div class="badge">DEFESA DE MED</div>
    </div>

    <div class="decl">
      <strong>Resumo Executivo e Declaracao de Entrega Digital:</strong>
      O estabelecimento <strong>${escapeHtml(storeName)}</strong> comprova por meio dos registros tecnicos abaixo que a transacao Pix <code>${escapeHtml(order.end_to_end_id || order.txid || order.order_id)}</code> foi devidamente liquidada e teve seu bem digital entregue automaticamente ao comprador em <strong>${escapeHtml(theme.formatDateBR(order.delivered_at))}</strong>.
      ${protocol ? `<br><strong>Protocolo da Contestacao:</strong> <code>${escapeHtml(protocol)}</code>` : ''}
      <br><strong>Motivo Registrado:</strong> ${escapeHtml(reason)}
    </div>

    <h2>1. Dados Bancarios e da Transacao Pix</h2>
    <table>
      <tr><th>Pedido Interno (Order ID)</th><td><code>${escapeHtml(order.order_id)}</code></td></tr>
      <tr><th>Gateway Processador</th><td>${escapeHtml(order.gateway || 'N/A')} (ID Externo: <code>${escapeHtml(order.external_id || 'N/A')}</code>)</td></tr>
      <tr><th>TxID</th><td><code>${escapeHtml(order.txid || 'N/A')}</code></td></tr>
      <tr><th>EndToEndId (E2E)</th><td><code>${escapeHtml(order.end_to_end_id || 'N/A')}</code></td></tr>
      <tr><th>Item Adquirido</th><td><strong>${escapeHtml(order.product_name || 'N/A')}</strong> — ${escapeHtml(order.variation_name || 'N/A')} (Qtd: ${escapeHtml(order.quantity)})</td></tr>
      <tr><th>Valor Pago</th><td><strong>${escapeHtml(theme.formatCurrency(order.amount_net_cents))}</strong> (Bruto: ${escapeHtml(theme.formatCurrency(order.amount_gross_cents))} | Desconto: ${escapeHtml(theme.formatCurrency(order.amount_discount_cents))})</td></tr>
      <tr><th>Pagador (Nome / Documento / Banco)</th><td>${escapeHtml(order.payer_name || 'N/A')} | Doc: <code>${escapeHtml(order.payer_document || 'N/A')}</code> | Banco: ${escapeHtml(order.payer_bank || 'N/A')}</td></tr>
      <tr><th>Timestamp Criacao / Aprovacao</th><td>Criado: ${escapeHtml(theme.formatDateBR(order.created_at))} (UTC: ${escapeHtml(theme.formatDateISO(order.created_at))})<br>Aprovado: ${escapeHtml(theme.formatDateBR(order.paid_at))} (UTC: ${escapeHtml(theme.formatDateISO(order.paid_at))})</td></tr>
    </table>

    <h2>2. Prova de Vinculo e Identidade Digital</h2>
    <table>
      <tr><th>Discord ID / Username</th><td><code>${escapeHtml(order.discord_id)}</code> — ${escapeHtml(user.username || 'N/A')} (${escapeHtml(user.global_name || 'N/A')})</td></tr>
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

    <h2>5. Provas Anexas (Transcripts de Carrinho e Tickets)</h2>
    <table>
      <tr><th>Transcript do Carrinho da Compra</th><td><code>${escapeHtml(cartTranscriptPath ? path.basename(cartTranscriptPath) : 'Nao disponivel')}</code></td></tr>
    </table>
    <table>
      <tr><th>Ticket ID</th><th>Categoria</th><th>Status</th><th>Data</th><th>Arquivo Transcript</th></tr>
      ${ticketRows || '<tr><td colspan="5">Nenhum ticket registrado para este usuario.</td></tr>'}
    </table>

    <div class="foot">
      Documento gerado automaticamente pelo sistema auditavel de vendas e logs — Pronto para impressao em PDF (Ctrl+P / Salvar como PDF).
    </div>
  </div>
</body>
</html>`;

  fs.writeFileSync(htmlPath, html, 'utf8');

  db.prepare(
    `INSERT INTO med_cases (med_id, order_id, discord_id, protocol, reason, html_path, txt_path, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(medId, order.order_id, order.discord_id, protocol || null, reason, htmlPath, txtPath, actorId);

  logEvent({
    eventType: 'MED_DEFENSE_GENERATED',
    discordId: order.discord_id,
    orderId: order.order_id,
    actorId,
    details: { medId, protocol, htmlPath, txtPath, autoBlacklist },
  });

  const attachments = [
    new AttachmentBuilder(htmlPath, { name: path.basename(htmlPath) }),
    new AttachmentBuilder(txtPath, { name: path.basename(txtPath) }),
  ];

  if (cartTranscriptPath && fs.existsSync(cartTranscriptPath)) {
    attachments.push(
      new AttachmentBuilder(cartTranscriptPath, { name: `CARRINHO_${path.basename(cartTranscriptPath)}` })
    );
  }

  for (const tf of resolvedTicketFiles) {
    attachments.push(
      new AttachmentBuilder(tf.filePath, { name: `TICKET_${tf.ticketId}_${path.basename(tf.filePath)}` })
    );
  }

  const summaryContainer = createContainer({
    color: theme.colors.danger,
    title: `Pacote de Defesa de MED Gerado — ${medId}`,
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
        '**Arquivos Anexados:**',
        `- Dossie HTML pronto para salvar em PDF (\`${path.basename(htmlPath)}\`)`,
        `- Dossie TXT auditavel (\`${path.basename(txtPath)}\`)`,
        cartTranscriptPath ? '- Transcript HTML do carrinho da compra' : '- Carrinho sem transcript disponivel',
        `- Tickets anexados: \`${resolvedTicketFiles.length}\``,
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
    txtPath,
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