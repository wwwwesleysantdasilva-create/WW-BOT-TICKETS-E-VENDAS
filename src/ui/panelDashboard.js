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
  setSetting,
} = require('../database/db');
const { paths } = require('../config/env');
const theme = require('./theme');
const { COMPANY_NAME, LOGO_BASE64 } = require('./brandAssets');
const { attachFiles } = require('./containerHelper');
const gatewayManager = require('../gateways/gatewayManager');
const salesService = require('../modules/salesService');
const ticketService = require('../modules/ticketService');
const pkg = require('../../package.json');

// Evita pico/vazamento de RAM do libvips na Railway durante edições rápidas
sharp.cache(false);
sharp.concurrency(1);

const BOT_VERSION = pkg?.version ? `v${pkg.version}` : 'v1.0.0';
const ASSETS_DIR = path.join(__dirname, '..', 'assets');

const CACHE_TTL_MS = 5 * 60 * 1000;
const IMAGE_CACHE_TTL_MS = 15 * 60 * 1000;
const REFRESHED_CDN_TTL_MS = 10 * 60 * 1000;
const MAX_CACHE_ENTRIES = 12;

const renderCache = new Map();
const inFlight = new Map();
const remoteImageCache = new Map();
const refreshedCdnCache = new Map();
const heroCustomCache = new Map();
const backdropGlassCache = new Map();
const revTintCache = new Map();

let staticAssetsPromise = null;
let lastClientRef = null;

let lastGuildMeta = {
  id: null,
  name: null,
  iconUrl: null,
};

const W = 1440;
const H = 960;

const HERO_RECT = { x: 158, y: 108, w: 744, h: 476, r: 26 };
const DOCK_RECT = { x: 182, y: 418, w: 696, h: 142, r: 20 };
const REV_IMG_RECT = { x: 1244, y: 412, w: 150, h: 154, r: 20 };
const SIDEBAR_LOGO_RECT = { x: 37, y: 28, w: 58, h: 58, r: 16 };
const HEADER_LOGO_RECT = { x: 1360, y: 34, w: 48, h: 48, r: 24 };

const DASHBOARD_THEME_PRESETS = {
  all_black: {
    label: 'All Black (Padrão)',
    desc: 'Preto absoluto com gradiente esfumado e destaque branco gelo',
    bgColor: '#050506',
    bgColor2: '#0B0B0E',
    sidebarColor: '#030304',
    cardColor: '#0E0E11',
    accentColor: '#F4F4F5',
    cardOpacity: 0.92,
    effect: 'glow',
  },
  black_obsidian: {
    label: 'Black Obsidian (Preto + Grafite)',
    desc: 'Preto profundo com cards grafite fosco e prata suave',
    bgColor: '#070709',
    bgColor2: '#131317',
    sidebarColor: '#040405',
    cardColor: '#121216',
    accentColor: '#D4D4D8',
    cardOpacity: 0.94,
    effect: 'clean',
  },
  black_glass: {
    label: 'All Black Liquid Glass (iOS)',
    desc: 'Preto profundo com vidro fosco translúcido estilo iPhone',
    bgColor: '#040405',
    bgColor2: '#121216',
    sidebarColor: '#060608',
    cardColor: '#121216',
    accentColor: '#FFFFFF',
    cardOpacity: 0.48,
    effect: 'liquid_glass',
  },
  black_crimson: {
    label: 'Black Carmesim (Preto + Rubi)',
    desc: 'Base All Black com gradiente e destaque vermelho rubi',
    bgColor: '#050506',
    bgColor2: '#190A0F',
    sidebarColor: '#030304',
    cardColor: '#110C0E',
    accentColor: '#F43F5E',
    cardOpacity: 0.88,
    effect: 'glow',
  },
  black_emerald: {
    label: 'Black Esmeralda (Preto + Verde)',
    desc: 'Base All Black com gradiente e acento verde esmeralda',
    bgColor: '#050506',
    bgColor2: '#081812',
    sidebarColor: '#030304',
    cardColor: '#0C1210',
    accentColor: '#10B981',
    cardOpacity: 0.88,
    effect: 'glow',
  },
  black_violet: {
    label: 'Black Violeta (Preto + Roxo)',
    desc: 'Base All Black com gradiente escuro e acento violeta',
    bgColor: '#050506',
    bgColor2: '#150B24',
    sidebarColor: '#030304',
    cardColor: '#100D17',
    accentColor: '#A855F7',
    cardOpacity: 0.86,
    effect: 'liquid_glass',
  },
  cyan_graphite: {
    label: 'Grafite Ciano (Escuro)',
    desc: 'Grafite escuro com destaque azul ciano elétrico',
    bgColor: '#0C0F14',
    bgColor2: '#141B26',
    sidebarColor: '#080A0E',
    cardColor: '#161B24',
    accentColor: '#38BDF8',
    cardOpacity: 0.9,
    effect: 'glass',
  },
  liquid_ios_dark: {
    label: 'iPhone Liquid Glass (Aurora)',
    desc: 'Vidro translúcido com blur profundo azul para roxo',
    bgColor: '#080E1E',
    bgColor2: '#1B1030',
    sidebarColor: '#0B1120',
    cardColor: '#172033',
    accentColor: '#38BDF8',
    cardOpacity: 0.48,
    effect: 'liquid_glass',
  },
  liquid_ios_light: {
    label: 'iPhone Liquid Glass (Claro)',
    desc: 'Vidro claro fosco com contraste escuro automático',
    bgColor: '#DCE8F8',
    bgColor2: '#EDE9FE',
    sidebarColor: '#F1F5F9',
    cardColor: '#FFFFFF',
    accentColor: '#2563EB',
    cardOpacity: 0.56,
    effect: 'liquid_glass',
  },
  apple_light: {
    label: 'Claro Minimal (Apple Light)',
    desc: 'Tema claro limpo com letras escuras de alto contraste',
    bgColor: '#EEF2F7',
    bgColor2: '#E2E8F0',
    sidebarColor: '#F8FAFC',
    cardColor: '#FFFFFF',
    accentColor: '#0F172A',
    cardOpacity: 0.94,
    effect: 'clean',
  },
};

const DASHBOARD_OPACITY_OPTIONS = [
  { value: '1.0', label: '100% — Sólido', desc: 'Cards totalmente opacos sem transparência' },
  { value: '0.92', label: '92% — All Black Equilibrado', desc: 'Contraste alto com gradiente de profundidade' },
  { value: '0.72', label: '72% — Translúcido', desc: 'Deixa o fundo aparecer suavemente' },
  { value: '0.52', label: '52% — Vidro iOS', desc: 'Transparência equilibrada estilo iPhone' },
  { value: '0.38', label: '38% — Liquid Glass Forte', desc: 'Máxima transparência de vidro fosco' },
];

const DASHBOARD_EFFECT_OPTIONS = [
  { value: 'clean', label: 'Limpo (Flat)', desc: 'Visual sólido limpo sem desfoque extra' },
  { value: 'glow', label: 'Gradiente Suave (Padrão)', desc: 'Fusão cinematográfica estilo recibo + brilho suave' },
  { value: 'glass', label: 'Vidro Leve', desc: 'Desfoque suave na dock e no plano de fundo' },
  { value: 'liquid_glass', label: 'Liquid Glass (iPhone)', desc: 'Blur real em todos os cards + brilho especular iOS' },
];

const DASHBOARD_COLOR_SWATCHES = [
  { value: '#000000', label: 'Preto Puro (#000000)' },
  { value: '#050506', label: 'All Black (#050506)' },
  { value: '#0B0B0E', label: 'Obsidian Black (#0B0B0E)' },
  { value: '#0E0E11', label: 'Card All Black (#0E0E11)' },
  { value: '#141418', label: 'Grafite Escuro (#141418)' },
  { value: '#1C1C22', label: 'Chumbo Fosco (#1C1C22)' },
  { value: '#190A0F', label: 'Black Vinho (#190A0F)' },
  { value: '#081812', label: 'Black Esmeralda (#081812)' },
  { value: '#150B24', label: 'Black Violeta (#150B24)' },
  { value: '#F4F4F5', label: 'Branco Gelo (#F4F4F5)' },
  { value: '#FFFFFF', label: 'Branco Puro (#FFFFFF)' },
  { value: '#EEF2F7', label: 'Claro Minimal (#EEF2F7)' },
  { value: '#38BDF8', label: 'Ciano Elétrico (#38BDF8)' },
  { value: '#A855F7', label: 'Violeta Neon (#A855F7)' },
  { value: '#10B981', label: 'Esmeralda (#10B981)' },
  { value: '#F43F5E', label: 'Carmesim Rubi (#F43F5E)' },
];

const DEFAULT_DASHBOARD_THEME = {
  preset: 'all_black',
  bgColor: '#050506',
  bgColor2: '#0B0B0E',
  sidebarColor: '#030304',
  cardColor: '#0E0E11',
  accentColor: '#F4F4F5',
  cardOpacity: 0.92,
  effect: 'glow',
  bgImageUrl: '',
  heroImageUrl: '',
  revenueImageUrl: '',
};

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

// -------------------- DOWNLOAD RESILIENTE + AUTO-REFRESH DISCORD CDN --------------------

function resolveValidImageUrl(raw) {
  const clean = String(raw || '').trim().replace(/^<+|>+$/g, '').trim();
  const match = clean.match(/https?:\/\/[^\s<>"'`]+/i);
  return match ? match[0] : null;
}

function isDiscordCdnUrl(url) {
  return /^https?:\/\/(cdn\.discordapp\.com|media\.discordapp\.net)\//i.test(String(url || '').trim());
}

function isDiscordCdnExpired(url) {
  try {
    const parsed = new URL(url);
    const ex = parsed.searchParams.get('ex');
    if (!ex) return true;
    const expMs = parseInt(ex, 16) * 1000;
    if (!Number.isFinite(expMs)) return true;
    return Date.now() >= expMs - 60_000;
  } catch {
    return false;
  }
}

async function refreshDiscordAttachmentUrl(client, url) {
  const rest = client?.rest || lastClientRef?.rest;
  if (!rest || !isDiscordCdnUrl(url)) return url;

  const cached = refreshedCdnCache.get(url);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.refreshed;
  }

  try {
    const res = await rest.post('/attachments/refresh-urls', {
      body: { attachment_urls: [url] },
    });
    const refreshed = res?.refreshed_urls?.[0]?.refreshed;
    if (refreshed) {
      refreshedCdnCache.set(url, { refreshed, expiresAt: Date.now() + REFRESHED_CDN_TTL_MS });
      if (refreshedCdnCache.size > 40) {
        const firstKey = refreshedCdnCache.keys().next().value;
        if (firstKey) refreshedCdnCache.delete(firstKey);
      }
      return refreshed;
    }
  } catch (err) {
    console.warn('[PanelDashboard] Falha ao renovar link Discord CDN:', err.message);
  }

  return url;
}

async function downloadRemoteBuffer(url, depth = 0) {
  try {
    const res = await axios.get(url, {
      responseType: 'arraybuffer',
      timeout: 7500,
      maxContentLength: 15 * 1024 * 1024,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
      },
    });

    const contentType = String(res.headers?.['content-type'] || '').toLowerCase();
    if (contentType.includes('text/html') && depth === 0) {
      const html = Buffer.from(res.data).toString('utf8');
      const ogMatch =
        html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i) ||
        html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i);
      const directUrl = ogMatch?.[1] ? resolveValidImageUrl(ogMatch[1]) : null;
      if (directUrl && directUrl !== url) {
        return downloadRemoteBuffer(directUrl, 1);
      }
      return null;
    }

    const buf = Buffer.from(res.data);
    return buf.length > 0 ? buf : null;
  } catch {
    return null;
  }
}

// -------------------- CORES, LUMINÂNCIA & CONTRASTE AUTOMÁTICO --------------------

function sanitizeHex(input, fallback) {
  const raw = String(input || '').trim().toUpperCase().replace(/^#/, '');
  if (/^[0-9A-F]{6}$/.test(raw)) return `#${raw}`;
  return fallback;
}

function hexToRgb(hex) {
  const clean = sanitizeHex(hex, '#050506').slice(1);
  return {
    r: parseInt(clean.slice(0, 2), 16),
    g: parseInt(clean.slice(2, 4), 16),
    b: parseInt(clean.slice(4, 6), 16),
  };
}

function hexToRgba(hex, alpha = 1) {
  const { r, g, b } = hexToRgb(hex);
  const a = Math.max(0, Math.min(1, Number(alpha)));
  return `rgba(${r},${g},${b},${a.toFixed(2)})`;
}

function getLuminance(hex) {
  const { r, g, b } = hexToRgb(hex);
  const toLin = (c) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * toLin(r) + 0.7152 * toLin(g) + 0.0722 * toLin(b);
}

function isLightHex(hex) {
  return getLuminance(hex) > 0.44;
}

function hexToHsl(hex) {
  const { r: r0, g: g0, b: b0 } = hexToRgb(hex);
  const r = r0 / 255;
  const g = g0 / 255;
  const b = b0 / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case r:
        h = (g - b) / d + (g < b ? 6 : 0);
        break;
      case g:
        h = (b - r) / d + 2;
        break;
      default:
        h = (r - g) / d + 4;
        break;
    }
    h *= 60;
  }
  return { h, s, l };
}

