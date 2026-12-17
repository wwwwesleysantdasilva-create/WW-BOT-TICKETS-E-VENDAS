const crypto = require('crypto');
const fs = require('fs');
const axios = require('axios');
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
const { COMPANY_NAME, LOGO_DATA_URI } = require('./brandAssets');
const { attachFiles } = require('./containerHelper');
const gatewayManager = require('../gateways/gatewayManager');
const salesService = require('../modules/salesService');
const ticketService = require('../modules/ticketService');
const customizerService = require('../modules/customizerService');
const pkg = require('../../package.json');

const BOT_VERSION = pkg?.version ? `v${pkg.version}` : 'v1.0.0';
const CACHE_TTL_MS = 10 * 60 * 1000;
const ICON_CACHE_TTL_MS = 30 * 60 * 1000;
const MAX_CACHE_ENTRIES = 50;

const renderCache = new Map();
const inFlight = new Map();
const iconCache = new Map();

let lastGuildMeta = {
  id: null,
  name: null,
  iconUrl: null,
};

const TABS = [
  { key: 'home', label: 'Visão Geral', short: 'PRINCIPAL', icon: 'home' },
  { key: 'ecommerce', label: 'E-commerce', short: 'E-COMMERCE', icon: 'ecommerce' },
  { key: 'tickets', label: 'Central de Tickets', short: 'TICKETS', icon: 'tickets' },
  { key: 'bank', label: 'Banco & Gateways', short: 'BANCO', icon: 'bank' },
  { key: 'mod', label: 'Moderação & MED', short: 'MODERADOR', icon: 'mod' },
  { key: 'status', label: 'Status & Financeiro', short: 'STATUS', icon: 'status' },
  { key: 'config', label: 'Configurações', short: 'CONFIG', icon: 'config' },
  { key: 'customizar', label: 'Customização', short: 'CUSTOMIZAR', icon: 'customizar' },
  { key: 'test', label: 'Central de Testes', short: 'TESTAR', icon: 'test' },
];

const PT_DAYS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];

function extractGuildMeta(guild = null) {
  if (guild && typeof guild === 'object') {
    const name = typeof guild.name === 'string' && guild.name.trim() ? guild.name.trim() : null;
    const iconUrl =
      typeof guild.iconURL === 'function'
        ? guild.iconURL({ extension: 'png', size: 256, forceStatic: true })
        : typeof guild.iconUrl === 'string'
          ? guild.iconUrl
          : null;
    const id = guild.id || null;

    if (name || iconUrl || id) {
      lastGuildMeta = {
        id: id || lastGuildMeta.id,
        name: name || lastGuildMeta.name,
        iconUrl: iconUrl ?? lastGuildMeta.iconUrl,
      };
    }
  }

  const fallbackName = getSetting('store_name', COMPANY_NAME || 'WW SENSI');
  return {
    id: lastGuildMeta.id || 'default',
    name: lastGuildMeta.name || fallbackName,
    iconUrl: lastGuildMeta.iconUrl || null,
  };
}

function rememberGuild(guild) {
  return extractGuildMeta(guild);
}

async function resolveGuildLogoDataUri(iconUrl) {
  if (!iconUrl || typeof iconUrl !== 'string') {
    return LOGO_DATA_URI || null;
  }

  const cached = iconCache.get(iconUrl);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.dataUri;
  }

  try {
    const res = await axios.get(iconUrl, {
      responseType: 'arraybuffer',
      timeout: 2500,
    });
    const pngBuf = await sharp(Buffer.from(res.data))
      .resize(192, 192, { fit: 'cover' })
      .png({ compressionLevel: 6 })
      .toBuffer();
    const dataUri = `data:image/png;base64,${pngBuf.toString('base64')}`;
    iconCache.set(iconUrl, {
      dataUri,
      expiresAt: Date.now() + ICON_CACHE_TTL_MS,
    });
    return dataUri;
  } catch {
    return LOGO_DATA_URI || null;
  }
}

