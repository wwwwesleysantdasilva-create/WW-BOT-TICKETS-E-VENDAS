const {
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  SectionBuilder,
  ThumbnailBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  FileBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
} = require('discord.js');
const theme = require('./theme');
const emojis = require('./emojis');

const PANEL_FILES_SYMBOL = Symbol('panelAttachedFiles');

function isValidMediaUrl(url) {
  return /^(https?:\/\/|attachment:\/\/)\S+$/i.test(String(url || '').trim());
}

function attachFiles(target, files = []) {
  if (!target || typeof target !== 'object') return target;
  const list = (Array.isArray(files) ? files : [files]).filter(Boolean);
  if (list.length === 0) return target;
  const existing = Array.isArray(target[PANEL_FILES_SYMBOL]) ? target[PANEL_FILES_SYMBOL] : [];
  target[PANEL_FILES_SYMBOL] = [...existing, ...list];
  return target;
}

function extractAttachedFiles(target) {
  if (!target) return [];
  const collected = [];
  if (typeof target === 'object' && Array.isArray(target[PANEL_FILES_SYMBOL])) {
    collected.push(...target[PANEL_FILES_SYMBOL]);
  }
  if (Array.isArray(target)) {
    for (const item of target) {
      if (item && typeof item === 'object' && Array.isArray(item[PANEL_FILES_SYMBOL])) {
        collected.push(...item[PANEL_FILES_SYMBOL]);
      }
    }
  }
  return collected;
}

function mergeUniqueFiles(autoFiles = [], explicitFiles = []) {
  const merged = [...autoFiles, ...explicitFiles].filter(Boolean);
  const seen = new Set();
  const unique = [];
  for (const file of merged) {
    const key = file?.name || (typeof file === 'string' ? file : null);
    if (key && seen.has(key)) continue;
    if (key) seen.add(key);
    unique.push(file);
  }
  return unique;
}

function resolveEmojiText(text) {
  if (typeof text !== 'string') return '';
  return typeof emojis.resolveText === 'function' ? emojis.resolveText(text) : text;
}

function resolveAccentColor(color) {
  if (color === null || color === undefined) return null;
  if (typeof color === 'number' && Number.isFinite(color)) return color;
  if (typeof color === 'string') {
    const hex = color.trim().replace(/^#/, '');
    if (/^[0-9a-f]{6}$/i.test(hex)) return parseInt(hex, 16);
  }
  return null;
}

function createContainer({
  color = null,
  topImageUrl = null,
  title = '',
  subtitle = '',
  sections = [],
  thumbnailUrl = null,
  imageUrl = null,
  actionRows = [],
  footer = '',
} = {}) {
  const container = new ContainerBuilder();
  const accent = resolveAccentColor(color);

  if (accent !== null) {
    container.setAccentColor(accent);
  }

  const validThumb = /^https?:\/\/\S+$/i.test(String(thumbnailUrl || '').trim())
    ? String(thumbnailUrl).trim()
    : null;

  let hasBlock = false;

  if (topImageUrl && isValidMediaUrl(topImageUrl)) {
    container.addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems(
        new MediaGalleryItemBuilder().setURL(String(topImageUrl).trim())
      )
    );
    hasBlock = true;
  }

  if (title) {
    if (hasBlock) {
      container.addSeparatorComponents(
        new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small)
      );
    }
    const resolvedTitle = resolveEmojiText(theme.truncate(title, 240));
    const resolvedSub = subtitle ? resolveEmojiText(theme.truncate(subtitle, 600)) : '';
    const headerContent = resolvedSub ? `### ${resolvedTitle}\n${resolvedSub}` : `### ${resolvedTitle}`;
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(headerContent));
    hasBlock = true;
  }

  const validSections = (Array.isArray(sections) ? sections : [sections])
    .filter((s) => typeof s === 'string' && s.trim().length > 0)
    .map((s) => resolveEmojiText(theme.truncate(s, 2200)));

  validSections.forEach((text, index) => {
    if (hasBlock) {
      container.addSeparatorComponents(
        new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small)
      );
    }

    if (index === 0 && validThumb) {
      container.addSectionComponents(
        new SectionBuilder()
          .addTextDisplayComponents(new TextDisplayBuilder().setContent(text))
          .setThumbnailAccessory(new ThumbnailBuilder().setURL(validThumb))
      );
    } else {
      container.addTextDisplayComponents(new TextDisplayBuilder().setContent(text));
    }
    hasBlock = true;
  });

  if (imageUrl && isValidMediaUrl(imageUrl)) {
    if (hasBlock) {
      container.addSeparatorComponents(
        new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small)
      );
    }
    container.addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems(
        new MediaGalleryItemBuilder().setURL(String(imageUrl).trim())
      )
    );
    hasBlock = true;
  }

  if (Array.isArray(actionRows) && actionRows.length > 0) {
    if (hasBlock) {
      container.addSeparatorComponents(
        new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small)
      );
    }
    for (const row of actionRows) {
      if (row) container.addActionRowComponents(row);
    }
    hasBlock = true;
  }

  if (footer && typeof footer === 'string' && footer.trim()) {
    if (hasBlock) {
      container.addSeparatorComponents(
        new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small)
      );
    }
    const cleanFooter = resolveEmojiText(footer.trim());
    const formatted = cleanFooter.startsWith('-#') ? cleanFooter : `-# ${cleanFooter}`;
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(theme.truncate(formatted, 350))
    );
  }

  return container;
}