function buildAdaptivePalette(dashTheme, hasBgImage = false) {
  const bgLum = (getLuminance(dashTheme.bgColor) + getLuminance(dashTheme.bgColor2 || dashTheme.bgColor)) / 2;
  const bgIsLight = !hasBgImage && bgLum > 0.44;
  const sidebarIsLight = isLightHex(dashTheme.sidebarColor) && (!hasBgImage || dashTheme.cardOpacity >= 0.52);
  const cardIsLight = isLightHex(dashTheme.cardColor) && (!hasBgImage || dashTheme.cardOpacity >= 0.48);

  const accHsl = hexToHsl(dashTheme.accentColor);
  const isMonochrome = accHsl.s < 0.14;
  const accLum = getLuminance(dashTheme.accentColor);

  let accentOnCard = dashTheme.accentColor;
  if (cardIsLight && accLum > 0.55) accentOnCard = '#18181B';
  if (!cardIsLight && accLum < 0.09) accentOnCard = '#E4E4E7';

  let accentOnSidebar = dashTheme.accentColor;
  if (sidebarIsLight && accLum > 0.55) accentOnSidebar = '#18181B';
  if (!sidebarIsLight && accLum < 0.09) accentOnSidebar = '#E4E4E7';

  const heroAccent = accLum < 0.12 ? '#E4E4E7' : dashTheme.accentColor;
  const heroPillDot = isLightHex(heroAccent) ? '#18181B' : heroAccent;

  return {
    bgIsLight,
    sidebarIsLight,
    cardIsLight,
    isMonochrome,
    accentOnCard,
    accentOnSidebar,
    heroAccent,
    heroPillDot,
    secondaryLine: isMonochrome ? (cardIsLight ? 'rgba(15,23,42,0.22)' : 'rgba(255,255,255,0.26)') : '#818CF8',
    headerTitle: bgIsLight ? '#09090B' : '#FAFAFA',
    headerPillBg: bgIsLight ? 'rgba(9,9,11,0.08)' : 'rgba(255,255,255,0.06)',
    headerPillText: bgIsLight ? '#09090B' : '#E4E4E7',
    headerStatusBg: bgIsLight ? 'rgba(22,163,74,0.14)' : 'rgba(34,197,94,0.12)',
    headerStatusText: bgIsLight ? '#15803D' : '#BBF7D0',
    sidebarTextActive: sidebarIsLight ? '#09090B' : '#FAFAFA',
    sidebarTextMuted: sidebarIsLight ? '#52525B' : '#71717A',
    sidebarIconMuted: sidebarIsLight ? '#52525B' : '#71717A',
    sidebarVersion: '#52525B',
    cardTitle: cardIsLight ? '#09090B' : '#FAFAFA',
    cardText: cardIsLight ? '#18181B' : '#E4E4E7',
    cardMuted: cardIsLight ? '#52525B' : '#8A8A93',
    cardDivider: cardIsLight ? 'rgba(9,9,11,0.09)' : 'rgba(255,255,255,0.06)',
    cardChipBg: cardIsLight ? 'rgba(9,9,11,0.06)' : 'rgba(255,255,255,0.05)',
    cardBarTrack: cardIsLight ? 'rgba(9,9,11,0.09)' : 'rgba(255,255,255,0.07)',
    chartGrid: cardIsLight ? 'rgba(9,9,11,0.08)' : 'rgba(255,255,255,0.05)',
    peakBadgeBg: cardIsLight ? 'rgba(9,9,11,0.92)' : 'rgba(5,5,7,0.94)',
    peakBadgeText: '#FAFAFA',
    toneSuccessBg: cardIsLight ? 'rgba(22,163,74,0.14)' : 'rgba(34,197,94,0.13)',
    toneSuccessDot: cardIsLight ? '#16A34A' : '#22C55E',
    toneSuccessText: cardIsLight ? '#15803D' : '#86EFAC',
    toneDangerBg: cardIsLight ? 'rgba(220,38,38,0.14)' : 'rgba(239,68,68,0.13)',
    toneDangerDot: cardIsLight ? '#DC2626' : '#EF4444',
    toneDangerText: cardIsLight ? '#B91C1C' : '#FCA5A5',
    toneInfoBg: hexToRgba(accentOnCard, cardIsLight ? 0.12 : 0.13),
    toneInfoDot: accentOnCard,
    toneInfoText: cardIsLight ? accentOnCard : '#F4F4F5',
    deltaPos: cardIsLight ? '#15803D' : '#22C55E',
    deltaNeg: cardIsLight ? '#B91C1C' : '#F87171',
  };
}

// -------------------- TEMA EDITÁVEL DA DASHBOARD --------------------

function normalizeEffect(raw) {
  if (raw === 'glass_strong') return 'liquid_glass';
  return ['clean', 'glow', 'glass', 'liquid_glass'].includes(raw) ? raw : 'glow';
}

function getDashboardTheme() {
  const saved = getSettingJson('custom_dashboard_theme', null);
  const merged = {
    ...DEFAULT_DASHBOARD_THEME,
    ...(saved && typeof saved === 'object' ? saved : {}),
  };

  const op = Number(merged.cardOpacity);
  const bgColor = sanitizeHex(merged.bgColor, DEFAULT_DASHBOARD_THEME.bgColor);
  const bgColor2 = sanitizeHex(merged.bgColor2 || bgColor, bgColor);

  return {
    preset: String(merged.preset || 'custom'),
    bgColor,
    bgColor2,
    sidebarColor: sanitizeHex(merged.sidebarColor, DEFAULT_DASHBOARD_THEME.sidebarColor),
    cardColor: sanitizeHex(merged.cardColor, DEFAULT_DASHBOARD_THEME.cardColor),
    accentColor: sanitizeHex(merged.accentColor, DEFAULT_DASHBOARD_THEME.accentColor),
    cardOpacity: Number.isFinite(op) ? Math.max(0.32, Math.min(1, op)) : DEFAULT_DASHBOARD_THEME.cardOpacity,
    effect: normalizeEffect(merged.effect),
    bgImageUrl: typeof merged.bgImageUrl === 'string' ? merged.bgImageUrl.trim() : '',
    heroImageUrl: typeof merged.heroImageUrl === 'string' ? merged.heroImageUrl.trim() : '',
    revenueImageUrl: typeof merged.revenueImageUrl === 'string' ? merged.revenueImageUrl.trim() : '',
  };
}

function saveDashboardTheme(patch = {}) {
  const current = getDashboardTheme();
  const next = { ...current, ...patch };
  const bgColor = sanitizeHex(next.bgColor, current.bgColor);
  const bgColor2 = patch.bgColor2 !== undefined
    ? sanitizeHex(patch.bgColor2 || bgColor, bgColor)
    : patch.bgColor !== undefined && !patch.preset
      ? bgColor
      : sanitizeHex(next.bgColor2 || bgColor, bgColor);

  const cleaned = {
    preset: String(next.preset || 'custom'),
    bgColor,
    bgColor2,
    sidebarColor: sanitizeHex(next.sidebarColor, current.sidebarColor),
    cardColor: sanitizeHex(next.cardColor, current.cardColor),
    accentColor: sanitizeHex(next.accentColor, current.accentColor),
    cardOpacity: Number.isFinite(Number(next.cardOpacity))
      ? Math.max(0.32, Math.min(1, Number(next.cardOpacity)))
      : current.cardOpacity,
    effect: normalizeEffect(next.effect),
    bgImageUrl: typeof next.bgImageUrl === 'string' ? next.bgImageUrl.trim() : '',
    heroImageUrl: typeof next.heroImageUrl === 'string' ? next.heroImageUrl.trim() : '',
    revenueImageUrl: typeof next.revenueImageUrl === 'string' ? next.revenueImageUrl.trim() : '',
  };
  setSetting('custom_dashboard_theme', cleaned);
  invalidateDashboardCache();
  return cleaned;
}

function resetDashboardTheme() {
  setSetting('custom_dashboard_theme', { ...DEFAULT_DASHBOARD_THEME });
  invalidateDashboardCache();
  return { ...DEFAULT_DASHBOARD_THEME };
}

// -------------------- HELPERS DE TEXTO & ESCALA --------------------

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

function shortGatewayName(label) {
  const raw = String(label || 'Pix').trim();
  const stripped = raw.replace(/\s*\([^)]*\)\s*/g, '').trim();
  return stripped || raw;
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
  else if (n <= 1.25) niceStepReais = 1.25 * pow;
  else if (n <= 1.5) niceStepReais = 1.5 * pow;
  else if (n <= 2) niceStepReais = 2 * pow;
  else if (n <= 2.5) niceStepReais = 2.5 * pow;
  else if (n <= 3) niceStepReais = 3 * pow;
  else if (n <= 4) niceStepReais = 4 * pow;
  else if (n <= 5) niceStepReais = 5 * pow;
  else if (n <= 7.5) niceStepReais = 7.5 * pow;

  const stepCents = Math.max(100, Math.round(niceStepReais * 100));
  return {
    maxCents: stepCents * 3,
    ticks: [stepCents * 3, stepCents * 2, stepCents, 0],
  };
}

// -------------------- PROCESSAMENTO RASTER (ALL BLACK + LIQUID GLASS) --------------------

async function resolveAssetPaths() {
  const exts = ['.png', '.jpg', '.jpeg', '.webp'];
  let heroPath = null;
  let revPath = null;

  for (const ext of exts) {
    const h = path.join(ASSETS_DIR, `hero-bg${ext}`);
    const r = path.join(ASSETS_DIR, `revenue-3d${ext}`);
    if (!heroPath && fs.existsSync(h)) heroPath = h;
    if (!revPath && fs.existsSync(r)) revPath = r;
  }

  if (heroPath && revPath) return { heroPath, revPath };

  if (fs.existsSync(ASSETS_DIR)) {
    const files = fs
      .readdirSync(ASSETS_DIR)
      .filter((f) => exts.includes(path.extname(f).toLowerCase()))
      .map((f) => path.join(ASSETS_DIR, f));

    for (const filePath of files) {
      if (filePath === heroPath || filePath === revPath) continue;
      try {
        const meta = await sharp(filePath).metadata();
        const ratio = (meta.width || 1) / (meta.height || 1);
        if (!heroPath && ratio > 1.2) heroPath = filePath;
        else if (!revPath && ratio <= 1.2) revPath = filePath;
      } catch {}
    }
  }

  return { heroPath, revPath };
}

async function makeRoundedBuffer(inputBuffer, width, height, radius) {
  const maskSvg = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">` +
      `<rect x="0" y="0" width="${width}" height="${height}" rx="${radius}" ry="${radius}" fill="#FFFFFF"/>` +
      `</svg>`
  );

  return sharp(inputBuffer, { failOn: 'none', pages: 1 })
    .resize(width, height, { fit: 'cover', position: 'center' })
    .ensureAlpha()
    .composite([{ input: maskSvg, blend: 'dest-in' }])
    .png({ compressionLevel: 1 })
    .toBuffer();
}

async function buildHeroAndDockFromBuffer(rawBuffer, dashTheme, isLocalDefault = false) {
  const effect = dashTheme.effect;
  const blurSigma =
    effect === 'clean' ? 0 : effect === 'glow' ? 12 : effect === 'liquid_glass' ? 28 : 18;

  let heroPipe = sharp(rawBuffer, { failOn: 'none', pages: 1 }).resize(HERO_RECT.w, HERO_RECT.h, {
    fit: 'cover',
    position: 'center',
  });

  if (isLocalDefault) {
    const hsl = hexToHsl(dashTheme.accentColor);
    if (hsl.s < 0.14) {
      heroPipe = heroPipe.modulate({ saturation: 0.05, brightness: 0.85 });
    } else {
      const hueShift = Math.round(((hsl.h - 205) % 360 + 360) % 360);
      heroPipe = heroPipe.modulate({ hue: hueShift, saturation: 1.05 });
    }
  }

  const heroResized = await heroPipe.png({ compressionLevel: 1 }).toBuffer();
  const heroBg = await makeRoundedBuffer(heroResized, HERO_RECT.w, HERO_RECT.h, HERO_RECT.r);

  let dockPipeline = sharp(heroResized).extract({
    left: DOCK_RECT.x - HERO_RECT.x,
    top: DOCK_RECT.y - HERO_RECT.y,
    width: DOCK_RECT.w,
    height: DOCK_RECT.h,
  });

  if (blurSigma > 0) dockPipeline = dockPipeline.blur(blurSigma);

  const dockSlice = await dockPipeline
    .modulate({
      brightness: effect === 'liquid_glass' ? 0.86 : 0.68,
      saturation: effect === 'liquid_glass' ? 1.35 : 1.05,
    })
    .png({ compressionLevel: 1 })
    .toBuffer();

  const heroDockBlur = await makeRoundedBuffer(dockSlice, DOCK_RECT.w, DOCK_RECT.h, DOCK_RECT.r);
  return { heroBg, heroDockBlur };
}

async function loadStaticAssets() {
  if (staticAssetsPromise) return staticAssetsPromise;

  staticAssetsPromise = (async () => {
    const out = {
      heroRaw: null,
      revRaw: null,
      fallbackLogoSidebar: null,
      fallbackLogoHeader: null,
    };

    const { heroPath, revPath } = await resolveAssetPaths();

    try {
      if (heroPath) out.heroRaw = fs.readFileSync(heroPath);
    } catch {}

    try {
      if (revPath) out.revRaw = fs.readFileSync(revPath);
    } catch {}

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
    } catch {}

    return out;
  })();

  return staticAssetsPromise;
}