function cleanSvgText(input, maxLen = 36) {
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

function formatCompactMoney(cents = 0) {
  const value = Number(cents || 0) / 100;
  if (value >= 1000000) return `R$ ${(value / 1000000).toFixed(1).replace('.', ',')}M`;
  if (value >= 10000) return `R$ ${(value / 1000).toFixed(1).replace('.', ',')}K`;
  return theme.formatCurrency(cents || 0);
}

function formatAxisMoney(cents = 0) {
  const value = Number(cents || 0) / 100;
  if (value >= 1000) return `${(value / 1000).toFixed(1).replace('.0', '')}K`;
  return String(Math.round(value));
}

function getTabIconSvg(icon, x, y, active, scale = 1.08) {
  const color = active ? '#FFF8F0' : '#9A8B80';
  const strokeWidth = active ? '2.05' : '1.7';
  const fillTint = active ? 'rgba(251,191,36,0.22)' : 'none';

  const icons = {
    home: active
      ? `<path d="M3 10.5L12 3l9 7.5V20a1 1 0 0 1-1 1h-5.5v-6h-5v6H4a1 1 0 0 1-1-1v-9.5z" fill="${color}"/>`
      : `<path d="M3 10.5L12 3l9 7.5V20a1 1 0 0 1-1 1h-5.5v-6h-5v6H4a1 1 0 0 1-1-1v-9.5z" fill="none" stroke="${color}" stroke-width="${strokeWidth}" stroke-linejoin="round"/>`,
    ecommerce: `<path d="M6 8h12l-1 12H7L6 8z" fill="${fillTint}" stroke="${color}" stroke-width="${strokeWidth}" stroke-linejoin="round"/><path d="M9 8V6a3 3 0 0 1 6 0v2" fill="none" stroke="${color}" stroke-width="${strokeWidth}" stroke-linecap="round"/>`,
    tickets: `<path d="M4 9a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v2a2 2 0 0 0 0 4v2a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-2a2 2 0 0 0 0-4V9z" fill="${fillTint}" stroke="${color}" stroke-width="${strokeWidth}" stroke-linejoin="round"/><path d="M10 9v1.5M10 13.5V15" stroke="${color}" stroke-width="${strokeWidth}" stroke-linecap="round"/>`,
    bank: `<rect x="3" y="6" width="18" height="12" rx="2.5" fill="${fillTint}" stroke="${color}" stroke-width="${strokeWidth}"/><path d="M3 10h18M7 14.5h4" stroke="${color}" stroke-width="${strokeWidth}" stroke-linecap="round"/>`,
    mod: `<path d="M12 3l7 3v5.5c0 4.6-3 8-7 9.5-4-1.5-7-4.9-7-9.5V6l7-3z" fill="${fillTint}" stroke="${color}" stroke-width="${strokeWidth}" stroke-linejoin="round"/><path d="M9.5 12l1.8 1.8 3.4-3.6" fill="none" stroke="${color}" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round"/>`,
    status: `<path d="M5 19v-6M10 19V9M15 19v-4M20 19V6" fill="none" stroke="${color}" stroke-width="${active ? '2.4' : '1.9'}" stroke-linecap="round"/>`,
    config: `<circle cx="12" cy="12" r="3" fill="none" stroke="${color}" stroke-width="${strokeWidth}"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c0 .66.39 1.26 1 1.51.18.08.38.12.58.12H21a2 2 0 1 1 0 4h-.09c-.66 0-1.26.39-1.51 1z" fill="none" stroke="${color}" stroke-width="1.5" stroke-linejoin="round"/>`,
    customizar: `<path d="M15.5 4.5l4 4L9 19H5v-4L15.5 4.5z" fill="${fillTint}" stroke="${color}" stroke-width="${strokeWidth}" stroke-linejoin="round"/><path d="M13 7l4 4" stroke="${color}" stroke-width="${strokeWidth}"/>`,
    test: `<circle cx="12" cy="12" r="8.5" fill="${fillTint}" stroke="${color}" stroke-width="${strokeWidth}"/><path d="M8.8 12.2l2.2 2.2 4.4-4.6" fill="none" stroke="${color}" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round"/>`,
  };

  return `<g transform="translate(${x}, ${y}) scale(${scale})">${icons[icon] || icons.home}</g>`;
}

function getLast7DaysSeries(db) {
  const rows = db
    .prepare(
      `SELECT date(paid_at) AS d, COALESCE(SUM(amount_net_cents), 0) AS total, COUNT(*) AS cnt
       FROM orders
       WHERE status IN ('PAID', 'DELIVERED') AND paid_at >= datetime('now', '-6 days')
       GROUP BY date(paid_at)`
    )
    .all();

  const byDate = new Map(rows.map((r) => [r.d, { total: Number(r.total || 0), cnt: Number(r.cnt || 0) }]));
  const labels = [];
  const primary = [];
  const secondary = [];

  for (let i = 6; i >= 0; i--) {
    const dt = new Date(Date.now() - i * 86400000);
    const iso = dt.toISOString().slice(0, 10);
    const entry = byDate.get(iso) || { total: 0, cnt: 0 };
    labels.push(PT_DAYS[dt.getDay()]);
    primary.push(entry.total);
    secondary.push(entry.cnt);
  }

  return { labels, primary, secondary };
}

function getMonthlyGrowth(db) {
  const curr = db
    .prepare(
      "SELECT COALESCE(SUM(amount_net_cents), 0) AS t, COUNT(*) AS c FROM orders WHERE status IN ('PAID', 'DELIVERED') AND paid_at >= datetime('now', '-30 days')"
    )
    .get();
  const prev = db
    .prepare(
      "SELECT COALESCE(SUM(amount_net_cents), 0) AS t, COUNT(*) AS c FROM orders WHERE status IN ('PAID', 'DELIVERED') AND paid_at >= datetime('now', '-60 days') AND paid_at < datetime('now', '-30 days')"
    )
    .get();

  const currTotal = Number(curr.t || 0);
  const prevTotal = Number(prev.t || 0);

  let deltaText = `${curr.c || 0} pedido(s) em 30d`;
  let positive = true;

  if (prevTotal > 0) {
    const pct = ((currTotal - prevTotal) / prevTotal) * 100;
    const sign = pct >= 0 ? '↑ +' : '↓ ';
    deltaText = `${sign}${pct.toFixed(1)}% vs. mês ant.`;
    positive = pct >= 0;
  } else if (currTotal > 0) {
    deltaText = `↑ +100% • ${curr.c} venda(s)`;
    positive = true;
  }

  return {
    currTotal,
    currCount: Number(curr.c || 0),
    deltaText,
    positive,
  };
}

function getTopProductsTableRows() {
  const products = salesService.listProducts(true);
  if (!products.length) {
    return [
      {
        tag: 'NOVO',
        icon: 'ecommerce',
        title: 'Nenhum produto cadastrado',
        subtitle: 'Crie um produto em E-commerce',
        col1: 'R$ 0,00',
        col2: '0 var.',
        statusLabel: 'Aguardando',
        statusColor: '#FACC15',
        trend: [2, 3, 2, 4, 3, 5],
      },
      {
        tag: 'DICA',
        icon: 'home',
        title: 'Vitrine automatizada Pix',
        subtitle: 'Entrega instantânea e logs',
        col1: 'Auto',
        col2: 'Ativo',
        statusLabel: 'Pronto',
        statusColor: '#22C55E',
        trend: [3, 4, 5, 4, 6, 7],
      },
    ];
  }

  const enriched = products.map((p) => {
    const full = salesService.getProductWithVariations(p.id);
    const vars = full?.variations || [];
    const sold = vars.reduce((acc, v) => acc + Number(v.sold_count || 0), 0);
    const minPrice = vars.length ? Math.min(...vars.map((v) => Number(v.price_cents || 0))) : 0;
    const hasFixedUnlimited = vars.some((v) => v.stock_type === 'FIXO' && (!v.max_sales || v.max_sales <= 0));
    const totalAvail = vars.reduce((acc, v) => acc + Number(v.stock?.available || 0), 0);
    return { p, vars, sold, minPrice, hasFixedUnlimited, totalAvail };
  });

  enriched.sort((a, b) => b.sold - a.sold || b.p.id - a.p.id);

  return enriched.slice(0, 2).map((item, idx) => {
    const stockText = item.hasFixedUnlimited ? 'Ilimitado' : `${item.totalAvail} un.`;
    const outOfStock = !item.hasFixedUnlimited && item.totalAvail <= 0;
    const isPublished = Boolean(item.p.panel_channel_id);

    let statusLabel = 'Ativo';
    let statusColor = '#22C55E';
    if (outOfStock) {
      statusLabel = 'Esgotado';
      statusColor = '#EF4444';
    } else if (!isPublished) {
      statusLabel = 'Rascunho';
      statusColor = '#FACC15';
    }

    const base = Math.max(1, item.sold);
    const trend =
      idx === 0
        ? [base * 0.4, base * 0.65, base * 0.55, base * 0.85, base * 0.78, base]
        : [base * 0.5, base * 0.45, base * 0.7, base * 0.62, base * 0.82, base * 0.9];

    return {
      tag: `#${item.p.id}`,
      icon: 'ecommerce',
      title: item.p.name,
      subtitle: `${item.vars.length} variação(ões) • ${isPublished ? 'Vitrine publicada' : 'Não publicado'}`,
      col1: `${item.sold} vendas`,
      col2: item.minPrice ? theme.formatCurrency(item.minPrice) : stockText,
      statusLabel,
      statusColor,
      trend,
    };
  });
}

function collectDashboardData(rawTab = 'home', options = {}) {
  const tab = TABS.some((t) => t.key === rawTab) ? rawTab : 'home';
  const db = getDb();
  const guildMeta = extractGuildMeta(options.guild || null);
  const serverName = guildMeta.name;
  const tabDef = TABS.find((t) => t.key === tab) || TABS[0];

  const activeGw = gatewayManager.getActiveGatewayName();
  const activeLabel = gatewayManager.getGatewayLabel(activeGw) || activeGw;
  const rawFallback = gatewayManager.getFallbackGatewayName();
  const fallbackGw = rawFallback && rawFallback !== activeGw ? rawFallback : '';
  const fallbackLabel = fallbackGw ? gatewayManager.getGatewayLabel(fallbackGw) : 'Desativado';

  const series7d = getLast7DaysSeries(db);
  const monthly = getMonthlyGrowth(db);

  const today = db
    .prepare(
      "SELECT COALESCE(SUM(amount_net_cents), 0) AS total, COUNT(*) AS cnt FROM orders WHERE status IN ('PAID', 'DELIVERED') AND date(paid_at) = date('now')"
    )
    .get();

  const productsCnt = db.prepare('SELECT COUNT(*) AS cnt FROM products WHERE is_active = 1').get().cnt;
  const couponsCnt = db.prepare('SELECT COUNT(*) AS cnt FROM coupons WHERE is_active = 1').get().cnt;
  const openTickets = db.prepare("SELECT COUNT(*) AS cnt FROM tickets WHERE status != 'CLOSED'").get().cnt;

  // Padrão da estrutura Bento (sobrescrito por cada aba)
  let headerTitle = options.headerTitle || tabDef.label;
  let heroLine1 = 'Central de Vendas';
  let heroLine2 = '& Automação Pix';
  let heroBadge = `${activeLabel} • Ativo`;
  let kpis = [
    { value: formatCompactMoney(today.total), label: 'Hoje', color: '#FACC15' },
    { value: String(today.cnt || 0), label: 'Pedidos', color: '#FB923C' },
    { value: String(productsCnt || 0), label: 'Produtos', color: '#4ADE80' },
    { value: String(openTickets || 0), label: 'Tickets', color: '#F59E0B' },
  ];

  let chartTitle = 'Vendas ao Vivo (7d)';
  let chartPeakBadge = formatCompactMoney(Math.max(...series7d.primary, 0));
  let chartLabels = series7d.labels;
  let chartPrimary = series7d.primary;
  let chartSecondary = series7d.secondary.map((c) => c * (Math.max(...series7d.primary, 100) / Math.max(...series7d.secondary, 1)) * 0.55);
  let chartIsMoney = true;

  let highlightLabel = 'Faturamento 30 Dias';
  let highlightValue = formatCompactMoney(monthly.currTotal);
  let highlightDelta = monthly.deltaText;
  let highlightPositive = monthly.positive;

  let tableTitle = 'Performance dos Produtos';
  let tableFilter = 'Este mês';
  let tableCols = ['Produto', 'Vendas', 'A partir de', 'Status', 'Tendência'];
  let tableRows = getTopProductsTableRows();

  if (tab === 'ecommerce') {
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

    heroLine1 = 'Catálogo Digital';
    heroLine2 = '& Estoque Inteligente';
    heroBadge = `${prodStats.pub || 0} Vitrine(s) Online`;
    kpis = [
      { value: String(prodStats.total || 0), label: 'Produtos', color: '#FACC15' },
      { value: String(varCnt || 0), label: 'Variações', color: '#FB923C' },
      { value: String(stockAvail || 0), label: 'Estoque', color: '#4ADE80' },
      { value: String(couponStats.active || 0), label: 'Cupons', color: '#F59E0B' },
    ];
    highlightLabel = 'Receita da Loja (30d)';
    highlightValue = formatCompactMoney(monthly.currTotal);
    highlightDelta = `${couponStats.uses || 0} uso(s) de cupons`;
    tableTitle = 'Catálogo em Destaque';
    tableFilter = `${prodStats.total || 0} ativos`;
  } else if (tab === 'bank') {
    const list = gatewayManager.listConfiguredGateways();
    const configuredCnt = list.filter((g) => g.configured).length;
    const lastPaid = db
      .prepare(
        "SELECT amount_net_cents, gateway, order_id FROM orders WHERE status IN ('PAID', 'DELIVERED') ORDER BY paid_at DESC LIMIT 1"
      )
      .get();
    const paidCnt = db.prepare("SELECT COUNT(*) AS c FROM orders WHERE status IN ('PAID', 'DELIVERED')").get().c;

    heroLine1 = 'Gateways Pix';
    heroLine2 = '& Roteamento Seguro';
    heroBadge = `Principal: ${activeLabel}`;
    kpis = [
      { value: `${configuredCnt}/${list.length}`, label: 'Ativos', color: '#4ADE80' },
      { value: fallbackGw ? 'ON' : 'OFF', label: 'Fallback', color: '#FACC15' },
      { value: String(paidCnt || 0), label: 'Aprovados', color: '#FB923C' },
      { value: 'AES-256', label: 'Cofre', color: '#F59E0B' },
    ];
    chartTitle = 'Entradas Pix (7d)';
    highlightLabel = lastPaid ? 'Último Pix Aprovado' : 'Gateway Principal';
    highlightValue = lastPaid ? formatCompactMoney(lastPaid.amount_net_cents) : activeLabel;
    highlightDelta = lastPaid
      ? `Via ${gatewayManager.getGatewayLabel(lastPaid.gateway)} • Confirmado`
      : `Fallback: ${fallbackLabel}`;
    highlightPositive = true;

    const gwRows = list
      .slice()
      .sort((a, b) => (b.name === activeGw ? 1 : 0) - (a.name === activeGw ? 1 : 0) || (b.configured ? 1 : 0) - (a.configured ? 1 : 0))
      .slice(0, 2)
      .map((g) => {
        const gwOrders = db
          .prepare("SELECT COUNT(*) AS c, COALESCE(SUM(amount_net_cents), 0) AS t FROM orders WHERE gateway = ? AND status IN ('PAID', 'DELIVERED')")
          .get(g.name);
        const role = g.name === activeGw ? 'Principal' : g.name === fallbackGw ? 'Fallback' : 'Reserva';
        return {
          tag: 'PIX',
          icon: 'bank',
          title: g.label,
          subtitle: `Função: ${role} • Webhook pronto`,
          col1: `${gwOrders.c || 0} pagos`,
          col2: formatCompactMoney(gwOrders.t || 0),
          statusLabel: g.configured ? (g.name === activeGw ? 'Ativo' : 'Pronto') : 'Pendente',
          statusColor: g.configured ? '#22C55E' : '#FACC15',
          trend: g.name === activeGw ? [3, 5, 4, 7, 6, 9] : [2, 3, 2, 3, 4, 4],
        };
      });

    tableTitle = 'Status dos Gateways';
    tableFilter = 'Tempo real';
    tableCols = ['Gateway', 'Pedidos', 'Volume', 'Status', 'Tendência'];
    tableRows = gwRows;
  } else if (tab === 'tickets') {
    const claimedCnt = db.prepare("SELECT COUNT(*) AS cnt FROM tickets WHERE status = 'CLAIMED'").get().cnt;
    const closedCnt = db.prepare("SELECT COUNT(*) AS cnt FROM tickets WHERE status = 'CLOSED'").get().cnt;
    const ratingStats = db
      .prepare('SELECT AVG(rating) AS avg, COUNT(rating) AS cnt FROM tickets WHERE rating IS NOT NULL')
      .get();
    const hoursCfg =
      typeof ticketService.getTicketHoursConfig === 'function'
        ? ticketService.getTicketHoursConfig()
        : { start: '10:00', end: '20:00', enabled: false, blockOutside: false };

    heroLine1 = 'Central de Suporte';
    heroLine2 = '& Expediente Auto';
    heroBadge = `${hoursCfg.start} às ${hoursCfg.end} BRT`;
    kpis = [
      { value: String(openTickets || 0), label: 'Abertos', color: '#FACC15' },
      { value: String(claimedCnt || 0), label: 'Em Atend.', color: '#FB923C' },
      { value: String(closedCnt || 0), label: 'Fechados', color: '#4ADE80' },
      { value: ratingStats.cnt ? `${Number(ratingStats.avg).toFixed(1)}★` : '--', label: 'Nota', color: '#F59E0B' },
    ];
    highlightLabel = 'Avaliação dos Clientes';
    highlightValue = ratingStats.cnt ? `${Number(ratingStats.avg).toFixed(2)} / 5` : 'Sem notas';
    highlightDelta = `${ratingStats.cnt || 0} avaliação(ões) registradas`;

    const recentTickets = db
      .prepare('SELECT ticket_id, category_label, status, rating FROM tickets ORDER BY created_at DESC LIMIT 2')
      .all();

    tableTitle = 'Últimos Atendimentos';
    tableFilter = 'Recentes';
    tableCols = ['Ticket', 'Categoria', 'Avaliação', 'Status', 'Tendência'];
    tableRows = recentTickets.length
      ? recentTickets.map((t) => ({
          tag: 'TKT',
          icon: 'tickets',
          title: t.ticket_id,
          subtitle: t.category_label || 'Suporte Geral',
          col1: cleanSvgText(t.category_label || 'Geral', 14),
          col2: t.rating ? `${t.rating}/5 ★` : 'Pendente',
          statusLabel: t.status === 'CLOSED' ? 'Fechado' : t.status === 'CLAIMED' ? 'Atendendo' : 'Aberto',
          statusColor: t.status === 'CLOSED' ? '#22C55E' : '#FACC15',
          trend: [3, 4, 5, 4, 6, 7],
        }))
      : [
          {
            tag: 'HORA',
            icon: 'tickets',
            title: `Expediente ${hoursCfg.start} - ${hoursCfg.end}`,
            subtitle: `Fora do horário: ${hoursCfg.blockOutside ? 'Bloqueado' : 'Permitido'}`,
            col1: hoursCfg.enabled ? 'Na Embed' : 'Oculto',
            col2: hoursCfg.weekend || 'FDS',
            statusLabel: 'Configurado',
            statusColor: '#22C55E',
            trend: [4, 5, 5, 6, 6, 7],
          },
          {
            tag: 'HTML',
            icon: 'tickets',
            title: 'Transcripts Automáticos',
            subtitle: 'Registro completo ao encerrar',
            col1: 'Ativo',
            col2: 'HTML',
            statusLabel: 'Online',
            statusColor: '#22C55E',
            trend: [5, 5, 6, 6, 7, 8],
          },
        ];
  } else if (tab === 'mod') {
    const blCnt = db.prepare('SELECT COUNT(*) AS cnt FROM blacklist').get().cnt;
    const medCnt = db.prepare('SELECT COUNT(*) AS cnt FROM med_cases').get().cnt;
    const usersCnt = db.prepare('SELECT COUNT(*) AS cnt FROM users').get().cnt;
    const highRiskCnt = db.prepare('SELECT COUNT(*) AS cnt FROM users WHERE risk_score >= 60').get().cnt;

    heroLine1 = 'Escudo Antifraude';
    heroLine2 = '& Defesa de MED';
    heroBadge = 'Proteção Ativa 24/7';
    kpis = [
      { value: String(blCnt || 0), label: 'Blacklist', color: '#EF4444' },
      { value: String(medCnt || 0), label: 'Casos MED', color: '#FACC15' },
      { value: String(usersCnt || 0), label: 'Contas', color: '#4ADE80' },
      { value: String(highRiskCnt || 0), label: 'Alto Risco', color: '#FB923C' },
    ];
    highlightLabel = 'Base Monitorada';
    highlightValue = `${usersCnt || 0} perfis`;
    highlightDelta = `${blCnt || 0} bloqueio(s) • ${medCnt || 0} dossiê(s)`;
    tableTitle = 'Módulos de Segurança';
    tableFilter = 'Ativo';
    tableCols = ['Módulo', 'Registros', 'Cobertura', 'Status', 'Tendência'];
    tableRows = [
      {
        tag: 'BL',
        icon: 'mod',
        title: 'Blacklist & Cruzamento',
        subtitle: 'Bloqueio por Discord ID, CPF e E-mail',
        col1: `${blCnt} itens`,
        col2: 'Automático',
        statusLabel: 'Ativo',
        statusColor: '#22C55E',
        trend: [4, 5, 5, 6, 7, 8],
      },
      {
        tag: 'MED',
        icon: 'mod',
        title: 'Dossiês de Contestação MED',
        subtitle: 'Provas de entrega + Hash SHA-256',
        col1: `${medCnt} casos`,
        col2: 'HTML + TXT',
        statusLabel: medCnt > 0 ? 'Monitorando' : 'Limpo',
        statusColor: medCnt > 0 ? '#FACC15' : '#22C55E',
        trend: [2, 3, 2, 4, 3, 5],
      },
    ];
  } else if (tab === 'status') {
    const revAll = db
      .prepare("SELECT COALESCE(SUM(amount_net_cents), 0) AS t, COUNT(*) AS c FROM orders WHERE status IN ('PAID', 'DELIVERED')")
      .get();
    const rev7 = db
      .prepare(
        "SELECT COALESCE(SUM(amount_net_cents), 0) AS t, COUNT(*) AS c FROM orders WHERE status IN ('PAID', 'DELIVERED') AND paid_at >= datetime('now', '-7 days')"
      )
      .get();
    const dbSizeKb = fs.existsSync(paths.dbFile)
      ? (fs.statSync(paths.dbFile).size / 1024).toFixed(1)
      : '0.0';
    const backupsCnt = fs.existsSync(paths.backupsDir) ? fs.readdirSync(paths.backupsDir).length : 0;
    const uptimeMin = Math.floor(process.uptime() / 60);

    heroLine1 = 'Saúde Financeira';
    heroLine2 = '& Servidor Railway';
    heroBadge = `Uptime: ${uptimeMin} min`;
    kpis = [
      { value: formatCompactMoney(today.total), label: 'Hoje', color: '#FACC15' },
      { value: formatCompactMoney(rev7.t), label: '7 Dias', color: '#FB923C' },
      { value: `${dbSizeKb}KB`, label: 'SQLite', color: '#4ADE80' },
      { value: String(backupsCnt), label: 'Backups', color: '#F59E0B' },
    ];
    highlightLabel = 'Faturamento Total';
    highlightValue = formatCompactMoney(revAll.t);
    highlightDelta = `${revAll.c || 0} pedido(s) entregues`;
    tableTitle = 'Infraestrutura & Volume';
    tableFilter = 'Online';
    tableCols = ['Recurso', 'Uso Atual', 'Local', 'Status', 'Tendência'];
    tableRows = [
      {
        tag: 'DB',
        icon: 'status',
        title: 'Banco SQLite (WAL Mode)',
        subtitle: 'Transações seguras e backups automáticos',
        col1: `${dbSizeKb} KB`,
        col2: `${backupsCnt} backups`,
        statusLabel: 'Saudável',
        statusColor: '#22C55E',
        trend: [5, 5, 6, 6, 7, 7],
      },
      {
        tag: 'BOT',
        icon: 'home',
        title: `Runtime Node ${process.version}`,
        subtitle: `Volume persistente em ${paths.dataDir}`,
        col1: `${uptimeMin} min`,
        col2: 'RAM Cache',
        statusLabel: 'Online',
        statusColor: '#22C55E',
        trend: [6, 7, 7, 8, 8, 9],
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

    heroLine1 = 'Regras da Loja';
    heroLine2 = '& Canais de Logs';
    heroBadge = `E-mail Pix: ${requireEmail ? 'ON' : 'OFF'}`;
    kpis = [
      { value: `${pixExp} min`, label: 'Exp. Pix', color: '#FACC15' },
      { value: `${cartClose} min`, label: 'Carrinho', color: '#FB923C' },
      { value: `${configuredLogs}/8`, label: 'Canais', color: '#4ADE80' },
      { value: `${staffCnt}/${adminCnt}`, label: 'Cargos', color: '#F59E0B' },
    ];
    highlightLabel = 'Canais & Logs Ativos';
    highlightValue = `${configuredLogs} / ${logKeys.length}`;
    highlightDelta = `Conta mín.: ${minAge}d • Ticket: ${idleHours}h`;
    tableTitle = 'Resumo das Configurações';
    tableFilter = 'Aplicado';
    tableCols = ['Área', 'Valor Atual', 'Política', 'Status', 'Tendência'];
    tableRows = [
      {
        tag: 'PIX',
        icon: 'config',
        title: 'Checkout & Antifraude',
        subtitle: `Expiração ${pixExp}m • Fecha pós-entrega ${cartClose}m`,
        col1: requireEmail ? 'E-mail ON' : 'E-mail OFF',
        col2: `Min ${minAge}d`,
        statusLabel: 'Ativo',
        statusColor: '#22C55E',
        trend: [5, 6, 6, 7, 7, 8],
      },
      {
        tag: 'LOG',
        icon: 'mod',
        title: 'Canais & Permissões',
        subtitle: `${staffCnt} cargo(s) Staff • ${adminCnt || 'Admin'} Admin`,
        col1: `${configuredLogs}/8 canais`,
        col2: 'Restrito',
        statusLabel: configuredLogs >= 6 ? 'Completo' : 'Parcial',
        statusColor: configuredLogs >= 6 ? '#22C55E' : '#FACC15',
        trend: [3, 4, 5, 6, 6, 7],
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
    const pubOn = pubRow ? pubRow.value === 'true' || pubRow.value === '1' : false;

    heroLine1 = 'Identidade Visual';
    heroLine2 = '& Aparência do Bot';
    heroBadge = `Modo: ${displayMode}`;
    kpis = [
      { value: displayMode === 'Components V2' ? 'V2' : 'Classic', label: 'Vitrine', color: '#FACC15' },
      { value: pubOn ? 'ON' : 'OFF', label: 'Log Púb.', color: '#4ADE80' },
      { value: '24K', label: 'Tema', color: '#FB923C' },
      { value: 'HD', label: 'Cards', color: '#F59E0B' },
    ];
    highlightLabel = 'Servidor Vinculado';
    highlightValue = cleanSvgText(serverName, 14);
    highlightDelta = `Logo + Nome sincronizados`;
    tableTitle = 'Módulos Visuais';
    tableFilter = 'Tempo real';
    tableCols = ['Módulo', 'Formato', 'Sincronia', 'Status', 'Tendência'];
    tableRows = [
      {
        tag: 'UI',
        icon: 'customizar',
        title: 'Layout das Vitrines',
        subtitle: 'Alterne entre Components V2 e Embed Clássico',
        col1: displayMode,
        col2: 'Auto',
        statusLabel: 'Ativo',
        statusColor: '#22C55E',
        trend: [4, 5, 6, 7, 7, 9],
      },
      {
        tag: 'PNG',
        icon: 'status',
        title: 'Log Pública de Vendas',
        subtitle: 'Card visual de prova social a cada aprovação',
        col1: 'Card PNG',
        col2: pubOn ? 'Ligado' : 'Config.',
        statusLabel: pubOn ? 'Ativo' : 'Opcional',
        statusColor: pubOn ? '#22C55E' : '#FACC15',
        trend: [3, 4, 4, 5, 6, 7],
      },
    ];
  } else if (tab === 'test') {
    const blCnt = db.prepare('SELECT COUNT(*) AS cnt FROM blacklist').get().cnt;
    const medCnt = db.prepare('SELECT COUNT(*) AS cnt FROM med_cases').get().cnt;

    heroLine1 = 'Laboratório';
    heroLine2 = '& Testes Rápidos';
    heroBadge = 'Ambiente Controlado';
    kpis = [
      { value: cleanSvgText(activeLabel, 10), label: 'Gateway', color: '#FACC15' },
      { value: String(blCnt || 0), label: 'Blacklist', color: '#FB923C' },
      { value: String(medCnt || 0), label: 'MEDs', color: '#4ADE80' },
      { value: BOT_VERSION, label: 'Build', color: '#F59E0B' },
    ];
    highlightLabel = 'Diagnóstico Geral';
    highlightValue = '100% OK';
    highlightDelta = `Gateway ${activeLabel} pronto`;
    tableTitle = 'Rotinas de Teste';
    tableFilter = 'Seguro';
    tableCols = ['Simulação', 'Escopo', 'Impacto', 'Status', 'Tendência'];
    tableRows = [
      {
        tag: 'PIX',
        icon: 'test',
        title: 'Simulação de Pagamento & Entrega',
        subtitle: 'Valida carrinho, DM, cargo e Log Pública',
        col1: activeLabel,
        col2: 'Seguro',
        statusLabel: 'Disponível',
        statusColor: '#22C55E',
        trend: [4, 5, 6, 6, 8, 9],
      },
      {
        tag: 'SEC',
        icon: 'mod',
        title: 'Teste Antifraude & Webhook',
        subtitle: 'Verifica bloqueios, alertas e rotas HTTP',
        col1: 'Railway',
        col2: 'Instant.',
        statusLabel: 'Pronto',
        statusColor: '#22C55E',
        trend: [3, 5, 5, 6, 7, 8],
      },
    ];
  }

  // Sobrescritas para sub-telas (Cupons, Logs 1/2, Cargos, Publicar, Horários)
  if (options.subtitle) heroLine1 = options.subtitle;
  if (options.heroLine2) heroLine2 = options.heroLine2;
  if (options.badge) heroBadge = options.badge;
  if (Array.isArray(options.kpis) && options.kpis.length > 0) kpis = options.kpis;
  if (options.highlightLabel) highlightLabel = options.highlightLabel;
  if (options.highlightValue) highlightValue = options.highlightValue;
  if (options.highlightDelta) highlightDelta = options.highlightDelta;
  if (options.tableTitle) tableTitle = options.tableTitle;
  if (Array.isArray(options.tableCols)) tableCols = options.tableCols;
  if (Array.isArray(options.tableRows) && options.tableRows.length > 0) tableRows = options.tableRows;

  return {
    tab,
    serverId: guildMeta.id,
    serverName,
    iconUrl: guildMeta.iconUrl,
    version: BOT_VERSION,
    headerTitle,
    heroLine1,
    heroLine2,
    heroBadge,
    kpis: kpis.slice(0, 4),
    chartTitle,
    chartPeakBadge,
    chartLabels,
    chartPrimary,
    chartSecondary,
    chartIsMoney,
    highlightLabel,
    highlightValue,
    highlightDelta,
    highlightPositive,
    tableTitle,
    tableFilter,
    tableCols,
    tableRows: tableRows.slice(0, 2),
  };
}

function buildSmoothCurvePath(points) {
  if (!points.length) return '';
  if (points.length === 1) return `M ${points[0].x} ${points[0].y}`;
  let d = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i === 0 ? i : i - 1];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[i + 2 < points.length ? i + 2 : i + 1];

    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = p1.y + (p2.y - p0.y) / 6;
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = p2.y - (p3.y - p1.y) / 6;
    d += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
  }
  return d;
}

function buildSparklineSvg(values, x, y, width, height) {
  const safe = Array.isArray(values) && values.length >= 2 ? values : [2, 4, 3, 5, 4, 6];
  const min = Math.min(...safe);
  const max = Math.max(...safe);
  const span = Math.max(max - min, 1);
  const stepX = width / (safe.length - 1);

  const pts = safe.map((v, i) => ({
    x: x + i * stepX,
    y: y + height - ((v - min) / span) * (height - 6) - 3,
  }));

  const pathD = buildSmoothCurvePath(pts);
  return `<path d="${pathD}" fill="none" stroke="#FDE047" stroke-width="2.6" stroke-linecap="round" opacity="0.92"/>`;
}

function buildDashboardSvg(data, logoDataUri) {
  // ViewBox 1200x800 renderizado em 1440x960 (~1.38M px: mesma velocidade do 1920x720 e bem mais alto/legível)
  const vbW = 1200;
  const vbH = 800;
  const outW = 1440;
  const outH = 960;

  const hasLogo = Boolean(logoDataUri && typeof logoDataUri === 'string');

  // Sidebar vertical tabs
  const sidebarNavSvg = TABS.map((t, idx) => {
    const isActive = t.key === data.tab;
    const slotY = 122 + idx * 59;
    const boxY = slotY;
    const iconX = 51;
    const iconY = boxY + 11;

    return `
      <g>
        ${
          isActive
            ? `
              <rect x="20" y="${boxY + 12}" width="3.5" height="24" rx="1.75" fill="#F59E0B"/>
              <rect x="34" y="${boxY}" width="60" height="48" rx="14"
                    fill="url(#activeSidebarFill)" stroke="rgba(251,191,36,0.42)" stroke-width="1.2"/>
            `
            : ''
        }
        ${getTabIconSvg(t.icon, iconX, iconY, isActive, 1.05)}
      </g>
    `;
  }).join('');

  // Hero 4 KPIs
  const kpiBlockW = 132;
  const kpisSvg = data.kpis
    .map((k, idx) => {
      const kx = 178 + idx * kpiBlockW;
      const valStr = cleanSvgText(k.value, 12);
      const valFont = valStr.length > 9 ? 19 : valStr.length > 7 ? 22 : 26;
      return `
        <g>
          <text x="${kx}" y="405" fill="#FFFFFF" font-size="${valFont}" font-weight="700"
                font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif">
            ${valStr}
          </text>
          <circle cx="${kx + 5}" cy="431" r="4" fill="${k.color || '#F59E0B'}"/>
          <text x="${kx + 16}" y="435" fill="#DFCFC3" font-size="12.5" font-weight="600"
                font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif">
            ${cleanSvgText(k.label, 12)}
          </text>
        </g>
      `;
    })
    .join('');

  // Live Chart (Right Top)
  const chartX = 830;
  const chartY = 166;
  const chartW = 316;
  const chartH = 98;
  const rawPrimary = Array.isArray(data.chartPrimary) && data.chartPrimary.length >= 2 ? data.chartPrimary : [0, 0, 0, 0, 0, 0, 0];
  const rawSecondary = Array.isArray(data.chartSecondary) && data.chartSecondary.length === rawPrimary.length ? data.chartSecondary : rawPrimary.map(() => 0);

  const realMax = Math.max(...rawPrimary, ...rawSecondary, 0);
  const allZero = realMax <= 0;
  const displayPrimary = allZero ? [12, 22, 18, 30, 26, 38, 34] : rawPrimary;
  const displaySecondary = allZero ? [8, 14, 15, 19, 17, 25, 22] : rawSecondary;
  const chartMax = Math.max(...displayPrimary, ...displaySecondary, 1);

  const stepX = chartW / Math.max(1, displayPrimary.length - 1);
  const primaryPts = displayPrimary.map((v, i) => ({
    x: chartX + i * stepX,
    y: chartY + chartH - (v / chartMax) * (chartH - 12) - 4,
  }));
  const secondaryPts = displaySecondary.map((v, i) => ({
    x: chartX + i * stepX,
    y: chartY + chartH - (v / chartMax) * (chartH - 12) - 4,
  }));

  const primaryPath = buildSmoothCurvePath(primaryPts);
  const secondaryPath = buildSmoothCurvePath(secondaryPts);
  const areaPath = `${primaryPath} L ${primaryPts[primaryPts.length - 1].x.toFixed(1)} ${(chartY + chartH).toFixed(1)} L ${primaryPts[0].x.toFixed(1)} ${(chartY + chartH).toFixed(1)} Z`;

  let peakIdx = displayPrimary.length - 1;
  if (!allZero) {
    let best = -1;
    displayPrimary.forEach((v, idx) => {
      if (v >= best) {
        best = v;
        peakIdx = idx;
      }
    });
  }
  const peakPt = primaryPts[peakIdx] || primaryPts[primaryPts.length - 1];

  const yTicks = [1, 0.66, 0.33, 0].map((ratio) => {
    const ty = chartY + chartH - ratio * (chartH - 10);
    const valLabel = allZero ? (ratio === 0 ? '0' : `${Math.round(ratio * 30)}`) : formatAxisMoney(realMax * ratio);
    return `
      <line x1="${chartX}" y1="${ty.toFixed(1)}" x2="${chartX + chartW}" y2="${ty.toFixed(1)}"
            stroke="rgba(255,240,225,0.06)" stroke-width="1"/>
      <text x="${chartX - 10}" y="${(ty + 4).toFixed(1)}" text-anchor="end" fill="#9E8D82" font-size="10.5"
            font-weight="600" font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif">
        ${cleanSvgText(valLabel, 8)}
      </text>
    `;
  }).join('');

  const xLabelsSvg = (data.chartLabels || ['D1', 'D2', 'D3', 'D4', 'D5', 'D6', 'Hoje'])
    .map((lbl, idx) => {
      const lx = chartX + idx * stepX;
      return `
        <text x="${lx.toFixed(1)}" y="${chartY + chartH + 22}" text-anchor="middle" fill="#9E8D82" font-size="10.5"
              font-weight="600" font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif">
          ${cleanSvgText(lbl, 6)}
        </text>
      `;
    })
    .join('');

  // Highlight value font auto-scale
  const hlValStr = cleanSvgText(data.highlightValue, 16);
  const hlFont = hlValStr.length > 12 ? 25 : hlValStr.length > 9 ? 30 : 37;

  // Performance table rows
  const rowsSvg = data.tableRows
    .map((row, idx) => {
      const ry = 614 + idx * 80;
      const divider =
        idx > 0
          ? `<line x1="160" y1="${ry - 6}" x2="1152" y2="${ry - 6}" stroke="rgba(255,235,215,0.08)" stroke-width="1"/>`
          : '';
      return `
        ${divider}
        <g>
          <!-- Mini thumbnail box -->
          <rect x="160" y="${ry + 8}" width="72" height="52" rx="12"
                fill="url(#thumbWarmFill)" stroke="rgba(251,191,36,0.22)" stroke-width="1"/>
          ${getTabIconSvg(row.icon || data.tab, 183, ry + 20, true, 0.95)}
          <rect x="195" y="${ry + 43}" width="33" height="14" rx="5" fill="rgba(14,11,10,0.82)"/>
          <text x="211.5" y="${ry + 53}" text-anchor="middle" fill="#FDE68A" font-size="8.5" font-weight="700"
                font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif">
            ${cleanSvgText(row.tag || 'BOT', 5)}
          </text>

          <!-- Title & subtitle -->
          <text x="248" y="${ry + 31}" fill="#FFFFFF" font-size="16" font-weight="700"
                font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif">
            ${cleanSvgText(row.title, 28)}
          </text>
          <text x="248" y="${ry + 52}" fill="#A99689" font-size="12.5" font-weight="500"
                font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif">
            ${cleanSvgText(row.subtitle, 36)}
          </text>

          <!-- Metric 1 -->
          <text x="580" y="${ry + 40}" fill="#F6EFEA" font-size="16" font-weight="700"
                font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif">
            ${cleanSvgText(row.col1, 14)}
          </text>

          <!-- Metric 2 -->
          <text x="716" y="${ry + 40}" fill="#F6EFEA" font-size="16" font-weight="700"
                font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif">
            ${cleanSvgText(row.col2, 14)}
          </text>

          <!-- Status -->
          <circle cx="854" cy="${ry + 35}" r="4.5" fill="${row.statusColor || '#22C55E'}"/>
          <text x="867" y="${ry + 40}" fill="#EDE2DA" font-size="14" font-weight="600"
                font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif">
            ${cleanSvgText(row.statusLabel, 13)}
          </text>

          <!-- Trend Sparkline -->
          ${buildSparklineSvg(row.trend, 996, ry + 18, 96, 32)}

          <!-- Dots -->
          <circle cx="1126" cy="${ry + 35}" r="2" fill="#8C7B70"/>
          <circle cx="1135" cy="${ry + 35}" r="2" fill="#8C7B70"/>
          <circle cx="1144" cy="${ry + 35}" r="2" fill="#8C7B70"/>
        </g>
      `;
    })
    .join('');

  const serverTagText = `BOT • ${cleanSvgText(data.serverName, 24).toUpperCase()}`;

  return `
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"
     width="${outW}" height="${outH}" viewBox="0 0 ${vbW} ${vbH}"
     shape-rendering="geometricPrecision" text-rendering="geometricPrecision">
  <defs>
    <!-- Paleta Grafite Fumê + Cobre/Âmbar Quente (estilo Signalroom) -->
    <linearGradient id="bgMain" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#1A1513"/>
      <stop offset="50%" stop-color="#221B18"/>
      <stop offset="100%" stop-color="#171210"/>
    </linearGradient>

    <radialGradient id="bgWarmGlow" cx="62%" cy="18%" r="65%">
      <stop offset="0%" stop-color="#B45309" stop-opacity="0.22"/>
      <stop offset="48%" stop-color="#78350F" stop-opacity="0.09"/>
      <stop offset="100%" stop-color="#14100E" stop-opacity="0"/>
    </radialGradient>

    <linearGradient id="sidebarFill" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#100D0C"/>
      <stop offset="100%" stop-color="#0B0908"/>
    </linearGradient>

    <linearGradient id="activeSidebarFill" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.16"/>
      <stop offset="100%" stop-color="#F59E0B" stop-opacity="0.08"/>
    </linearGradient>

    <linearGradient id="heroBg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#4A342B"/>
      <stop offset="48%" stop-color="#35211A"/>
      <stop offset="100%" stop-color="#221410"/>
    </linearGradient>

    <radialGradient id="heroAmberBloom" cx="76%" cy="42%" r="54%">
      <stop offset="0%" stop-color="#F97316" stop-opacity="0.58"/>
      <stop offset="45%" stop-color="#C2410C" stop-opacity="0.26"/>
      <stop offset="100%" stop-color="#221410" stop-opacity="0"/>
    </radialGradient>

    <radialGradient id="heroTopLight" cx="20%" cy="8%" r="48%">
      <stop offset="0%" stop-color="#FDE68A" stop-opacity="0.14"/>
      <stop offset="100%" stop-color="#000000" stop-opacity="0"/>
    </radialGradient>

    <linearGradient id="glassDockFill" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#FFF5EB" stop-opacity="0.14"/>
      <stop offset="100%" stop-color="#1A120F" stop-opacity="0.42"/>
    </linearGradient>

    <linearGradient id="cardWarmFill" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#312723" stop-opacity="0.92"/>
      <stop offset="100%" stop-color="#231B18" stop-opacity="0.94"/>
    </linearGradient>

    <linearGradient id="tableWarmFill" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#2E2521" stop-opacity="0.94"/>
      <stop offset="100%" stop-color="#201916" stop-opacity="0.96"/>
    </linearGradient>

    <linearGradient id="thumbWarmFill" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#4D2E1E"/>
      <stop offset="100%" stop-color="#1E1410"/>
    </linearGradient>

    <linearGradient id="chartAreaGrad" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#FDE047" stop-opacity="0.26"/>
      <stop offset="100%" stop-color="#FDE047" stop-opacity="0"/>
    </linearGradient>

    <linearGradient id="peakColGrad" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.16"/>
      <stop offset="100%" stop-color="#FFFFFF" stop-opacity="0.01"/>
    </linearGradient>

    <radialGradient id="showcaseGlow" cx="50%" cy="45%" r="55%">
      <stop offset="0%" stop-color="#F59E0B" stop-opacity="0.48"/>
      <stop offset="55%" stop-color="#9A3412" stop-opacity="0.18"/>
      <stop offset="100%" stop-color="#120C0A" stop-opacity="0"/>
    </radialGradient>

    <clipPath id="clipSidebarLogo">
      <rect x="38" y="34" width="52" height="52" rx="15"/>
    </clipPath>
    <clipPath id="clipHeaderLogo">
      <circle cx="1146" cy="54" r="22"/>
    </clipPath>
    <clipPath id="clipHeroLogo">
      <rect x="556" y="136" width="164" height="164" rx="34"/>
    </clipPath>
    <clipPath id="clipShowcaseLogo">
      <rect x="1064" y="370" width="76" height="76" rx="20"/>
    </clipPath>
  </defs>

  <!-- Base Frame -->
  <rect x="0" y="0" width="${vbW}" height="${vbH}" rx="30" fill="url(#bgMain)"/>
  <rect x="0" y="0" width="${vbW}" height="${vbH}" rx="30" fill="url(#bgWarmGlow)"/>
  <rect x="1" y="1" width="${vbW - 2}" height="${vbH - 2}" rx="29" fill="none" stroke="rgba(255,235,215,0.14)" stroke-width="1.4"/>

  <!-- Sidebar Esquerda -->
  <rect x="16" y="16" width="96" height="768" rx="22" fill="url(#sidebarFill)" stroke="rgba(255,235,215,0.08)" stroke-width="1"/>
  <rect x="36" y="32" width="56" height="56" rx="17" fill="#1D1512" stroke="rgba(251,191,36,0.45)" stroke-width="1.3"/>
  ${
    hasLogo
      ? `<image href="${logoDataUri}" xlink:href="${logoDataUri}" x="38" y="34" width="52" height="52" preserveAspectRatio="xMidYMid slice" clip-path="url(#clipSidebarLogo)"/>`
      : `<text x="64" y="67" text-anchor="middle" fill="#FDE68A" font-size="18" font-weight="800" font-family="DejaVu Sans, Arial, sans-serif">BOT</text>`
  }
  <line x1="34" y1="104" x2="94" y2="104" stroke="rgba(255,235,215,0.09)" stroke-width="1"/>

  ${sidebarNavSvg}

  <line x1="34" y1="684" x2="94" y2="684" stroke="rgba(255,235,215,0.09)" stroke-width="1"/>
  <circle cx="64" cy="712" r="5" fill="#22C55E"/>
  <text x="64" y="742" text-anchor="middle" fill="#A89588" font-size="11.5" font-weight="700"
        font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif">
    ${cleanSvgText(data.version, 10)}
  </text>
  <text x="64" y="762" text-anchor="middle" fill="#6E5F55" font-size="9.5" font-weight="700" letter-spacing="0.8"
        font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif">
    ONLINE
  </text>

  <!-- Cabeçalho Superior -->
  <text x="136" y="55" fill="#FFF8F3" font-size="31" font-weight="700"
        font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif">
    ${cleanSvgText(data.headerTitle, 28)}
  </text>
  <text x="136" y="79" fill="#C4AD9D" font-size="12.5" font-weight="700" letter-spacing="1.2"
        font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif">
    ${serverTagText}
  </text>

  <!-- Pill de status + Logo Circular no canto superior direito -->
  <rect x="926" y="36" width="180" height="36" rx="18" fill="rgba(255,240,225,0.07)" stroke="rgba(255,235,215,0.14)" stroke-width="1"/>
  <circle cx="947" cy="54" r="4.5" fill="#22C55E"/>
  <text x="960" y="59" fill="#F5EAE2" font-size="12.5" font-weight="700"
        font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif">
    ${cleanSvgText(data.serverName, 16)}
  </text>

  <circle cx="1146" cy="54" r="24" fill="#1C1411" stroke="rgba(251,191,36,0.55)" stroke-width="1.6"/>
  ${
    hasLogo
      ? `<image href="${logoDataUri}" xlink:href="${logoDataUri}" x="1124" y="32" width="44" height="44" preserveAspectRatio="xMidYMid slice" clip-path="url(#clipHeaderLogo)"/>`
      : `<text x="1146" y="59" text-anchor="middle" fill="#FDE68A" font-size="13" font-weight="800" font-family="DejaVu Sans, Arial, sans-serif">W</text>`
  }
  <circle cx="1163" cy="70" r="5" fill="#22C55E" stroke="#181311" stroke-width="2"/>

  <!-- HERO CARD (Esquerda) -->
  <rect x="136" y="100" width="618" height="392" rx="24" fill="url(#heroBg)"/>
  <rect x="136" y="100" width="618" height="392" rx="24" fill="url(#heroAmberBloom)"/>
  <rect x="136" y="100" width="618" height="392" rx="24" fill="url(#heroTopLight)"/>
  <rect x="136.6" y="100.6" width="616.8" height="390.8" rx="23.4" fill="none" stroke="rgba(255,230,205,0.18)" stroke-width="1.2"/>

  <!-- Anéis decorativos suaves atrás da logo no Hero -->
  <circle cx="638" cy="218" r="120" fill="none" stroke="rgba(253,224,71,0.10)" stroke-width="1.2"/>
  <circle cx="638" cy="218" r="98" fill="none" stroke="rgba(251,146,60,0.18)" stroke-width="1.2"/>

  <!-- Logo do Servidor em destaque no Hero -->
  <rect x="550" y="130" width="176" height="176" rx="38" fill="rgba(16,11,9,0.55)" stroke="rgba(253,224,71,0.38)" stroke-width="1.5"/>
  ${
    hasLogo
      ? `<image href="${logoDataUri}" xlink:href="${logoDataUri}" x="556" y="136" width="164" height="164" preserveAspectRatio="xMidYMid slice" clip-path="url(#clipHeroLogo)"/>`
      : `<text x="638" y="232" text-anchor="middle" fill="#FDE68A" font-size="44" font-weight="800" font-family="DejaVu Sans, Arial, sans-serif">BOT</text>`
  }

  <!-- Textos do Hero -->
  <rect x="166" y="136" width="18" height="3.5" rx="1.75" fill="#F59E0B"/>
  <text x="193" y="142" fill="#F0DFD2" font-size="13" font-weight="700" letter-spacing="0.8"
        font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif">
    ${serverTagText}
  </text>

  <text x="166" y="196" fill="#FFFFFF" font-size="34" font-weight="700"
        font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif">
    ${cleanSvgText(data.heroLine1, 21)}
  </text>
  <text x="166" y="238" fill="#FFF2E6" font-size="34" font-weight="700"
        font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif">
    ${cleanSvgText(data.heroLine2, 21)}
  </text>

  <!-- Pill clara estilo botão CTA da referência -->
  <rect x="166" y="264" width="228" height="42" rx="21" fill="#FAF4EE"/>
  <text x="280" y="290" text-anchor="middle" fill="#1B1411" font-size="14" font-weight="700"
        font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif">
    ${cleanSvgText(data.heroBadge, 24)}
  </text>

  <!-- Dock de Vidro com 4 KPIs -->
  <rect x="156" y="352" width="578" height="118" rx="20"
        fill="url(#glassDockFill)" stroke="rgba(255,238,220,0.22)" stroke-width="1.2"/>
  <line x1="184" y1="353.2" x2="706" y2="353.2" stroke="rgba(255,255,255,0.28)" stroke-width="1"/>

  ${kpisSvg}

  <circle cx="705" cy="411" r="18" fill="#0F0B0A" stroke="rgba(255,235,215,0.18)" stroke-width="1"/>
  <path d="M702 405l6 6-6 6" fill="none" stroke="#FFF8F0" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>

  <!-- CARD GRÁFICO (Direita Topo) -->
  <rect x="772" y="100" width="404" height="214" rx="24" fill="url(#cardWarmFill)" stroke="rgba(255,235,215,0.12)" stroke-width="1.2"/>
  <circle cx="798" cy="130" r="4.5" fill="#A3E635"/>
  <text x="812" y="135" fill="#FAF2EC" font-size="16" font-weight="700"
        font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif">
    ${cleanSvgText(data.chartTitle, 22)}
  </text>

  <rect x="1050" y="114" width="106" height="28" rx="14" fill="#120E0D" stroke="rgba(255,235,215,0.12)" stroke-width="1"/>
  <text x="1103" y="132" text-anchor="middle" fill="#FDE047" font-size="12.5" font-weight="700"
        font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif">
    ${cleanSvgText(data.chartPeakBadge, 13)}
  </text>

  ${yTicks}

  <!-- Faixa vertical iluminada no ponto de pico -->
  <rect x="${(peakPt.x - 14).toFixed(1)}" y="${chartY}" width="28" height="${chartH}" rx="8" fill="url(#peakColGrad)"/>

  <path d="${areaPath}" fill="url(#chartAreaGrad)"/>
  <path d="${secondaryPath}" fill="none" stroke="#F59E0B" stroke-width="2" stroke-linecap="round" opacity="0.48"/>
  <path d="${primaryPath}" fill="none" stroke="#FDE047" stroke-width="2.8" stroke-linecap="round"/>
  <circle cx="${peakPt.x.toFixed(1)}" cy="${peakPt.y.toFixed(1)}" r="8" fill="#FDE047" opacity="0.25"/>
  <circle cx="${peakPt.x.toFixed(1)}" cy="${peakPt.y.toFixed(1)}" r="4.5" fill="#FEF08A" stroke="#1D1614" stroke-width="1.5"/>

  ${xLabelsSvg}

  <!-- CARD DESTAQUE / RECEITA (Direita Meio) -->
  <rect x="772" y="330" width="404" height="162" rx="24" fill="url(#cardWarmFill)" stroke="rgba(255,235,215,0.12)" stroke-width="1.2"/>

  <circle cx="798" cy="360" r="8" fill="none" stroke="#F59E0B" stroke-width="1.6"/>
  <circle cx="798" cy="360" r="3" fill="#F59E0B"/>
  <text x="815" y="365" fill="#E3D3C8" font-size="14.5" font-weight="600"
        font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif">
    ${cleanSvgText(data.highlightLabel, 24)}
  </text>

  <text x="794" y="422" fill="#FFFFFF" font-size="${hlFont}" font-weight="700"
        font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif">
    ${hlValStr}
  </text>

  <text x="794" y="460" fill="${data.highlightPositive ? '#4ADE80' : '#FBBF24'}" font-size="13.5" font-weight="700"
        font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif">
    ${cleanSvgText(data.highlightDelta, 30)}
  </text>

  <!-- Mini vitrine luminosa à direita com logo do servidor -->
  <rect x="1044" y="348" width="116" height="124" rx="18" fill="#140E0C" stroke="rgba(251,191,36,0.22)" stroke-width="1.1"/>
  <rect x="1044" y="348" width="116" height="124" rx="18" fill="url(#showcaseGlow)"/>
  ${
    hasLogo
      ? `<image href="${logoDataUri}" xlink:href="${logoDataUri}" x="1064" y="370" width="76" height="76" preserveAspectRatio="xMidYMid slice" clip-path="url(#clipShowcaseLogo)"/>`
      : getTabIconSvg(data.tab, 1084, 390, true, 1.55)
  }

  <!-- TABELA INFERIOR (Performance) -->
  <rect x="136" y="510" width="1040" height="274" rx="24" fill="url(#tableWarmFill)" stroke="rgba(255,235,215,0.12)" stroke-width="1.2"/>

  <rect x="160" y="531" width="28" height="24" rx="7" fill="rgba(255,240,225,0.08)" stroke="rgba(255,235,215,0.18)" stroke-width="1"/>
  <path d="M171 538l7 5-7 5z" fill="#FDE68A"/>
  <text x="199" y="550" fill="#FFFFFF" font-size="20" font-weight="700"
        font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif">
    ${cleanSvgText(data.tableTitle, 32)}
  </text>

  <rect x="1024" y="528" width="128" height="32" rx="16" fill="rgba(255,240,225,0.08)" stroke="rgba(255,235,215,0.14)" stroke-width="1"/>
  <text x="1088" y="549" text-anchor="middle" fill="#EAE0D8" font-size="12.5" font-weight="600"
        font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif">
    ${cleanSvgText(data.tableFilter, 14)}
  </text>

  <!-- Cabeçalho das colunas -->
  <text x="160" y="590" fill="#A89588" font-size="12.5" font-weight="600" font-family="DejaVu Sans, Arial, sans-serif">${cleanSvgText(data.tableCols[0] || 'Item', 16)}</text>
  <text x="580" y="590" fill="#A89588" font-size="12.5" font-weight="600" font-family="DejaVu Sans, Arial, sans-serif">${cleanSvgText(data.tableCols[1] || 'Métrica', 14)}</text>
  <text x="716" y="590" fill="#A89588" font-size="12.5" font-weight="600" font-family="DejaVu Sans, Arial, sans-serif">${cleanSvgText(data.tableCols[2] || 'Detalhe', 14)}</text>
  <text x="850" y="590" fill="#A89588" font-size="12.5" font-weight="600" font-family="DejaVu Sans, Arial, sans-serif">${cleanSvgText(data.tableCols[3] || 'Status', 12)}</text>
  <text x="996" y="590" fill="#A89588" font-size="12.5" font-weight="600" font-family="DejaVu Sans, Arial, sans-serif">${cleanSvgText(data.tableCols[4] || 'Tendência', 12)}</text>
  <line x1="160" y1="604" x2="1152" y2="604" stroke="rgba(255,235,215,0.09)" stroke-width="1"/>

  ${rowsSvg}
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

  const cacheKey = `${data.tab}:${data.serverId}:${hash}`;
  const cached = renderCache.get(cacheKey);
  if (cached && Date.now() < cached.expiresAt) {
    cached.expiresAt = Date.now() + CACHE_TTL_MS;
    const fileName = `bot-dash-${data.tab}-${hash}.png`;
    return {
      fileName,
      url: `attachment://${fileName}`,
      attachment: new AttachmentBuilder(cached.buffer, { name: fileName }),
    };
  }

  let bufferPromise = inFlight.get(cacheKey);
  if (!bufferPromise) {
    bufferPromise = (async () => {
      const logoDataUri = await resolveGuildLogoDataUri(data.iconUrl);
      const svg = buildDashboardSvg(data, logoDataUri);
      const buffer = await sharp(Buffer.from(svg))
        .png({ compressionLevel: 5, adaptiveFiltering: false })
        .toBuffer();

      renderCache.set(cacheKey, {
        tab: data.tab,
        hash,
        buffer,
        expiresAt: Date.now() + CACHE_TTL_MS,
      });

      const isBaseTab =
        !options.subtitle &&
        !options.heroLine2 &&
        !options.badge &&
        !options.kpis &&
        !options.tableRows;

      if (isBaseTab) {
        renderCache.set(`latest:${data.tab}`, {
          tab: data.tab,
          hash,
          buffer,
          expiresAt: Date.now() + CACHE_TTL_MS,
        });
      }
      pruneCacheIfNeeded();
      return buffer;
    })().finally(() => {
      inFlight.delete(cacheKey);
    });
    inFlight.set(cacheKey, bufferPromise);
  }

  const buffer = await bufferPromise;
  const fileName = `bot-dash-${data.tab}-${hash}.png`;
  return {
    fileName,
    url: `attachment://${fileName}`,
    attachment: new AttachmentBuilder(buffer, { name: fileName }),
  };
}

function getCachedDashboardAttachment(tab = 'home', guild = null) {
  if (guild) rememberGuild(guild);
  const safeTab = TABS.some((t) => t.key === tab) ? tab : 'home';
  const cached = renderCache.get(`latest:${safeTab}`);

  renderDashboardAttachment(safeTab, { guild }).catch(() => {});

  if (!cached?.buffer) return null;
  const fileName = `bot-dash-${safeTab}-${cached.hash}.png`;
  return {
    fileName,
    url: `attachment://${fileName}`,
    attachment: new AttachmentBuilder(cached.buffer, { name: fileName }),
  };
}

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

async function warmDashboardCache(tabs = TABS.map((t) => t.key), guild = null) {
  for (const t of tabs) {
    await renderDashboardAttachment(t, { guild }).catch(() => {});
  }
}

setTimeout(() => {
  warmDashboardCache(['home', 'ecommerce', 'bank']).catch(() => {});
}, 800).unref();

module.exports = {
  rememberGuild,
  renderDashboardAttachment,
  getCachedDashboardAttachment,
  buildRawDashboardView,
  replaceContainerWithRawDashboard,
  invalidateDashboardCache,
  warmDashboardCache,
};