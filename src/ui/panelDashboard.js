const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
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
const { COMPANY_NAME, LOGO_BASE64 } = require('./brandAssets');
const { attachFiles } = require('./containerHelper');
const gatewayManager = require('../gateways/gatewayManager');
const salesService = require('../modules/salesService');
const ticketService = require('../modules/ticketService');
const customizerService = require('../modules/customizerService');
const pkg = require('../../package.json');

const BOT_VERSION = pkg?.version ? `v${pkg.version}` : 'v1.0.0';
const ASSETS_DIR = path.join(__dirname, '..', 'assets');

const CACHE_TTL_MS = 10 * 60 * 1000;
const IMAGE_CACHE_TTL_MS = 30 * 60 * 1000;
const MAX_CACHE_ENTRIES = 50;

const renderCache = new Map();
const inFlight = new Map();
const remoteImageCache = new Map();

let staticAssetsPromise = null;

let lastGuildMeta = {
  id: null,
  name: null,
  iconUrl: null,
};

const W = 1440;
const H = 960;

// Coordenadas exatas 1:1 (SVG + sharp.composite)
const HERO_RECT = { x: 166, y: 118, w: 730, h: 468, r: 28 };
const DOCK_RECT = { x: 190, y: 422, w: 682, h: 140, r: 22 };
const REV_IMG_RECT = { x: 1222, y: 414, w: 156, h: 154, r: 22 };
const SIDEBAR_LOGO_RECT = { x: 46, y: 34, w: 58, h: 58, r: 16 };
const HEADER_LOGO_RECT = { x: 1350, y: 42, w: 46, h: 46, r: 23 };

const TABS = [
  { key: 'home', label: 'Visão Geral', nav: 'Início', icon: 'home', bottom: false },
  { key: 'ecommerce', label: 'E-commerce', nav: 'Loja', icon: 'ecommerce', bottom: false },
  { key: 'tickets', label: 'Central de Tickets', nav: 'Tickets', icon: 'tickets', bottom: false },
  { key: 'bank', label: 'Banco & Gateways', nav: 'Banco', icon: 'bank', bottom: false },
  { key: 'mod', label: 'Moderação & MED', nav: 'Mod', icon: 'mod', bottom: false },
  { key: 'status', label: 'Status & Sistema', nav: 'Status', icon: 'status', bottom: false },
  { key: 'customizar', label: 'Customização', nav: 'Visual', icon: 'customizar', bottom: false },
  { key: 'config', label: 'Configurações', nav: 'Config', icon: 'config', bottom: true },
  { key: 'test', label: 'Central de Testes', nav: 'Testar', icon: 'test', bottom: true },
];

const PT_DAYS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];

// -------------------- HELPERS DE TEXTO & FORMATAÇÃO --------------------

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

function pluralize(count, singular, plural) {
  return `${count} ${Number(count) === 1 ? singular : plural}`;
}

function formatCompactMoney(cents = 0) {
  const value = Number(cents || 0) / 100;
  if (value >= 1000000) return `R$ ${(value / 1000000).toFixed(1).replace('.', ',')}M`;
  if (value >= 10000) return `R$ ${(value / 1000).toFixed(1).replace('.', ',')}K`;
  return theme.formatCurrency(cents || 0);
}

function formatAxisLabel(cents = 0) {
  const reais = Number(cents || 0) / 100;
  if (reais >= 1000) return `R$ ${(reais / 1000).toFixed(1).replace('.0', '')}K`;
  return `R$ ${Math.round(reais)}`;
}

function computeAxisScale(rawMaxCents) {
  const rawReais = Math.max(0, Number(rawMaxCents || 0) / 100);
  if (rawReais <= 0) {
    return { maxCents: 3000, ticks: [3000, 2000, 1000, 0] };
  }
  const roughStep = rawReais / 3;
  const pow = Math.pow(10, Math.floor(Math.log10(roughStep)));
  const n = roughStep / pow;
  let niceStepReais = 10 * pow;
  if (n <= 1) niceStepReais = 1 * pow;
  else if (n <= 2) niceStepReais = 2 * pow;
  else if (n <= 2.5) niceStepReais = 2.5 * pow;
  else if (n <= 5) niceStepReais = 5 * pow;

  const stepCents = Math.max(100, Math.round(niceStepReais * 100));
  return {
    maxCents: stepCents * 3,
    ticks: [stepCents * 3, stepCents * 2, stepCents, 0],
  };
}

// -------------------- PROCESSAMENTO RASTER (SHARP + BLUR REAL) --------------------

function findAssetFile(baseName) {
  const exts = ['.png', '.jpg', '.jpeg', '.webp'];
  for (const ext of exts) {
    const full = path.join(ASSETS_DIR, `${baseName}${ext}`);
    if (fs.existsSync(full)) return full;
  }
  return null;
}

async function makeRoundedBuffer(inputBuffer, width, height, radius) {
  const maskSvg = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">` +
      `<rect x="0" y="0" width="${width}" height="${height}" rx="${radius}" ry="${radius}" fill="#FFFFFF"/>` +
      `</svg>`
  );

  return sharp(inputBuffer)
    .resize(width, height, { fit: 'cover', position: 'center' })
    .ensureAlpha()
    .composite([{ input: maskSvg, blend: 'dest-in' }])
    .png()
    .toBuffer();
}

async function loadStaticAssets() {
  if (staticAssetsPromise) return staticAssetsPromise;

  staticAssetsPromise = (async () => {
    const out = {
      heroBg: null,
      heroDockBlur: null,
      revenue3d: null,
      fallbackLogoSidebar: null,
      fallbackLogoHeader: null,
    };

    try {
      const heroPath = findAssetFile('hero-bg');
      if (heroPath) {
        const heroResized = await sharp(heroPath)
          .resize(HERO_RECT.w, HERO_RECT.h, { fit: 'cover', position: 'center' })
          .png()
          .toBuffer();

        out.heroBg = await makeRoundedBuffer(heroResized, HERO_RECT.w, HERO_RECT.h, HERO_RECT.r);

        // Recorte exato atrás da dock de 4 KPIs + desfoque gaussiano real (backdrop-blur)
        const dockSlice = await sharp(heroResized)
          .extract({
            left: DOCK_RECT.x - HERO_RECT.x,
            top: DOCK_RECT.y - HERO_RECT.y,
            width: DOCK_RECT.w,
            height: DOCK_RECT.h,
          })
          .blur(20)
          .modulate({ brightness: 0.72, saturation: 1.15 })
          .png()
          .toBuffer();

        out.heroDockBlur = await makeRoundedBuffer(dockSlice, DOCK_RECT.w, DOCK_RECT.h, DOCK_RECT.r);
      }
    } catch (err) {
      console.warn('[PanelDashboard] Aviso ao preparar hero-bg:', err.message);
    }

    try {
      const revPath = findAssetFile('revenue-3d');
      if (revPath) {
        out.revenue3d = await makeRoundedBuffer(
          fs.readFileSync(revPath),
          REV_IMG_RECT.w,
          REV_IMG_RECT.h,
          REV_IMG_RECT.r
        );
      }
    } catch (err) {
      console.warn('[PanelDashboard] Aviso ao preparar revenue-3d:', err.message);
    }

    try {
      if (LOGO_BASE64) {
        const rawLogo = Buffer.from(LOGO_BASE64, 'base64');
        out.fallbackLogoSidebar = await makeRoundedBuffer(
          rawLogo,
          SIDEBAR_LOGO_RECT.w,
          SIDEBAR_LOGO_RECT.h,
          SIDEBAR_LOGO_RECT.r
        );
        out.fallbackLogoHeader = await makeRoundedBuffer(
          rawLogo,
          HEADER_LOGO_RECT.w,
          HEADER_LOGO_RECT.h,
          HEADER_LOGO_RECT.r
        );
      }
    } catch {
      // silencioso
    }

    return out;
  })();

  return staticAssetsPromise;
}

async function fetchRoundedRemoteImage(url, width, height, radius) {
  if (!url || !/^https?:\/\/\S+$/i.test(String(url).trim())) return null;
  const cleanUrl = String(url).trim();
  const key = `${cleanUrl}|${width}x${height}r${radius}`;

  const cached = remoteImageCache.get(key);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.buffer;
  }

  try {
    const res = await axios.get(cleanUrl, {
      responseType: 'arraybuffer',
      timeout: 2200,
      maxContentLength: 8 * 1024 * 1024,
    });
    const buffer = await makeRoundedBuffer(Buffer.from(res.data), width, height, radius);
    remoteImageCache.set(key, {
      buffer,
      expiresAt: Date.now() + IMAGE_CACHE_TTL_MS,
    });
    if (remoteImageCache.size > 60) {
      const firstKey = remoteImageCache.keys().next().value;
      if (firstKey) remoteImageCache.delete(firstKey);
    }
    return buffer;
  } catch {
    return null;
  }
}

// -------------------- METADADOS DO SERVIDOR --------------------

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

// -------------------- ÍCONES SVG VETORIAIS --------------------