function withOutsideRows(container, actionRows = []) {
  const carriedFiles = extractAttachedFiles(container);
  const base = Array.isArray(container) ? container.filter(Boolean) : [container];
  const validRows = Array.isArray(actionRows) ? actionRows.filter(Boolean) : [];
  const result = validRows.length > 0 ? [...base, ...validRows] : base.length === 1 ? base[0] : base;
  if (carriedFiles.length > 0) {
    attachFiles(result, carriedFiles);
  }
  return result;
}

function makeRedirectRow(url, label = 'Acessar', emojiKey = null) {
  if (!url || !/^https?:\/\/\S+$/i.test(String(url).trim())) return [];
  const btn = new ButtonBuilder()
    .setLabel(label)
    .setStyle(ButtonStyle.Link)
    .setURL(String(url).trim());

  if (emojiKey && typeof emojis.toComponent === 'function') {
    const parsed = emojis.toComponent(emojiKey);
    if (parsed) btn.setEmoji(parsed);
  }

  return [new ActionRowBuilder().addComponents(btn)];
}

function stripFlags(payload) {
  if (!payload || typeof payload !== 'object') return payload;
  const { flags: _ignored, ...rest } = payload;
  return rest;
}

function buildFileComponents(list, files = []) {
  if (!Array.isArray(files) || files.length === 0) return [];

  const serialized = JSON.stringify(
    list.map((c) => (c && typeof c.toJSON === 'function' ? c.toJSON() : c))
  );

  const fileComponents = [];

  for (const file of files) {
    const fileName =
      file?.name || (typeof file === 'string' ? file.split(/[\\/]/).pop() : null);
    if (!fileName) continue;

    if (serialized.includes(`attachment://${fileName}`)) continue;

    const url = `attachment://${fileName}`;
    if (typeof FileBuilder === 'function') {
      fileComponents.push(new FileBuilder().setURL(url));
    } else {
      fileComponents.push({
        type: 13,
        file: { url },
      });
    }
  }

  return fileComponents;
}

function buildV2Payload(containers, { ephemeral = false, files = [], allowedMentions = undefined } = {}) {
  const list = Array.isArray(containers) ? [...containers] : [containers];
  const finalFiles = mergeUniqueFiles(extractAttachedFiles(containers), files);
  const fileComponents = buildFileComponents(list, finalFiles);
  const flags = ephemeral
    ? MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral
    : MessageFlags.IsComponentsV2;

  const payload = {
    components: [...list, ...fileComponents],
    flags,
  };

  if (finalFiles.length > 0) {
    payload.files = finalFiles;
  }

  if (allowedMentions !== undefined) {
    payload.allowedMentions = allowedMentions;
  }

  return payload;
}

function buildV2UpdatePayload(containers, { files = [], allowedMentions = undefined } = {}) {
  const list = Array.isArray(containers) ? [...containers] : [containers];
  const finalFiles = mergeUniqueFiles(extractAttachedFiles(containers), files);
  const fileComponents = buildFileComponents(list, finalFiles);
  const payload = {
    components: [...list, ...fileComponents],
  };
  if (finalFiles.length > 0) {
    payload.files = finalFiles;
  }
  if (allowedMentions !== undefined) {
    payload.allowedMentions = allowedMentions;
  }
  return payload;
}

function buildLoadingContainer(text = 'Carregando...') {
  const loadingEmoji = (typeof emojis.get === 'function' ? emojis.get('loading') : null) || emojis.loading || '<a:loading:1562856824267472906>';
  return new ContainerBuilder().addTextDisplayComponents(
    new TextDisplayBuilder().setContent(`${loadingEmoji} **${text}**`)
  );
}

function buildLoadingPayload(text = 'Carregando...', { ephemeral = true } = {}) {
  return buildV2Payload(buildLoadingContainer(text), { ephemeral });
}

function buildLoadingUpdatePayload(text = 'Carregando...') {
  return buildV2UpdatePayload(buildLoadingContainer(text));
}

function buildStatusPayload({
  type = 'neutral',
  title = '',
  subtitle = '',
  message = '',
  sections = null,
  thumbnailUrl = null,
  imageUrl = null,
  footer = '',
  actionRows = [],
  ephemeral = true,
  files = [],
  buttonsOutside = true,
} = {}) {
  const colorMap = {
    primary: null,
    success: theme.colors.success,
    warning: theme.colors.warning,
    danger: theme.colors.danger,
    neutral: null,
  };

  const validRows = Array.isArray(actionRows) ? actionRows.filter(Boolean) : [];
  const finalSections = Array.isArray(sections) ? sections : message ? [message] : [];

  const container = createContainer({
    color: type in colorMap ? colorMap[type] : null,
    title,
    subtitle,
    sections: finalSections,
    thumbnailUrl,
    imageUrl,
    actionRows: buttonsOutside ? [] : validRows,
    footer,
  });

  const components = buttonsOutside ? withOutsideRows(container, validRows) : container;
  return buildV2Payload(components, { ephemeral, files });
}

module.exports = {
  attachFiles,
  extractAttachedFiles,
  createContainer,
  withOutsideRows,
  makeRedirectRow,
  stripFlags,
  buildV2Payload,
  buildV2UpdatePayload,
  buildLoadingContainer,
  buildLoadingPayload,
  buildLoadingUpdatePayload,
  buildStatusPayload,
};