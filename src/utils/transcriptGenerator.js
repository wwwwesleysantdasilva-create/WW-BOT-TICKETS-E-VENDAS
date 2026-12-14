const fs = require('fs');
const path = require('path');
const { paths } = require('../config/env');
const theme = require('../ui/theme');
const { COMPANY_NAME, LOGO_DATA_URI } = require('../ui/brandAssets');

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatDiscordMarkdown(text) {
  let safe = escapeHtml(text);
  safe = safe.replace(/```(?:[a-zA-Z0-9]+)?\n?([\s\S]*?)```/g, '<pre><code>$1</code></pre>');
  safe = safe.replace(/`([^`]+)`/g, '<code class="inline">$1</code>');
  safe = safe.replace(/^### (.+)$/gm, '<div class="md-h3">$1</div>');
  safe = safe.replace(/^-# (.+)$/gm, '<div class="md-sub">$1</div>');
  safe = safe.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  safe = safe.replace(/\*(.+?)\*/g, '<em>$1</em>');
  safe = safe.replace(/\n/g, '<br>');
  return safe;
}

function extractComponentsV2(components = []) {
  const blocks = [];
  if (!Array.isArray(components)) return blocks;

  for (const comp of components) {
    const raw = typeof comp.toJSON === 'function' ? comp.toJSON() : comp;
    if (!raw) continue;

    if (raw.type === 10 && raw.content) {
      blocks.push({ kind: 'text', content: raw.content });
    }

    if (raw.type === 12 && Array.isArray(raw.items)) {
      for (const item of raw.items) {
        const url = item?.media?.url || item?.url;
        if (url) blocks.push({ kind: 'image', url });
      }
    }

    if (Array.isArray(raw.components)) {
      const nested = extractComponentsV2(raw.components);
      if (raw.type === 17 && nested.length > 0) {
        blocks.push({
          kind: 'container',
          accentColor: raw.accent_color ? `#${Number(raw.accent_color).toString(16).padStart(6, '0')}` : '#94a3b8',
          children: nested,
        });
      } else {
        blocks.push(...nested);
      }
    }

    if (raw.accessory?.media?.url) {
      blocks.push({ kind: 'image', url: raw.accessory.media.url });
    }
  }

  return blocks;
}

function renderV2BlocksHtml(blocks) {
  return blocks
    .map((b) => {
      if (b.kind === 'container') {
        return `<div class="v2-container" style="border-left-color: ${b.accentColor};">${renderV2BlocksHtml(b.children)}</div>`;
      }
      if (b.kind === 'text') {
        return `<div class="v2-text">${formatDiscordMarkdown(b.content)}</div>`;
      }
      if (b.kind === 'image') {
        return `<div class="att-img"><a href="${escapeHtml(b.url)}" target="_blank"><img src="${escapeHtml(b.url)}" alt="media"></a></div>`;
      }
      return '';
    })
    .join('');
}

async function fetchAllChannelMessages(channel, maxMessages = 2000) {
  const all = [];
  let lastId = null;

  while (all.length < maxMessages) {
    const opts = { limit: 100 };
    if (lastId) opts.before = lastId;

    const batch = await channel.messages.fetch(opts).catch(() => null);
    if (!batch || batch.size === 0) break;

    for (const msg of batch.values()) {
      all.push(msg);
    }

    lastId = batch.last().id;
    if (batch.size < 100) break;
  }

  return all.reverse();
}