function getIconPaths(icon, color, strokeWidth = '1.9', fillTint = 'none') {
  const map = {
    home: `<path d="M3 10.5L12 3l9 7.5V20a1 1 0 0 1-1 1h-5.5v-6h-5v6H4a1 1 0 0 1-1-1v-9.5z" fill="${fillTint}" stroke="${color}" stroke-width="${strokeWidth}" stroke-linejoin="round"/>`,
    ecommerce: `<path d="M6 8h12l-1 12H7L6 8z" fill="${fillTint}" stroke="${color}" stroke-width="${strokeWidth}" stroke-linejoin="round"/><path d="M9 8V6a3 3 0 0 1 6 0v2" fill="none" stroke="${color}" stroke-width="${strokeWidth}" stroke-linecap="round"/>`,
    tickets: `<path d="M4 9a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v2a2 2 0 0 0 0 4v2a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-2a2 2 0 0 0 0-4V9z" fill="${fillTint}" stroke="${color}" stroke-width="${strokeWidth}" stroke-linejoin="round"/><path d="M10 9v1.5M10 13.5V15" stroke="${color}" stroke-width="${strokeWidth}" stroke-linecap="round"/>`,
    bank: `<rect x="3" y="6" width="18" height="12" rx="2.5" fill="${fillTint}" stroke="${color}" stroke-width="${strokeWidth}"/><path d="M3 10h18M7 14.5h4" stroke="${color}" stroke-width="${strokeWidth}" stroke-linecap="round"/>`,
    mod: `<path d="M12 3l7 3v5.5c0 4.6-3 8-7 9.5-4-1.5-7-4.9-7-9.5V6l7-3z" fill="${fillTint}" stroke="${color}" stroke-width="${strokeWidth}" stroke-linejoin="round"/><path d="M9.5 12l1.8 1.8 3.4-3.6" fill="none" stroke="${color}" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round"/>`,
    status: `<path d="M5 19v-6M10 19V9M15 19v-4M20 19V6" fill="none" stroke="${color}" stroke-width="2.3" stroke-linecap="round"/>`,
    config: `<circle cx="12" cy="12" r="3" fill="none" stroke="${color}" stroke-width="${strokeWidth}"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c0 .66.39 1.26 1 1.51.18.08.38.12.58.12H21a2 2 0 1 1 0 4h-.09c-.66 0-1.26.39-1.51 1z" fill="none" stroke="${color}" stroke-width="1.5" stroke-linejoin="round"/>`,
    customizar: `<path d="M15.5 4.5l4 4L9 19H5v-4L15.5 4.5z" fill="${fillTint}" stroke="${color}" stroke-width="${strokeWidth}" stroke-linejoin="round"/><path d="M13 7l4 4" stroke="${color}" stroke-width="${strokeWidth}"/>`,
    test: `<circle cx="12" cy="12" r="8.5" fill="${fillTint}" stroke="${color}" stroke-width="${strokeWidth}"/><path d="M8.8 12.2l2.2 2.2 4.4-4.6" fill="none" stroke="${color}" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round"/>`,
    money: `<circle cx="12" cy="12" r="9" fill="${fillTint}" stroke="${color}" stroke-width="${strokeWidth}"/><path d="M12 7v10M14.8 9.6c0-1-1.2-1.7-2.8-1.7s-2.8.7-2.8 1.8c0 2.2 5.6 1.2 5.6 3.6 0 1.1-1.2 1.8-2.8 1.8s-2.8-.7-2.8-1.8" fill="none" stroke="${color}" stroke-width="1.7" stroke-linecap="round"/>`,
    orders: `<path d="M4 7h16M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V5a3 3 0 0 1 6 0v2" fill="${fillTint}" stroke="${color}" stroke-width="${strokeWidth}" stroke-linejoin="round"/>`,
    box: `<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3z" fill="${fillTint}" stroke="${color}" stroke-width="${strokeWidth}" stroke-linejoin="round"/><path d="M12 12l8-4.5M12 12v9M12 12L4 7.5" fill="none" stroke="${color}" stroke-width="${strokeWidth}"/>`,
    pulse: `<path d="M3 12h4l2.5-6 4 12 2.5-6H21" fill="none" stroke="${color}" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>`,
  };
  return map[icon] || map.home;
}

function renderIconSvg(icon, x, y, color, scale = 1, fillTint = 'none') {
  return `<g transform="translate(${x}, ${y}) scale(${scale})">${getIconPaths(icon, color, '1.9', fillTint)}</g>`;
}

// -------------------- CURVA MONÓTONA (ZERO UNDERSHOOT ABAIXO DE ZERO) --------------------

function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

function buildMonotoneCurvePath(points, minY, maxY) {
  const n = points.length;
  if (n === 0) return '';
  if (n === 1) return `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;

  const dx = [];
  const slopes = [];
  for (let i = 0; i < n - 1; i++) {
    const h = Math.max(0.001, points[i + 1].x - points[i].x);
    dx.push(h);
    slopes.push((points[i + 1].y - points[i].y) / h);
  }

  const m = new Array(n).fill(0);
  m[0] = slopes[0];
  m[n - 1] = slopes[n - 2];

  for (let i = 1; i < n - 1; i++) {
    if (slopes[i - 1] * slopes[i] <= 0) {
      m[i] = 0;
    } else {
      m[i] = (slopes[i - 1] + slopes[i]) / 2;
    }
  }

  // Fritsch-Carlson clamping para impedir qualquer mergulho abaixo do eixo 0
  for (let i = 0; i < n - 1; i++) {
    if (Math.abs(slopes[i]) < 1e-6) {
      m[i] = 0;
      m[i + 1] = 0;
    } else {
      const a = m[i] / slopes[i];
      const b = m[i + 1] / slopes[i];
      const h = Math.hypot(a, b);
      if (h > 3) {
        const t = 3 / h;
        m[i] = t * a * slopes[i];
        m[i + 1] = t * b * slopes[i];
      }
    }
  }

  let d = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  for (let i = 0; i < n - 1; i++) {
    const seg = dx[i] / 3;
    const cp1x = points[i].x + seg;
    const cp1y = clamp(points[i].y + m[i] * seg, minY, maxY);
    const cp2x = points[i + 1].x - seg;
    const cp2y = clamp(points[i + 1].y - m[i + 1] * seg, minY, maxY);
    d += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${points[i + 1].x.toFixed(1)} ${points[i + 1].y.toFixed(1)}`;
  }
  return d;
}

function buildSparklineSvg(values, x, y, width, height, strokeColor = '#38BDF8') {
  const safe = Array.isArray(values) && values.length >= 2 ? values : [2, 3, 3, 5, 4, 6];
  const min = Math.min(...safe);
  const max = Math.max(...safe);
  const span = Math.max(max - min, 1);
  const stepX = width / (safe.length - 1);

  const pts = safe.map((v, i) => ({
    x: x + i * stepX,
    y: y + height - ((v - min) / span) * (height - 8) - 4,
  }));

  const pathD = buildMonotoneCurvePath(pts, y + 2, y + height - 2);
  return `<path d="${pathD}" fill="none" stroke="${strokeColor}" stroke-width="2.8" stroke-linecap="round" opacity="0.95"/>`;
}

// -------------------- CONSULTAS REAIS DO SQLITE --------------------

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
  const currCount = Number(curr.c || 0);

  let deltaMain = `${pluralize(currCount, 'venda', 'vendas')}`;
  let deltaSub = 'nos últimos 30 dias';
  let positive = true;

  if (prevTotal > 0) {
    const pct = ((currTotal - prevTotal) / prevTotal) * 100;
    deltaMain = `${pct >= 0 ? '↑ +' : '↓ '}${pct.toFixed(1)}%`;
    deltaSub = 'vs. mês anterior';
    positive = pct >= 0;
  } else if (currTotal > 0) {
    deltaMain = '↑ +100%';
    deltaSub = `• ${pluralize(currCount, 'venda', 'vendas')} no mês`;
    positive = true;
  }

  return { currTotal, currCount, deltaMain, deltaSub, positive };
}