async function fetchRawRemoteImage(url, client = null) {
  const cleanUrl = resolveValidImageUrl(url);
  if (!cleanUrl) return null;

  const key = `raw|${cleanUrl}`;
  const cached = remoteImageCache.get(key);
  if (cached && Date.now() < cached.expiresAt) return cached.buffer;

  const activeClient = client || lastClientRef;
  let targetUrl = cleanUrl;
  let triedRefresh = false;

  if (isDiscordCdnUrl(cleanUrl) && isDiscordCdnExpired(cleanUrl) && activeClient?.rest) {
    targetUrl = await refreshDiscordAttachmentUrl(activeClient, cleanUrl);
    triedRefresh = true;
  }

  let buffer = await downloadRemoteBuffer(targetUrl);

  if (!buffer && !triedRefresh && isDiscordCdnUrl(cleanUrl) && activeClient?.rest) {
    const refreshed = await refreshDiscordAttachmentUrl(activeClient, cleanUrl);
    if (refreshed && refreshed !== targetUrl) {
      buffer = await downloadRemoteBuffer(refreshed);
    }
  }

  if (!buffer) {
    console.warn(`[PanelDashboard] Falha ao baixar imagem remota: ${cleanUrl.slice(0, 120)}`);
    return null;
  }

  remoteImageCache.set(key, { buffer, expiresAt: Date.now() + IMAGE_CACHE_TTL_MS });
  if (remoteImageCache.size > 24) {
    const firstKey = remoteImageCache.keys().next().value;
    if (firstKey) remoteImageCache.delete(firstKey);
  }
  return buffer;
}

async function fetchRoundedRemoteImage(url, width, height, radius, blurSigma = 0, client = null) {
  const cleanUrl = resolveValidImageUrl(url);
  if (!cleanUrl) return null;

  const key = `${cleanUrl}|${width}x${height}r${radius}b${blurSigma}`;
  const cached = remoteImageCache.get(key);
  if (cached && Date.now() < cached.expiresAt) return cached.buffer;

  const raw = await fetchRawRemoteImage(cleanUrl, client);
  if (!raw) return null;

  try {
    let pipe = sharp(raw, { failOn: 'none', pages: 1 }).resize(width, height, { fit: 'cover', position: 'center' });
    if (blurSigma > 0) pipe = pipe.blur(blurSigma);
    const processed = await pipe.png({ compressionLevel: 1 }).toBuffer();
    const buffer = radius > 0 ? await makeRoundedBuffer(processed, width, height, radius) : processed;
    remoteImageCache.set(key, { buffer, expiresAt: Date.now() + IMAGE_CACHE_TTL_MS });
    if (remoteImageCache.size > 24) {
      const firstKey = remoteImageCache.keys().next().value;
      if (firstKey) remoteImageCache.delete(firstKey);
    }
    return buffer;
  } catch {
    return null;
  }
}

async function resolveHeroLayers(assets, dashTheme, client = null) {
  const isCustom = Boolean(dashTheme.heroImageUrl);
  const cacheKey = `${dashTheme.heroImageUrl || `local:${dashTheme.accentColor}`}|${dashTheme.effect}`;
  const cached = heroCustomCache.get(cacheKey);
  if (cached && Date.now() < cached.expiresAt) return cached.layers;

  let sourceBuf = null;
  let usingLocal = false;
  if (isCustom) {
    sourceBuf = await fetchRawRemoteImage(dashTheme.heroImageUrl, client);
  }
  if (!sourceBuf && assets.heroRaw) {
    sourceBuf = assets.heroRaw;
    usingLocal = true;
  }
  if (!sourceBuf) return { heroBg: null, heroDockBlur: null };

  try {
    const layers = await buildHeroAndDockFromBuffer(sourceBuf, dashTheme, usingLocal);
    heroCustomCache.set(cacheKey, { layers, expiresAt: Date.now() + IMAGE_CACHE_TTL_MS });
    if (heroCustomCache.size > 6) {
      const firstKey = heroCustomCache.keys().next().value;
      if (firstKey) heroCustomCache.delete(firstKey);
    }
    return layers;
  } catch {
    return { heroBg: null, heroDockBlur: null };
  }
}

async function resolveRevenue3dBuffer(assets, dashTheme, client = null) {
  const rawUrl = String(dashTheme.revenueImageUrl || '').trim();
  if (rawUrl.toUpperCase() === 'OFF') return null;

  if (rawUrl && resolveValidImageUrl(rawUrl)) {
    return fetchRoundedRemoteImage(rawUrl, REV_IMG_RECT.w, REV_IMG_RECT.h, REV_IMG_RECT.r, 0, client);
  }

  if (!assets.revRaw) return null;

  const cacheKey = `local|${dashTheme.accentColor}`;
  const cached = revTintCache.get(cacheKey);
  if (cached && Date.now() < cached.expiresAt) return cached.buffer;

  try {
    const hsl = hexToHsl(dashTheme.accentColor);
    const isMono = hsl.s < 0.14;
    const hueShift = isMono ? 0 : Math.round(((hsl.h - 205) % 360 + 360) % 360);
    const satMod = isMono ? 0.04 : 1.08;
    const brightMod = isMono ? 0.86 : 1.0;

    const tinted = await sharp(assets.revRaw, { failOn: 'none', pages: 1 })
      .resize(REV_IMG_RECT.w, REV_IMG_RECT.h, { fit: 'cover', position: 'center' })
      .modulate({ hue: hueShift, saturation: satMod, brightness: brightMod })
      .png({ compressionLevel: 1 })
      .toBuffer();

    const rounded = await makeRoundedBuffer(tinted, REV_IMG_RECT.w, REV_IMG_RECT.h, REV_IMG_RECT.r);
    revTintCache.set(cacheKey, { buffer: rounded, expiresAt: Date.now() + IMAGE_CACHE_TTL_MS });
    if (revTintCache.size > 8) {
      const first = revTintCache.keys().next().value;
      if (first) revTintCache.delete(first);
    }
    return rounded;
  } catch {
    return makeRoundedBuffer(assets.revRaw, REV_IMG_RECT.w, REV_IMG_RECT.h, REV_IMG_RECT.r);
  }
}

