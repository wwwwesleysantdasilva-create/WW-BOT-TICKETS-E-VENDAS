const {
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
} = require('discord.js');
const theme = require('./theme');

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

function buildV2Payload(containers, { ephemeral = false, files = [] } = {}) {
  const list = Array.isArray(containers) ? containers : [containers];
  const flags = ephemeral
    ? MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral
    : MessageFlags.IsComponentsV2;

  const payload = {
    components: list,
    flags,
  };

  if (files && files.length > 0) {
    payload.files = files;
  }

  return payload;
}

function buildV2UpdatePayload(containers, { files = [] } = {}) {
  const list = Array.isArray(containers) ? containers : [containers];
  const payload = {
    components: list,
  };
  if (files && files.length > 0) {
    payload.files = files;
  }
  return payload;
}

function buildStatusPayload({
  type = 'neutral',
  title,
  message,
  footer = '',
  actionRows = [],
  ephemeral = true,
  files = [],
}) {
  const colorMap = {
    primary: null,
    success: theme.colors.success,
    warning: theme.colors.warning,
    danger: theme.colors.danger,
    neutral: null,
  };

  const container = createContainer({
    color: type in colorMap ? colorMap[type] : null,
    title,
    sections: [message],
    actionRows,
    footer,
  });

  return buildV2Payload(container, { ephemeral, files });
}

module.exports = {
  createContainer,
  buildV2Payload,
  buildV2UpdatePayload,
  buildStatusPayload,
};