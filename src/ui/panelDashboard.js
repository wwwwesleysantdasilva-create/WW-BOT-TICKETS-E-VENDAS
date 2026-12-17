const crypto = require('crypto');
const fs = require('fs');
const sharp = require('sharp');
const {
  AttachmentBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
} = require('discord.js');
const {
  getDb,
  getSetting,
  getSettingBool,
  getSettingNumber,
  getSettingJson,
} = require('../database/db');
const { paths } = require('../config/env');
const theme = require('./theme');
const { COMPANY_NAME } = require('./brandAssets');
const { attachFiles } = require('./containerHelper');
const gatewayManager = require('../gateways/gatewayManager');
const ticketService = require('../modules/ticketService');
const customizerService = require('../modules/customizerService');
const pkg = require('../../package.json');

const BOT_VERSION = pkg?.version ? `v${pkg.version}` : 'v1.0.0';
const CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_CACHE_ENTRIES = 40;
const renderCache = new Map();
const inFlight = new Map();

const TABS = [
  { key: 'home', label: 'PRINCIPAL', icon: 'home' },
  { key: 'ecommerce', label: 'E-COMMERCE', icon: 'ecommerce' },
  { key: 'tickets', label: 'TICKETS', icon: 'tickets' },
  { key: 'bank', label: 'BANCO', icon: 'bank' },
  { key: 'mod', label: 'MODERADOR', icon: 'mod' },
  { key: 'status', label: 'STATUS', icon: 'status' },
  { key: 'config', label: 'CONFIGURAÇÕES', icon: 'config' },
  { key: 'customizar', label: 'CUSTOMIZAR', icon: 'customizar' },
  { key: 'test', label: 'TESTAR', icon: 'test' },
];