function getTopProductsTableRows(db) {
  const products = salesService.listProducts(true);

  if (!products.length) {
    return [
      {
        tag: 'NOVO',
        icon: 'ecommerce',
        bannerUrl: null,
        title: 'Nenhum produto cadastrado',
        subtitle: 'Clique em E-commerce para criar sua primeira vitrine',
        col1: '0 vendas',
        col2: 'R$ 0,00',
        statusLabel: 'Aguardando',
        statusTone: 'info',
        trend: [2, 3, 2, 4, 4, 5],
      },
      {
        tag: 'PIX',
        icon: 'bank',
        bannerUrl: null,
        title: 'Checkout Pix Automatizado',
        subtitle: 'Entrega instantânea, QR Code com logo e Logs',
        col1: 'Auto',
        col2: 'Ativo',
        statusLabel: 'Pronto',
        statusTone: 'success',
        trend: [3, 4, 5, 5, 6, 8],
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

  const rows = enriched.slice(0, 2).map((item, idx) => {
    const outOfStock = !item.hasFixedUnlimited && item.totalAvail <= 0;
    const isPublished = Boolean(item.p.panel_channel_id);
    const stockBadge = item.hasFixedUnlimited ? 'Ilimitado' : `${item.totalAvail} em estoque`;

    let statusLabel = 'Ativo';
    let statusTone = 'success';
    if (outOfStock) {
      statusLabel = 'Esgotado';
      statusTone = 'danger';
    } else if (!isPublished) {
      statusLabel = 'Rascunho';
      statusTone = 'info';
    }

    const base = Math.max(2, item.sold + 2);
    const trend =
      idx === 0
        ? [base * 0.35, base * 0.55, base * 0.48, base * 0.82, base * 0.76, base]
        : [base * 0.45, base * 0.52, base * 0.68, base * 0.64, base * 0.85, base * 0.92];

    return {
      tag: `#${item.p.id}`,
      icon: 'ecommerce',
      bannerUrl: item.p.banner_url || null,
      title: item.p.name,
      subtitle: `${pluralize(item.vars.length, 'variação', 'variações')} • ${isPublished ? stockBadge : 'Não publicado'}`,
      col1: pluralize(item.sold, 'venda', 'vendas'),
      col2: item.minPrice ? theme.formatCurrency(item.minPrice) : 'Sem preço',
      statusLabel,
      statusTone,
      trend,
    };
  });

  // Se só houver 1 produto, preenche a 2ª linha com o último pedido pago para não deixar espaço vazio
  if (rows.length === 1) {
    const lastOrder = db
      .prepare(
        `SELECT o.order_id, o.amount_net_cents, o.gateway, o.status, p.name AS product_name, p.banner_url
         FROM orders o
         LEFT JOIN products p ON p.id = o.product_id
         WHERE o.status IN ('PAID', 'DELIVERED')
         ORDER BY o.paid_at DESC
         LIMIT 1`
      )
      .get();

    if (lastOrder) {
      const gwLabel = lastOrder.gateway ? gatewayManager.getGatewayLabel(lastOrder.gateway) : 'Pix';
      rows.push({
        tag: 'PED',
        icon: 'bank',
        bannerUrl: lastOrder.banner_url || null,
        title: `Último Pedido • ${lastOrder.product_name || lastOrder.order_id}`,
        subtitle: `ID ${lastOrder.order_id} • Pago via ${gwLabel}`,
        col1: 'Entregue',
        col2: theme.formatCurrency(lastOrder.amount_net_cents || 0),
        statusLabel: 'Aprovado',
        statusTone: 'success',
        trend: [2, 3, 4, 5, 6, 8],
      });
    } else {
      const activeCoupons = db.prepare('SELECT COUNT(*) AS cnt FROM coupons WHERE is_active = 1').get().cnt;
      rows.push({
        tag: 'CUP',
        icon: 'status',
        bannerUrl: null,
        title: 'Automação de Vendas & Cupons',
        subtitle: `${pluralize(activeCoupons, 'cupom ativo', 'cupons ativos')} • Entrega imediata via Discord`,
        col1: `${activeCoupons} cup.`,
        col2: 'Auto',
        statusLabel: 'Online',
        statusTone: 'info',
        trend: [3, 4, 4, 5, 6, 7],
      });
    }
  }

  return rows;
}

// -------------------- DADOS POR ABA --------------------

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
  const openTickets = db.prepare("SELECT COUNT(*) AS cnt FROM tickets WHERE status != 'CLOSED'").get().cnt;

  let headerTitle = options.headerTitle || tabDef.label;
  let headerPill = `${activeLabel} • Ativo`;
  let heroLine1 = 'Central de Vendas';
  let heroLine2 = '& Automação Pix';
  let heroBadge = `${activeLabel} • Ativo`;
  let kpis = [
    { value: formatCompactMoney(today.total), label: 'Hoje', icon: 'money', color: '#38BDF8' },
    { value: String(today.cnt || 0), label: 'Pedidos', icon: 'orders', color: '#818CF8' },
    { value: String(productsCnt || 0), label: 'Produtos', icon: 'box', color: '#22C55E' },
    { value: String(openTickets || 0), label: 'Tickets', icon: 'tickets', color: '#60A5FA' },
  ];

  let chartTitle = 'Vendas ao Vivo (7d)';
  let chartLabels = series7d.labels;
  let chartPrimary = series7d.primary;
  let chartSecondary = series7d.secondary;

  let highlightLabel = 'Faturamento 30 Dias';
  let highlightValue = formatCompactMoney(monthly.currTotal);
  let highlightDeltaMain = monthly.deltaMain;
  let highlightDeltaSub = monthly.deltaSub;
  let highlightPositive = monthly.positive;

  let tableTitle = 'Performance dos Produtos';
  let tableFilter = 'Este mês';
  let tableCols = ['Produto', 'Vendas', 'A partir de', 'Status', 'Tendência'];
  let tableRows = getTopProductsTableRows(db);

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
    heroBadge = `${pluralize(prodStats.pub || 0, 'Vitrine Online', 'Vitrines Online')}`;
    kpis = [
      { value: String(prodStats.total || 0), label: 'Produtos', icon: 'box', color: '#38BDF8' },
      { value: String(varCnt || 0), label: 'Variações', icon: 'ecommerce', color: '#818CF8' },
      { value: String(stockAvail || 0), label: 'Estoque', icon: 'orders', color: '#22C55E' },
      { value: String(couponStats.active || 0), label: 'Cupons', icon: 'money', color: '#60A5FA' },
    ];
    highlightLabel = 'Receita da Loja (30d)';
    highlightValue = formatCompactMoney(monthly.currTotal);
    highlightDeltaMain = `${couponStats.uses || 0} uso(s)`;
    highlightDeltaSub = 'de cupons aplicados';
    tableTitle = 'Catálogo em Destaque';
    tableFilter = `${prodStats.total || 0} ativos`;
  } else if (tab === 'bank') {
    const list = gatewayManager.listConfiguredGateways();
    const configuredCnt = list.filter((g) => g.configured).length;
    const lastPaid = db
      .prepare(
        "SELECT amount_net_cents, gateway FROM orders WHERE status IN ('PAID', 'DELIVERED') ORDER BY paid_at DESC LIMIT 1"
      )
      .get();
    const paidCnt = db.prepare("SELECT COUNT(*) AS c FROM orders WHERE status IN ('PAID', 'DELIVERED')").get().c;

    heroLine1 = 'Gateways Pix';
    heroLine2 = '& Roteamento Seguro';
    heroBadge = `Principal: ${activeLabel}`;
    kpis = [
      { value: `${configuredCnt}/${list.length}`, label: 'Ativos', icon: 'bank', color: '#22C55E' },
      { value: fallbackGw ? 'ON' : 'OFF', label: 'Fallback', icon: 'pulse', color: '#38BDF8' },
      { value: String(paidCnt || 0), label: 'Aprovados', icon: 'orders', color: '#818CF8' },
      { value: 'AES-256', label: 'Cofre', icon: 'mod', color: '#60A5FA' },
    ];
    chartTitle = 'Entradas Pix (7d)';
    highlightLabel = lastPaid ? 'Último Pix Aprovado' : 'Gateway Principal';
    highlightValue = lastPaid ? formatCompactMoney(lastPaid.amount_net_cents) : activeLabel;
    highlightDeltaMain = lastPaid ? 'Confirmado' : 'Pronto';
    highlightDeltaSub = lastPaid
      ? `via ${gatewayManager.getGatewayLabel(lastPaid.gateway)}`
      : `• Fallback: ${fallbackLabel}`;
    highlightPositive = true;

    const gwRows = list
      .slice()
      .sort(
        (a, b) =>
          (b.name === activeGw ? 1 : 0) - (a.name === activeGw ? 1 : 0) ||
          (b.configured ? 1 : 0) - (a.configured ? 1 : 0)
      )
      .slice(0, 2)
      .map((g) => {
        const gwOrders = db
          .prepare(
            "SELECT COUNT(*) AS c, COALESCE(SUM(amount_net_cents), 0) AS t FROM orders WHERE gateway = ? AND status IN ('PAID', 'DELIVERED')"
          )
          .get(g.name);
        const role = g.name === activeGw ? 'Principal' : g.name === fallbackGw ? 'Fallback' : 'Reserva';
        return {
          tag: 'PIX',
          icon: 'bank',
          bannerUrl: null,
          title: g.label,
          subtitle: `Função: ${role} • Webhook configurado`,
          col1: pluralize(gwOrders.c || 0, 'pago', 'pagos'),
          col2: formatCompactMoney(gwOrders.t || 0),
          statusLabel: g.configured ? (g.name === activeGw ? 'Ativo' : 'Pronto') : 'Pendente',
          statusTone: g.configured ? 'success' : 'info',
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
      { value: String(openTickets || 0), label: 'Abertos', icon: 'tickets', color: '#38BDF8' },
      { value: String(claimedCnt || 0), label: 'Atendendo', icon: 'pulse', color: '#818CF8' },
      { value: String(closedCnt || 0), label: 'Fechados', icon: 'orders', color: '#22C55E' },
      { value: ratingStats.cnt ? `${Number(ratingStats.avg).toFixed(1)}/5` : '--', label: 'Nota', icon: 'status', color: '#60A5FA' },
    ];
    highlightLabel = 'Avaliação dos Clientes';
    highlightValue = ratingStats.cnt ? `${Number(ratingStats.avg).toFixed(2)} / 5` : 'Sem notas';
    highlightDeltaMain = `${ratingStats.cnt || 0}`;
    highlightDeltaSub = 'avaliações registradas';

    const recentTickets = db
      .prepare('SELECT ticket_id, category_label, status, rating FROM tickets ORDER BY created_at DESC LIMIT 2')
      .all();

    tableTitle = 'Atendimentos & Expediente';
    tableFilter = 'Recentes';
    tableCols = ['Ticket', 'Categoria', 'Avaliação', 'Status', 'Tendência'];
    tableRows =
      recentTickets.length >= 2
        ? recentTickets.map((t) => ({
            tag: 'TKT',
            icon: 'tickets',
            bannerUrl: null,
            title: t.ticket_id,
            subtitle: t.category_label || 'Suporte Geral',
            col1: cleanSvgText(t.category_label || 'Geral', 14),
            col2: t.rating ? `${t.rating}/5` : 'Pendente',
            statusLabel: t.status === 'CLOSED' ? 'Fechado' : t.status === 'CLAIMED' ? 'Atendendo' : 'Aberto',
            statusTone: t.status === 'CLOSED' ? 'success' : 'info',
            trend: [3, 4, 5, 4, 6, 7],
          }))
        : [
            {
              tag: 'HORA',
              icon: 'tickets',
              bannerUrl: null,
              title: `Expediente ${hoursCfg.start} às ${hoursCfg.end}`,
              subtitle: `Fora do horário: ${hoursCfg.blockOutside ? 'Bloqueado' : 'Permitido'}`,
              col1: hoursCfg.enabled ? 'Na Embed' : 'Oculto',
              col2: hoursCfg.weekend || 'FDS',
              statusLabel: 'Ativo',
              statusTone: 'success',
              trend: [4, 5, 5, 6, 6, 7],
            },
            {
              tag: 'HTML',
              icon: 'status',
              bannerUrl: null,
              title: 'Transcripts Automáticos',
              subtitle: 'Registro completo salvo em HTML ao encerrar',
              col1: 'Ativo',
              col2: 'HTML',
              statusLabel: 'Online',
              statusTone: 'info',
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
      { value: String(blCnt || 0), label: 'Blacklist', icon: 'mod', color: '#F87171' },
      { value: String(medCnt || 0), label: 'Casos MED', icon: 'pulse', color: '#38BDF8' },
      { value: String(usersCnt || 0), label: 'Contas', icon: 'orders', color: '#22C55E' },
      { value: String(highRiskCnt || 0), label: 'Alto Risco', icon: 'status', color: '#818CF8' },
    ];
    highlightLabel = 'Base Monitorada';
    highlightValue = pluralize(usersCnt || 0, 'perfil', 'perfis');
    highlightDeltaMain = `${blCnt || 0} bloqueio(s)`;
    highlightDeltaSub = `• ${medCnt || 0} dossiê(s) MED`;
    tableTitle = 'Módulos de Segurança';
    tableFilter = 'Ativo';
    tableCols = ['Módulo', 'Registros', 'Cobertura', 'Status', 'Tendência'];
    tableRows = [
      {
        tag: 'BL',
        icon: 'mod',
        bannerUrl: null,
        title: 'Blacklist & Cruzamento',
        subtitle: 'Bloqueio automático por Discord ID, CPF e E-mail',
        col1: pluralize(blCnt, 'item', 'itens'),
        col2: 'Automático',
        statusLabel: 'Ativo',
        statusTone: 'success',
        trend: [4, 5, 5, 6, 7, 8],
      },
      {
        tag: 'MED',
        icon: 'pulse',
        bannerUrl: null,
        title: 'Dossiês de Contestação MED',
        subtitle: 'Provas de entrega + Hash SHA-256 + Transcript',
        col1: pluralize(medCnt, 'caso', 'casos'),
        col2: 'HTML + TXT',
        statusLabel: medCnt > 0 ? 'Monitorando' : 'Limpo',
        statusTone: medCnt > 0 ? 'info' : 'success',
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
      { value: formatCompactMoney(today.total), label: 'Hoje', icon: 'money', color: '#38BDF8' },
      { value: formatCompactMoney(rev7.t), label: '7 Dias', icon: 'status', color: '#818CF8' },
      { value: `${dbSizeKb}KB`, label: 'SQLite', icon: 'box', color: '#22C55E' },
      { value: String(backupsCnt), label: 'Backups', icon: 'mod', color: '#60A5FA' },
    ];
    highlightLabel = 'Faturamento Total';
    highlightValue = formatCompactMoney(revAll.t);
    highlightDeltaMain = `${revAll.c || 0}`;
    highlightDeltaSub = 'pedidos entregues no total';
    tableTitle = 'Infraestrutura & Volume';
    tableFilter = 'Online';
    tableCols = ['Recurso', 'Uso Atual', 'Local', 'Status', 'Tendência'];
    tableRows = [
      {
        tag: 'DB',
        icon: 'status',
        bannerUrl: null,
        title: 'Banco SQLite (WAL Mode)',
        subtitle: 'Transações seguras e backups automáticos',
        col1: `${dbSizeKb} KB`,
        col2: pluralize(backupsCnt, 'backup', 'backups'),
        statusLabel: 'Saudável',
        statusTone: 'success',
        trend: [5, 5, 6, 6, 7, 7],
      },
      {
        tag: 'BOT',
        icon: 'pulse',
        bannerUrl: null,
        title: `Runtime Node ${process.version}`,
        subtitle: `Volume persistente em ${paths.dataDir}`,
        col1: `${uptimeMin} min`,
        col2: 'RAM Cache',
        statusLabel: 'Online',
        statusTone: 'success',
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
      { value: `${pixExp} min`, label: 'Exp. Pix', icon: 'bank', color: '#38BDF8' },
      { value: `${cartClose} min`, label: 'Carrinho', icon: 'orders', color: '#818CF8' },
      { value: `${configuredLogs}/8`, label: 'Canais', icon: 'config', color: '#22C55E' },
      { value: `${staffCnt}/${adminCnt}`, label: 'Cargos', icon: 'mod', color: '#60A5FA' },
    ];
    highlightLabel = 'Canais & Logs Ativos';
    highlightValue = `${configuredLogs} / ${logKeys.length}`;
    highlightDeltaMain = `Min ${minAge}d`;
    highlightDeltaSub = `• Ticket inativo: ${idleHours}h`;
    tableTitle = 'Resumo das Configurações';
    tableFilter = 'Aplicado';
    tableCols = ['Área', 'Valor Atual', 'Política', 'Status', 'Tendência'];
    tableRows = [
      {
        tag: 'PIX',
        icon: 'config',
        bannerUrl: null,
        title: 'Checkout & Antifraude',
        subtitle: `Expiração ${pixExp}m • Fecha pós-entrega ${cartClose}m`,
        col1: requireEmail ? 'E-mail ON' : 'E-mail OFF',
        col2: `Min ${minAge}d`,
        statusLabel: 'Ativo',
        statusTone: 'success',
        trend: [5, 6, 6, 7, 7, 8],
      },
      {
        tag: 'LOG',
        icon: 'mod',
        bannerUrl: null,
        title: 'Canais & Permissões',
        subtitle: `${pluralize(staffCnt, 'cargo Staff', 'cargos Staff')} • ${adminCnt || 'Admin'} Admin`,
        col1: `${configuredLogs}/8 canais`,
        col2: 'Restrito',
        statusLabel: configuredLogs >= 6 ? 'Completo' : 'Parcial',
        statusTone: configuredLogs >= 6 ? 'success' : 'info',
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
      { value: displayMode === 'Components V2' ? 'V2' : 'Classic', label: 'Vitrine', icon: 'customizar', color: '#38BDF8' },
      { value: pubOn ? 'ON' : 'OFF', label: 'Log Púb.', icon: 'pulse', color: '#22C55E' },
      { value: 'Cyan', label: 'Tema', icon: 'box', color: '#818CF8' },
      { value: 'HD', label: 'Cards', icon: 'status', color: '#60A5FA' },
    ];
    highlightLabel = 'Servidor Vinculado';
    highlightValue = cleanSvgText(serverName, 14);
    highlightDeltaMain = 'Sincronizado';
    highlightDeltaSub = '• Logo + Nome ativos';
    tableTitle = 'Módulos Visuais';
    tableFilter = 'Tempo real';
    tableCols = ['Módulo', 'Formato', 'Sincronia', 'Status', 'Tendência'];
    tableRows = [
      {
        tag: 'UI',
        icon: 'customizar',
        bannerUrl: null,
        title: 'Layout das Vitrines',
        subtitle: 'Alterne entre Components V2 e Embed Clássico',
        col1: displayMode,
        col2: 'Auto',
        statusLabel: 'Ativo',
        statusTone: 'success',
        trend: [4, 5, 6, 7, 7, 9],
      },
      {
        tag: 'PNG',
        icon: 'status',
        bannerUrl: null,
        title: 'Log Pública de Vendas',
        subtitle: 'Card visual de prova social a cada aprovação',
        col1: 'Card PNG',
        col2: pubOn ? 'Ligado' : 'Config.',
        statusLabel: pubOn ? 'Ativo' : 'Opcional',
        statusTone: pubOn ? 'success' : 'info',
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
      { value: cleanSvgText(activeLabel, 9), label: 'Gateway', icon: 'bank', color: '#38BDF8' },
      { value: String(blCnt || 0), label: 'Blacklist', icon: 'mod', color: '#818CF8' },
      { value: String(medCnt || 0), label: 'MEDs', icon: 'pulse', color: '#22C55E' },
      { value: BOT_VERSION, label: 'Build', icon: 'test', color: '#60A5FA' },
    ];
    highlightLabel = 'Diagnóstico Geral';
    highlightValue = '100% OK';
    highlightDeltaMain = 'Pronto';
    highlightDeltaSub = `• Gateway ${activeLabel}`;
    tableTitle = 'Rotinas de Teste';
    tableFilter = 'Seguro';
    tableCols = ['Simulação', 'Escopo', 'Impacto', 'Status', 'Tendência'];
    tableRows = [
      {
        tag: 'PIX',
        icon: 'test',
        bannerUrl: null,
        title: 'Simulação de Pagamento & Entrega',
        subtitle: 'Valida carrinho, DM, cargo e Log Pública',
        col1: activeLabel,
        col2: 'Seguro',
        statusLabel: 'Disponível',
        statusTone: 'success',
        trend: [4, 5, 6, 6, 8, 9],
      },
      {
        tag: 'SEC',
        icon: 'mod',
        bannerUrl: null,
        title: 'Teste Antifraude & Webhook',
        subtitle: 'Verifica bloqueios, alertas e rotas HTTP',
        col1: 'Railway',
        col2: 'Instant.',
        statusLabel: 'Pronto',
        statusTone: 'success',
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
  if (options.highlightDelta) {
    highlightDeltaMain = options.highlightDelta;
    highlightDeltaSub = '';
  }
  if (options.tableTitle) tableTitle = options.tableTitle;
  if (Array.isArray(options.tableCols)) tableCols = options.tableCols;
  if (Array.isArray(options.tableRows) && options.tableRows.length > 0) {
    tableRows = options.tableRows.map((r) => ({
      ...r,
      statusTone:
        r.statusTone ||
        (r.statusColor === '#EF4444' ? 'danger' : r.statusColor === '#22C55E' ? 'success' : 'info'),
    }));
  }

  return {
    tab,
    serverId: guildMeta.id,
    serverName,
    iconUrl: guildMeta.iconUrl,
    version: BOT_VERSION,
    headerTitle,
    headerPill,
    heroLine1,
    heroLine2,
    heroBadge,
    kpis: kpis.slice(0, 4),
    chartTitle,
    chartLabels,
    chartPrimary,
    chartSecondary,
    highlightLabel,
    highlightValue,
    highlightDeltaMain,
    highlightDeltaSub,
    highlightPositive,
    tableTitle,
    tableFilter,
    tableCols,
    tableRows: tableRows.slice(0, 2),
  };
}

// -------------------- SVG CAMADA 0 (ESTRUTURA BASE GRAFITE NEUTRO) --------------------

function buildBaseSvg(hasHeroBg, hasRevenue3d) {
  return `
<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"
     shape-rendering="geometricPrecision">
  <defs>
    <linearGradient id="outerFrame" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#0B0C10"/>
      <stop offset="100%" stop-color="#0E1015"/>
    </linearGradient>

    <linearGradient id="innerBg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#15171C"/>
      <stop offset="55%" stop-color="#14161B"/>
      <stop offset="100%" stop-color="#111318"/>
    </linearGradient>

    <radialGradient id="topAmbientCyan" cx="76%" cy="8%" r="46%">
      <stop offset="0%" stop-color="#38BDF8" stop-opacity="0.07"/>
      <stop offset="60%" stop-color="#3B82F6" stop-opacity="0.02"/>
      <stop offset="100%" stop-color="#111318" stop-opacity="0"/>
    </radialGradient>

    <linearGradient id="cardSurface" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#1D2028"/>
      <stop offset="100%" stop-color="#181A21"/>
    </linearGradient>

    <linearGradient id="heroFallbackBg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#151924"/>
      <stop offset="52%" stop-color="#132238"/>
      <stop offset="100%" stop-color="#0D2842"/>
    </linearGradient>

    <radialGradient id="heroFallbackGlow" cx="78%" cy="46%" r="54%">
      <stop offset="0%" stop-color="#38BDF8" stop-opacity="0.45"/>
      <stop offset="48%" stop-color="#2563EB" stop-opacity="0.22"/>
      <stop offset="100%" stop-color="#0D111A" stop-opacity="0"/>
    </radialGradient>

    <radialGradient id="revFallbackGlow" cx="50%" cy="45%" r="55%">
      <stop offset="0%" stop-color="#38BDF8" stop-opacity="0.32"/>
      <stop offset="60%" stop-color="#1D4ED8" stop-opacity="0.14"/>
      <stop offset="100%" stop-color="#12141B" stop-opacity="0"/>
    </radialGradient>
  </defs>

  <!-- Moldura externa escura -->
  <rect x="0" y="0" width="${W}" height="${H}" rx="34" fill="url(#outerFrame)"/>

  <!-- Corpo interno grafite neutro -->
  <rect x="14" y="14" width="${W - 28}" height="${H - 28}" rx="28" fill="url(#innerBg)"/>
  <rect x="14" y="14" width="${W - 28}" height="${H - 28}" rx="28" fill="url(#topAmbientCyan)"/>
  <rect x="14.7" y="14.7" width="${W - 29.4}" height="${H - 29.4}" rx="27.3" fill="none" stroke="rgba(255,255,255,0.08)" stroke-width="1.4"/>

  <!-- Sidebar esquerda integrada -->
  <path d="M 42 14 H 136 V 946 H 42 A 28 28 0 0 1 14 918 V 42 A 28 28 0 0 1 42 14 Z" fill="#101217"/>
  <line x1="136" y1="15" x2="136" y2="945" stroke="rgba(255,255,255,0.07)" stroke-width="1.2"/>

  <!-- Hero base (fallback caso hero-bg ainda não tenha sido enviado) -->
  <rect x="${HERO_RECT.x}" y="${HERO_RECT.y}" width="${HERO_RECT.w}" height="${HERO_RECT.h}" rx="${HERO_RECT.r}" fill="url(#heroFallbackBg)"/>
  ${
    hasHeroBg
      ? ''
      : `<rect x="${HERO_RECT.x}" y="${HERO_RECT.y}" width="${HERO_RECT.w}" height="${HERO_RECT.h}" rx="${HERO_RECT.r}" fill="url(#heroFallbackGlow)"/>`
  }

  <!-- Card Gráfico (Direita Topo) -->
  <rect x="920" y="118" width="478" height="256" rx="26" fill="url(#cardSurface)" stroke="rgba(255,255,255,0.08)" stroke-width="1.2"/>

  <!-- Card Faturamento (Direita Meio) -->
  <rect x="920" y="396" width="478" height="190" rx="26" fill="url(#cardSurface)" stroke="rgba(255,255,255,0.08)" stroke-width="1.2"/>

  <!-- Caixa da Arte 3D no card de Faturamento -->
  <rect x="${REV_IMG_RECT.x}" y="${REV_IMG_RECT.y}" width="${REV_IMG_RECT.w}" height="${REV_IMG_RECT.h}" rx="${REV_IMG_RECT.r}" fill="#12141B"/>
  ${
    hasRevenue3d
      ? ''
      : `<rect x="${REV_IMG_RECT.x}" y="${REV_IMG_RECT.y}" width="${REV_IMG_RECT.w}" height="${REV_IMG_RECT.h}" rx="${REV_IMG_RECT.r}" fill="url(#revFallbackGlow)"/>`
  }

  <!-- Card Tabela Inferior -->
  <rect x="166" y="608" width="1232" height="314" rx="26" fill="url(#cardSurface)" stroke="rgba(255,255,255,0.08)" stroke-width="1.2"/>
</svg>
  `.trim();
}

// -------------------- SVG CAMADA 2 (TEXTOS, VIDRO, GRÁFICO, ÍCONES) --------------------

function buildOverlaySvg(data, flags = {}) {
  const { hasSidebarLogo, hasHeaderLogo, hasHeroDockBlur, hasRevenue3d, rowHasBanner = [] } = flags;

  // Sidebar itens (7 principais + 2 no rodapé)
  const topTabs = TABS.filter((t) => !t.bottom);
  const bottomTabs = TABS.filter((t) => t.bottom);

  const renderSidebarSlot = (t, boxY) => {
    const isActive = t.key === data.tab;
    const iconColor = isActive ? '#38BDF8' : '#8E96A8';
    const textColor = isActive ? '#F8FAFC' : '#7E8799';
    const fillTint = isActive ? 'rgba(56,189,248,0.18)' : 'none';

    return `
      <g>
        ${
          isActive
            ? `
              <rect x="14" y="${boxY + 16}" width="4" height="36" rx="2" fill="#38BDF8"/>
              <rect x="28" y="${boxY}" width="94" height="68" rx="16"
                    fill="rgba(56,189,248,0.13)" stroke="rgba(56,189,248,0.42)" stroke-width="1.2"/>
            `
            : ''
        }
        ${renderIconSvg(t.icon, 63, boxY + 11, iconColor, 1.02, fillTint)}
        <text x="75" y="${boxY + 55}" text-anchor="middle" fill="${textColor}" font-size="12" font-weight="${isActive ? '700' : '600'}"
              font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
          ${cleanSvgText(t.nav, 10)}
        </text>
      </g>
    `;
  };

  const sidebarNavSvg = [
    ...topTabs.map((t, i) => renderSidebarSlot(t, 120 + i * 82)),
    `<line x1="36" y1="716" x2="114" y2="716" stroke="rgba(255,255,255,0.08)" stroke-width="1"/>`,
    ...bottomTabs.map((t, i) => renderSidebarSlot(t, 736 + i * 82)),
  ].join('');

  // Dock 4 KPIs (dividido em 4 colunas perfeitas com divisórias verticais)
  const colW = DOCK_RECT.w / 4; // 170.5px cada coluna
  const kpisSvg = data.kpis
    .map((k, idx) => {
      const colLeft = DOCK_RECT.x + idx * colW;
      const cx = colLeft + 24;
      const valStr = cleanSvgText(k.value, 11);
      const valFont = valStr.length > 9 ? 21 : valStr.length > 7 ? 24 : 29;
      const divider =
        idx > 0
          ? `<line x1="${colLeft.toFixed(1)}" y1="${DOCK_RECT.y + 24}" x2="${colLeft.toFixed(1)}" y2="${DOCK_RECT.y + DOCK_RECT.h - 24}" stroke="rgba(255,255,255,0.14)" stroke-width="1.2"/>`
          : '';

      return `
        ${divider}
        <g>
          <text x="${cx.toFixed(1)}" y="${DOCK_RECT.y + 68}" fill="#FFFFFF" font-size="${valFont}" font-weight="700"
                font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
            ${valStr}
          </text>
          ${renderIconSvg(k.icon || 'pulse', Math.round(cx), DOCK_RECT.y + 87, k.color || '#38BDF8', 0.78, 'none')}
          <text x="${(cx + 25).toFixed(1)}" y="${DOCK_RECT.y + 102}" fill="#CBD5E1" font-size="14.5" font-weight="600"
                font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
            ${cleanSvgText(k.label, 12)}
          </text>
          <rect x="${cx.toFixed(1)}" y="${DOCK_RECT.y + 117}" width="32" height="3" rx="1.5" fill="${k.color || '#38BDF8'}" opacity="0.65"/>
        </g>
      `;
    })
    .join('');

  // Gráfico Vendas ao Vivo (7d) com eixo limpo + curva monótona
  const chartX = 994;
  const chartY = 186;
  const chartW = 376;
  const chartH = 132;
  const chartBottom = chartY + chartH;

  const rawPrimary =
    Array.isArray(data.chartPrimary) && data.chartPrimary.length >= 2
      ? data.chartPrimary
      : [0, 0, 0, 0, 0, 0, 0];
  const rawSecondary =
    Array.isArray(data.chartSecondary) && data.chartSecondary.length === rawPrimary.length
      ? data.chartSecondary
      : rawPrimary.map(() => 0);

  const realMax = Math.max(...rawPrimary, 0);
  const allZero = realMax <= 0;
  const axis = computeAxisScale(realMax);

  const displayPrimary = allZero ? [400, 950, 720, 1450, 1180, 1850, 1520] : rawPrimary;
  const secMax = Math.max(...rawSecondary, 1);
  const displaySecondary = allZero
    ? [250, 560, 490, 820, 740, 1120, 960]
    : rawSecondary.map((cnt) => (cnt / secMax) * axis.maxCents * 0.45);

  const stepX = chartW / Math.max(1, displayPrimary.length - 1);
  const primaryPts = displayPrimary.map((v, i) => ({
    x: chartX + i * stepX,
    y: chartBottom - (v / axis.maxCents) * (chartH - 12),
  }));
  const secondaryPts = displaySecondary.map((v, i) => ({
    x: chartX + i * stepX,
    y: chartBottom - (v / axis.maxCents) * (chartH - 12),
  }));

  const primaryPath = buildMonotoneCurvePath(primaryPts, chartY + 4, chartBottom);
  const secondaryPath = buildMonotoneCurvePath(secondaryPts, chartY + 4, chartBottom);
  const areaPath = `${primaryPath} L ${primaryPts[primaryPts.length - 1].x.toFixed(1)} ${chartBottom.toFixed(1)} L ${primaryPts[0].x.toFixed(1)} ${chartBottom.toFixed(1)} Z`;

  let peakIdx = displayPrimary.length - 1;
  let bestVal = -1;
  displayPrimary.forEach((v, idx) => {
    if (v >= bestVal) {
      bestVal = v;
      peakIdx = idx;
    }
  });
  const peakPt = primaryPts[peakIdx] || primaryPts[primaryPts.length - 1];
  const peakBadgeText = allZero ? 'R$ 0,00' : formatCompactMoney(rawPrimary[peakIdx] || 0);
  const badgeW = 96;
  const badgeX = clamp(peakPt.x - badgeW / 2, chartX - 4, chartX + chartW - badgeW + 6);
  const badgeY = clamp(peakPt.y - 42, chartY - 12, chartBottom - 44);

  const yTicksSvg = axis.ticks
    .map((tickCents, i) => {
      const ratio = 1 - i / 3;
      const ty = chartBottom - ratio * (chartH - 12);
      return `
        <line x1="${chartX}" y1="${ty.toFixed(1)}" x2="${chartX + chartW}" y2="${ty.toFixed(1)}"
              stroke="rgba(255,255,255,0.06)" stroke-width="1"/>
        <text x="${chartX - 12}" y="${(ty + 4).toFixed(1)}" text-anchor="end" fill="#8E96A8" font-size="12" font-weight="600"
              font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
          ${cleanSvgText(formatAxisLabel(tickCents), 10)}
        </text>
      `;
    })
    .join('');

  const xLabelsSvg = (data.chartLabels || PT_DAYS)
    .map((lbl, idx) => {
      const lx = chartX + idx * stepX;
      const isPeak = idx === peakIdx;
      return `
        <text x="${lx.toFixed(1)}" y="${chartBottom + 28}" text-anchor="middle" fill="${isPeak ? '#E2E8F0' : '#8E96A8'}"
              font-size="12.5" font-weight="${isPeak ? '700' : '600'}"
              font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
          ${cleanSvgText(lbl, 5)}
        </text>
      `;
    })
    .join('');

  // Valor do Card de Faturamento
  const hlValStr = cleanSvgText(data.highlightValue, 15);
  const hlFont = hlValStr.length > 12 ? 28 : hlValStr.length > 9 ? 34 : 42;

  // Linhas da Tabela Inferior
  const rowsSvg = data.tableRows
    .map((row, idx) => {
      const ry = 732 + idx * 92;
      const hasBanner = Boolean(rowHasBanner[idx]);
      const divider =
        idx > 0
          ? `<line x1="194" y1="${ry - 4}" x2="1368" y2="${ry - 4}" stroke="rgba(255,255,255,0.07)" stroke-width="1"/>`
          : '';

      const toneMap = {
        success: { bg: 'rgba(34,197,94,0.14)', border: 'rgba(34,197,94,0.34)', dot: '#22C55E', text: '#86EFAC' },
        danger: { bg: 'rgba(239,68,68,0.14)', border: 'rgba(239,68,68,0.34)', dot: '#EF4444', text: '#FCA5A5' },
        info: { bg: 'rgba(56,189,248,0.14)', border: 'rgba(56,189,248,0.34)', dot: '#38BDF8', text: '#7DD3FC' },
      };
      const tone = toneMap[row.statusTone] || toneMap.info;

      const thumbOverlay = hasBanner
        ? `<rect x="194" y="${ry + 12}" width="106" height="64" rx="14" fill="none" stroke="rgba(255,255,255,0.16)" stroke-width="1.2"/>`
        : `
          <rect x="194" y="${ry + 12}" width="106" height="64" rx="14" fill="url(#thumbBlueGrad)" stroke="rgba(56,189,248,0.28)" stroke-width="1.2"/>
          ${renderIconSvg(row.icon || data.tab, 235, ry + 32, '#7DD3FC', 1.05, 'rgba(56,189,248,0.18)')}
        `;

      return `
        ${divider}
        <g>
          ${thumbOverlay}
          <rect x="260" y="${ry + 55}" width="34" height="16" rx="6" fill="rgba(10,12,18,0.85)" stroke="rgba(255,255,255,0.14)" stroke-width="0.8"/>
          <text x="277" y="${ry + 67}" text-anchor="middle" fill="#E2E8F0" font-size="9.5" font-weight="700"
                font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
            ${cleanSvgText(row.tag || 'BOT', 4)}
          </text>

          <text x="318" y="${ry + 39}" fill="#F8FAFC" font-size="18.5" font-weight="700"
                font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
            ${cleanSvgText(row.title, 28)}
          </text>
          <text x="318" y="${ry + 63}" fill="#94A3B8" font-size="14" font-weight="500"
                font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
            ${cleanSvgText(row.subtitle, 38)}
          </text>

          <text x="720" y="${ry + 49}" fill="#F1F5F9" font-size="18" font-weight="700"
                font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
            ${cleanSvgText(row.col1, 14)}
          </text>

          <text x="875" y="${ry + 49}" fill="#F1F5F9" font-size="18" font-weight="700"
                font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
            ${cleanSvgText(row.col2, 14)}
          </text>

          <!-- Pílula de Status -->
          <rect x="1032" y="${ry + 28}" width="118" height="32" rx="16" fill="${tone.bg}" stroke="${tone.border}" stroke-width="1"/>
          <circle cx="1050" cy="${ry + 44}" r="4.5" fill="${tone.dot}"/>
          <text x="1062" y="${ry + 49}" fill="${tone.text}" font-size="14" font-weight="700"
                font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
            ${cleanSvgText(row.statusLabel, 11)}
          </text>

          <!-- Sparkline -->
          ${buildSparklineSvg(row.trend, 1196, ry + 24, 122, 38, '#38BDF8')}

          <!-- Menu dots -->
          <circle cx="1342" cy="${ry + 44}" r="2.2" fill="#64748B"/>
          <circle cx="1352" cy="${ry + 44}" r="2.2" fill="#64748B"/>
          <circle cx="1362" cy="${ry + 44}" r="2.2" fill="#64748B"/>
        </g>
      `;
    })
    .join('');

  const serverUpper = `BOT • ${cleanSvgText(data.serverName, 24).toUpperCase()}`;

  return `
<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"
     shape-rendering="geometricPrecision" text-rendering="geometricPrecision">
  <defs>
    <!-- Scrim suave sobre o lado esquerdo do Hero para máxima leitura -->
    <linearGradient id="heroScrim" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="#0B0E14" stop-opacity="0.82"/>
      <stop offset="48%" stop-color="#0B0E14" stop-opacity="0.46"/>
      <stop offset="100%" stop-color="#0B0E14" stop-opacity="0.06"/>
    </linearGradient>

    <linearGradient id="dockGlassTint" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="${hasHeroDockBlur ? '0.13' : '0.10'}"/>
      <stop offset="100%" stop-color="#0B0E14" stop-opacity="${hasHeroDockBlur ? '0.34' : '0.58'}"/>
    </linearGradient>

    <linearGradient id="chartAreaCyan" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#38BDF8" stop-opacity="0.28"/>
      <stop offset="100%" stop-color="#38BDF8" stop-opacity="0"/>
    </linearGradient>

    <linearGradient id="peakBeamCyan" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#38BDF8" stop-opacity="0.24"/>
      <stop offset="100%" stop-color="#38BDF8" stop-opacity="0.01"/>
    </linearGradient>

    <linearGradient id="thumbBlueGrad" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#172554"/>
      <stop offset="100%" stop-color="#0F172A"/>
    </linearGradient>
  </defs>

  <!-- Borda da logo na Sidebar -->
  <rect x="${SIDEBAR_LOGO_RECT.x}" y="${SIDEBAR_LOGO_RECT.y}" width="${SIDEBAR_LOGO_RECT.w}" height="${SIDEBAR_LOGO_RECT.h}" rx="${SIDEBAR_LOGO_RECT.r}"
        fill="${hasSidebarLogo ? 'none' : '#172033'}" stroke="rgba(56,189,248,0.45)" stroke-width="1.5"/>
  ${
    hasSidebarLogo
      ? ''
      : `<text x="${SIDEBAR_LOGO_RECT.x + 29}" y="${SIDEBAR_LOGO_RECT.y + 36}" text-anchor="middle" fill="#7DD3FC" font-size="18" font-weight="800" font-family="Inter, DejaVu Sans, Arial, sans-serif">BOT</text>`
  }
  <line x1="36" y1="106" x2="114" y2="106" stroke="rgba(255,255,255,0.08)" stroke-width="1"/>

  ${sidebarNavSvg}

  <text x="75" y="925" text-anchor="middle" fill="#64748B" font-size="11.5" font-weight="700"
        font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
    ${cleanSvgText(data.version, 10)}
  </text>

  <!-- Cabeçalho Limpo -->
  <text x="166" y="76" fill="#F8FAFC" font-size="36" font-weight="700"
        font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
    ${cleanSvgText(data.headerTitle, 26)}
  </text>

  <!-- Pill de Gateway Ativo no topo direito -->
  <rect x="860" y="45" width="236" height="40" rx="20" fill="rgba(34,197,94,0.11)" stroke="rgba(34,197,94,0.32)" stroke-width="1.1"/>
  <circle cx="882" cy="65" r="5" fill="#22C55E"/>
  <text x="897" y="70" fill="#BBF7D0" font-size="14" font-weight="700"
        font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
    ${cleanSvgText(data.headerPill, 22)}
  </text>

  <!-- Nome do Servidor + Avatar no canto superior direito -->
  <rect x="1112" y="45" width="224" height="40" rx="20" fill="rgba(255,255,255,0.05)" stroke="rgba(255,255,255,0.10)" stroke-width="1"/>
  <text x="1224" y="70" text-anchor="middle" fill="#E2E8F0" font-size="14.5" font-weight="700"
        font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
    ${cleanSvgText(data.serverName, 20)}
  </text>

  <circle cx="${HEADER_LOGO_RECT.x + 23}" cy="${HEADER_LOGO_RECT.y + 23}" r="24"
          fill="${hasHeaderLogo ? 'none' : '#172033'}" stroke="rgba(56,189,248,0.55)" stroke-width="1.6"/>
  ${
    hasHeaderLogo
      ? ''
      : `<text x="${HEADER_LOGO_RECT.x + 23}" y="${HEADER_LOGO_RECT.y + 29}" text-anchor="middle" fill="#7DD3FC" font-size="15" font-weight="800" font-family="Inter, DejaVu Sans, Arial, sans-serif">B</text>`
  }
  <circle cx="${HEADER_LOGO_RECT.x + 41}" cy="${HEADER_LOGO_RECT.y + 40}" r="6" fill="#22C55E" stroke="#14161B" stroke-width="2.2"/>

  <!-- HERO OVERLAY (Scrim + Textos + Vidro Fosco) -->
  <rect x="${HERO_RECT.x}" y="${HERO_RECT.y}" width="${HERO_RECT.w}" height="${HERO_RECT.h}" rx="${HERO_RECT.r}" fill="url(#heroScrim)"/>
  <rect x="${HERO_RECT.x + 0.6}" y="${HERO_RECT.y + 0.6}" width="${HERO_RECT.w - 1.2}" height="${HERO_RECT.h - 1.2}" rx="${HERO_RECT.r - 0.6}"
        fill="none" stroke="rgba(255,255,255,0.13)" stroke-width="1.2"/>

  <rect x="200" y="158" width="22" height="4" rx="2" fill="#38BDF8"/>
  <text x="232" y="165" fill="#7DD3FC" font-size="14.5" font-weight="700" letter-spacing="1.1"
        font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
    ${serverUpper}
  </text>

  <text x="200" y="232" fill="#FFFFFF" font-size="43" font-weight="700"
        font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
    ${cleanSvgText(data.heroLine1, 20)}
  </text>
  <text x="200" y="284" fill="#E2E8F0" font-size="43" font-weight="700"
        font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
    ${cleanSvgText(data.heroLine2, 20)}
  </text>

  <!-- CTA Pill clara -->
  <rect x="200" y="318" width="258" height="48" rx="24" fill="#F8FAFC"/>
  <circle cx="226" cy="342" r="5" fill="#0284C7"/>
  <text x="242" y="348" fill="#0F172A" font-size="16" font-weight="700"
        font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
    ${cleanSvgText(data.heroBadge, 22)}
  </text>

  <!-- Dock Liquid Glass (sobre o recorte borrado via sharp.blur) -->
  <rect x="${DOCK_RECT.x}" y="${DOCK_RECT.y}" width="${DOCK_RECT.w}" height="${DOCK_RECT.h}" rx="${DOCK_RECT.r}"
        fill="url(#dockGlassTint)" stroke="rgba(255,255,255,0.22)" stroke-width="1.2"/>
  <line x1="${DOCK_RECT.x + 28}" y1="${DOCK_RECT.y + 1.2}" x2="${DOCK_RECT.x + DOCK_RECT.w - 28}" y2="${DOCK_RECT.y + 1.2}"
        stroke="rgba(255,255,255,0.42)" stroke-width="1"/>

  ${kpisSvg}

  <!-- CARD GRÁFICO (Direita Topo) -->
  <circle cx="950" cy="151" r="5.5" fill="#38BDF8"/>
  <text x="966" y="157" fill="#F8FAFC" font-size="20" font-weight="700"
        font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
    ${cleanSvgText(data.chartTitle, 24)}
  </text>

  ${yTicksSvg}

  <!-- Feixe vertical iluminado no pico -->
  <rect x="${(peakPt.x - 16).toFixed(1)}" y="${chartY}" width="32" height="${chartH}" rx="8" fill="url(#peakBeamCyan)"/>

  <path d="${areaPath}" fill="url(#chartAreaCyan)"/>
  <path d="${secondaryPath}" fill="none" stroke="#818CF8" stroke-width="2.2" stroke-linecap="round" opacity="0.55"/>
  <path d="${primaryPath}" fill="none" stroke="#38BDF8" stroke-width="3.2" stroke-linecap="round"/>
  <circle cx="${peakPt.x.toFixed(1)}" cy="${peakPt.y.toFixed(1)}" r="9" fill="#38BDF8" opacity="0.28"/>
  <circle cx="${peakPt.x.toFixed(1)}" cy="${peakPt.y.toFixed(1)}" r="5" fill="#E0F2FE" stroke="#0284C7" stroke-width="2"/>

  <!-- Balão flutuante acompanhando o pico -->
  <rect x="${badgeX.toFixed(1)}" y="${badgeY.toFixed(1)}" width="${badgeW}" height="28" rx="14"
        fill="#0D111A" stroke="rgba(56,189,248,0.45)" stroke-width="1.1"/>
  <text x="${(badgeX + badgeW / 2).toFixed(1)}" y="${(badgeY + 19).toFixed(1)}" text-anchor="middle" fill="#7DD3FC"
        font-size="13" font-weight="700" font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
    ${cleanSvgText(peakBadgeText, 12)}
  </text>

  ${xLabelsSvg}

  <!-- CARD FATURAMENTO (Direita Meio) -->
  ${renderIconSvg('money', 944, 419, '#38BDF8', 0.92, 'rgba(56,189,248,0.14)')}
  <text x="974" y="436" fill="#94A3B8" font-size="17" font-weight="600"
        font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
    ${cleanSvgText(data.highlightLabel, 22)}
  </text>

  <text x="946" y="502" fill="#FFFFFF" font-size="${hlFont}" font-weight="700"
        font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
    ${hlValStr}
  </text>

  <text x="946" y="544" font-size="15.5" font-weight="700"
        font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
    <tspan fill="${data.highlightPositive ? '#22C55E' : '#F87171'}">${cleanSvgText(data.highlightDeltaMain, 18)}</tspan>
    ${
      data.highlightDeltaSub
        ? `<tspan fill="#94A3B8" font-weight="600"> ${cleanSvgText(data.highlightDeltaSub, 22)}</tspan>`
        : ''
    }
  </text>

  <!-- Borda sutil sobre a arte 3D da direita -->
  <rect x="${REV_IMG_RECT.x}" y="${REV_IMG_RECT.y}" width="${REV_IMG_RECT.w}" height="${REV_IMG_RECT.h}" rx="${REV_IMG_RECT.r}"
        fill="none" stroke="rgba(56,189,248,0.24)" stroke-width="1.2"/>
  ${
    hasRevenue3d
      ? ''
      : renderIconSvg('bank', REV_IMG_RECT.x + 54, REV_IMG_RECT.y + 54, '#38BDF8', 2.0, 'rgba(56,189,248,0.16)')
  }

  <!-- TABELA INFERIOR -->
  <rect x="194" y="635" width="34" height="30" rx="9" fill="rgba(56,189,248,0.14)" stroke="rgba(56,189,248,0.34)" stroke-width="1"/>
  ${renderIconSvg(data.tab, 201, 640, '#38BDF8', 0.84, 'none')}
  <text x="242" y="657" fill="#F8FAFC" font-size="24" font-weight="700"
        font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
    ${cleanSvgText(data.tableTitle, 32)}
  </text>

  <!-- Pill filtro direita -->
  <rect x="1224" y="632" width="144" height="36" rx="18" fill="rgba(255,255,255,0.06)" stroke="rgba(255,255,255,0.12)" stroke-width="1"/>
  <text x="1286" y="655" text-anchor="middle" fill="#E2E8F0" font-size="14" font-weight="600"
        font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
    ${cleanSvgText(data.tableFilter, 12)}
  </text>
  <path d="M1344 648l5 5 5-5" fill="none" stroke="#94A3B8" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>

  <!-- Cabeçalho das Colunas -->
  <text x="194" y="704" fill="#94A3B8" font-size="14.5" font-weight="600" font-family="Inter, DejaVu Sans, Arial, sans-serif">${cleanSvgText(data.tableCols[0] || 'Item', 16)}</text>
  <text x="720" y="704" fill="#94A3B8" font-size="14.5" font-weight="600" font-family="Inter, DejaVu Sans, Arial, sans-serif">${cleanSvgText(data.tableCols[1] || 'Métrica', 14)}</text>
  <text x="875" y="704" fill="#94A3B8" font-size="14.5" font-weight="600" font-family="Inter, DejaVu Sans, Arial, sans-serif">${cleanSvgText(data.tableCols[2] || 'Detalhe', 14)}</text>
  <text x="1032" y="704" fill="#94A3B8" font-size="14.5" font-weight="600" font-family="Inter, DejaVu Sans, Arial, sans-serif">${cleanSvgText(data.tableCols[3] || 'Status', 12)}</text>
  <text x="1196" y="704" fill="#94A3B8" font-size="14.5" font-weight="600" font-family="Inter, DejaVu Sans, Arial, sans-serif">${cleanSvgText(data.tableCols[4] || 'Tendência', 12)}</text>
  <line x1="194" y1="720" x2="1368" y2="720" stroke="rgba(255,255,255,0.08)" stroke-width="1"/>

  ${rowsSvg}
</svg>
  `.trim();
}

// -------------------- RENDER HÍBRIDO + CACHE --------------------

function pruneCacheIfNeeded() {
  if (renderCache.size <= MAX_CACHE_ENTRIES) return;
  const oldestKey = renderCache.keys().next().value;
  if (oldestKey) renderCache.delete(oldestKey);
}

async function renderDashboardBuffer(data) {
  const assets = await loadStaticAssets();

  const [guildLogoSidebar, guildLogoHeader, ...rowBanners] = await Promise.all([
    fetchRoundedRemoteImage(data.iconUrl, SIDEBAR_LOGO_RECT.w, SIDEBAR_LOGO_RECT.h, SIDEBAR_LOGO_RECT.r),
    fetchRoundedRemoteImage(data.iconUrl, HEADER_LOGO_RECT.w, HEADER_LOGO_RECT.h, HEADER_LOGO_RECT.r),
    ...data.tableRows.map((row) => fetchRoundedRemoteImage(row.bannerUrl, 106, 64, 14)),
  ]);

  const finalSidebarLogo = guildLogoSidebar || assets.fallbackLogoSidebar;
  const finalHeaderLogo = guildLogoHeader || assets.fallbackLogoHeader;

  const baseSvg = buildBaseSvg(Boolean(assets.heroBg), Boolean(assets.revenue3d));
  const overlaySvg = buildOverlaySvg(data, {
    hasSidebarLogo: Boolean(finalSidebarLogo),
    hasHeaderLogo: Boolean(finalHeaderLogo),
    hasHeroDockBlur: Boolean(assets.heroDockBlur),
    hasRevenue3d: Boolean(assets.revenue3d),
    rowHasBanner: rowBanners.map(Boolean),
  });

  const composites = [];

  if (assets.heroBg) {
    composites.push({ input: assets.heroBg, left: HERO_RECT.x, top: HERO_RECT.y });
  }
  if (assets.heroDockBlur) {
    composites.push({ input: assets.heroDockBlur, left: DOCK_RECT.x, top: DOCK_RECT.y });
  }
  if (assets.revenue3d) {
    composites.push({ input: assets.revenue3d, left: REV_IMG_RECT.x, top: REV_IMG_RECT.y });
  }
  if (finalSidebarLogo) {
    composites.push({ input: finalSidebarLogo, left: SIDEBAR_LOGO_RECT.x, top: SIDEBAR_LOGO_RECT.y });
  }
  if (finalHeaderLogo) {
    composites.push({ input: finalHeaderLogo, left: HEADER_LOGO_RECT.x, top: HEADER_LOGO_RECT.y });
  }

  rowBanners.forEach((bannerBuf, idx) => {
    if (!bannerBuf) return;
    const ry = 732 + idx * 92;
    composites.push({ input: bannerBuf, left: 194, top: ry + 12 });
  });

  composites.push({ input: Buffer.from(overlaySvg), left: 0, top: 0 });

  return sharp(Buffer.from(baseSvg))
    .composite(composites)
    .png({ compressionLevel: 5, adaptiveFiltering: false })
    .toBuffer();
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
    bufferPromise = renderDashboardBuffer(data)
      .then((buffer) => {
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
      })
      .finally(() => {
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
  await loadStaticAssets().catch(() => {});
  for (const t of tabs) {
    await renderDashboardAttachment(t, { guild }).catch(() => {});
  }
}

setTimeout(() => {
  warmDashboardCache(['home', 'ecommerce', 'bank']).catch(() => {});
}, 700).unref();

module.exports = {
  rememberGuild,
  renderDashboardAttachment,
  getCachedDashboardAttachment,
  buildRawDashboardView,
  replaceContainerWithRawDashboard,
  invalidateDashboardCache,
  warmDashboardCache,
};