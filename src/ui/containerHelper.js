const {
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  FileBuilder,
  MessageFlags,
} = require('discord.js');
const theme = require('./theme');
const emojis = require('./emojis');

function createContainer({
  color = null,
  title = '',
  sections = [],
  imageUrl = null,
  actionRows = [],
  footer = '',
} = {}) {
  const container = new ContainerBuilder();

  if (color !== null && color !== undefined) {
    container.setAccentColor(color);
  }

  if (title) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`### ${theme.truncate(title, 240)}`)
    );
  }

  const validSections = sections
    .filter((s) => typeof s === 'string' && s.trim().length > 0)
    .map((s) => theme.truncate(s, 1800));

  validSections.forEach((text, index) => {
    if (title || index > 0) {
      container.addSeparatorComponents(
        new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small)
      );
    }
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(text));
  });

  if (imageUrl) {
    container.addSeparatorComponents(
      new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small)
    );
    container.addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems(
        new MediaGalleryItemBuilder().setURL(imageUrl)
      )
    );
  }

  if (Array.isArray(actionRows) && actionRows.length > 0) {
    container.addSeparatorComponents(
      new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small)
    );
    for (const row of actionRows) {
      if (row) container.addActionRowComponents(row);
    }
  }

  if (footer) {
    container.addSeparatorComponents(
      new SeparatorBuilder().setDivider(false).setSpacing(SeparatorSpacingSize.Small)
    );
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`-# ${theme.truncate(footer, 200)}`)
    );
  }

  return container;
}

function withOutsideRows(container, actionRows = []) {
  const validRows = Array.isArray(actionRows) ? actionRows.filter(Boolean) : [];
  return validRows.length > 0 ? [container, ...validRows] : container;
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

function buildV2Payload(containers, { ephemeral = false, files = [] } = {}) {
  const list = Array.isArray(containers) ? [...containers] : [containers];
  const fileComponents = buildFileComponents(list, files);
  const flags = ephemeral
    ? MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral
    : MessageFlags.IsComponentsV2;

  const payload = {
    components: [...list, ...fileComponents],
    flags,
  };

  if (files && files.length > 0) {
    payload.files = files;
  }

  return payload;
}

function buildV2UpdatePayload(containers, { files = [] } = {}) {
  const list = Array.isArray(containers) ? [...containers] : [containers];
  const fileComponents = buildFileComponents(list, files);
  const payload = {
    components: [...list, ...fileComponents],
  };
  if (files && files.length > 0) {
    payload.files = files;
  }
  return payload;
}

function buildLoadingContainer(text = 'Carregando...') {
  return createContainer({
    color: null,
    sections: [`${emojis.loading} **${text}**`],
  });
}

function buildLoadingPayload(text = 'Carregando...', { ephemeral = true } = {}) {
  return buildV2Payload(buildLoadingContainer(text), { ephemeral });
}

function buildLoadingUpdatePayload(text = 'Carregando...') {
  return buildV2UpdatePayload(buildLoadingContainer(text));
}

function buildStatusPayload({
  type = 'neutral',
  title,
  message,
  footer = '',
  actionRows = [],
  ephemeral = true,
  files = [],
  buttonsOutside = true,
}) {
  const colorMap = {
    primary: null,
    success: theme.colors.success,
    warning: theme.colors.warning,
    danger: theme.colors.danger,
    neutral: null,
  };

  const validRows = Array.isArray(actionRows) ? actionRows.filter(Boolean) : [];

  const container = createContainer({
    color: type in colorMap ? colorMap[type] : null,
    title,
    sections: [message],
    actionRows: buttonsOutside ? [] : validRows,
    footer,
  });

  const components = buttonsOutside ? withOutsideRows(container, validRows) : container;
  return buildV2Payload(components, { ephemeral, files });
}

module.exports = {
  createContainer,
  withOutsideRows,
  buildV2Payload,
  buildV2UpdatePayload,
  buildLoadingPayload,
  buildLoadingUpdatePayload,
  buildStatusPayload,
};