async function resolveBackdropAndGlass(dashTheme, client = null) {
  const cacheKey = [
    dashTheme.bgColor,
    dashTheme.bgColor2,
    dashTheme.accentColor,
    dashTheme.effect,
    dashTheme.bgImageUrl || 'none',
  ].join('|');

  const cached = backdropGlassCache.get(cacheKey);
  if (cached && Date.now() < cached.expiresAt) return cached.value;

  const isLiquid = dashTheme.effect === 'liquid_glass';
  const showOrbs = isLiquid || dashTheme.effect === 'glow';
  const bgIsLight = isLightHex(dashTheme.bgColor);
  const accIsMono = hexToHsl(dashTheme.accentColor).s < 0.14;

  let backdropBuf = null;
  let hasBgImage = false;

  if (dashTheme.bgImageUrl) {
    const rawBg = await fetchRawRemoteImage(dashTheme.bgImageUrl, client);
    if (rawBg) {
      hasBgImage = true;
      const bgBlur = dashTheme.effect === 'glass' ? 6 : dashTheme.effect === 'glow' ? 3 : 0;
      let pipe = sharp(rawBg, { failOn: 'none', pages: 1 }).resize(W, H, { fit: 'cover', position: 'center' });
      if (bgBlur > 0) pipe = pipe.blur(bgBlur);
      backdropBuf = await pipe.png({ compressionLevel: 1 }).toBuffer();
    }
  }

  if (!backdropBuf) {
    const orbOpacity = accIsMono
      ? isLiquid
        ? '0.16'
        : '0.08'
      : isLiquid
        ? bgIsLight
          ? '0.42'
          : '0.36'
        : '0.18';
    const orb2Color = accIsMono ? '#FFFFFF' : bgIsLight ? '#A855F7' : '#6366F1';
    const orb2Opacity = accIsMono ? (isLiquid ? '0.09' : '0.04') : isLiquid ? '0.28' : '0.10';

    const gradSvg = `
<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <linearGradient id="bgGrad" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="${dashTheme.bgColor}"/>
      <stop offset="52%" stop-color="${dashTheme.bgColor2 || dashTheme.bgColor}"/>
      <stop offset="100%" stop-color="${dashTheme.bgColor}"/>
    </linearGradient>
    <radialGradient id="orbA" cx="76%" cy="14%" r="52%">
      <stop offset="0%" stop-color="${dashTheme.accentColor}" stop-opacity="${orbOpacity}"/>
      <stop offset="55%" stop-color="${dashTheme.accentColor}" stop-opacity="${(Number(orbOpacity) * 0.25).toFixed(2)}"/>
      <stop offset="100%" stop-color="${dashTheme.bgColor}" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="orbB" cx="24%" cy="86%" r="54%">
      <stop offset="0%" stop-color="${orb2Color}" stop-opacity="${orb2Opacity}"/>
      <stop offset="100%" stop-color="${dashTheme.bgColor}" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="vignette" cx="50%" cy="48%" r="68%">
      <stop offset="60%" stop-color="#000000" stop-opacity="0"/>
      <stop offset="100%" stop-color="#000000" stop-opacity="${bgIsLight ? '0.06' : '0.42'}"/>
    </radialGradient>
  </defs>
  <rect x="0" y="0" width="${W}" height="${H}" fill="url(#bgGrad)"/>
  ${showOrbs ? `<rect x="0" y="0" width="${W}" height="${H}" fill="url(#orbA)"/><rect x="0" y="0" width="${W}" height="${H}" fill="url(#orbB)"/>` : ''}
  <rect x="0" y="0" width="${W}" height="${H}" fill="url(#vignette)"/>
</svg>`.trim();
    backdropBuf = await sharp(Buffer.from(gradSvg)).png({ compressionLevel: 1 }).toBuffer();
  }

  let liquidGlassLayer = null;
  if (isLiquid) {
    const cardMaskSvg = Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
        <rect x="0" y="0" width="132" height="${H}" fill="#FFFFFF"/>
        <rect x="924" y="108" width="488" height="266" rx="26" fill="#FFFFFF"/>
        <rect x="924" y="394" width="488" height="190" rx="26" fill="#FFFFFF"/>
        <rect x="158" y="606" width="1254" height="326" rx="26" fill="#FFFFFF"/>
      </svg>`
    );

    liquidGlassLayer = await sharp(backdropBuf)
      .blur(26)
      .modulate({
        saturation: accIsMono ? 1.05 : 1.45,
        brightness: bgIsLight ? 1.07 : 1.15,
      })
      .ensureAlpha()
      .composite([{ input: cardMaskSvg, blend: 'dest-in' }])
      .png({ compressionLevel: 1 })
      .toBuffer();
  }

  const value = { backdropBuf, hasBgImage, liquidGlassLayer };
  backdropGlassCache.set(cacheKey, { value, expiresAt: Date.now() + IMAGE_CACHE_TTL_MS });
  if (backdropGlassCache.size > 6) {
    const firstKey = backdropGlassCache.keys().next().value;
    if (firstKey) backdropGlassCache.delete(firstKey);
  }
  return value;
}

// -------------------- METADADOS DO SERVIDOR --------------------

function extractGuildMeta(guild = null) {
  if (guild && typeof guild === 'object') {
    if (guild.client?.rest) {
      lastClientRef = guild.client;
    }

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

// -------------------- ÍCONES & CURVAS --------------------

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
    palette: `<circle cx="12" cy="12" r="9" fill="${fillTint}" stroke="${color}" stroke-width="${strokeWidth}"/><circle cx="9" cy="10" r="1.3" fill="${color}"/><circle cx="12.5" cy="8.5" r="1.3" fill="${color}"/><circle cx="15.5" cy="10.5" r="1.3" fill="${color}"/><circle cx="14.5" cy="14.5" r="1.6" fill="${color}"/>`,
    clock: `<circle cx="12" cy="12" r="9" fill="${fillTint}" stroke="${color}" stroke-width="${strokeWidth}"/><path d="M12 7.5v4.8l3.2 1.8" fill="none" stroke="${color}" stroke-width="${strokeWidth}" stroke-linecap="round"/>`,
  };
  return map[icon] || map.home;
}

function renderIconSvg(icon, x, y, color, scale = 1, fillTint = 'none') {
  return `<g transform="translate(${x}, ${y}) scale(${scale})">${getIconPaths(icon, color, '1.9', fillTint)}</g>`;
}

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
    if (slopes[i - 1] * slopes[i] <= 0) m[i] = 0;
    else m[i] = (slopes[i - 1] + slopes[i]) / 2;
  }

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

function buildSparklineSvg(values, x, y, width, height, strokeColor) {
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

// -------------------- CONSULTAS DO BANCO --------------------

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

  let deltaMain = pluralize(currCount, 'venda', 'vendas');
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
        subtitle: 'Clique em E-commerce para criar sua vitrine',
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
        subtitle: 'Entrega instantânea, QR Code e Logs',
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
    return { p: full || p, vars, sold, minPrice, hasFixedUnlimited, totalAvail };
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
      bannerUrl: resolveValidImageUrl(item.p.banner_url) || resolveValidImageUrl(item.p.preview_url) || null,
      title: item.p.name,
      subtitle: `${pluralize(item.vars.length, 'variação', 'variações')} • ${isPublished ? stockBadge : 'Rascunho'}`,
      col1: pluralize(item.sold, 'venda', 'vendas'),
      col2: item.minPrice ? theme.formatCurrency(item.minPrice) : 'Sem preço',
      statusLabel,
      statusTone,
      trend,
    };
  });

  if (rows.length === 1) {
    const lastOrder = db
      .prepare(
        `SELECT o.order_id, o.amount_net_cents, o.gateway, p.name AS product_name, p.banner_url, p.preview_url
         FROM orders o
         LEFT JOIN products p ON p.id = o.product_id
         WHERE o.status IN ('PAID', 'DELIVERED')
         ORDER BY o.paid_at DESC
         LIMIT 1`
      )
      .get();

    if (lastOrder) {
      const gwShort = shortGatewayName(lastOrder.gateway ? gatewayManager.getGatewayLabel(lastOrder.gateway) : 'Pix');
      rows.push({
        tag: 'PED',
        icon: 'bank',
        bannerUrl: resolveValidImageUrl(lastOrder.banner_url) || resolveValidImageUrl(lastOrder.preview_url) || null,
        title: `Último Pedido • ${lastOrder.product_name || lastOrder.order_id}`,
        subtitle: `${lastOrder.order_id} • Via ${gwShort}`,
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
        subtitle: `${pluralize(activeCoupons, 'cupom ativo', 'cupons ativos')} • Entrega imediata`,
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

// -------------------- DADOS & WIDGETS ADAPTADOS POR ÁREA --------------------

function collectDashboardData(rawTab = 'home', options = {}) {
  const tab = TABS.some((t) => t.key === rawTab) ? rawTab : 'home';
  const db = getDb();
  const dashTheme = getDashboardTheme();
  const isMono = hexToHsl(dashTheme.accentColor).s < 0.14;
  const kpiC1 = dashTheme.accentColor;
  const kpiC2 = isMono ? '#D4D4D8' : '#818CF8';
  const kpiC3 = isMono ? '#A1A1AA' : '#22C55E';
  const kpiC4 = isMono ? '#E4E4E7' : '#60A5FA';

  const guildMeta = extractGuildMeta(options.guild || null);
  const serverName = guildMeta.name;
  const tabDef = TABS.find((t) => t.key === tab) || TABS[0];

  const activeGw = gatewayManager.getActiveGatewayName();
  const activeLabel = gatewayManager.getGatewayLabel(activeGw) || activeGw;
  const activeShort = shortGatewayName(activeLabel);
  const rawFallback = gatewayManager.getFallbackGatewayName();
  const fallbackGw = rawFallback && rawFallback !== activeGw ? rawFallback : '';
  const fallbackShort = fallbackGw ? shortGatewayName(gatewayManager.getGatewayLabel(fallbackGw)) : 'Desativado';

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
  let headerPill = `${activeShort} • Ativo`;
  let heroLine1 = 'Central de Vendas';
  let heroLine2 = '& Automação Pix';
  let heroBadge = `${activeShort} • Ativo`;
  let kpis = [
    { value: formatCompactMoney(today.total), label: 'Hoje', icon: 'money', color: kpiC1 },
    { value: String(today.cnt || 0), label: 'Pedidos', icon: 'orders', color: kpiC2 },
    { value: String(productsCnt || 0), label: 'Produtos', icon: 'box', color: kpiC3 },
    { value: String(openTickets || 0), label: 'Tickets', icon: 'tickets', color: kpiC4 },
  ];

  let rightTop = {
    type: 'chart',
    title: 'Vendas ao Vivo (7d)',
    labels: series7d.labels,
    primary: series7d.primary,
    secondary: series7d.secondary,
  };

  let rightMid = {
    type: 'revenue',
    icon: 'money',
    label: 'Faturamento 30 Dias',
    value: formatCompactMoney(monthly.currTotal),
    deltaMain: monthly.deltaMain,
    deltaSub: monthly.deltaSub,
    positive: monthly.positive,
  };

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
    heroLine2 = '& Estoque Ativo';
    heroBadge = pluralize(prodStats.pub || 0, 'Vitrine Online', 'Vitrines Online');
    kpis = [
      { value: String(prodStats.total || 0), label: 'Produtos', icon: 'box', color: kpiC1 },
      { value: String(varCnt || 0), label: 'Variações', icon: 'ecommerce', color: kpiC2 },
      { value: String(stockAvail || 0), label: 'Estoque', icon: 'orders', color: kpiC3 },
      { value: String(couponStats.active || 0), label: 'Cupons', icon: 'money', color: kpiC4 },
    ];
    rightMid = {
      type: 'revenue',
      icon: 'money',
      label: 'Receita da Loja (30d)',
      value: formatCompactMoney(monthly.currTotal),
      deltaMain: pluralize(couponStats.uses || 0, 'uso', 'usos'),
      deltaSub: 'de cupons aplicados',
      positive: true,
    };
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
    heroBadge = `Principal: ${activeShort}`;
    kpis = [
      { value: `${configuredCnt}/${list.length}`, label: 'Ativos', icon: 'bank', color: kpiC3 },
      { value: fallbackGw ? 'ON' : 'OFF', label: 'Fallback', icon: 'pulse', color: kpiC1 },
      { value: String(paidCnt || 0), label: 'Aprovados', icon: 'orders', color: kpiC2 },
      { value: 'AES-256', label: 'Cofre', icon: 'mod', color: kpiC4 },
    ];
    rightTop.title = 'Entradas Pix (7d)';
    const lastGwShort = lastPaid ? shortGatewayName(gatewayManager.getGatewayLabel(lastPaid.gateway)) : fallbackShort;
    rightMid = {
      type: 'revenue',
      icon: 'bank',
      label: lastPaid ? 'Último Pix Aprovado' : 'Gateway Principal',
      value: lastPaid ? formatCompactMoney(lastPaid.amount_net_cents) : activeShort,
      deltaMain: lastPaid ? 'Confirmado' : 'Pronto',
      deltaSub: lastPaid ? `via ${lastGwShort}` : `• Plano B: ${fallbackShort}`,
      positive: true,
    };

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
          subtitle: `Função: ${role} • Webhook ativo`,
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
        : { start: '10:00', end: '20:00', enabled: false, blockOutside: false, announceEnabled: false, weekend: 'Indefinido' };

    heroLine1 = 'Central de Suporte';
    heroLine2 = '& Expediente Auto';
    heroBadge = `${hoursCfg.start} às ${hoursCfg.end} BRT`;
    kpis = [
      { value: String(openTickets || 0), label: 'Abertos', icon: 'tickets', color: kpiC1 },
      { value: String(claimedCnt || 0), label: 'Atendendo', icon: 'pulse', color: kpiC2 },
      { value: String(closedCnt || 0), label: 'Fechados', icon: 'orders', color: kpiC3 },
      { value: ratingStats.cnt ? `${Number(ratingStats.avg).toFixed(1)}/5` : '--', label: 'Nota', icon: 'status', color: kpiC4 },
    ];

    const totalTkt = Math.max(1, openTickets + closedCnt);
    rightTop = {
      type: 'bars',
      title: 'Resumo de Atendimento',
      badge: ratingStats.cnt ? `${Number(ratingStats.avg).toFixed(1)} / 5` : 'Sem notas',
      items: [
        { label: 'Tickets Fechados', value: String(closedCnt || 0), pct: (closedCnt / totalTkt) * 100, color: '#22C55E' },
        { label: 'Em Atendimento', value: String(claimedCnt || 0), pct: (claimedCnt / totalTkt) * 100, color: kpiC1 },
        { label: 'Aguardando Staff', value: String(Math.max(0, openTickets - claimedCnt)), pct: (Math.max(0, openTickets - claimedCnt) / totalTkt) * 100, color: kpiC2 },
        { label: 'Avaliações Recebidas', value: String(ratingStats.cnt || 0), pct: Math.min(100, (ratingStats.cnt || 0) * 10), color: kpiC4 },
      ],
    };

    rightMid = {
      type: 'info',
      icon: 'clock',
      label: 'Expediente & Avisos',
      value: `${hoursCfg.start} — ${hoursCfg.end}`,
      rows: [
        { k: 'Fora do horário', v: hoursCfg.blockOutside ? 'Bloqueado' : 'Permitido', tone: hoursCfg.blockOutside ? 'danger' : 'success' },
        { k: 'Avisos automáticos', v: hoursCfg.announceEnabled ? 'Ligado' : 'Desligado', tone: hoursCfg.announceEnabled ? 'success' : 'info' },
      ],
    };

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
              icon: 'clock',
              bannerUrl: null,
              title: `Expediente ${hoursCfg.start} às ${hoursCfg.end}`,
              subtitle: `Finais de semana: ${hoursCfg.weekend || 'Indefinido'}`,
              col1: hoursCfg.enabled ? 'Na Embed' : 'Oculto',
              col2: hoursCfg.blockOutside ? 'Restrito' : 'Livre',
              statusLabel: 'Ativo',
              statusTone: 'success',
              trend: [4, 5, 5, 6, 6, 7],
            },
            {
              tag: 'HTML',
              icon: 'status',
              bannerUrl: null,
              title: 'Transcripts Automáticos',
              subtitle: 'Registro completo salvo em HTML',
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
      { value: String(medCnt || 0), label: 'Casos MED', icon: 'pulse', color: kpiC1 },
      { value: String(usersCnt || 0), label: 'Contas', icon: 'orders', color: kpiC3 },
      { value: String(highRiskCnt || 0), label: 'Alto Risco', icon: 'status', color: kpiC2 },
    ];

    const safeBase = Math.max(1, usersCnt);
    rightTop = {
      type: 'bars',
      title: 'Radar Antifraude',
      badge: 'Proteção 24/7',
      items: [
        { label: 'Perfis Monitorados', value: String(usersCnt || 0), pct: Math.min(100, 35 + usersCnt * 3), color: '#22C55E' },
        { label: 'Contas em Blacklist', value: String(blCnt || 0), pct: Math.min(100, (blCnt / safeBase) * 100 + (blCnt > 0 ? 15 : 0)), color: '#F87171' },
        { label: 'Sinais de Alto Risco', value: String(highRiskCnt || 0), pct: Math.min(100, (highRiskCnt / safeBase) * 100 + (highRiskCnt > 0 ? 15 : 0)), color: kpiC2 },
        { label: 'Dossiês MED Salvos', value: String(medCnt || 0), pct: Math.min(100, medCnt * 20), color: kpiC1 },
      ],
    };

    rightMid = {
      type: 'info',
      icon: 'mod',
      label: 'Defesa & Cruzamento',
      value: pluralize(usersCnt || 0, 'perfil', 'perfis'),
      rows: [
        { k: 'Bloqueio automático', v: 'Discord ID + CPF + E-mail', tone: 'success' },
        { k: 'Dossiês de prova MED', v: `${pluralize(medCnt || 0, 'caso', 'casos')} (SHA-256)`, tone: 'info' },
      ],
    };

    tableTitle = 'Módulos de Segurança';
    tableFilter = 'Ativo';
    tableCols = ['Módulo', 'Registros', 'Cobertura', 'Status', 'Tendência'];
    tableRows = [
      {
        tag: 'BL',
        icon: 'mod',
        bannerUrl: null,
        title: 'Blacklist & Cruzamento',
        subtitle: 'Bloqueio por Discord ID, CPF e E-mail',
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
        subtitle: 'Provas de entrega + Hash SHA-256',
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
      { value: formatCompactMoney(today.total), label: 'Hoje', icon: 'money', color: kpiC1 },
      { value: formatCompactMoney(rev7.t), label: '7 Dias', icon: 'status', color: kpiC2 },
      { value: `${dbSizeKb}KB`, label: 'SQLite', icon: 'box', color: kpiC3 },
      { value: String(backupsCnt), label: 'Backups', icon: 'mod', color: kpiC4 },
    ];
    rightMid = {
      type: 'revenue',
      icon: 'money',
      label: 'Faturamento Total',
      value: formatCompactMoney(revAll.t),
      deltaMain: String(revAll.c || 0),
      deltaSub: 'pedidos entregues',
      positive: true,
    };
    tableTitle = 'Infraestrutura & Volume';
    tableFilter = 'Online';
    tableCols = ['Recurso', 'Uso Atual', 'Local', 'Status', 'Tendência'];
    tableRows = [
      {
        tag: 'DB',
        icon: 'status',
        bannerUrl: null,
        title: 'Banco SQLite (WAL Mode)',
        subtitle: 'Transações seguras e backups auto',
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

    const logDefs = [
      { key: 'cart_category_id', label: 'Cat. Carrinhos' },
      { key: 'ticket_category_id', label: 'Cat. Tickets' },
      { key: 'log_sales_channel_id', label: 'Log Vendas' },
      { key: 'log_stock_channel_id', label: 'Log Estoque' },
      { key: 'log_tickets_channel_id', label: 'Log Tickets' },
      { key: 'log_security_channel_id', label: 'Antifraude' },
      { key: 'log_med_channel_id', label: 'Defesa MED' },
      { key: 'log_ratings_channel_id', label: 'Avaliações' },
    ];
    const checklist = logDefs.map((d) => ({
      label: d.label,
      ok: Boolean(getSetting(d.key, '')),
    }));
    const configuredLogs = checklist.filter((c) => c.ok).length;
    const staffCnt = getSettingJson('staff_role_ids', []).length;
    const adminCnt = getSettingJson('admin_role_ids', []).length;
    const adminDesc = adminCnt > 0 ? pluralize(adminCnt, 'cargo Admin', 'cargos Admin') : 'Permissão Admin';

    heroLine1 = 'Regras da Loja';
    heroLine2 = '& Canais de Logs';
    heroBadge = `E-mail Pix: ${requireEmail ? 'ON' : 'OFF'}`;
    kpis = [
      { value: `${pixExp} min`, label: 'Exp. Pix', icon: 'clock', color: kpiC1 },
      { value: `${cartClose} min`, label: 'Carrinho', icon: 'orders', color: kpiC2 },
      { value: `${configuredLogs}/8`, label: 'Canais', icon: 'config', color: kpiC3 },
      { value: `${staffCnt}/${adminCnt}`, label: 'Cargos', icon: 'mod', color: kpiC4 },
    ];

    rightTop = {
      type: 'checklist',
      title: 'Mapa de Canais & Logs',
      badge: `${configuredLogs}/8 ativos`,
      items: checklist,
    };

    rightMid = {
      type: 'info',
      icon: 'config',
      label: 'Tempos & Políticas',
      value: `${configuredLogs} / 8 Canais`,
      rows: [
        { k: 'Conta mínima', v: `${minAge} dia(s) • E-mail ${requireEmail ? 'ON' : 'OFF'}`, tone: 'success' },
        { k: 'Inatividade Ticket', v: `${idleHours}h • Fecha carrinho ${cartClose}m`, tone: 'info' },
      ],
    };

    tableTitle = 'Resumo das Configurações';
    tableFilter = 'Aplicado';
    tableCols = ['Área', 'Valor Atual', 'Política', 'Status', 'Tendência'];
    tableRows = [
      {
        tag: 'PIX',
        icon: 'config',
        bannerUrl: null,
        title: 'Checkout & Antifraude',
        subtitle: `Expiração ${pixExp}m • Pós-entrega ${cartClose}m`,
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
        subtitle: `${pluralize(staffCnt, 'cargo Staff', 'cargos Staff')} • ${adminDesc}`,
        col1: `${configuredLogs}/8 canais`,
        col2: 'Restrito',
        statusLabel: configuredLogs >= 6 ? 'Completo' : 'Parcial',
        statusTone: configuredLogs >= 6 ? 'success' : 'info',
        trend: [3, 4, 5, 6, 6, 7],
      },
    ];
  } else if (tab === 'customizar') {
    let displayMode = 'Container V2';
    let pubOn = false;
    let qrLogoOn = true;
    let fbOn = true;
    let colorsCount = 0;

    try {
      const cust = require('../modules/customizerService');
      if (typeof cust.getProductDisplayMode === 'function') {
        displayMode = cust.getProductDisplayMode() === 'CLASSIC' ? 'Embed Clássico' : 'Container V2';
      }
      if (typeof cust.getPublicPurchaseLogConfig === 'function') {
        pubOn = Boolean(cust.getPublicPurchaseLogConfig().enabled);
      }
      if (typeof cust.getQrBrandConfig === 'function') {
        qrLogoOn = Boolean(cust.getQrBrandConfig().logoEnabled);
      }
      if (typeof cust.getFeedbackDmConfig === 'function') {
        fbOn = Boolean(cust.getFeedbackDmConfig().enabled);
      }
      if (typeof cust.getCustomColorMap === 'function') {
        colorsCount = Object.keys(cust.getCustomColorMap() || {}).length;
      }
    } catch {}

    const effectLabels = {
      clean: 'Limpo',
      glow: 'Gradiente',
      glass: 'Vidro',
      liquid_glass: 'Liquid iOS',
    };

    heroLine1 = 'Identidade Visual';
    heroLine2 = '& Tema do Painel';
    heroBadge = `Modo: ${displayMode}`;
    kpis = [
      { value: displayMode === 'Container V2' ? 'V2' : 'Classic', label: 'Vitrine', icon: 'customizar', color: kpiC1 },
      { value: `${Math.round(dashTheme.cardOpacity * 100)}%`, label: 'Opacidade', icon: 'palette', color: kpiC2 },
      { value: effectLabels[dashTheme.effect] || 'Gradiente', label: 'Efeito', icon: 'pulse', color: kpiC3 },
      { value: pubOn ? 'ON' : 'OFF', label: 'Entregas', icon: 'status', color: kpiC4 },
    ];

    rightTop = {
      type: 'palette',
      title: 'Tema da Dashboard',
      badge: `${Math.round(dashTheme.cardOpacity * 100)}% • ${effectLabels[dashTheme.effect] || 'Gradiente'}`,
      swatches: [
        { label: 'Fundo', hex: dashTheme.bgColor },
        { label: 'Sidebar', hex: dashTheme.sidebarColor },
        { label: 'Cards', hex: dashTheme.cardColor },
        { label: 'Destaque', hex: dashTheme.accentColor },
      ],
      bgMode: dashTheme.bgImageUrl ? 'Imagem URL' : dashTheme.bgColor !== dashTheme.bgColor2 ? 'Gradiente' : 'Cor Sólida',
      heroMode: dashTheme.heroImageUrl ? 'Imagem URL' : 'Arte Padrão',
    };

    rightMid = {
      type: 'info',
      icon: 'palette',
      label: 'Identidade Sincronizada',
      value: serverName,
      rows: [
        { k: 'Cores de Embeds', v: `${colorsCount} área(s) • QR Logo ${qrLogoOn ? 'ON' : 'OFF'}`, tone: 'info' },
        { k: 'Feedback DM / Entregas', v: `DM ${fbOn ? 'ON' : 'OFF'} • Log ${pubOn ? 'ON' : 'OFF'}`, tone: pubOn ? 'success' : 'info' },
      ],
    };

    tableTitle = 'Módulos Visuais';
    tableFilter = 'Tempo real';
    tableCols = ['Módulo', 'Formato', 'Sincronia', 'Status', 'Tendência'];
    tableRows = [
      {
        tag: 'UI',
        icon: 'customizar',
        bannerUrl: null,
        title: 'Layout das Vitrines',
        subtitle: 'Container V2 ou Embed Clássico',
        col1: displayMode === 'Container V2' ? 'Container V2' : 'Clássico',
        col2: 'Auto',
        statusLabel: 'Ativo',
        statusTone: 'success',
        trend: [4, 5, 6, 7, 7, 9],
      },
      {
        tag: 'DASH',
        icon: 'palette',
        bannerUrl: null,
        title: 'Visual da Dashboard',
        subtitle: `Cores, fundo URL, ${Math.round(dashTheme.cardOpacity * 100)}% e ${effectLabels[dashTheme.effect] || 'Gradiente'}`,
        col1: dashTheme.bgImageUrl ? 'Img URL' : 'Gradiente',
        col2: effectLabels[dashTheme.effect] || 'Gradiente',
        statusLabel: 'Editável',
        statusTone: 'info',
        trend: [3, 5, 5, 7, 8, 9],
      },
    ];
  } else if (tab === 'test') {
    const blCnt = db.prepare('SELECT COUNT(*) AS cnt FROM blacklist').get().cnt;
    const medCnt = db.prepare('SELECT COUNT(*) AS cnt FROM med_cases').get().cnt;

    heroLine1 = 'Laboratório';
    heroLine2 = '& Testes Rápidos';
    heroBadge = 'Ambiente Controlado';
    kpis = [
      { value: cleanSvgText(activeShort, 10), label: 'Gateway', icon: 'bank', color: kpiC1 },
      { value: String(blCnt || 0), label: 'Blacklist', icon: 'mod', color: kpiC2 },
      { value: String(medCnt || 0), label: 'MEDs', icon: 'pulse', color: kpiC3 },
      { value: BOT_VERSION, label: 'Build', icon: 'test', color: kpiC4 },
    ];

    rightTop = {
      type: 'checklist',
      title: 'Diagnóstico do Ambiente',
      badge: '100% Online',
      items: [
        { label: `Gateway ${activeShort}`, ok: true },
        { label: 'SQLite WAL', ok: true },
        { label: 'Render Sharp', ok: true },
        { label: 'Cache RAM', ok: true },
        { label: 'Logs & Dossiê', ok: true },
        { label: 'Antifraude', ok: true },
        { label: 'Webhook HTTP', ok: true },
        { label: 'Delivery Auto', ok: true },
      ],
    };

    rightMid = {
      type: 'info',
      icon: 'test',
      label: 'Simulador Seguro',
      value: 'Pronto p/ Teste',
      rows: [
        { k: 'Gateway ativo', v: activeShort, tone: 'success' },
        { k: 'Impacto financeiro', v: 'Zero cobrança real', tone: 'info' },
      ],
    };

    tableTitle = 'Rotinas de Teste';
    tableFilter = 'Seguro';
    tableCols = ['Simulação', 'Escopo', 'Impacto', 'Status', 'Tendência'];
    tableRows = [
      {
        tag: 'PIX',
        icon: 'test',
        bannerUrl: null,
        title: 'Simulação de Pagamento',
        subtitle: 'Valida carrinho, DM, cargo e Log',
        col1: activeShort,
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
        subtitle: 'Verifica bloqueios e rotas HTTP',
        col1: 'Railway',
        col2: 'Instant.',
        statusLabel: 'Pronto',
        statusTone: 'success',
        trend: [3, 5, 5, 6, 7, 8],
      },
    ];
  }

  if (options.subtitle) heroLine1 = options.subtitle;
  if (options.heroLine2) heroLine2 = options.heroLine2;
  if (options.badge) heroBadge = options.badge;
  if (Array.isArray(options.kpis) && options.kpis.length > 0) kpis = options.kpis;
  if (options.rightTop) rightTop = options.rightTop;
  if (options.rightMid) rightMid = options.rightMid;
  if (options.highlightLabel && rightMid.type === 'revenue') rightMid.label = options.highlightLabel;
  if (options.highlightValue && rightMid.type === 'revenue') rightMid.value = options.highlightValue;
  if (options.highlightDelta && rightMid.type === 'revenue') {
    rightMid.deltaMain = options.highlightDelta;
    rightMid.deltaSub = '';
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
    dashTheme,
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
    rightTop,
    rightMid,
    tableTitle,
    tableFilter,
    tableCols,
    tableRows: tableRows.slice(0, 2),
  };
}

// -------------------- SVG CAMADA CARDS (PROFUNDIDADE + LIQUID GLASS) --------------------

function buildCardsLayerSvg(dashTheme, pal, flags = {}) {
  const { hasBgImage, hasHeroBg, showRevenue3d, hasRevenue3d } = flags;
  const isLiquid = dashTheme.effect === 'liquid_glass';

  const effectiveCardAlpha = isLiquid ? Math.min(dashTheme.cardOpacity, 0.54) : dashTheme.cardOpacity;
  const cardTopFill = hexToRgba(dashTheme.cardColor, Math.min(1, effectiveCardAlpha + 0.04));
  const cardBotFill = hexToRgba(dashTheme.cardColor, Math.max(0.28, effectiveCardAlpha - 0.06));

  const sidebarAlpha = isLiquid
    ? Math.min(dashTheme.cardOpacity + 0.06, 0.62)
    : hasBgImage
      ? Math.min(0.92, dashTheme.cardOpacity + 0.08)
      : 1;
  const sidebarFill = hexToRgba(dashTheme.sidebarColor, sidebarAlpha);

  const glassSheenCards = isLiquid
    ? `
      <rect x="924" y="108" width="488" height="266" rx="26" fill="url(#iosGlassSheen)"/>
      <rect x="924" y="394" width="488" height="190" rx="26" fill="url(#iosGlassSheen)"/>
      <rect x="158" y="606" width="1254" height="326" rx="26" fill="url(#iosGlassSheen)"/>
      <rect x="0" y="0" width="132" height="${H}" fill="url(#iosSidebarSheen)"/>
      <rect x="925" y="109" width="486" height="264" rx="25" fill="none" stroke="url(#iosSpecularRim)" stroke-width="1.3"/>
      <rect x="925" y="395" width="486" height="188" rx="25" fill="none" stroke="url(#iosSpecularRim)" stroke-width="1.3"/>
      <rect x="159" y="607" width="1252" height="324" rx="25" fill="none" stroke="url(#iosSpecularRim)" stroke-width="1.3"/>
    `
    : `
      <rect x="924" y="108" width="488" height="266" rx="26" fill="url(#softCardDepth)"/>
      <rect x="924" y="394" width="488" height="190" rx="26" fill="url(#softCardDepth)"/>
      <rect x="158" y="606" width="1254" height="326" rx="26" fill="url(#softCardDepth)"/>
    `;

  return `
<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"
     shape-rendering="geometricPrecision">
  <defs>
    <linearGradient id="cardGrad" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="${cardTopFill}"/>
      <stop offset="100%" stop-color="${cardBotFill}"/>
    </linearGradient>

    <linearGradient id="softCardDepth" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="${pal.cardIsLight ? '0.18' : '0.035'}"/>
      <stop offset="48%" stop-color="#FFFFFF" stop-opacity="0"/>
      <stop offset="100%" stop-color="#000000" stop-opacity="${pal.cardIsLight ? '0.03' : '0.18'}"/>
    </linearGradient>

    <linearGradient id="iosGlassSheen" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="${pal.cardIsLight ? '0.45' : '0.20'}"/>
      <stop offset="42%" stop-color="#FFFFFF" stop-opacity="${pal.cardIsLight ? '0.08' : '0.03'}"/>
      <stop offset="100%" stop-color="#FFFFFF" stop-opacity="${pal.cardIsLight ? '0.24' : '0.10'}"/>
    </linearGradient>

    <linearGradient id="iosSidebarSheen" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="${pal.sidebarIsLight ? '0.32' : '0.12'}"/>
      <stop offset="100%" stop-color="#FFFFFF" stop-opacity="0.02"/>
    </linearGradient>

    <linearGradient id="iosSpecularRim" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="${pal.cardIsLight ? '0.85' : '0.44'}"/>
      <stop offset="35%" stop-color="#FFFFFF" stop-opacity="${pal.cardIsLight ? '0.25' : '0.10'}"/>
      <stop offset="70%" stop-color="#FFFFFF" stop-opacity="0.03"/>
      <stop offset="100%" stop-color="#FFFFFF" stop-opacity="${pal.cardIsLight ? '0.50' : '0.22'}"/>
    </linearGradient>

    <linearGradient id="heroFallbackBg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#111114"/>
      <stop offset="100%" stop-color="#050506"/>
    </linearGradient>

    <radialGradient id="heroFallbackGlow" cx="78%" cy="44%" r="55%">
      <stop offset="0%" stop-color="${pal.heroAccent}" stop-opacity="${pal.isMonochrome ? '0.18' : '0.40'}"/>
      <stop offset="100%" stop-color="#050506" stop-opacity="0"/>
    </radialGradient>

    <radialGradient id="revFallbackGlow" cx="50%" cy="45%" r="55%">
      <stop offset="0%" stop-color="${pal.accentOnCard}" stop-opacity="${pal.isMonochrome ? '0.14' : '0.28'}"/>
      <stop offset="100%" stop-color="${dashTheme.cardColor}" stop-opacity="0"/>
    </radialGradient>
  </defs>

  ${hasBgImage ? `<rect x="0" y="0" width="${W}" height="${H}" fill="${hexToRgba(dashTheme.bgColor, isLiquid ? 0.34 : 0.48)}"/>` : ''}

  <rect x="0" y="0" width="132" height="${H}" fill="${sidebarFill}"/>

  <rect x="${HERO_RECT.x}" y="${HERO_RECT.y}" width="${HERO_RECT.w}" height="${HERO_RECT.h}" rx="${HERO_RECT.r}" fill="url(#heroFallbackBg)"/>
  ${hasHeroBg ? '' : `<rect x="${HERO_RECT.x}" y="${HERO_RECT.y}" width="${HERO_RECT.w}" height="${HERO_RECT.h}" rx="${HERO_RECT.r}" fill="url(#heroFallbackGlow)"/>`}

  <rect x="924" y="108" width="488" height="266" rx="26" fill="url(#cardGrad)"/>
  <rect x="924" y="394" width="488" height="190" rx="26" fill="url(#cardGrad)"/>
  <rect x="158" y="606" width="1254" height="326" rx="26" fill="url(#cardGrad)"/>

  ${glassSheenCards}

  ${
    showRevenue3d && !hasRevenue3d && String(dashTheme.revenueImageUrl || '').toUpperCase() !== 'OFF'
      ? `
        <rect x="${REV_IMG_RECT.x}" y="${REV_IMG_RECT.y}" width="${REV_IMG_RECT.w}" height="${REV_IMG_RECT.h}" rx="${REV_IMG_RECT.r}" fill="${pal.cardChipBg}"/>
        <rect x="${REV_IMG_RECT.x}" y="${REV_IMG_RECT.y}" width="${REV_IMG_RECT.w}" height="${REV_IMG_RECT.h}" rx="${REV_IMG_RECT.r}" fill="url(#revFallbackGlow)"/>
      `
      : ''
  }
</svg>
  `.trim();
}

// -------------------- WIDGETS DIREITOS (CONTRASTE ADAPTATIVO) --------------------

function buildRightTopWidgetSvg(widget, pal) {
  const accent = pal.accentOnCard;

  if (!widget || widget.type === 'chart') {
    const chartX = 998;
    const chartY = 180;
    const chartW = 386;
    const chartH = 138;
    const chartBottom = chartY + chartH;

    const rawPrimary =
      Array.isArray(widget?.primary) && widget.primary.length >= 2
        ? widget.primary
        : [0, 0, 0, 0, 0, 0, 0];
    const rawSecondary =
      Array.isArray(widget?.secondary) && widget.secondary.length === rawPrimary.length
        ? widget.secondary
        : rawPrimary.map(() => 0);

    const realMax = Math.max(...rawPrimary, 0);
    const allZero = realMax <= 0;
    const axis = computeAxisScale(realMax);

    const displayPrimary = allZero ? [400, 950, 720, 1450, 1180, 1850, 1520] : rawPrimary;
    const secMax = Math.max(...rawSecondary, 1);
    const displaySecondary = allZero
      ? [250, 560, 490, 820, 740, 1120, 960]
      : rawSecondary.map((cnt) => (cnt / secMax) * axis.maxCents * 0.48);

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
    const badgeW = 98;
    const badgeX = clamp(peakPt.x - badgeW / 2, chartX - 4, chartX + chartW - badgeW + 6);
    const badgeY = clamp(peakPt.y - 42, chartY - 12, chartBottom - 44);

    const yTicksSvg = axis.ticks
      .map((tickCents, i) => {
        const ratio = 1 - i / 3;
        const ty = chartBottom - ratio * (chartH - 12);
        return `
          <line x1="${chartX}" y1="${ty.toFixed(1)}" x2="${chartX + chartW}" y2="${ty.toFixed(1)}"
                stroke="${pal.chartGrid}" stroke-width="1"/>
          <text x="${chartX - 12}" y="${(ty + 4).toFixed(1)}" text-anchor="end" fill="${pal.cardMuted}" font-size="12.5" font-weight="600"
                font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
            ${cleanSvgText(formatAxisLabel(tickCents), 10)}
          </text>
        `;
      })
      .join('');

    const xLabelsSvg = (widget?.labels || PT_DAYS)
      .map((lbl, idx) => {
        const lx = chartX + idx * stepX;
        const isPeak = idx === peakIdx;
        return `
          <text x="${lx.toFixed(1)}" y="${chartBottom + 28}" text-anchor="middle" fill="${isPeak ? pal.cardTitle : pal.cardMuted}"
                font-size="12.5" font-weight="${isPeak ? '700' : '600'}"
                font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
            ${cleanSvgText(lbl, 5)}
          </text>
        `;
      })
      .join('');

    return `
      <circle cx="954" cy="144" r="5.5" fill="${accent}"/>
      <text x="970" y="150" fill="${pal.cardTitle}" font-size="20" font-weight="700"
            font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
        ${cleanSvgText(widget?.title || 'Vendas ao Vivo (7d)', 26)}
      </text>
      ${yTicksSvg}
      <rect x="${(peakPt.x - 16).toFixed(1)}" y="${chartY}" width="32" height="${chartH}" rx="8" fill="url(#peakBeamAccent)"/>
      <path d="${areaPath}" fill="url(#chartAreaAccent)"/>
      <path d="${secondaryPath}" fill="none" stroke="${pal.secondaryLine}" stroke-width="2.2" stroke-linecap="round" opacity="0.55"/>
      <path d="${primaryPath}" fill="none" stroke="${accent}" stroke-width="3.2" stroke-linecap="round"/>
      <circle cx="${peakPt.x.toFixed(1)}" cy="${peakPt.y.toFixed(1)}" r="9" fill="${accent}" opacity="0.24"/>
      <circle cx="${peakPt.x.toFixed(1)}" cy="${peakPt.y.toFixed(1)}" r="5" fill="${pal.cardIsLight ? accent : '#FFFFFF'}"/>
      <rect x="${badgeX.toFixed(1)}" y="${badgeY.toFixed(1)}" width="${badgeW}" height="28" rx="14" fill="${pal.peakBadgeBg}"/>
      <text x="${(badgeX + badgeW / 2).toFixed(1)}" y="${(badgeY + 19).toFixed(1)}" text-anchor="middle" fill="${pal.peakBadgeText}"
            font-size="13" font-weight="700" font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
        ${cleanSvgText(peakBadgeText, 12)}
      </text>
      ${xLabelsSvg}
    `;
  }

  if (widget.type === 'checklist') {
    const items = (widget.items || []).slice(0, 8);
    const pillsSvg = items
      .map((it, i) => {
        const col = i % 2;
        const row = Math.floor(i / 2);
        const px = 950 + col * 224;
        const py = 176 + row * 46;
        const bg = it.ok ? pal.toneSuccessBg : pal.cardChipBg;
        const dot = it.ok ? pal.toneSuccessDot : pal.cardMuted;
        const txt = it.ok ? pal.toneSuccessText : pal.cardMuted;
        return `
          <rect x="${px}" y="${py}" width="212" height="36" rx="12" fill="${bg}"/>
          <circle cx="${px + 18}" cy="${py + 18}" r="4.5" fill="${dot}"/>
          <text x="${px + 32}" y="${py + 23}" fill="${txt}" font-size="14" font-weight="600"
                font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
            ${cleanSvgText(it.label, 18)}
          </text>
        `;
      })
      .join('');

    return `
      <circle cx="954" cy="144" r="5.5" fill="${accent}"/>
      <text x="970" y="150" fill="${pal.cardTitle}" font-size="20" font-weight="700"
            font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
        ${cleanSvgText(widget.title, 24)}
      </text>
      <rect x="1276" y="128" width="110" height="30" rx="15" fill="${pal.toneInfoBg}"/>
      <text x="1331" y="148" text-anchor="middle" fill="${pal.toneInfoText}" font-size="13" font-weight="700"
            font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
        ${cleanSvgText(widget.badge || '', 13)}
      </text>
      ${pillsSvg}
    `;
  }

  if (widget.type === 'palette') {
    const swatches = (widget.swatches || []).slice(0, 4);
    const swatchSvg = swatches
      .map((s, idx) => {
        const sx = 950 + idx * 112;
        return `
          <rect x="${sx}" y="178" width="100" height="96" rx="16" fill="${pal.cardChipBg}"/>
          <rect x="${sx + 10}" y="188" width="80" height="44" rx="11" fill="${s.hex}"/>
          <text x="${sx + 50}" y="250" text-anchor="middle" fill="${pal.cardTitle}" font-size="12.5" font-weight="700"
                font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
            ${cleanSvgText(s.label, 10)}
          </text>
          <text x="${sx + 50}" y="266" text-anchor="middle" fill="${pal.cardMuted}" font-size="11" font-weight="600"
                font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
            ${cleanSvgText(s.hex, 9)}
          </text>
        `;
      })
      .join('');

    return `
      <circle cx="954" cy="144" r="5.5" fill="${accent}"/>
      <text x="970" y="150" fill="${pal.cardTitle}" font-size="20" font-weight="700"
            font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
        ${cleanSvgText(widget.title, 22)}
      </text>
      <rect x="1236" y="128" width="150" height="30" rx="15" fill="${pal.toneInfoBg}"/>
      <text x="1311" y="148" text-anchor="middle" fill="${pal.toneInfoText}" font-size="13" font-weight="700"
            font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
        ${cleanSvgText(widget.badge || '', 17)}
      </text>
      ${swatchSvg}
      <rect x="950" y="294" width="212" height="54" rx="14" fill="${pal.cardChipBg}"/>
      <text x="968" y="317" fill="${pal.cardMuted}" font-size="12" font-weight="600" font-family="Inter, DejaVu Sans, Arial, sans-serif">Plano de Fundo</text>
      <text x="968" y="337" fill="${pal.cardTitle}" font-size="15" font-weight="700" font-family="Inter, DejaVu Sans, Arial, sans-serif">${cleanSvgText(widget.bgMode || 'Gradiente', 18)}</text>

      <rect x="1174" y="294" width="212" height="54" rx="14" fill="${pal.cardChipBg}"/>
      <text x="1192" y="317" fill="${pal.cardMuted}" font-size="12" font-weight="600" font-family="Inter, DejaVu Sans, Arial, sans-serif">Card Principal (Hero)</text>
      <text x="1192" y="337" fill="${pal.cardTitle}" font-size="15" font-weight="700" font-family="Inter, DejaVu Sans, Arial, sans-serif">${cleanSvgText(widget.heroMode || 'Arte Padrão', 18)}</text>
    `;
  }

  if (widget.type === 'bars') {
    const items = (widget.items || []).slice(0, 4);
    const barsSvg = items
      .map((it, idx) => {
        const by = 180 + idx * 45;
        const fillW = Math.max(12, Math.round((clamp(it.pct || 0, 0, 100) / 100) * 436));
        return `
          <text x="950" y="${by + 12}" fill="${pal.cardText}" font-size="14" font-weight="600"
                font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
            ${cleanSvgText(it.label, 28)}
          </text>
          <text x="1386" y="${by + 12}" text-anchor="end" fill="${pal.cardTitle}" font-size="14.5" font-weight="700"
                font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
            ${cleanSvgText(it.value, 12)}
          </text>
          <rect x="950" y="${by + 20}" width="436" height="9" rx="4.5" fill="${pal.cardBarTrack}"/>
          <rect x="950" y="${by + 20}" width="${fillW}" height="9" rx="4.5" fill="${it.color || accent}"/>
        `;
      })
      .join('');

    return `
      <circle cx="954" cy="144" r="5.5" fill="${accent}"/>
      <text x="970" y="150" fill="${pal.cardTitle}" font-size="20" font-weight="700"
            font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
        ${cleanSvgText(widget.title, 24)}
      </text>
      <rect x="1264" y="128" width="122" height="30" rx="15" fill="${pal.toneInfoBg}"/>
      <text x="1325" y="148" text-anchor="middle" fill="${pal.toneInfoText}" font-size="13" font-weight="700"
            font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
        ${cleanSvgText(widget.badge || '', 15)}
      </text>
      ${barsSvg}
    `;
  }

  return '';
}

function buildRightMidWidgetSvg(widget, pal, hasRevenue3d, hideRevCard = false) {
  const accent = pal.accentOnCard;

  if (!widget || widget.type === 'revenue') {
    const valStr = cleanSvgText(widget?.value || 'R$ 0,00', hideRevCard ? 20 : 14);
    const valFont = valStr.length > 12 ? 27 : valStr.length > 9 ? 33 : 42;
    const deltaMain = cleanSvgText(widget?.deltaMain || '', 16);
    const deltaSub = cleanSvgText(widget?.deltaSub || '', hideRevCard ? 28 : 18);

    return `
      ${renderIconSvg(widget?.icon || 'money', 950, 417, accent, 0.92, hexToRgba(accent, 0.14))}
      <text x="980" y="434" fill="${pal.cardMuted}" font-size="17" font-weight="600"
            font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
        ${cleanSvgText(widget?.label || 'Faturamento 30 Dias', 22)}
      </text>
      <text x="950" y="500" fill="${pal.cardTitle}" font-size="${valFont}" font-weight="700"
            font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
        ${valStr}
      </text>
      <text x="950" y="544" font-size="15" font-weight="700"
            font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
        <tspan fill="${widget?.positive === false ? pal.deltaNeg : pal.deltaPos}">${deltaMain}</tspan>
        ${deltaSub ? `<tspan fill="${pal.cardMuted}" font-weight="600"> ${deltaSub}</tspan>` : ''}
      </text>
      ${
        hasRevenue3d || hideRevCard
          ? ''
          : renderIconSvg('bank', REV_IMG_RECT.x + 51, REV_IMG_RECT.y + 53, accent, 2.0, hexToRgba(accent, 0.14))
      }
    `;
  }

  const valStr = cleanSvgText(widget.value || '', 26);
  const valFont = valStr.length > 20 ? 23 : valStr.length > 14 ? 27 : 33;
  const rows = (widget.rows || []).slice(0, 2);

  const rowsSvg = rows
    .map((r, i) => {
      const ry = 504 + i * 32;
      const toneColor =
        r.tone === 'success' ? pal.toneSuccessDot : r.tone === 'danger' ? pal.toneDangerDot : accent;
      return `
        <circle cx="956" cy="${ry - 5}" r="4" fill="${toneColor}"/>
        <text x="970" y="${ry}" fill="${pal.cardMuted}" font-size="14.5" font-weight="600"
              font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
          ${cleanSvgText(r.k, 22)}:
        </text>
        <text x="1386" y="${ry}" text-anchor="end" fill="${pal.cardTitle}" font-size="14.5" font-weight="700"
              font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
          ${cleanSvgText(r.v, 28)}
        </text>
      `;
    })
    .join('');

  return `
    ${renderIconSvg(widget.icon || 'config', 950, 417, accent, 0.92, hexToRgba(accent, 0.14))}
    <text x="980" y="434" fill="${pal.cardMuted}" font-size="17" font-weight="600"
          font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
      ${cleanSvgText(widget.label || '', 28)}
    </text>
    <text x="950" y="476" fill="${pal.cardTitle}" font-size="${valFont}" font-weight="700"
          font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
      ${valStr}
    </text>
    ${rowsSvg}
  `;
}

// -------------------- SVG CAMADA OVERLAY (ESFUMADO CINEMATOGRÁFICO + CONTRASTE) --------------------

function buildOverlaySvg(data, pal, flags = {}) {
  const { hasSidebarLogo, hasHeaderLogo, hasHeroDockBlur, hasRevenue3d, rowHasBanner = [] } = flags;
  const dashTheme = data.dashTheme;
  const isLiquid = dashTheme.effect === 'liquid_glass';
  const hideRevCard = String(dashTheme.revenueImageUrl || '').toUpperCase() === 'OFF';
  const scrimHex = pal.bgIsLight ? '#09090B' : dashTheme.bgColor;

  const topTabs = TABS.filter((t) => !t.bottom);
  const bottomTabs = TABS.filter((t) => t.bottom);

  const renderSidebarSlot = (t, boxY) => {
    const isActive = t.key === data.tab;
    const iconColor = isActive ? pal.accentOnSidebar : pal.sidebarIconMuted;
    const textColor = isActive ? pal.sidebarTextActive : pal.sidebarTextMuted;
    const fillTint = isActive ? hexToRgba(pal.accentOnSidebar, 0.16) : 'none';

    return `
      <g>
        ${
          isActive
            ? `
              <rect x="0" y="${boxY + 14}" width="4" height="38" rx="2" fill="${pal.accentOnSidebar}"/>
              <rect x="18" y="${boxY}" width="96" height="66" rx="16" fill="${hexToRgba(pal.accentOnSidebar, pal.sidebarIsLight ? 0.12 : 0.12)}"/>
            `
            : ''
        }
        ${renderIconSvg(t.icon, 54, boxY + 10, iconColor, 1.02, fillTint)}
        <text x="66" y="${boxY + 54}" text-anchor="middle" fill="${textColor}" font-size="12" font-weight="${isActive ? '700' : '600'}"
              font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
          ${cleanSvgText(t.nav, 10)}
        </text>
      </g>
    `;
  };

  const sidebarNavSvg = [
    ...topTabs.map((t, i) => renderSidebarSlot(t, 114 + i * 82)),
    ...bottomTabs.map((t, i) => renderSidebarSlot(t, 742 + i * 82)),
  ].join('');

  const colW = DOCK_RECT.w / 4;
  const kpisSvg = data.kpis
    .map((k, idx) => {
      const colLeft = DOCK_RECT.x + idx * colW;
      const cx = colLeft + 24;
      const valStr = cleanSvgText(k.value, 11);
      const valFont = valStr.length > 9 ? 21 : valStr.length > 7 ? 24 : 29;
      const divider =
        idx > 0
          ? `<line x1="${colLeft.toFixed(1)}" y1="${DOCK_RECT.y + 26}" x2="${colLeft.toFixed(1)}" y2="${DOCK_RECT.y + DOCK_RECT.h - 26}" stroke="rgba(255,255,255,0.12)" stroke-width="1"/>`
          : '';
      const kColor = getLuminance(k.color || pal.heroAccent) < 0.12 ? '#E4E4E7' : k.color || pal.heroAccent;

      return `
        ${divider}
        <g>
          <text x="${cx.toFixed(1)}" y="${DOCK_RECT.y + 68}" fill="#FFFFFF" font-size="${valFont}" font-weight="700"
                font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
            ${valStr}
          </text>
          ${renderIconSvg(k.icon || 'pulse', Math.round(cx), DOCK_RECT.y + 87, kColor, 0.78, 'none')}
          <text x="${(cx + 25).toFixed(1)}" y="${DOCK_RECT.y + 102}" fill="#E4E4E7" font-size="14.5" font-weight="600"
                font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
            ${cleanSvgText(k.label, 12)}
          </text>
          <rect x="${cx.toFixed(1)}" y="${DOCK_RECT.y + 118}" width="32" height="3" rx="1.5" fill="${kColor}" opacity="0.80"/>
        </g>
      `;
    })
    .join('');

  const rowsSvg = data.tableRows
    .map((row, idx) => {
      const ry = 736 + idx * 94;
      const hasBanner = Boolean(rowHasBanner[idx]);
      const divider =
        idx > 0
          ? `<line x1="186" y1="${ry - 4}" x2="1384" y2="${ry - 4}" stroke="${pal.cardDivider}" stroke-width="1"/>`
          : '';

      const toneMap = {
        success: { bg: pal.toneSuccessBg, dot: pal.toneSuccessDot, text: pal.toneSuccessText },
        danger: { bg: pal.toneDangerBg, dot: pal.toneDangerDot, text: pal.toneDangerText },
        info: { bg: pal.toneInfoBg, dot: pal.toneInfoDot, text: pal.toneInfoText },
      };
      const tone = toneMap[row.statusTone] || toneMap.info;

      const thumbFallback = hasBanner
        ? ''
        : `
          <rect x="186" y="${ry + 12}" width="106" height="64" rx="14" fill="${hexToRgba(pal.accentOnCard, 0.12)}"/>
          ${renderIconSvg(row.icon || data.tab, 227, ry + 32, pal.accentOnCard, 1.05, hexToRgba(pal.accentOnCard, 0.16))}
        `;

      return `
        ${divider}
        <g>
          ${thumbFallback}
          <rect x="252" y="${ry + 55}" width="34" height="16" rx="6" fill="rgba(5,5,7,0.88)"/>
          <text x="269" y="${ry + 67}" text-anchor="middle" fill="#F4F4F5" font-size="9.5" font-weight="700"
                font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
            ${cleanSvgText(row.tag || 'BOT', 4)}
          </text>

          <text x="310" y="${ry + 39}" fill="${pal.cardTitle}" font-size="18.5" font-weight="700"
                font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
            ${cleanSvgText(row.title, 26)}
          </text>
          <text x="310" y="${ry + 63}" fill="${pal.cardMuted}" font-size="14" font-weight="500"
                font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
            ${cleanSvgText(row.subtitle, 36)}
          </text>

          <text x="690" y="${ry + 49}" fill="${pal.cardText}" font-size="17.5" font-weight="700"
                font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
            ${cleanSvgText(row.col1, 13)}
          </text>

          <text x="882" y="${ry + 49}" fill="${pal.cardText}" font-size="17.5" font-weight="700"
                font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
            ${cleanSvgText(row.col2, 12)}
          </text>

          <rect x="1052" y="${ry + 28}" width="122" height="32" rx="16" fill="${tone.bg}"/>
          <circle cx="1070" cy="${ry + 44}" r="4.5" fill="${tone.dot}"/>
          <text x="1082" y="${ry + 49}" fill="${tone.text}" font-size="14" font-weight="700"
                font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
            ${cleanSvgText(row.statusLabel, 11)}
          </text>

          ${buildSparklineSvg(row.trend, 1216, ry + 24, 126, 38, pal.accentOnCard)}

          <circle cx="1364" cy="${ry + 44}" r="2.2" fill="${pal.cardMuted}"/>
          <circle cx="1374" cy="${ry + 44}" r="2.2" fill="${pal.cardMuted}"/>
          <circle cx="1384" cy="${ry + 44}" r="2.2" fill="${pal.cardMuted}"/>
        </g>
      `;
    })
    .join('');

  const serverUpper = `BOT • ${cleanSvgText(data.serverName, 24).toUpperCase()}`;
  const dockTopOpacity = isLiquid ? '0.22' : hasHeroDockBlur ? '0.10' : '0.08';
  const dockBottomOpacity = isLiquid ? '0.28' : hasHeroDockBlur ? '0.46' : '0.68';

  return `
<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"
     shape-rendering="geometricPrecision" text-rendering="geometricPrecision">
  <defs>
    <linearGradient id="heroScrimH" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="${scrimHex}" stop-opacity="0.92"/>
      <stop offset="24%" stop-color="${scrimHex}" stop-opacity="0.76"/>
      <stop offset="48%" stop-color="${scrimHex}" stop-opacity="0.44"/>
      <stop offset="74%" stop-color="${scrimHex}" stop-opacity="0.16"/>
      <stop offset="100%" stop-color="${scrimHex}" stop-opacity="0.06"/>
    </linearGradient>

    <linearGradient id="heroScrimV" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="${scrimHex}" stop-opacity="0.28"/>
      <stop offset="36%" stop-color="${scrimHex}" stop-opacity="0.10"/>
      <stop offset="64%" stop-color="${scrimHex}" stop-opacity="0.52"/>
      <stop offset="84%" stop-color="${scrimHex}" stop-opacity="0.86"/>
      <stop offset="100%" stop-color="${scrimHex}" stop-opacity="0.98"/>
    </linearGradient>

    <linearGradient id="dockGlassTint" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="${dockTopOpacity}"/>
      <stop offset="100%" stop-color="#040405" stop-opacity="${dockBottomOpacity}"/>
    </linearGradient>

    <linearGradient id="dockSpecularRim" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.58"/>
      <stop offset="45%" stop-color="#FFFFFF" stop-opacity="0.10"/>
      <stop offset="100%" stop-color="#FFFFFF" stop-opacity="0.28"/>
    </linearGradient>

    <linearGradient id="chartAreaAccent" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="${pal.accentOnCard}" stop-opacity="${pal.isMonochrome ? '0.20' : '0.28'}"/>
      <stop offset="100%" stop-color="${pal.accentOnCard}" stop-opacity="0"/>
    </linearGradient>

    <linearGradient id="peakBeamAccent" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="${pal.accentOnCard}" stop-opacity="${pal.isMonochrome ? '0.16' : '0.24'}"/>
      <stop offset="100%" stop-color="${pal.accentOnCard}" stop-opacity="0.01"/>
    </linearGradient>
  </defs>

  ${
    hasSidebarLogo
      ? ''
      : `
        <rect x="${SIDEBAR_LOGO_RECT.x}" y="${SIDEBAR_LOGO_RECT.y}" width="${SIDEBAR_LOGO_RECT.w}" height="${SIDEBAR_LOGO_RECT.h}" rx="${SIDEBAR_LOGO_RECT.r}" fill="${hexToRgba(pal.accentOnSidebar, 0.14)}"/>
        <text x="${SIDEBAR_LOGO_RECT.x + 29}" y="${SIDEBAR_LOGO_RECT.y + 36}" text-anchor="middle" fill="${pal.accentOnSidebar}" font-size="18" font-weight="800" font-family="Inter, DejaVu Sans, Arial, sans-serif">BOT</text>
      `
  }

  ${sidebarNavSvg}

  <text x="66" y="936" text-anchor="middle" fill="${pal.sidebarVersion}" font-size="11.5" font-weight="700"
        font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
    ${cleanSvgText(data.version, 10)}
  </text>

  <text x="158" y="68" fill="${pal.headerTitle}" font-size="36" font-weight="700"
        font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
    ${cleanSvgText(data.headerTitle, 26)}
  </text>

  <rect x="838" y="36" width="248" height="42" rx="21" fill="${pal.headerStatusBg}"/>
  <circle cx="860" cy="57" r="5" fill="#22C55E"/>
  <text x="875" y="62" fill="${pal.headerStatusText}" font-size="14.5" font-weight="700"
        font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
    ${cleanSvgText(data.headerPill, 24)}
  </text>

  <rect x="1100" y="36" width="246" height="42" rx="21" fill="${pal.headerPillBg}"/>
  <text x="1223" y="62" text-anchor="middle" fill="${pal.headerPillText}" font-size="14.5" font-weight="700"
        font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
    ${cleanSvgText(data.serverName, 22)}
  </text>

  ${
    hasHeaderLogo
      ? ''
      : `
        <circle cx="${HEADER_LOGO_RECT.x + 24}" cy="${HEADER_LOGO_RECT.y + 24}" r="24" fill="${hexToRgba(pal.accentOnSidebar, 0.14)}"/>
        <text x="${HEADER_LOGO_RECT.x + 24}" y="${HEADER_LOGO_RECT.y + 30}" text-anchor="middle" fill="${pal.accentOnSidebar}" font-size="16" font-weight="800" font-family="Inter, DejaVu Sans, Arial, sans-serif">B</text>
      `
  }
  <circle cx="${HEADER_LOGO_RECT.x + 42}" cy="${HEADER_LOGO_RECT.y + 42}" r="6" fill="#22C55E"/>

  <rect x="${HERO_RECT.x}" y="${HERO_RECT.y}" width="${HERO_RECT.w}" height="${HERO_RECT.h}" rx="${HERO_RECT.r}" fill="url(#heroScrimH)"/>
  <rect x="${HERO_RECT.x}" y="${HERO_RECT.y}" width="${HERO_RECT.w}" height="${HERO_RECT.h}" rx="${HERO_RECT.r}" fill="url(#heroScrimV)"/>

  <rect x="194" y="150" width="22" height="4" rx="2" fill="${pal.heroAccent}"/>
  <text x="226" y="157" fill="${pal.heroAccent}" font-size="14.5" font-weight="700" letter-spacing="1.1"
        font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
    ${serverUpper}
  </text>

  <text x="194" y="224" fill="#FFFFFF" font-size="43" font-weight="700"
        font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
    ${cleanSvgText(data.heroLine1, 22)}
  </text>
  <text x="194" y="276" fill="#E4E4E7" font-size="43" font-weight="700"
        font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
    ${cleanSvgText(data.heroLine2, 22)}
  </text>

  <rect x="194" y="312" width="276" height="48" rx="24" fill="#FAFAFA"/>
  <circle cx="220" cy="336" r="5" fill="${pal.heroPillDot}"/>
  <text x="236" y="342" fill="#09090B" font-size="16" font-weight="700"
        font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
    ${cleanSvgText(data.heroBadge, 24)}
  </text>

  <rect x="${DOCK_RECT.x}" y="${DOCK_RECT.y}" width="${DOCK_RECT.w}" height="${DOCK_RECT.h}" rx="${DOCK_RECT.r}" fill="url(#dockGlassTint)"/>
  ${
    isLiquid
      ? `<rect x="${DOCK_RECT.x + 1}" y="${DOCK_RECT.y + 1}" width="${DOCK_RECT.w - 2}" height="${DOCK_RECT.h - 2}" rx="${DOCK_RECT.r - 1}" fill="none" stroke="url(#dockSpecularRim)" stroke-width="1.4"/>`
      : ''
  }
  ${kpisSvg}

  ${buildRightTopWidgetSvg(data.rightTop, pal)}
  ${buildRightMidWidgetSvg(data.rightMid, pal, hasRevenue3d, hideRevCard)}

  <rect x="186" y="634" width="34" height="30" rx="9" fill="${hexToRgba(pal.accentOnCard, 0.13)}"/>
  ${renderIconSvg(data.tab, 193, 639, pal.accentOnCard, 0.84, 'none')}
  <text x="234" y="656" fill="${pal.cardTitle}" font-size="24" font-weight="700"
        font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
    ${cleanSvgText(data.tableTitle, 32)}
  </text>

  <rect x="1240" y="631" width="144" height="36" rx="18" fill="${pal.cardChipBg}"/>
  <text x="1302" y="654" text-anchor="middle" fill="${pal.cardText}" font-size="14" font-weight="600"
        font-family="Inter, DejaVu Sans, Liberation Sans, Arial, sans-serif">
    ${cleanSvgText(data.tableFilter, 12)}
  </text>
  <path d="M1360 647l5 5 5-5" fill="none" stroke="${pal.cardMuted}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>

  <text x="186" y="704" fill="${pal.cardMuted}" font-size="14.5" font-weight="600" font-family="Inter, DejaVu Sans, Arial, sans-serif">${cleanSvgText(data.tableCols[0] || 'Item', 16)}</text>
  <text x="690" y="704" fill="${pal.cardMuted}" font-size="14.5" font-weight="600" font-family="Inter, DejaVu Sans, Arial, sans-serif">${cleanSvgText(data.tableCols[1] || 'Métrica', 14)}</text>
  <text x="882" y="704" fill="${pal.cardMuted}" font-size="14.5" font-weight="600" font-family="Inter, DejaVu Sans, Arial, sans-serif">${cleanSvgText(data.tableCols[2] || 'Detalhe', 14)}</text>
  <text x="1052" y="704" fill="${pal.cardMuted}" font-size="14.5" font-weight="600" font-family="Inter, DejaVu Sans, Arial, sans-serif">${cleanSvgText(data.tableCols[3] || 'Status', 12)}</text>
  <text x="1216" y="704" fill="${pal.cardMuted}" font-size="14.5" font-weight="600" font-family="Inter, DejaVu Sans, Arial, sans-serif">${cleanSvgText(data.tableCols[4] || 'Tendência', 12)}</text>
  <line x1="186" y1="720" x2="1384" y2="720" stroke="${pal.cardDivider}" stroke-width="1"/>

  ${rowsSvg}
</svg>
  `.trim();
}

// -------------------- COMPOSIÇÃO RASTER RÁPIDA (WEBP HD + CACHE LEVE) --------------------

function pruneCacheIfNeeded() {
  while (renderCache.size > MAX_CACHE_ENTRIES) {
    const oldestKey = renderCache.keys().next().value;
    if (!oldestKey) break;
    renderCache.delete(oldestKey);
  }
}

async function renderDashboardBuffer(data, client = null) {
  const assets = await loadStaticAssets();
  const dashTheme = data.dashTheme;
  const showRevenue3d = data.rightMid?.type === 'revenue';
  const activeClient = client || lastClientRef;

  const [bgData, heroLayers, revenue3dBuf, guildLogoSidebar, guildLogoHeader, ...rowBanners] = await Promise.all([
    resolveBackdropAndGlass(dashTheme, activeClient),
    resolveHeroLayers(assets, dashTheme, activeClient),
    showRevenue3d ? resolveRevenue3dBuffer(assets, dashTheme, activeClient) : Promise.resolve(null),
    fetchRoundedRemoteImage(data.iconUrl, SIDEBAR_LOGO_RECT.w, SIDEBAR_LOGO_RECT.h, SIDEBAR_LOGO_RECT.r, 0, activeClient),
    fetchRoundedRemoteImage(data.iconUrl, HEADER_LOGO_RECT.w, HEADER_LOGO_RECT.h, HEADER_LOGO_RECT.r, 0, activeClient),
    ...data.tableRows.map((row) => fetchRoundedRemoteImage(row.bannerUrl, 106, 64, 14, 0, activeClient)),
  ]);

  const finalSidebarLogo = guildLogoSidebar || assets.fallbackLogoSidebar;
  const finalHeaderLogo = guildLogoHeader || assets.fallbackLogoHeader;
  const hasRevenue3d = showRevenue3d && Boolean(revenue3dBuf);
  const pal = buildAdaptivePalette(dashTheme, bgData.hasBgImage);

  const cardsSvg = buildCardsLayerSvg(dashTheme, pal, {
    hasBgImage: bgData.hasBgImage,
    hasHeroBg: Boolean(heroLayers.heroBg),
    showRevenue3d,
    hasRevenue3d,
  });

  const overlaySvg = buildOverlaySvg(data, pal, {
    hasSidebarLogo: Boolean(finalSidebarLogo),
    hasHeaderLogo: Boolean(finalHeaderLogo),
    hasHeroDockBlur: Boolean(heroLayers.heroDockBlur),
    hasRevenue3d,
    rowHasBanner: rowBanners.map(Boolean),
  });

  const composites = [];

  if (bgData.liquidGlassLayer) {
    composites.push({ input: bgData.liquidGlassLayer, left: 0, top: 0 });
  }
  composites.push({ input: Buffer.from(cardsSvg), left: 0, top: 0 });

  if (heroLayers.heroBg) {
    composites.push({ input: heroLayers.heroBg, left: HERO_RECT.x, top: HERO_RECT.y });
  }
  if (heroLayers.heroDockBlur) {
    composites.push({ input: heroLayers.heroDockBlur, left: DOCK_RECT.x, top: DOCK_RECT.y });
  }
  if (hasRevenue3d) {
    composites.push({ input: revenue3dBuf, left: REV_IMG_RECT.x, top: REV_IMG_RECT.y });
  }
  if (finalSidebarLogo) {
    composites.push({ input: finalSidebarLogo, left: SIDEBAR_LOGO_RECT.x, top: SIDEBAR_LOGO_RECT.y });
  }
  if (finalHeaderLogo) {
    composites.push({ input: finalHeaderLogo, left: HEADER_LOGO_RECT.x, top: HEADER_LOGO_RECT.y });
  }

  rowBanners.forEach((bannerBuf, idx) => {
    if (!bannerBuf) return;
    const ry = 736 + idx * 94;
    composites.push({ input: bannerBuf, left: 186, top: ry + 12 });
  });

  composites.push({ input: Buffer.from(overlaySvg), left: 0, top: 0 });

  return sharp(bgData.backdropBuf)
    .composite(composites)
    .webp({ quality: 92, effort: 2 })
    .toBuffer();
}

async function renderDashboardAttachment(tab = 'home', options = {}) {
  const activeClient = options.client || options.guild?.client || lastClientRef;
  if (activeClient?.rest) {
    lastClientRef = activeClient;
  }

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
    const fileName = `bot-dash-${data.tab}-${hash}.webp`;
    return {
      fileName,
      url: `attachment://${fileName}`,
      attachment: new AttachmentBuilder(cached.buffer, { name: fileName }),
    };
  }

  let bufferPromise = inFlight.get(cacheKey);
  if (!bufferPromise) {
    bufferPromise = renderDashboardBuffer(data, activeClient)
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
          !options.tableRows &&
          !options.rightTop &&
          !options.rightMid;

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
  const fileName = `bot-dash-${data.tab}-${hash}.webp`;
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
  const fileName = `bot-dash-${safeTab}-${cached.hash}.webp`;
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
    backdropGlassCache.clear();
    heroCustomCache.clear();
    revTintCache.clear();
    remoteImageCache.clear();
    return;
  }
  for (const [key, val] of renderCache.entries()) {
    if (val?.tab === tab || key === `latest:${tab}`) {
      renderCache.delete(key);
    }
  }
}

async function warmDashboardCache(tabs = ['home'], guild = null) {
  await loadStaticAssets().catch(() => {});
  for (const t of tabs) {
    await renderDashboardAttachment(t, { guild }).catch(() => {});
  }
}

setTimeout(() => {
  warmDashboardCache(['home']).catch(() => {});
}, 600).unref();

module.exports = {
  DASHBOARD_THEME_PRESETS,
  DASHBOARD_OPACITY_OPTIONS,
  DASHBOARD_EFFECT_OPTIONS,
  DASHBOARD_COLOR_SWATCHES,
  getDashboardTheme,
  saveDashboardTheme,
  resetDashboardTheme,
  rememberGuild,
  renderDashboardAttachment,
  getCachedDashboardAttachment,
  buildRawDashboardView,
  replaceContainerWithRawDashboard,
  invalidateDashboardCache,
  warmDashboardCache,
};