function renderMessagesListHtml(messages = []) {
  return messages
    .map((msg) => {
      const author = msg.author || { username: 'Desconhecido', id: '0', bot: false };
      const avatar =
        typeof author.displayAvatarURL === 'function'
          ? author.displayAvatarURL({ extension: 'png', size: 64 })
          : '';
      const badge = author.bot ? '<span class="badge bot">BOT</span>' : '';
      const ts = theme.formatDateBR(msg.createdAt);

      const contentHtml = msg.content
        ? `<div class="msg-text">${formatDiscordMarkdown(msg.content)}</div>`
        : '';

      const embedsHtml = (msg.embeds || [])
        .map((e) => {
          const color = e.hexColor || '#5865f2';
          const fields = (e.fields || [])
            .map((f) => `<div class="embed-field"><strong>${escapeHtml(f.name)}</strong><div>${formatDiscordMarkdown(f.value)}</div></div>`)
            .join('');
          return `<div class="embed" style="border-left-color: ${color};">
            ${e.title ? `<div class="embed-title">${escapeHtml(e.title)}</div>` : ''}
            ${e.description ? `<div class="embed-desc">${formatDiscordMarkdown(e.description)}</div>` : ''}
            ${fields}
          </div>`;
        })
        .join('');

      const v2Blocks = extractComponentsV2(msg.components || []);
      const v2Html = v2Blocks.length > 0 ? renderV2BlocksHtml(v2Blocks) : '';

      const attachmentsHtml = [...(msg.attachments?.values() || [])]
        .map((att) => {
          const isImg = att.contentType?.startsWith('image/') || /\.(png|jpe?g|gif|webp)$/i.test(att.name || '');
          if (isImg) {
            return `<div class="att-img"><a href="${escapeHtml(att.url)}" target="_blank"><img src="${escapeHtml(att.url)}" alt="${escapeHtml(att.name)}"></a></div>`;
          }
          return `<div class="att-file">Anexo: <a href="${escapeHtml(att.url)}" target="_blank">${escapeHtml(att.name || att.url)}</a></div>`;
        })
        .join('');

      return `
      <div class="msg" data-id="${escapeHtml(msg.id)}">
        <div class="avatar">${avatar ? `<img src="${escapeHtml(avatar)}" alt="avatar">` : '<div class="avatar-ph"></div>'}</div>
        <div class="msg-body">
          <div class="msg-head">
            <span class="author">${escapeHtml(author.globalName || author.username)}</span>
            ${badge}
            <span class="author-id">(${escapeHtml(author.id)})</span>
            <span class="ts">${escapeHtml(ts)}</span>
          </div>
          ${contentHtml}
          ${v2Html}
          ${embedsHtml}
          ${attachmentsHtml}
        </div>
      </div>`;
    })
    .join('\n');
}

async function renderLiveChannelMessagesHtml(channel, maxMessages = 2000) {
  const messages = await fetchAllChannelMessages(channel, maxMessages);
  return {
    count: messages.length,
    html: renderMessagesListHtml(messages),
  };
}

function extractTranscriptMessagesHtml(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const match = raw.match(/<div class="messages">([\s\S]*?)<\/div>\s*<div class="footer">/i);
    if (!match) return null;
    return match[1].trim();
  } catch {
    return null;
  }
}