function cleanSvgText(input, maxLen = 38) {
  const raw = String(input ?? '')
    .replace(/<a?:[a-zA-Z0-9_]+:\d+>/g, '')
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();

  const clipped = raw.length > maxLen ? `${raw.slice(0, maxLen - 1)}…` : raw;
  return clipped
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getTabIconSvg(icon, x, y, active) {
  const color = active ? '#FFFFFF' : '#94949E';
  const strokeWidth = active ? '2.15' : '1.75';
  const opacity = active ? '1' : '0.68';

  const icons = {
    home: active
      ? `<path d="M3 10.5L12 3l9 7.5V20a1 1 0 0 1-1 1h-5.5v-6h-5v6H4a1 1 0 0 1-1-1v-9.5z" fill="${color}"/>`
      : `<path d="M3 10.5L12 3l9 7.5V20a1 1 0 0 1-1 1h-5.5v-6h-5v6H4a1 1 0 0 1-1-1v-9.5z" fill="none" stroke="${color}" stroke-width="${strokeWidth}" stroke-linejoin="round"/>`,
    ecommerce: `<path d="M6 8h12l-1 12H7L6 8z" fill="${active ? 'rgba(255,255,255,0.20)' : 'none'}" stroke="${color}" stroke-width="${strokeWidth}" stroke-linejoin="round"/><path d="M9 8V6a3 3 0 0 1 6 0v2" fill="none" stroke="${color}" stroke-width="${strokeWidth}" stroke-linecap="round"/>`,
    tickets: `<path d="M4 9a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v2a2 2 0 0 0 0 4v2a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-2a2 2 0 0 0 0-4V9z" fill="${active ? 'rgba(255,255,255,0.18)' : 'none'}" stroke="${color}" stroke-width="${strokeWidth}" stroke-linejoin="round"/><path d="M10 9v1.5M10 13.5V15" stroke="${color}" stroke-width="${strokeWidth}" stroke-linecap="round"/>`,
    bank: `<rect x="3" y="6" width="18" height="12" rx="2.5" fill="${active ? 'rgba(255,255,255,0.18)' : 'none'}" stroke="${color}" stroke-width="${strokeWidth}"/><path d="M3 10h18M7 14.5h4" stroke="${color}" stroke-width="${strokeWidth}" stroke-linecap="round"/>`,
    mod: `<path d="M12 3l7 3v5.5c0 4.6-3 8-7 9.5-4-1.5-7-4.9-7-9.5V6l7-3z" fill="${active ? 'rgba(255,255,255,0.18)' : 'none'}" stroke="${color}" stroke-width="${strokeWidth}" stroke-linejoin="round"/><path d="M9.5 12l1.8 1.8 3.4-3.6" fill="none" stroke="${color}" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round"/>`,
    status: `<path d="M5 19v-6M10 19V9M15 19v-4M20 19V6" fill="none" stroke="${color}" stroke-width="${active ? '2.4' : '2'}" stroke-linecap="round"/>`,
    config: `<circle cx="12" cy="12" r="3" fill="none" stroke="${color}" stroke-width="${strokeWidth}"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c0 .66.39 1.26 1 1.51.18.08.38.12.58.12H21a2 2 0 1 1 0 4h-.09c-.66 0-1.26.39-1.51 1z" fill="none" stroke="${color}" stroke-width="1.5" stroke-linejoin="round"/>`,
    customizar: `<path d="M15.5 4.5l4 4L9 19H5v-4L15.5 4.5z" fill="${active ? 'rgba(255,255,255,0.18)' : 'none'}" stroke="${color}" stroke-width="${strokeWidth}" stroke-linejoin="round"/><path d="M13 7l4 4" stroke="${color}" stroke-width="${strokeWidth}"/>`,
    test: `<circle cx="12" cy="12" r="8.5" fill="${active ? 'rgba(255,255,255,0.18)' : 'none'}" stroke="${color}" stroke-width="${strokeWidth}"/><path d="M8.8 12.2l2.2 2.2 4.4-4.6" fill="none" stroke="${color}" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round"/>`,
  };

  return `<g transform="translate(${x}, ${y}) scale(1.15)" opacity="${opacity}">${icons[icon] || icons.home}</g>`;
}

function collectDashboardData(rawTab = 'home', options = {}) {
  const tab = TABS.some((t) => t.key === rawTab) ? rawTab : 'home';
  const db = getDb();
  const storeName = getSetting('store_name', COMPANY_NAME || 'WW SENSI');
  const activeGw = gatewayManager.getActiveGatewayName();
  const activeLabel = gatewayManager.getGatewayLabel(activeGw) || activeGw;
  const rawFallback = gatewayManager.getFallbackGatewayName();
  const fallbackGw = rawFallback && rawFallback !== activeGw ? rawFallback : '';
  const fallbackLabel = fallbackGw ? gatewayManager.getGatewayLabel(fallbackGw) : 'Desativado';

  let cards = [];
  let footerRight = `${storeName} • LIQUID GLASS`;

  if (Array.isArray(options.cards) && options.cards.length > 0) {
    cards = options.cards;
  } else if (tab === 'home') {
    const today = db
      .prepare(
        "SELECT COALESCE(SUM(amount_net_cents), 0) AS total, COUNT(*) AS cnt FROM orders WHERE status IN ('PAID', 'DELIVERED') AND date(paid_at) = date('now')"
      )
      .get();
    const productsCnt = db.prepare('SELECT COUNT(*) AS cnt FROM products WHERE is_active = 1').get().cnt;
    const couponsCnt = db.prepare('SELECT COUNT(*) AS cnt FROM coupons WHERE is_active = 1').get().cnt;
    const openTickets = db.prepare("SELECT COUNT(*) AS cnt FROM tickets WHERE status != 'CLOSED'").get().cnt;
    const requireEmail = getSettingBool('require_email', false);

    cards = [
      {
        label: 'VENDAS HOJE',
        value: theme.formatCurrency(today.total || 0),
        sub: `${today.cnt || 0} pedido(s) aprovado(s)`,
        sub2: `E-mail no Pix: ${requireEmail ? 'Ativado' : 'Desativado'}`,
      },
      {
        label: 'BANCO ATIVO',
        value: activeLabel,
        sub: fallbackGw ? `Fallback: ${fallbackLabel}` : 'Fallback: Desativado',
        sub2: 'Checkout Pix automático',
      },
      {
        label: 'OPERAÇÃO',
        value: `${productsCnt} produto(s)`,
        sub: `${couponsCnt} cupom(ns) ativo(s)`,
        sub2: `${openTickets} ticket(s) aberto(s)`,
      },
    ];
  } else if (tab === 'ecommerce') {
    const prodStats = db
      .prepare(
        'SELECT COUNT(*) AS total, SUM(CASE WHEN panel_channel_id IS NOT NULL THEN 1 ELSE 0 END) AS pub FROM products WHERE is_active = 1'
      )
      .get();
    const varCnt = db.prepare('SELECT COUNT(*) AS cnt FROM product_variations WHERE is_active = 1').get().cnt;
    const stockAvail = db.prepare("SELECT COUNT(*) AS cnt FROM stock_items WHERE status = 'AVAILABLE'").get().cnt;
    const couponStats = db
      .prepare('SELECT COUNT(*) AS active, COALESCE(SUM(uses_count), 0) AS uses FROM coupons WHERE is_active = 1')
      .get();

    cards = [
      {
        label: 'PRODUTOS ATIVOS',
        value: String(prodStats.total || 0),
        sub: `${prodStats.pub || 0} vitrine(s) publicada(s)`,
        sub2: `${Math.max(0, (prodStats.total || 0) - (prodStats.pub || 0))} em rascunho`,
      },
      {
        label: 'VARIAÇÕES & ESTOQUE',
        value: `${varCnt} opç.`,
        sub: `${stockAvail} item(ns) unitários`,
        sub2: 'Selecione abaixo para editar',
      },
      {
        label: 'CUPONS ATIVOS',
        value: String(couponStats.active || 0),
        sub: `${couponStats.uses || 0} uso(s) acumulados`,
        sub2: 'Descontos % e valor fixo',
      },
    ];
  } else if (tab === 'bank') {
    const list = gatewayManager.listConfiguredGateways();
    const configuredCnt = list.filter((g) => g.configured).length;
    const lastPaid = db
      .prepare(
        "SELECT amount_net_cents, gateway FROM orders WHERE status IN ('PAID', 'DELIVERED') ORDER BY paid_at DESC LIMIT 1"
      )
      .get();

    cards = [
      {
        label: 'GATEWAY PRINCIPAL',
        value: activeLabel,
        sub: 'Recebendo Pix da loja',
        sub2: 'Criptografia AES-256-GCM',
      },
      {
        label: 'PLANO B (FALLBACK)',
        value: fallbackLabel,
        sub: fallbackGw ? 'Acionamento automático' : 'Nenhum reserva ativo',
        sub2: 'Troca sem parar vendas',
      },
      {
        label: 'INTEGRAÇÕES',
        value: `${configuredCnt} / ${list.length}`,
        sub: lastPaid
          ? `Último Pix: ${theme.formatCurrency(lastPaid.amount_net_cents)}`
          : 'Nenhum Pix pago ainda',
        sub2: lastPaid?.gateway ? `Via ${gatewayManager.getGatewayLabel(lastPaid.gateway)}` : 'Pronto para operar',
      },
    ];
  } else if (tab === 'tickets') {
    const openCnt = db.prepare("SELECT COUNT(*) AS cnt FROM tickets WHERE status != 'CLOSED'").get().cnt;
    const claimedCnt = db.prepare("SELECT COUNT(*) AS cnt FROM tickets WHERE status = 'CLAIMED'").get().cnt;
    const ratingStats = db
      .prepare('SELECT AVG(rating) AS avg, COUNT(rating) AS cnt FROM tickets WHERE rating IS NOT NULL')
      .get();
    const hoursCfg =
      typeof ticketService.getTicketHoursConfig === 'function'
        ? ticketService.getTicketHoursConfig()
        : { start: '10:00', end: '20:00', enabled: false };

    cards = [
      {
        label: 'TICKETS ABERTOS',
        value: String(openCnt || 0),
        sub: `${claimedCnt || 0} em atendimento`,
        sub2: 'Transcript HTML automático',
      },
      {
        label: 'AVALIAÇÃO MÉDIA',
        value: ratingStats.cnt ? `${Number(ratingStats.avg).toFixed(2)} / 5` : 'Sem notas',
        sub: `${ratingStats.cnt || 0} avaliação(ões)`,
        sub2: 'Feedback pós-atendimento',
      },
      {
        label: 'EXPEDIENTE',
        value: `${hoursCfg.start} - ${hoursCfg.end}`,
        sub: `Na embed: ${hoursCfg.enabled ? 'ON' : 'OFF'}`,
        sub2: `Fora horário: ${hoursCfg.blockOutside ? 'Bloquear' : 'Permitir'}`,
      },
    ];
  } else if (tab === 'mod') {
    const blCnt = db.prepare('SELECT COUNT(*) AS cnt FROM blacklist').get().cnt;
    const medCnt = db.prepare('SELECT COUNT(*) AS cnt FROM med_cases').get().cnt;
    const usersCnt = db.prepare('SELECT COUNT(*) AS cnt FROM users').get().cnt;

    cards = [
      {
        label: 'BLACKLIST ATIVA',
        value: String(blCnt || 0),
        sub: 'IDs, CPFs e e-mails',
        sub2: 'Bloqueio automático no carrinho',
      },
      {
        label: 'DEFESA MED',
        value: `${medCnt || 0} caso(s)`,
        sub: 'Dossiês registrados',
        sub2: 'Exportação HTML + TXT',
      },
      {
        label: 'BASE MONITORADA',
        value: `${usersCnt || 0} contas`,
        sub: 'Cruzamento antifraude',
        sub2: 'Score de risco ativo',
      },
    ];
  } else if (tab === 'status') {
    const revToday = db
      .prepare(
        "SELECT COALESCE(SUM(amount_net_cents), 0) AS t, COUNT(*) AS c FROM orders WHERE status IN ('PAID', 'DELIVERED') AND date(paid_at) = date('now')"
      )
      .get();
    const rev7 = db
      .prepare(
        "SELECT COALESCE(SUM(amount_net_cents), 0) AS t, COUNT(*) AS c FROM orders WHERE status IN ('PAID', 'DELIVERED') AND paid_at >= datetime('now', '-7 days')"
      )
      .get();
    const rev30 = db
      .prepare(
        "SELECT COALESCE(SUM(amount_net_cents), 0) AS t, COUNT(*) AS c FROM orders WHERE status IN ('PAID', 'DELIVERED') AND paid_at >= datetime('now', '-30 days')"
      )
      .get();
    const revAll = db
      .prepare("SELECT COALESCE(SUM(amount_net_cents), 0) AS t, COUNT(*) AS c FROM orders WHERE status IN ('PAID', 'DELIVERED')")
      .get();
    const medCount = db.prepare('SELECT COUNT(*) AS c FROM med_cases').get().c;
    const ratingStats = db
      .prepare('SELECT AVG(rating) AS avg, COUNT(rating) AS cnt FROM tickets WHERE rating IS NOT NULL')
      .get();

    const dbSizeKb = fs.existsSync(paths.dbFile)
      ? (fs.statSync(paths.dbFile).size / 1024).toFixed(1)
      : '0.0';
    const backupsCnt = fs.existsSync(paths.backupsDir) ? fs.readdirSync(paths.backupsDir).length : 0;

    cards = [
      {
        label: 'HOJE / 7 DIAS',
        value: theme.formatCurrency(rev7.t || 0),
        sub: `Hoje: ${theme.formatCurrency(revToday.t || 0)} (${revToday.c || 0})`,
        sub2: `7 dias: ${rev7.c || 0} venda(s)`,
      },
      {
        label: '30 DIAS / TOTAL',
        value: theme.formatCurrency(revAll.t || 0),
        sub: `30d: ${theme.formatCurrency(rev30.t || 0)} (${rev30.c || 0})`,
        sub2: `MEDs: ${medCount} • Nota: ${ratingStats.cnt ? `${Number(ratingStats.avg).toFixed(1)}/5` : '--'}`,
      },
      {
        label: 'SISTEMA RAILWAY',
        value: `${Math.floor(process.uptime() / 60)} min`,
        sub: `SQLite: ${dbSizeKb} KB`,
        sub2: `${backupsCnt} backup(s) salvos`,
      },
    ];
  } else if (tab === 'config') {
    const pixExp = getSettingNumber('pix_expiration_minutes', 15);
    const cartClose = getSettingNumber('cart_close_after_delivery_minutes', 10);
    const minAge = getSettingNumber('min_account_age_days', 7);
    const idleHours = getSettingNumber('ticket_inactivity_hours', 24);
    const requireEmail = getSettingBool('require_email', false);
    const logKeys = [
      'cart_category_id',
      'ticket_category_id',
      'log_sales_channel_id',
      'log_stock_channel_id',
      'log_tickets_channel_id',
      'log_security_channel_id',
      'log_med_channel_id',
      'log_ratings_channel_id',
    ];
    const configuredLogs = logKeys.filter((k) => Boolean(getSetting(k, ''))).length;
    const staffCnt = getSettingJson('staff_role_ids', []).length;
    const adminCnt = getSettingJson('admin_role_ids', []).length;

    cards = [
      {
        label: 'TEMPOS & REGRAS',
        value: `${pixExp}m / ${cartClose}m`,
        sub: `E-mail Pix: ${requireEmail ? 'ON' : 'OFF'} • Conta: ${minAge}d`,
        sub2: `Ticket inativo: ${idleHours}h`,
      },
      {
        label: 'CANAIS & LOGS',
        value: `${configuredLogs} / ${logKeys.length}`,
        sub: 'Categorias e canais ativos',
        sub2: 'Use Logs 1/2, 2/2 ou Auto',
      },
      {
        label: 'CARGOS E ACESSO',
        value: `${staffCnt} Staff`,
        sub: `${adminCnt || 'Admin'} cargo(s) Admin`,
        sub2: `Loja: ${storeName}`,
      },
    ];
  } else if (tab === 'customizar') {
    let displayMode = 'Components V2';
    try {
      if (typeof customizerService.getProductDisplayMode === 'function') {
        displayMode = customizerService.getProductDisplayMode() === 'CLASSIC' ? 'Embed Clássico' : 'Components V2';
      }
    } catch {}

    const pubRow = db
      .prepare(
        "SELECT value FROM settings WHERE key IN ('public_sales_log_enabled', 'public_log_enabled', 'sales_public_log_enabled') LIMIT 1"
      )
      .get();
    const pubStatus = pubRow ? (pubRow.value === 'true' || pubRow.value === '1' ? 'Ativada' : 'Desativada') : 'Configurável';

    cards = [
      {
        label: 'IDENTIDADE',
        value: storeName,
        sub: 'Tema Liquid Glass • Dark',
        sub2: 'Cores globais e por módulo',
      },
      {
        label: 'MODO DE VITRINE',
        value: displayMode,
        sub: 'Layout dos produtos',
        sub2: 'Alteração em tempo real',
      },
      {
        label: 'LOG PÚBLICA',
        value: pubStatus,
        sub: 'Card PNG de prova social',
        sub2: 'Canal e textos editáveis',
      },
    ];
  } else if (tab === 'test') {
    const blCnt = db.prepare('SELECT COUNT(*) AS cnt FROM blacklist').get().cnt;
    const medCnt = db.prepare('SELECT COUNT(*) AS cnt FROM med_cases').get().cnt;

    cards = [
      {
        label: 'GATEWAY ATIVO',
        value: activeLabel,
        sub: fallbackGw ? `Fallback: ${fallbackLabel}` : 'Fallback desativado',
        sub2: 'Pronto para simular Pix',
      },
      {
        label: 'ANTIFRAUDE / MED',
        value: `${blCnt} BL • ${medCnt} MED`,
        sub: 'Registros ativos no banco',
        sub2: 'Simulações controladas',
      },
      {
        label: 'AMBIENTE',
        value: 'Produção',
        sub: `Node ${process.version}`,
        sub2: 'Railway Online',
      },
    ];
  }

  return {
    tab,
    tabLabel: options.badge || (TABS.find((t) => t.key === tab) || TABS[0]).label,
    subtitle: options.subtitle || 'PAINEL DE CONTROLE',
    storeName,
    version: BOT_VERSION,
    footerRight: options.footerRight || footerRight,
    cards,
  };
}

function buildDashboardSvg(data) {
  // ViewBox lógico 960x360 renderizado em 2x Retina (1920x720)
  const vbW = 960;
  const vbH = 360;
  const outW = 1920;
  const outH = 720;

  const pillX = 44;
  const pillY = 60;
  const pillW = 872;
  const pillH = 74;
  const slotW = pillW / TABS.length;
  const activeIdx = Math.max(0, TABS.findIndex((t) => t.key === data.tab));
  const activeCx = pillX + activeIdx * slotW + slotW / 2;

  const activePillW = 82;
  const activePillH = 58;
  const activePillX = Math.round(activeCx - activePillW / 2);
  const activePillY = pillY + Math.round((pillH - activePillH) / 2);

  const navIconsSvg = TABS.map((t, idx) => {
    const cx = pillX + idx * slotW + slotW / 2;
    const iconX = Math.round(cx - 13.8);
    const iconY = Math.round(pillY + pillH / 2 - 13.8);
    return getTabIconSvg(t.icon, iconX, iconY, t.key === data.tab);
  }).join('');

  const cardY = 154;
  const cardH = 144;
  const cardW = 276;
  const cardGap = 22;
  const cardStartX = 44;

  const cardsSvg = data.cards
    .slice(0, 3)
    .map((card, idx) => {
      const cx = cardStartX + idx * (cardW + cardGap);
      const valText = cleanSvgText(card.value, 22);
      const valSize = valText.length > 16 ? 19 : valText.length > 12 ? 22 : 26;
      const hasSub2 = Boolean(card.sub2 && String(card.sub2).trim());

      return `
        <g>
          <rect x="${cx}" y="${cardY}" width="${cardW}" height="${cardH}" rx="20"
                fill="url(#glassCardFill)" stroke="url(#glassCardStroke)" stroke-width="1.2"/>
          <line x1="${cx + 22}" y1="${cardY + 1.2}" x2="${cx + cardW - 22}" y2="${cardY + 1.2}"
                stroke="rgba(255,255,255,0.22)" stroke-width="1"/>
          <text x="${cx + 22}" y="${cardY + 32}" fill="#8E8E98" font-size="11.2" font-weight="700"
                letter-spacing="1.25" font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif">
            ${cleanSvgText(card.label, 24)}
          </text>
          <text x="${cx + 22}" y="${cardY + 74}" fill="#FFFFFF" font-size="${valSize}" font-weight="700"
                font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif">
            ${valText}
          </text>
          <text x="${cx + 22}" y="${cardY + (hasSub2 ? 105 : 112)}" fill="#B4B4BE" font-size="12.5" font-weight="500"
                font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif">
            ${cleanSvgText(card.sub || '', 34)}
          </text>
          ${
            hasSub2
              ? `<text x="${cx + 22}" y="${cardY + 125}" fill="#71717A" font-size="11.5" font-weight="500"
                       font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif">
                   ${cleanSvgText(card.sub2, 36)}
                 </text>`
              : ''
          }
        </g>
      `;
    })
    .join('');

  return `
<svg xmlns="http://www.w3.org/2000/svg" width="${outW}" height="${outH}" viewBox="0 0 ${vbW} ${vbH}"
     shape-rendering="geometricPrecision" text-rendering="geometricPrecision">
  <defs>
    <!-- Fundo obsidiana mais escuro (preto profundo -> grafite escuro) -->
    <linearGradient id="bgGrad" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#020203"/>
      <stop offset="52%" stop-color="#07080B"/>
      <stop offset="100%" stop-color="#0E1014"/>
    </linearGradient>

    <radialGradient id="ambientTopRight" cx="84%" cy="12%" r="52%">
      <stop offset="0%" stop-color="#D4D4D8" stop-opacity="0.09"/>
      <stop offset="55%" stop-color="#52525B" stop-opacity="0.03"/>
      <stop offset="100%" stop-color="#000000" stop-opacity="0"/>
    </radialGradient>

    <radialGradient id="ambientActive" cx="${Math.round((activeCx / vbW) * 100)}%" cy="27%" r="30%">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.13"/>
      <stop offset="58%" stop-color="#A1A1AA" stop-opacity="0.035"/>
      <stop offset="100%" stop-color="#000000" stop-opacity="0"/>
    </radialGradient>

    <linearGradient id="outerStroke" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.16"/>
      <stop offset="50%" stop-color="#FFFFFF" stop-opacity="0.05"/>
      <stop offset="100%" stop-color="#FFFFFF" stop-opacity="0.09"/>
    </linearGradient>

    <linearGradient id="pillFill" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.085"/>
      <stop offset="45%" stop-color="#A1A1AA" stop-opacity="0.03"/>
      <stop offset="100%" stop-color="#000000" stop-opacity="0.38"/>
    </linearGradient>

    <linearGradient id="pillStroke" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.38"/>
      <stop offset="50%" stop-color="#FFFFFF" stop-opacity="0.08"/>
      <stop offset="100%" stop-color="#FFFFFF" stop-opacity="0.18"/>
    </linearGradient>

    <linearGradient id="activePillFill" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.24"/>
      <stop offset="100%" stop-color="#71717A" stop-opacity="0.08"/>
    </linearGradient>

    <linearGradient id="activePillStroke" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.68"/>
      <stop offset="100%" stop-color="#FFFFFF" stop-opacity="0.14"/>
    </linearGradient>

    <linearGradient id="glassCardFill" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.055"/>
      <stop offset="100%" stop-color="#000000" stop-opacity="0.24"/>
    </linearGradient>

    <linearGradient id="glassCardStroke" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.18"/>
      <stop offset="100%" stop-color="#FFFFFF" stop-opacity="0.05"/>
    </linearGradient>
  </defs>

  <!-- Base escura -->
  <rect x="0" y="0" width="${vbW}" height="${vbH}" rx="26" fill="url(#bgGrad)"/>
  <rect x="0" y="0" width="${vbW}" height="${vbH}" rx="26" fill="url(#ambientTopRight)"/>
  <rect x="0" y="0" width="${vbW}" height="${vbH}" rx="26" fill="url(#ambientActive)"/>
  <rect x="1" y="1" width="${vbW - 2}" height="${vbH - 2}" rx="25" fill="none" stroke="url(#outerStroke)" stroke-width="1.2"/>

  <!-- Topo -->
  <circle cx="54" cy="33" r="4.5" fill="#22C55E"/>
  <text x="68" y="38" fill="#FAFAFA" font-size="14.5" font-weight="700" letter-spacing="1.1"
        font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif">
    WW BOT
  </text>
  <text x="148" y="38" fill="#71717A" font-size="12.5" font-weight="600" letter-spacing="0.85"
        font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif">
    • ${cleanSvgText(data.subtitle, 34)}
  </text>

  <rect x="748" y="19" width="168" height="27" rx="13.5" fill="rgba(255,255,255,0.055)" stroke="rgba(255,255,255,0.16)" stroke-width="1"/>
  <text x="832" y="37" text-anchor="middle" fill="#E4E4E7" font-size="11.2" font-weight="700" letter-spacing="1.2"
        font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif">
    ${cleanSvgText(data.tabLabel, 18)}
  </text>

  <!-- Barra Liquid Glass -->
  <rect x="${pillX}" y="${pillY}" width="${pillW}" height="${pillH}" rx="37"
        fill="url(#pillFill)" stroke="url(#pillStroke)" stroke-width="1.35"/>
  <line x1="${pillX + 44}" y1="${pillY + 1.2}" x2="${pillX + pillW - 44}" y2="${pillY + 1.2}"
        stroke="rgba(255,255,255,0.38)" stroke-width="1"/>

  <!-- Lente da aba ativa -->
  <rect x="${activePillX}" y="${activePillY}" width="${activePillW}" height="${activePillH}" rx="29"
        fill="url(#activePillFill)" stroke="url(#activePillStroke)" stroke-width="1.2"/>
  <line x1="${activePillX + 20}" y1="${activePillY + 1.2}" x2="${activePillX + activePillW - 20}" y2="${activePillY + 1.2}"
        stroke="rgba(255,255,255,0.55)" stroke-width="0.9"/>

  <!-- Ícones -->
  ${navIconsSvg}

  <!-- Cards da Dashboard -->
  ${cardsSvg}

  <!-- Rodapé -->
  <line x1="44" y1="318" x2="916" y2="318" stroke="rgba(255,255,255,0.075)" stroke-width="1"/>
  <text x="44" y="341" fill="#A1A1AA" font-size="12" font-weight="600" letter-spacing="0.6"
        font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif">
    WW BOT • ${cleanSvgText(data.version, 16)}
  </text>
  <text x="916" y="341" text-anchor="end" fill="#63636E" font-size="11.8" font-weight="600" letter-spacing="0.6"
        font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif">
    ${cleanSvgText(data.footerRight, 34)}
  </text>
</svg>
  `.trim();
}

function pruneCacheIfNeeded() {
  if (renderCache.size <= MAX_CACHE_ENTRIES) return;
  const oldestKey = renderCache.keys().next().value;
  if (oldestKey) renderCache.delete(oldestKey);
}

async function renderDashboardAttachment(tab = 'home', options = {}) {
  const data = collectDashboardData(tab, options);
  const hash = crypto
    .createHash('md5')
    .update(JSON.stringify(data))
    .digest('hex')
    .slice(0, 8);

  const cacheKey = `${data.tab}:${hash}`;
  const cached = renderCache.get(cacheKey);
  if (cached && Date.now() < cached.expiresAt) {
    cached.expiresAt = Date.now() + CACHE_TTL_MS;
    const fileName = `ww-dash-${data.tab}-${hash}.png`;
    return {
      fileName,
      url: `attachment://${fileName}`,
      attachment: new AttachmentBuilder(cached.buffer, { name: fileName }),
    };
  }

  let bufferPromise = inFlight.get(cacheKey);
  if (!bufferPromise) {
    const svg = buildDashboardSvg(data);
    bufferPromise = sharp(Buffer.from(svg), { density: 144 })
      .png({ compressionLevel: 6, adaptiveFiltering: true })
      .toBuffer()
      .then((buffer) => {
        renderCache.set(cacheKey, {
          tab: data.tab,
          hash,
          buffer,
          expiresAt: Date.now() + CACHE_TTL_MS,
        });
        // Mantém também um ponteiro rápido para o /painel síncrono
        if (!options.cards && !options.subtitle && !options.badge) {
          renderCache.set(`latest:${data.tab}`, {
            tab: data.tab,
            hash,
            buffer,
            expiresAt: Date.now() + CACHE_TTL_MS,
          });
        }
        pruneCacheIfNeeded();
        return buffer;
      })
      .finally(() => {
        inFlight.delete(cacheKey);
      });
    inFlight.set(cacheKey, bufferPromise);
  }

  const buffer = await bufferPromise;
  const fileName = `ww-dash-${data.tab}-${hash}.png`;
  return {
    fileName,
    url: `attachment://${fileName}`,
    attachment: new AttachmentBuilder(buffer, { name: fileName }),
  };
}

// Versão síncrona para o /painel inicial via cache pré-aquecido
function getCachedDashboardAttachment(tab = 'home') {
  const safeTab = TABS.some((t) => t.key === tab) ? tab : 'home';
  const cached = renderCache.get(`latest:${safeTab}`);

  renderDashboardAttachment(safeTab).catch(() => {});

  if (!cached?.buffer) return null;
  const fileName = `ww-dash-${safeTab}-${cached.hash}.png`;
  return {
    fileName,
    url: `attachment://${fileName}`,
    attachment: new AttachmentBuilder(cached.buffer, { name: fileName }),
  };
}

// Monta a view pura: somente MediaGallery (imagem crua) + botões/menus, sem Container
function buildRawDashboardView(dash, actionRows = []) {
  const validRows = (Array.isArray(actionRows) ? actionRows : [actionRows]).filter(Boolean);
  if (!dash?.url) return validRows;

  const gallery = new MediaGalleryBuilder().addItems(
    new MediaGalleryItemBuilder().setURL(dash.url)
  );

  const components = [gallery, ...validRows];
  if (dash.attachment) {
    attachFiles(components, [dash.attachment]);
  }
  return components;
}

// Converte views externas (Customizar, Mod, Testar) para imagem crua + botões, preservando prévias
async function replaceContainerWithRawDashboard(viewOrData, tab, options = {}) {
  if (!viewOrData) return viewOrData;

  try {
    const isWrapped =
      typeof viewOrData === 'object' &&
      typeof viewOrData.isV2 === 'boolean' &&
      'payload' in viewOrData;

    if (isWrapped && !viewOrData.isV2) return viewOrData;

    const targetPayload = isWrapped ? viewOrData.payload : viewOrData;
    const list = Array.isArray(targetPayload) ? targetPayload : [targetPayload];
    const first = list[0];

    if (!first || first.data?.type !== 17) {
      return viewOrData;
    }

    const serialized = JSON.stringify(typeof first.toJSON === 'function' ? first.toJSON() : first);
    if (serialized.includes('"type":12')) {
      // Já possui mídia/prévia própria — não substitui
      return viewOrData;
    }

    const innerActionRows = Array.isArray(first.components)
      ? first.components.filter((c) => {
          const json = typeof c?.toJSON === 'function' ? c.toJSON() : c;
          return json?.type === 1;
        })
      : [];

    const allControls = [...innerActionRows, ...list.slice(1)].filter(Boolean);
    if (allControls.length === 0) return viewOrData;

    const dash = await renderDashboardAttachment(tab, options);
    const rawView = buildRawDashboardView(dash, allControls);

    return isWrapped ? { ...viewOrData, payload: rawView } : rawView;
  } catch (err) {
    console.error('[PanelDashboard] Falha ao converter view para imagem crua:', err.message);
    return viewOrData;
  }
}

function invalidateDashboardCache(tab = null) {
  if (!tab) {
    renderCache.clear();
    return;
  }
  for (const [key, val] of renderCache.entries()) {
    if (val?.tab === tab || key === `latest:${tab}`) {
      renderCache.delete(key);
    }
  }
}

async function warmDashboardCache(tabs = ['home']) {
  for (const t of tabs) {
    await renderDashboardAttachment(t).catch(() => {});
  }
}

// Pré-aquece a Home logo no boot
setTimeout(() => {
  warmDashboardCache(['home']).catch(() => {});
}, 600).unref();

module.exports = {
  renderDashboardAttachment,
  getCachedDashboardAttachment,
  buildRawDashboardView,
  replaceContainerWithRawDashboard,
  invalidateDashboardCache,
  warmDashboardCache,
};