const sharp = require('sharp');
const { getDb, getSetting } = require('../database/db');
const emojis = require('../ui/emojis');
const { logEvent } = require('./auditService');
const { ensureLogChannel } = require('../utils/logChannelManager');

const TELEGRAM_TOKEN = String(process.env.TELEGRAM_BOT_TOKEN || process.env.BOT_TOKEN || '').trim();
const MASTER_ADMIN = Number(process.env.TELEGRAM_MASTER_ADMIN || 8235876348);
const LOG_GROUP_ID = String(process.env.TELEGRAM_LOG_GROUP_ID || '-1003713776395').trim();
const DISCORD_WEBHOOK_URL = String(process.env.DISCORD_WEBHOOK_URL || '').trim();
const LINK_EM_MENSAGEM_SEPARADA = true;

let discordClientRef = null;
let botIdentity = null;
let schemaReady = false;
let pollingActive = false;
let pollAbortController = null;
let updateOffset = 0;

let floodUntil = 0;
let floodCount = 0;
let fatalError = null;

const adminState = new Map();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function nowBR() {
  return new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });
}

function escapeHTML(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeXml(str = '') {
  return String(str)
    .replace(/<a?:[a-zA-Z0-9_]+:\d+>/g, '')
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
    .trim();
}

function code(str = '') {
  return '`' + String(str).replace(/`/g, "'").slice(0, 200) + '`';
}

function getEmoji(key, fallback = '') {
  return (typeof emojis.get === 'function' ? emojis.get(key) : emojis[key]) || fallback;
}

// -------------------- BANCO SQLITE (INTEGRADO AO WW BOT) --------------------

function ensureTelegramSchema() {
  if (schemaReady) return;
  const db = getDb();

  db.exec(`
    CREATE TABLE IF NOT EXISTS tg_admins (
      id INTEGER PRIMARY KEY
    );

    CREATE TABLE IF NOT EXISTS tg_groups (
      id TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      group_id TEXT UNIQUE NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS tg_invite_links (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invite_link TEXT UNIQUE NOT NULL,
      group_id TEXT NOT NULL,
      order_id TEXT,
      discord_id TEXT,
      product_id INTEGER,
      variation_id INTEGER,
      product_name TEXT,
      source TEXT NOT NULL DEFAULT 'DISCORD_ORDER',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      used_at TEXT,
      used_by_tg_id TEXT,
      used_by_name TEXT,
      used_by_username TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_tg_invite_links_order ON tg_invite_links(order_id);
    CREATE INDEX IF NOT EXISTS idx_tg_invite_links_discord ON tg_invite_links(discord_id);

    CREATE TABLE IF NOT EXISTS tg_access_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invite_link TEXT NOT NULL,
      order_id TEXT,
      discord_id TEXT,
      user_id TEXT NOT NULL,
      user_name TEXT NOT NULL,
      username TEXT NOT NULL,
      product_name TEXT NOT NULL,
      group_id TEXT NOT NULL,
      used_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_tg_access_logs_link ON tg_access_logs(invite_link);
    CREATE INDEX IF NOT EXISTS idx_tg_access_logs_order ON tg_access_logs(order_id);
    CREATE INDEX IF NOT EXISTS idx_tg_access_logs_discord ON tg_access_logs(discord_id);
  `);

  const varCols = db.prepare('PRAGMA table_info(product_variations)').all().map((c) => c.name);
  if (!varCols.includes('telegram_group_id')) {
    db.exec('ALTER TABLE product_variations ADD COLUMN telegram_group_id TEXT');
  }
  if (!varCols.includes('delivery_mode')) {
    db.exec('ALTER TABLE product_variations ADD COLUMN delivery_mode TEXT');
  }

  schemaReady = true;
}

function isAdmin(userId) {
  const numId = Number(userId);
  if (!Number.isInteger(numId)) return false;
  if (numId === MASTER_ADMIN) return true;
  ensureTelegramSchema();
  const row = getDb().prepare('SELECT id FROM tg_admins WHERE id = ?').get(numId);
  return Boolean(row);
}

function listTelegramAdmins() {
  ensureTelegramSchema();
  const rows = getDb().prepare('SELECT id FROM tg_admins ORDER BY id ASC').all();
  return {
    masterId: MASTER_ADMIN,
    extraIds: rows.map((r) => Number(r.id)).filter((id) => id !== MASTER_ADMIN),
  };
}

function addTelegramAdmin(rawId) {
  const id = Number(String(rawId || '').trim());
  if (!Number.isInteger(id) || id <= 0) throw new Error('ID do Telegram inválido. Envie apenas números.');
  ensureTelegramSchema();
  getDb().prepare('INSERT OR IGNORE INTO tg_admins (id) VALUES (?)').run(id);
  return id;
}

function removeTelegramAdmin(rawId) {
  const id = Number(String(rawId || '').trim());
  if (!Number.isInteger(id)) throw new Error('ID inválido.');
  if (id === MASTER_ADMIN) throw new Error('O Admin Master não pode ser removido.');
  ensureTelegramSchema();
  return getDb().prepare('DELETE FROM tg_admins WHERE id = ?').run(id).changes > 0;
}

function upsertTelegramGroup(groupId, title) {
  ensureTelegramSchema();
  const gid = String(groupId);
  const prodId = `GRP_${Math.abs(Number(groupId)) || gid.replace(/[^0-9]/g, '')}`;
  const cleanName = String(title || `Grupo ${gid}`).trim();
  const db = getDb();

  const existing = db.prepare('SELECT id FROM tg_groups WHERE group_id = ?').get(gid);
  if (!existing) {
    db.prepare('INSERT OR IGNORE INTO tg_groups (id, name, group_id) VALUES (?, ?, ?)').run(prodId, cleanName, gid);
  }
}

function listTelegramGroups() {
  ensureTelegramSchema();
  return getDb().prepare('SELECT * FROM tg_groups ORDER BY name ASC').all();
}

function getTelegramGroupByKeyOrId(keyOrGroupId) {
  ensureTelegramSchema();
  const q = String(keyOrGroupId || '').trim();
  if (!q) return null;
  return getDb().prepare('SELECT * FROM tg_groups WHERE id = ? OR group_id = ? LIMIT 1').get(q, q);
}

function renameTelegramGroup(keyOrGroupId, newName) {
  ensureTelegramSchema();
  const clean = String(newName || '').trim();
  if (!clean) throw new Error('Informe um nome válido.');
  const grp = getTelegramGroupByKeyOrId(keyOrGroupId);
  if (!grp) throw new Error('Grupo não encontrado.');
  getDb().prepare("UPDATE tg_groups SET name = ?, updated_at = datetime('now') WHERE id = ?").run(clean, grp.id);
  return { ...grp, name: clean };
}

function deleteTelegramGroup(keyOrGroupId) {
  ensureTelegramSchema();
  const grp = getTelegramGroupByKeyOrId(keyOrGroupId);
  if (!grp) return false;
  getDb().prepare('UPDATE product_variations SET telegram_group_id = NULL WHERE telegram_group_id = ?').run(grp.group_id);
  return getDb().prepare('DELETE FROM tg_groups WHERE id = ?').run(grp.id).changes > 0;
}

function linkVariationToGroup(variationId, groupId) {
  ensureTelegramSchema();
  const db = getDb();
  const cleanGroup = groupId ? String(groupId).trim() : null;
  if (cleanGroup) {
    db.prepare("UPDATE product_variations SET telegram_group_id = ?, delivery_mode = 'TELEGRAM_AUTO' WHERE id = ?").run(
      cleanGroup,
      Number(variationId)
    );
  } else {
    db.prepare("UPDATE product_variations SET telegram_group_id = NULL, delivery_mode = CASE WHEN delivery_mode = 'TELEGRAM_AUTO' THEN stock_type ELSE delivery_mode END WHERE id = ?").run(
      Number(variationId)
    );
  }
  return db.prepare('SELECT * FROM product_variations WHERE id = ?').get(Number(variationId));
}

function getAccessLogsByOrderId(orderId) {
  ensureTelegramSchema();
  return getDb()
    .prepare('SELECT * FROM tg_access_logs WHERE order_id = ? ORDER BY id DESC')
    .all(String(orderId || '').trim());
}

function getAccessLogsByDiscordId(discordId, limit = 15) {
  ensureTelegramSchema();
  return getDb()
    .prepare('SELECT * FROM tg_access_logs WHERE discord_id = ? ORDER BY id DESC LIMIT ?')
    .all(String(discordId || '').trim(), Number(limit || 15));
}

function getAccessLogByInviteLink(link) {
  ensureTelegramSchema();
  return getDb()
    .prepare('SELECT * FROM tg_access_logs WHERE invite_link = ? ORDER BY id DESC LIMIT 1')
    .get(String(link || '').trim());
}

function findAccessLogByQuery(rawQuery) {
  ensureTelegramSchema();
  const db = getDb();
  const text = String(rawQuery || '').trim();
  if (!text) return null;

  const linkMatch = text.match(/https?:\/\/t\.me\/[^\s]+/i);
  if (linkMatch) {
    const byLink = getAccessLogByInviteLink(linkMatch[0]);
    if (byLink) return byLink;
  }

  const cleanOrder = text.replace(/^#/, '').trim();
  const byOrder = db
    .prepare('SELECT * FROM tg_access_logs WHERE order_id = ? COLLATE NOCASE ORDER BY id DESC LIMIT 1')
    .get(cleanOrder);
  if (byOrder) return byOrder;

  if (/^\d{5,20}$/.test(cleanOrder)) {
    const byUser = db
      .prepare('SELECT * FROM tg_access_logs WHERE user_id = ? OR discord_id = ? ORDER BY id DESC LIMIT 1')
      .get(cleanOrder, cleanOrder);
    if (byUser) return byUser;
  }

  return null;
}

function getRecentAccessLogs(limit = 10) {
  ensureTelegramSchema();
  return getDb().prepare('SELECT * FROM tg_access_logs ORDER BY id DESC LIMIT ?').all(Number(limit || 10));
}

function getInviteLinksByOrderId(orderId) {
  ensureTelegramSchema();
  return getDb()
    .prepare('SELECT * FROM tg_invite_links WHERE order_id = ? ORDER BY id DESC')
    .all(String(orderId || '').trim());
}

function getTelegramStats() {
  ensureTelegramSchema();
  const db = getDb();
  const groupsCount = Number(db.prepare('SELECT COUNT(*) AS cnt FROM tg_groups').get()?.cnt || 0);
  const linkedVarsCount = Number(
    db.prepare('SELECT COUNT(*) AS cnt FROM product_variations WHERE is_active = 1 AND telegram_group_id IS NOT NULL').get()?.cnt || 0
  );
  const linksGenerated = Number(db.prepare('SELECT COUNT(*) AS cnt FROM tg_invite_links').get()?.cnt || 0);
  const accessesLogged = Number(db.prepare('SELECT COUNT(*) AS cnt FROM tg_access_logs').get()?.cnt || 0);
  const admins = listTelegramAdmins();

  return {
    configured: Boolean(TELEGRAM_TOKEN),
    online: pollingActive && Boolean(botIdentity),
    botUsername: botIdentity?.username ? `@${botIdentity.username}` : 'Desconectado',
    groupsCount,
    linkedVarsCount,
    linksGenerated,
    accessesLogged,
    adminsCount: 1 + admins.extraIds.length,
    accessChannelId: String(getSetting('log_telegram_access_channel_id', '') || '').trim(),
  };
}

// -------------------- CLIENTE HTTP NATIVO DA API DO TELEGRAM --------------------

async function tgApi(method, payload = {}, { timeoutMs = 20000, signal = null } = {}) {
  if (!TELEGRAM_TOKEN) {
    throw new Error('TELEGRAM_BOT_TOKEN não configurado.');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const onExternalAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  try {
    const res = await fetch(`https://api.telegram.org/bot${TELEGRAM_TOKEN}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    const data = await res.json().catch(() => ({ ok: false, description: `HTTP ${res.status}` }));
    if (!res.ok || !data.ok) {
      const err = new Error(data.description || `Telegram HTTP ${res.status}`);
      err.status = res.status;
      err.retryAfter = data?.parameters?.retry_after || null;
      throw err;
    }
    return data.result;
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onExternalAbort);
  }
}

async function tgSendPhoto(chatId, buffer, caption = '', filename = 'log-acesso.png') {
  if (!TELEGRAM_TOKEN) return null;
  const form = new FormData();
  form.append('chat_id', String(chatId));
  if (caption) form.append('caption', caption);
  form.append('parse_mode', 'HTML');
  form.append('photo', new Blob([buffer], { type: 'image/png' }), filename);

  const res = await fetch(`https://api.telegram.org/bot${TELEGRAM_TOKEN}/sendPhoto`, {
    method: 'POST',
    body: form,
  });

  const data = await res.json().catch(() => ({ ok: false, description: `HTTP ${res.status}` }));
  if (!res.ok || !data.ok) {
    throw new Error(data.description || `Telegram sendPhoto HTTP ${res.status}`);
  }
  return data.result;
}

function sendTgMessage(chatId, text, extra = {}) {
  return tgApi('sendMessage', {
    chat_id: chatId,
    text,
    ...extra,
  });
}

// -------------------- CRIAÇÃO DE LINKS (INDIVIDUAL E LOTE) --------------------

async function createRawInviteLink(groupId, { name = null, tries = 0 } = {}) {
  const wait = floodUntil - Date.now();
  if (wait > 0) await sleep(wait);

  try {
    const body = {
      chat_id: String(groupId),
      member_limit: 1,
    };
    if (name) body.name = String(name).slice(0, 32);

    const inv = await tgApi('createChatInviteLink', body);
    return inv?.invite_link || null;
  } catch (err) {
    if (err.retryAfter) {
      floodCount += 1;
      floodUntil = Math.max(floodUntil, Date.now() + (err.retryAfter + 1) * 1000);
      console.warn(`[TELEGRAM] Flood control: aguardando ${err.retryAfter}s`);
      return createRawInviteLink(groupId, { name, tries });
    }

    const desc = err.message || 'Erro desconhecido';
    console.error('[TELEGRAM] Erro ao criar link:', desc);

    if (/not enough rights|CHAT_ADMIN_REQUIRED|chat not found|bot was kicked|bot is not a member|rights to manage/i.test(desc)) {
      fatalError = desc;
      return null;
    }

    if (tries < 3) {
      await sleep(1000);
      return createRawInviteLink(groupId, { name, tries: tries + 1 });
    }
    return null;
  }
}

async function generateBatchInviteLinks(groupId, targetCount = 100, { onProgress = null } = {}) {
  if (!TELEGRAM_TOKEN) throw new Error('TELEGRAM_BOT_TOKEN não configurado.');
  const qty = Math.max(1, Math.min(100, Number(targetCount || 100)));
  const WORKERS = Math.min(10, qty);
  const links = [];
  let fails = 0;
  let started = 0;
  let lastProgress = 0;
  floodCount = 0;
  fatalError = null;
  const t0 = Date.now();

  const worker = async () => {
    while (started < qty && fails < 15 && !fatalError) {
      started += 1;
      const link = await createRawInviteLink(groupId);
      if (link) {
        links.push(link);
        fails = 0;
        if (typeof onProgress === 'function' && Date.now() - lastProgress > 2000) {
          lastProgress = Date.now();
          onProgress(links.length, qty);
        }
      } else {
        started -= 1;
        fails += 1;
      }
    }
  };

  for (let round = 1; round <= 5 && links.length < qty && !fatalError; round++) {
    started = links.length;
    fails = 0;
    await Promise.all(Array.from({ length: WORKERS }, () => worker()));
    if (links.length < qty && !fatalError) {
      await sleep(3000);
    }
  }

  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(`[TELEGRAM] ${links.length}/${qty} links gerados em ${secs}s (flood: ${floodCount}x)`);

  return {
    links,
    requested: qty,
    secs,
    floodCount,
    fatalError,
  };
}

async function createOrderInviteLink({
  groupId,
  orderId = null,
  discordId = null,
  productId = null,
  variationId = null,
  productName = null,
}) {
  if (!TELEGRAM_TOKEN || !groupId) return null;
  ensureTelegramSchema();

  const label = orderId ? `PED ${String(orderId).slice(-12)}` : null;
  const inviteLink = await createRawInviteLink(groupId, { name: label });
  if (!inviteLink) return null;

  getDb()
    .prepare(
      `INSERT OR REPLACE INTO tg_invite_links
       (invite_link, group_id, order_id, discord_id, product_id, variation_id, product_name, source)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'DISCORD_ORDER')`
    )
    .run(
      inviteLink,
      String(groupId),
      orderId ? String(orderId) : null,
      discordId ? String(discordId) : null,
      productId ? Number(productId) : null,
      variationId ? Number(variationId) : null,
      productName ? String(productName) : null
    );

  return { inviteLink, groupId: String(groupId) };
}

// -------------------- LOG AUTOMÁTICA NO DISCORD (VIA logChannelManager) --------------------

function buildDiscordAccessContainerJson(log) {
  const doneIcon = getEmoji('delivered', '<:1299199732358582336:1571735242283417631>');
  const pkgIcon = getEmoji('stock', '<:package1:1571125254733041725>');
  const timeIcon = getEmoji('clock', '<:relogio_StorM:1531049138291216414>');
  const userIcon = getEmoji('users', '<:afiliado:1571124567483744288>');
  const idIcon = getEmoji('audit', '<:Auditoria:1571124517693300852>');
  const linkIcon = getEmoji('link', '🔗');

  const lines = [
    `## ${linkIcon} Link:\n${code(log.linkUrl)}\n`,
    `**${pkgIcon} Produto:** ${code(log.prodName)}`,
    `**${timeIcon} Horário:** ${code(log.timestamp)}`,
    `**${userIcon} Nome:** ${code(log.fullName)}`,
    `**${userIcon} Username:** ${code(log.usernameOnly)}`,
    `**${idIcon} User ID (Telegram):** ${code(log.userId)}`,
  ];

  if (log.orderId) {
    lines.push(`**${idIcon} Pedido Discord:** ${code(`#${log.orderId}`)}`);
  }
  if (log.discordId) {
    lines.push(`**${userIcon} Comprador Discord:** <@${log.discordId}> (${code(log.discordId)})`);
  }

  return {
    type: 17,
    accent_color: null,
    spoiler: false,
    components: [
      {
        type: 10,
        content: `## ${doneIcon} Acesso ao Pack concluído`,
      },
      { type: 14, divider: true, spacing: 1 },
      {
        type: 10,
        content: lines.join('\n'),
      },
      { type: 14, divider: true, spacing: 1 },
      {
        type: 10,
        content:
          '-# **Garantia Encerrada** — Seu pedido foi entregue e acessado no Telegram. Não serão reenviados outros links.',
      },
    ],
  };
}

async function postDiscordWebhook(body, withComponents = false, tries = 0) {
  if (!DISCORD_WEBHOOK_URL) return;
  const url = new URL(DISCORD_WEBHOOK_URL);
  if (withComponents) url.searchParams.set('with_components', 'true');

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

  if (res.status === 429 && tries < 3) {
    const data = await res.json().catch(() => ({}));
    await sleep(((data.retry_after || 1) + 0.5) * 1000);
    return postDiscordWebhook(body, withComponents, tries + 1);
  }

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    console.error(`[TELEGRAM] Discord webhook falhou: HTTP ${res.status} ${text.slice(0, 250)}`);
  }
}

async function sendDiscordAccessLog(log) {
  const containerJson = buildDiscordAccessContainerJson(log);

  if (discordClientRef) {
    try {
      const ch = await ensureLogChannel(discordClientRef, 'log_telegram_access_channel_id');
      if (ch && ch.isTextBased()) {
        if (LINK_EM_MENSAGEM_SEPARADA) {
          await ch.send({
            content: log.linkUrl,
            flags: 4,
            allowedMentions: { parse: [] },
          });
        }
        await ch.send({
          flags: 32768,
          components: LINK_EM_MENSAGEM_SEPARADA
            ? [containerJson]
            : [{ type: 10, content: log.linkUrl }, containerJson],
          allowedMentions: { parse: [] },
        });
        return;
      }
    } catch (err) {
      console.warn('[TELEGRAM] Falha ao enviar log no canal automático do Discord:', err.message);
    }
  }

  if (!DISCORD_WEBHOOK_URL) return;

  try {
    if (LINK_EM_MENSAGEM_SEPARADA) {
      await postDiscordWebhook({
        username: 'WW SENSI — Logs',
        content: log.linkUrl,
        flags: 4,
        allowed_mentions: { parse: [] },
      });
    }

    await postDiscordWebhook(
      {
        username: 'WW SENSI — Logs',
        flags: 32768,
        allowed_mentions: { parse: [] },
        components: LINK_EM_MENSAGEM_SEPARADA
          ? [containerJson]
          : [{ type: 10, content: log.linkUrl }, containerJson],
      },
      true
    );
  } catch (err) {
    console.error('[TELEGRAM] Erro ao enviar log para o Discord:', err.message);
  }
}

// -------------------- IMAGEM ALL BLACK DE RASTREAMENTO (LOCAL VIA SHARP) --------------------

async function generateAccessLogImage(log) {
  const W = 960;
  const H = 500;
  const prod = escapeXml(log.product_name || 'Produto').slice(0, 44);
  const user = escapeXml(log.user_name || 'Usuário').slice(0, 44);
  const tgId = escapeXml(String(log.user_id || 'N/A'));
  const uname = escapeXml(log.username || 'Sem @username').slice(0, 36);
  const usedAt = escapeXml(log.used_at || 'N/A');
  const link = escapeXml(log.invite_link || '').slice(0, 56);
  const orderStr = log.order_id ? escapeXml(`#${log.order_id}`) : 'Entrega Externa / Manual';
  const discordStr = log.discord_id ? escapeXml(String(log.discord_id)) : 'Não vinculado';

  const svg = `
<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#050506"/>
      <stop offset="100%" stop-color="#0D0D10"/>
    </linearGradient>
    <linearGradient id="box" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#111115"/>
      <stop offset="100%" stop-color="#0A0A0D"/>
    </linearGradient>
  </defs>
  <rect x="0" y="0" width="${W}" height="${H}" rx="28" fill="url(#bg)"/>
  <rect x="38" y="34" width="220" height="34" rx="17" fill="rgba(255,255,255,0.07)"/>
  <text x="58" y="56" fill="#E4E4E7" font-size="14" font-weight="700" letter-spacing="2.2" font-family="DejaVu Sans, Arial, sans-serif">WW SENSI • LOGS</text>

  <rect x="760" y="34" width="162" height="34" rx="17" fill="rgba(34,197,94,0.14)"/>
  <circle cx="782" cy="51" r="4.5" fill="#22C55E"/>
  <text x="798" y="56" fill="#86EFAC" font-size="14" font-weight="700" letter-spacing="1.4" font-family="DejaVu Sans, Arial, sans-serif">ACESSADO</text>

  <text x="38" y="114" fill="#FFFFFF" font-size="32" font-weight="800" font-family="DejaVu Sans, Arial, sans-serif">Rastreamento de Acesso</text>
  <line x1="38" y1="136" x2="922" y2="136" stroke="rgba(255,255,255,0.08)" stroke-width="1"/>

  <rect x="38" y="158" width="884" height="264" rx="18" fill="url(#box)" stroke="rgba(255,255,255,0.06)" stroke-width="1"/>

  <text x="64" y="198" fill="#8A8A93" font-size="15" font-weight="700" font-family="DejaVu Sans, Arial, sans-serif">PRODUTO / GRUPO</text>
  <text x="275" y="198" fill="#FFFFFF" font-size="17" font-weight="700" font-family="DejaVu Sans, Arial, sans-serif">${prod}</text>

  <text x="64" y="234" fill="#8A8A93" font-size="15" font-weight="700" font-family="DejaVu Sans, Arial, sans-serif">USUÁRIO TELEGRAM</text>
  <text x="275" y="234" fill="#F4F4F5" font-size="17" font-weight="600" font-family="DejaVu Sans, Arial, sans-serif">${user} (${uname})</text>

  <text x="64" y="270" fill="#8A8A93" font-size="15" font-weight="700" font-family="DejaVu Sans, Arial, sans-serif">TELEGRAM ID</text>
  <text x="275" y="270" fill="#E4E4E7" font-size="17" font-weight="700" font-family="DejaVu Sans, Arial, sans-serif">${tgId}</text>

  <text x="64" y="306" fill="#8A8A93" font-size="15" font-weight="700" font-family="DejaVu Sans, Arial, sans-serif">HORÁRIO DE USO</text>
  <text x="275" y="306" fill="#E4E4E7" font-size="17" font-weight="600" font-family="DejaVu Sans, Arial, sans-serif">${usedAt}</text>

  <text x="64" y="342" fill="#8A8A93" font-size="15" font-weight="700" font-family="DejaVu Sans, Arial, sans-serif">PEDIDO / DISCORD</text>
  <text x="275" y="342" fill="#86EFAC" font-size="17" font-weight="700" font-family="DejaVu Sans, Arial, sans-serif">${orderStr} • ${discordStr}</text>

  <text x="64" y="384" fill="#8A8A93" font-size="15" font-weight="700" font-family="DejaVu Sans, Arial, sans-serif">LINK UTILIZADO</text>
  <text x="275" y="384" fill="#A1A1AA" font-size="15.5" font-weight="600" font-family="DejaVu Sans, Arial, sans-serif">${link}</text>

  <text x="38" y="466" fill="#71717A" font-size="14" font-weight="600" font-family="DejaVu Sans, Arial, sans-serif">GARANTIA ENCERRADA — CONVITE DE USO ÚNICO RESGATADO COM PROVA DE ACESSO</text>
</svg>`.trim();

  return sharp(Buffer.from(svg)).png({ compressionLevel: 2 }).toBuffer();
}

// -------------------- CRUZAMENTO COM PEDIDOS DO DISCORD --------------------

function matchOrderByInviteLink(linkUrl) {
  const db = getDb();
  const clean = String(linkUrl || '').trim();
  if (!clean) return null;

  const direct = db
    .prepare('SELECT order_id, discord_id, product_name FROM tg_invite_links WHERE invite_link = ? LIMIT 1')
    .get(clean);
  if (direct && (direct.order_id || direct.discord_id)) {
    return direct;
  }

  const fromOrder = db
    .prepare(
      `SELECT o.order_id, o.discord_id, p.name AS product_name
       FROM orders o
       LEFT JOIN products p ON p.id = o.product_id
       WHERE o.delivery_payload_snapshot LIKE '%' || ? || '%'
       ORDER BY o.delivered_at DESC, o.created_at DESC
       LIMIT 1`
    )
    .get(clean);
  if (fromOrder) return fromOrder;

  const fromStock = db
    .prepare(
      `SELECT s.order_id, o.discord_id, p.name AS product_name
       FROM stock_items s
       LEFT JOIN orders o ON o.order_id = s.order_id
       LEFT JOIN products p ON p.id = o.product_id
       WHERE s.content LIKE '%' || ? || '%' AND s.order_id IS NOT NULL
       ORDER BY s.sold_at DESC
       LIMIT 1`
    )
    .get(clean);
  return fromStock || null;
}

// -------------------- HANDLERS DE EVENTOS DO TELEGRAM --------------------

async function handleStartCommand(msg) {
  if (msg.chat?.type !== 'private') return;
  const userId = msg.from?.id;
  adminState.delete(userId);

  if (!isAdmin(userId)) {
    await sendTgMessage(msg.chat.id, '🚧 Este é um bot administrativo privado de gestão de estoque.').catch(() => {});
    return;
  }

  const buttons = [
    [{ text: '🔗 Gerar 100 Links (Estoque)', callback_data: 'admin_gen' }],
    [{ text: '⚡ Vincular Grupo ao Discord', callback_data: 'admin_link_discord' }],
    [{ text: '🔍 Consultar Logs', callback_data: 'admin_check_log' }],
    [{ text: '🔄 Grupos Sincronizados (Auto)', callback_data: 'admin_sync_groups' }],
    [
      { text: '✏️ Editar Nome de Produto', callback_data: 'admin_edit_prod' },
      { text: '🗑️ Remover Produto', callback_data: 'admin_rem_prod' },
    ],
  ];

  if (Number(userId) === MASTER_ADMIN) {
    buttons.push([
      { text: '➕ Add Admin', callback_data: 'admin_add' },
      { text: '➖ Remover Admin', callback_data: 'admin_remove' },
    ]);
  }

  await sendTgMessage(
    msg.chat.id,
    '🛠 <b>Painel Estoquista — WW SENSI</b>\n\nIntegrado ao banco do Discord (gerenciável também pelo /painel). O que deseja fazer?',
    {
      parse_mode: 'HTML',
      reply_markup: { inline_keyboard: buttons },
    }
  );
}

async function handleBatchGenerate(chatId, product) {
  const loadingMsg = await sendTgMessage(
    chatId,
    `⚡ Gerando 100 links para <b>${escapeHTML(product.name)}</b>...`,
    { parse_mode: 'HTML' }
  );

  const res = await generateBatchInviteLinks(product.group_id, 100, {
    onProgress: (done, total) => {
      tgApi('editMessageText', {
        chat_id: chatId,
        message_id: loadingMsg.message_id,
        text: `⚡ Gerando links para <b>${escapeHTML(product.name)}</b>...\n<b>${done}/${total}</b>`,
        parse_mode: 'HTML',
      }).catch(() => {});
    },
  });

  tgApi('deleteMessage', { chat_id: chatId, message_id: loadingMsg.message_id }).catch(() => {});

  if (res.links.length === 0) {
    await sendTgMessage(
      chatId,
      '❌ Não consegui gerar nenhum link.\n\nVerifique se o bot é <b>administrador</b> do grupo com a permissão <b>Convidar usuários via link</b>.',
      { parse_mode: 'HTML' }
    );
    return;
  }

  const incomplete =
    res.links.length < res.requested
      ? `\n⚠️ Lote incompleto: ${res.links.length} de ${res.requested} links.` +
        (res.fatalError
          ? `\nMotivo: ${escapeHTML(res.fatalError)}`
          : '\nO Telegram não liberou todos. Gere outro lote para completar.')
      : '';

  const linksText = `<pre>${res.links.join('\n')}</pre>`;

  if (linksText.length > 4000) {
    await sendTgMessage(
      chatId,
      `✅ <b>Lote de ${res.links.length} Links Concluído (${escapeHTML(product.name)}):</b>${incomplete}`,
      { parse_mode: 'HTML' }
    );
    for (let i = 0; i < res.links.length; i += 50) {
      const chunk = res.links.slice(i, i + 50).join('\n');
      await sendTgMessage(chatId, `<pre>${chunk}</pre>`, { parse_mode: 'HTML' });
    }
  } else {
    await sendTgMessage(
      chatId,
      `✅ <b>Lote de ${res.links.length} Links Gerado com Sucesso! (${escapeHTML(product.name)})</b>${incomplete}\n<i>Clique no bloco abaixo para copiar todos de uma vez:</i>\n\n${linksText}`,
      { parse_mode: 'HTML' }
    );
  }
}

async function handleCallbackQuery(q) {
  const userId = q.from?.id;
  const chatId = q.message?.chat?.id;
  const data = String(q.data || '');

  tgApi('answerCallbackQuery', { callback_query_id: q.id }).catch(() => {});

  if (!isAdmin(userId) || !chatId) return;
  ensureTelegramSchema();
  const db = getDb();

  if (data === 'admin_check_log') {
    adminState.set(userId, { step: 'check_log_link' });
    await sendTgMessage(
      chatId,
      '🔍 <b>Consultar Log de Acesso</b>\n\nEnvie o <b>Link de convite</b> ou o <b>ID do Pedido</b> (ex: <code>PED-...</code>) que deseja rastrear:',
      { parse_mode: 'HTML' }
    );
    return;
  }

  if (data === 'admin_sync_groups') {
    const rows = listTelegramGroups();
    if (!rows.length) {
      await sendTgMessage(
        chatId,
        '🔄 <b>Nenhum grupo detectado ainda.</b>\n\n💡 Basta <b>adicionar o bot como Administrador</b> no grupo (e mandar uma mensagem lá) para ele ser cadastrado automaticamente.',
        { parse_mode: 'HTML' }
      );
      return;
    }

    const list = rows.map((r) => `• <b>${escapeHTML(r.name)}</b> (ID: <code>${r.group_id}</code>)`).join('\n');
    await sendTgMessage(
      chatId,
      `🔄 <b>Produtos/Grupos Detectados (${rows.length}):</b>\n\n${list}\n\n<i>Para adicionar novos, promova o bot a Administrador no grupo desejado.</i>`,
      { parse_mode: 'HTML' }
    );
    return;
  }

  if (data === 'admin_link_discord') {
    const rows = db
      .prepare(
        `SELECT v.id AS variation_id, v.name AS variation_name, v.telegram_group_id, p.name AS product_name
         FROM product_variations v
         JOIN products p ON p.id = v.product_id
         WHERE p.is_active = 1 AND v.is_active = 1
         ORDER BY p.id DESC, v.id ASC`
      )
      .all();

    if (!rows.length) {
      await sendTgMessage(chatId, '❌ Nenhum produto ativo encontrado no banco do Discord.');
      return;
    }

    const keyboard = rows.slice(0, 25).map((r) => {
      const linked = r.telegram_group_id ? '✅ ' : '⚪ ';
      const title =
        r.variation_name && r.variation_name.toLowerCase() !== r.product_name.toLowerCase()
          ? `${r.product_name} — ${r.variation_name}`
          : r.product_name;
      return [{ text: `${linked}${title}`.slice(0, 60), callback_data: `linkvar_${r.variation_id}` }];
    });

    await sendTgMessage(
      chatId,
      '⚡ <b>Vincular Entrega Automática Telegram → Discord</b>\n\nEscolha a variação do produto no Discord para vincular a um grupo do Telegram:',
      { parse_mode: 'HTML', reply_markup: { inline_keyboard: keyboard } }
    );
    return;
  }

  if (data.startsWith('linkvar_')) {
    const variationId = Number(data.replace('linkvar_', ''));
    const groups = listTelegramGroups();
    if (!groups.length) {
      await sendTgMessage(chatId, '❌ Nenhum grupo do Telegram sincronizado ainda.');
      return;
    }

    const keyboard = groups.map((g) => [
      { text: `📦 ${g.name}`.slice(0, 60), callback_data: `setlink_${variationId}_${g.id}` },
    ]);
    keyboard.push([{ text: '❌ Desvincular (voltar ao estoque normal)', callback_data: `setlink_${variationId}_NONE` }]);

    await sendTgMessage(chatId, 'Escolha qual grupo do Telegram será entregue automaticamente nesta variação:', {
      reply_markup: { inline_keyboard: keyboard },
    });
    return;
  }

  if (data.startsWith('setlink_')) {
    const rest = data.replace('setlink_', '');
    const sep = rest.indexOf('_');
    const variationId = Number(rest.slice(0, sep));
    const grpKey = rest.slice(sep + 1);

    if (grpKey === 'NONE') {
      linkVariationToGroup(variationId, null);
      await sendTgMessage(chatId, '✅ Vínculo removido! Essa variação voltou para o estoque padrão do Discord.');
      return;
    }

    const grp = getTelegramGroupByKeyOrId(grpKey);
    if (!grp) {
      await sendTgMessage(chatId, '❌ Grupo não encontrado.');
      return;
    }

    linkVariationToGroup(variationId, grp.group_id);
    await sendTgMessage(
      chatId,
      `✅ <b>Vínculo salvo!</b>\n\nToda venda dessa variação no Discord agora vai gerar automaticamente um link único para <b>${escapeHTML(grp.name)}</b> (<code>${grp.group_id}</code>) e rastrear a entrada no pedido.`,
      { parse_mode: 'HTML' }
    );
    return;
  }

  if (data === 'admin_edit_prod') {
    const products = listTelegramGroups();
    if (!products.length) {
      await sendTgMessage(chatId, '❌ Nenhum produto cadastrado para editar.');
      return;
    }
    const keyboard = products.map((p) => [{ text: `✏️ Editar: ${p.name}`, callback_data: `editprod_${p.id}` }]);
    await sendTgMessage(chatId, 'Escolha qual grupo/produto deseja <b>renomear</b>:', {
      parse_mode: 'HTML',
      reply_markup: { inline_keyboard: keyboard },
    });
    return;
  }

  if (data.startsWith('editprod_')) {
    const prodId = data.replace('editprod_', '');
    const product = getTelegramGroupByKeyOrId(prodId);
    if (!product) {
      await sendTgMessage(chatId, '❌ Grupo não encontrado.');
      return;
    }
    adminState.set(userId, { step: 'edit_prod_name_only', prodId: product.id });
    await sendTgMessage(
      chatId,
      `Grupo selecionado: <b>${escapeHTML(product.name)}</b>\n\nDigite o <b>novo NOME</b> exibido:`,
      { parse_mode: 'HTML' }
    );
    return;
  }

  if (data === 'admin_rem_prod') {
    adminState.delete(userId);
    const products = listTelegramGroups();
    if (!products.length) {
      await sendTgMessage(chatId, '❌ Nenhum grupo cadastrado.');
      return;
    }
    const keyboard = products.map((p) => [{ text: `❌ Deletar: ${p.name}`, callback_data: `delprod_${p.id}` }]);
    await sendTgMessage(chatId, 'Escolha qual grupo remover da lista:', {
      parse_mode: 'HTML',
      reply_markup: { inline_keyboard: keyboard },
    });
    return;
  }

  if (data.startsWith('delprod_')) {
    const prodId = data.replace('delprod_', '');
    deleteTelegramGroup(prodId);
    await sendTgMessage(
      chatId,
      '✅ Grupo removido com sucesso!\n<i>Obs: se o grupo receber nova mensagem, ele será cadastrado de novo automaticamente.</i>',
      { parse_mode: 'HTML' }
    );
    return;
  }

  if (data === 'admin_gen') {
    const products = listTelegramGroups();
    if (!products.length) {
      await sendTgMessage(
        chatId,
        '❌ Nenhum grupo cadastrado. Adicione o bot como Administrador num grupo para ele aparecer aqui automaticamente!'
      );
      return;
    }
    const keyboard = products.map((p) => [{ text: p.name, callback_data: `gen_${p.id}` }]);
    await sendTgMessage(chatId, 'Escolha para qual produto deseja gerar o lote de <b>100 links de estoque</b>:', {
      parse_mode: 'HTML',
      reply_markup: { inline_keyboard: keyboard },
    });
    return;
  }

  if (data.startsWith('gen_')) {
    const prodId = data.replace('gen_', '');
    const product = getTelegramGroupByKeyOrId(prodId);
    if (!product) {
      await sendTgMessage(chatId, '❌ Grupo não encontrado.');
      return;
    }
    handleBatchGenerate(chatId, product).catch((err) => {
      console.error('[TELEGRAM] Erro no lote de 100 links:', err.message);
    });
    return;
  }

  if (data === 'admin_add' && Number(userId) === MASTER_ADMIN) {
    adminState.set(userId, { step: 'add_admin' });
    await sendTgMessage(chatId, 'Envie o ID numérico do novo admin:');
    return;
  }

  if (data === 'admin_remove' && Number(userId) === MASTER_ADMIN) {
    adminState.set(userId, { step: 'remove_admin' });
    await sendTgMessage(chatId, 'Envie o ID numérico do admin para remover:');
  }
}

async function handlePrivateAdminMessage(msg) {
  const userId = msg.from?.id;
  const text = String(msg.text || '').trim();
  if (!text) return;

  if (/^\/start\b/i.test(text)) {
    await handleStartCommand(msg);
    return;
  }
  if (text.startsWith('/')) return;

  const st = adminState.get(userId);
  if (!st || !isAdmin(userId)) return;

  ensureTelegramSchema();

  if (st.step === 'check_log_link') {
    adminState.delete(userId);
    const log = findAccessLogByQuery(text);

    if (!log) {
      await sendTgMessage(
        msg.chat.id,
        '⚠️ <b>Nenhum registro encontrado.</b>\n\nCertifique-se de que o link já foi utilizado por um membro para entrar no grupo.',
        { parse_mode: 'HTML' }
      );
      return;
    }

    const caption =
      `✅ <b>Log de Acesso Localizada!</b>\n\n` +
      `📦 <b>Produto:</b> ${escapeHTML(log.product_name)}\n` +
      `👤 <b>Usuário:</b> ${escapeHTML(log.user_name)}\n` +
      `🆔 <b>ID Telegram:</b> <code>${log.user_id}</code>\n` +
      `📱 <b>Username:</b> ${escapeHTML(log.username)}\n` +
      `🕒 <b>Horário de Uso:</b> ${escapeHTML(log.used_at)}\n` +
      (log.order_id ? `🧾 <b>Pedido Discord:</b> <code>#${escapeHTML(log.order_id)}</code>\n` : '') +
      (log.discord_id ? `💬 <b>Discord ID:</b> <code>${escapeHTML(log.discord_id)}</code>\n` : '') +
      `🔗 <b>Link:</b>\n${escapeHTML(log.invite_link)}`;

    try {
      const imgBuffer = await generateAccessLogImage(log);
      await tgSendPhoto(msg.chat.id, imgBuffer, caption, 'log-acesso.png');
    } catch (err) {
      console.warn('[TELEGRAM] Falha ao gerar imagem da log:', err.message);
      await sendTgMessage(msg.chat.id, caption, { parse_mode: 'HTML' });
    }
    return;
  }

  if (st.step === 'edit_prod_name_only') {
    adminState.delete(userId);
    try {
      renameTelegramGroup(st.prodId, text);
      await sendTgMessage(msg.chat.id, `✅ Nome alterado para <b>${escapeHTML(text)}</b> com sucesso!`, {
        parse_mode: 'HTML',
      });
    } catch (err) {
      await sendTgMessage(msg.chat.id, `❌ ${escapeHTML(err.message)}`, { parse_mode: 'HTML' });
    }
    return;
  }

  if (st.step === 'add_admin' && Number(userId) === MASTER_ADMIN) {
    adminState.delete(userId);
    try {
      addTelegramAdmin(text);
      await sendTgMessage(msg.chat.id, '✅ Admin adicionado com sucesso.');
    } catch (err) {
      await sendTgMessage(msg.chat.id, `❌ ${err.message}`);
    }
    return;
  }

  if (st.step === 'remove_admin' && Number(userId) === MASTER_ADMIN) {
    adminState.delete(userId);
    try {
      removeTelegramAdmin(text);
      await sendTgMessage(msg.chat.id, '✅ Admin removido com sucesso.');
    } catch (err) {
      await sendTgMessage(msg.chat.id, `❌ ${err.message}`);
    }
  }
}

function handleMyChatMember(upd) {
  const chat = upd.chat;
  const newStatus = upd.new_chat_member?.status;
  if (!chat || !['group', 'supergroup'].includes(chat.type)) return;

  ensureTelegramSchema();
  if (newStatus === 'administrator' || newStatus === 'member') {
    upsertTelegramGroup(chat.id, chat.title);
  } else if (newStatus === 'left' || newStatus === 'kicked') {
    deleteTelegramGroup(String(chat.id));
  }
}

async function handleChatMember(upd) {
  const chat = upd.chat;
  const newMember = upd.new_chat_member;
  const oldMember = upd.old_chat_member;
  const inviteLink = upd.invite_link;

  if (!chat || !newMember || !oldMember) return;

  const entrou =
    ['left', 'kicked', 'restricted'].includes(oldMember.status) && newMember.status === 'member';
  if (!entrou || !inviteLink?.invite_link) return;

  ensureTelegramSchema();
  const db = getDb();

  const fullName =
    [newMember.user?.first_name, newMember.user?.last_name].filter(Boolean).join(' ') || 'Usuário';
  const usernameOnly = newMember.user?.username ? `@${newMember.user.username}` : 'Sem @username';
  const userNameDisplay = fullName + (newMember.user?.username ? ` (@${newMember.user.username})` : '');
  const userId = String(newMember.user?.id || '');
  const linkUrl = String(inviteLink.invite_link).trim();
  const timestamp = nowBR();

  const groupRow = db.prepare('SELECT name FROM tg_groups WHERE group_id = ?').get(String(chat.id));
  const matchedOrder = matchOrderByInviteLink(linkUrl);

  const prodName = groupRow?.name || matchedOrder?.product_name || chat.title || `Grupo ${chat.id}`;
  const orderId = matchedOrder?.order_id || null;
  const discordId = matchedOrder?.discord_id || null;

  db.prepare(
    `INSERT INTO tg_access_logs
     (invite_link, order_id, discord_id, user_id, user_name, username, product_name, group_id, used_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(linkUrl, orderId, discordId, userId, fullName, usernameOnly, prodName, String(chat.id), timestamp);

  db.prepare(
    `UPDATE tg_invite_links
     SET used_at = ?, used_by_tg_id = ?, used_by_name = ?, used_by_username = ?
     WHERE invite_link = ?`
  ).run(timestamp, userId, fullName, usernameOnly, linkUrl);

  logEvent({
    eventType: 'TELEGRAM_ACCESS_REDEEMED',
    discordId: discordId || null,
    orderId: orderId || null,
    details: {
      inviteLink: linkUrl,
      tgUserId: userId,
      tgName: fullName,
      tgUsername: usernameOnly,
      productName: prodName,
      groupId: String(chat.id),
      usedAt: timestamp,
    },
  });

  if (LOG_GROUP_ID) {
    const logText =
      `📥 <b>NOVO ACESSO RESGATADO (ESTOQUE)</b>\n\n` +
      `📦 <b>Produto/Grupo:</b> ${escapeHTML(prodName)}\n` +
      `👤 <b>Membro:</b> ${escapeHTML(userNameDisplay)}\n` +
      `🆔 <b>ID Telegram:</b> <code>${userId}</code>\n` +
      (orderId ? `🧾 <b>Pedido Discord:</b> <code>#${escapeHTML(orderId)}</code>\n` : '') +
      (discordId ? `💬 <b>Discord ID:</b> <code>${escapeHTML(discordId)}</code>\n` : '') +
      `🔗 <b>Link Utilizado:</b>\n${escapeHTML(linkUrl)}\n` +
      `🕒 <b>Hora:</b> ${timestamp}`;

    sendTgMessage(LOG_GROUP_ID, logText, { parse_mode: 'HTML' }).catch((err) => {
      console.error('[TELEGRAM] Erro ao enviar para o grupo de logs:', err.message);
    });
  }

  await sendDiscordAccessLog({
    prodName,
    fullName,
    usernameOnly,
    userId,
    timestamp,
    linkUrl,
    orderId,
    discordId,
  });
}

async function processUpdate(update) {
  try {
    if (update.my_chat_member) {
      handleMyChatMember(update.my_chat_member);
      return;
    }
    if (update.chat_member) {
      await handleChatMember(update.chat_member);
      return;
    }
    if (update.callback_query) {
      await handleCallbackQuery(update.callback_query);
      return;
    }
    if (update.message) {
      const chatType = update.message.chat?.type;
      if (chatType === 'group' || chatType === 'supergroup') {
        upsertTelegramGroup(update.message.chat.id, update.message.chat.title);
      } else if (chatType === 'private') {
        await handlePrivateAdminMessage(update.message);
      }
    }
  } catch (err) {
    console.error('[TELEGRAM] Erro ao processar update:', err.message);
  }
}

// -------------------- POLLING LOOP (LONG POLLING) --------------------

async function pollLoop() {
  while (pollingActive) {
    pollAbortController = new AbortController();
    try {
      const updates = await tgApi(
        'getUpdates',
        {
          offset: updateOffset,
          timeout: 30,
          allowed_updates: ['message', 'callback_query', 'chat_member', 'my_chat_member'],
        },
        { timeoutMs: 40000, signal: pollAbortController.signal }
      );

      if (Array.isArray(updates) && updates.length > 0) {
        for (const upd of updates) {
          if (typeof upd.update_id === 'number') {
            updateOffset = upd.update_id + 1;
          }
          await processUpdate(upd);
        }
      }
    } catch (err) {
      if (!pollingActive) break;
      const msg = String(err.message || '');
      if (err.status === 409 || msg.includes('409')) {
        console.error('[TELEGRAM] Conflito 409: existe outra instância do bot Telegram rodando. Desligue o serviço antigo na Railway!');
        await sleep(10000);
      } else if (err.name !== 'AbortError') {
        console.warn('[TELEGRAM] Erro no polling:', msg);
        await sleep(3000);
      }
    }
  }
}

async function startTelegramBot(discordClient = null) {
  discordClientRef = discordClient || discordClientRef;
  ensureTelegramSchema();

  if (discordClientRef) {
    await ensureLogChannel(discordClientRef, 'log_telegram_access_channel_id').catch(() => {});
  }

  if (!TELEGRAM_TOKEN) {
    console.log('[TELEGRAM] TELEGRAM_BOT_TOKEN não configurado — integração Telegram em standby.');
    return false;
  }

  if (pollingActive) return true;

  try {
    const me = await tgApi('getMe');
    botIdentity = me;
    console.log(`[TELEGRAM] Conectado como @${me.username} (id ${me.id})`);

    const wh = await tgApi('getWebhookInfo').catch(() => null);
    if (wh?.url) {
      console.warn(`[TELEGRAM] Aviso: webhook ativo (${wh.url}) pode bloquear o polling.`);
    }
  } catch (err) {
    console.error('[TELEGRAM] Falha ao conectar na API do Telegram:', err.message);
    return false;
  }

  pollingActive = true;
  pollLoop().catch((err) => console.error('[TELEGRAM] Loop encerrado:', err.message));
  return true;
}

function stopTelegramBot() {
  pollingActive = false;
  if (pollAbortController) {
    try {
      pollAbortController.abort();
    } catch {}
    pollAbortController = null;
  }
}

module.exports = {
  ensureTelegramSchema,
  startTelegramBot,
  stopTelegramBot,
  listTelegramGroups,
  getTelegramGroupByKeyOrId,
  renameTelegramGroup,
  deleteTelegramGroup,
  listTelegramAdmins,
  addTelegramAdmin,
  removeTelegramAdmin,
  linkVariationToGroup,
  createRawInviteLink,
  generateBatchInviteLinks,
  createOrderInviteLink,
  generateAccessLogImage,
  getAccessLogsByOrderId,
  getAccessLogsByDiscordId,
  getAccessLogByInviteLink,
  findAccessLogByQuery,
  getRecentAccessLogs,
  getInviteLinksByOrderId,
  getTelegramStats,
};