async function generateChannelTranscript(channel, {
  prefix = 'ticket',
  referenceId = 'unknown',
  title = 'Transcript',
  metadata = {},
} = {}) {
  const messages = await fetchAllChannelMessages(channel);
  const generatedAt = theme.formatDateBR(new Date());

  const metaHtml = Object.entries(metadata)
    .map(([k, v]) => `<div class="meta-item"><span class="meta-k">${escapeHtml(k)}:</span> <span class="meta-v">${escapeHtml(v)}</span></div>`)
    .join('');

  const messagesHtml = renderMessagesListHtml(messages);

  const html = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${escapeHtml(COMPANY_NAME)} — ${escapeHtml(title)}</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; padding: 24px; background: #1e1f22; color: #dbdee1; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; line-height: 1.45; }
  .wrap { max-width: 960px; margin: 0 auto; background: #2b2d31; border-radius: 10px; overflow: hidden; border: 1px solid #3f4147; }
  .header { padding: 20px 24px; background: #111214; border-bottom: 2px solid #d4af37; display: flex; align-items: center; gap: 16px; }
  .brand-logo { width: 52px; height: 52px; border-radius: 10px; object-fit: contain; background: #1a1b1e; padding: 4px; border: 1px solid #3f4147; }
  .header-info { flex: 1; }
  .brand-tag { font-size: 11px; letter-spacing: 1px; text-transform: uppercase; color: #d4af37; font-weight: 700; margin-bottom: 2px; }
  .header h1 { margin: 0 0 8px 0; font-size: 20px; color: #ffffff; }
  .meta-grid { display: flex; flex-wrap: wrap; gap: 8px 18px; font-size: 13px; color: #b5bac1; }
  .meta-k { color: #d4af37; font-weight: 600; }
  .messages { padding: 16px 24px; }
  .msg { display: flex; gap: 14px; padding: 10px 0; border-bottom: 1px solid #35373c; }
  .msg:last-child { border-bottom: none; }
  .avatar img, .avatar-ph { width: 40px; height: 40px; border-radius: 50%; object-fit: cover; background: #3f4147; }
  .msg-body { flex: 1; min-width: 0; }
  .msg-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 4px; }
  .author { font-weight: 600; color: #f2f3f5; }
  .author-id { font-size: 11px; color: #80848e; font-family: monospace; }
  .ts { font-size: 11px; color: #949ba4; margin-left: auto; }
  .badge.bot { background: #5865f2; color: #fff; font-size: 10px; font-weight: 700; padding: 1px 5px; border-radius: 3px; }
  .msg-text, .v2-text { word-wrap: break-word; font-size: 14px; margin-bottom: 6px; }
  .v2-container { background: #232428; border-left: 4px solid #d4af37; border-radius: 6px; padding: 12px 14px; margin: 6px 0; }
  .embed { background: #232428; border-left: 4px solid #5865f2; border-radius: 4px; padding: 10px 12px; margin: 6px 0; }
  .embed-title { font-weight: 700; margin-bottom: 4px; color: #fff; }
  .embed-field { margin-top: 6px; }
  .md-h3 { font-size: 16px; font-weight: 700; color: #fff; margin: 4px 0; }
  .md-sub { font-size: 12px; color: #949ba4; margin-top: 4px; }
  code.inline { background: #1e1f22; padding: 2px 5px; border-radius: 4px; font-family: Consolas, monospace; font-size: 13px; color: #e6edf3; }
  pre { background: #1e1f22; padding: 10px; border-radius: 6px; overflow-x: auto; font-size: 13px; border: 1px solid #3f4147; }
  .att-img img { max-width: 380px; max-height: 320px; border-radius: 6px; margin-top: 6px; border: 1px solid #3f4147; }
  .att-file { margin-top: 6px; font-size: 13px; }
  .att-file a { color: #00a8fc; }
  .footer { padding: 14px 24px; background: #111214; font-size: 12px; color: #80848e; text-align: center; }
</style>
</head>
<body>
  <div class="wrap">
    <div class="header">
      <img class="brand-logo" src="${LOGO_DATA_URI}" alt="${escapeHtml(COMPANY_NAME)}">
      <div class="header-info">
        <div class="brand-tag">${escapeHtml(COMPANY_NAME)}</div>
        <h1>${escapeHtml(title)}</h1>
        <div class="meta-grid">
          <div class="meta-item"><span class="meta-k">Canal:</span> <span class="meta-v">#${escapeHtml(channel.name)} (${escapeHtml(channel.id)})</span></div>
          <div class="meta-item"><span class="meta-k">Total Mensagens:</span> <span class="meta-v">${messages.length}</span></div>
          <div class="meta-item"><span class="meta-k">Gerado em:</span> <span class="meta-v">${escapeHtml(generatedAt)}</span></div>
          ${metaHtml}
        </div>
      </div>
    </div>
    <div class="messages">
      ${messagesHtml || '<div style="color:#80848e;">Nenhuma mensagem encontrada neste canal.</div>'}
    </div>
    <div class="footer">${escapeHtml(COMPANY_NAME)} — Transcript visual auditavel gerado automaticamente</div>
  </div>
</body>
</html>`;

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const safeRef = String(referenceId).replace(/[^a-zA-Z0-9_-]/g, '');
  const fileName = `${prefix}_${safeRef}_${stamp}.html`;
  const fullPath = path.join(paths.transcriptsDir, fileName);

  fs.writeFileSync(fullPath, html, 'utf8');
  return fullPath;
}

module.exports = {
  generateChannelTranscript,
  renderLiveChannelMessagesHtml,
  extractTranscriptMessagesHtml,
};