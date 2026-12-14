const fs = require('fs');
const path = require('path');
require('dotenv').config();

const REQUIRED_VARS = ['DISCORD_TOKEN', 'DISCORD_CLIENT_ID', 'ENCRYPTION_KEY'];

function validateEnv() {
  const missing = REQUIRED_VARS.filter((key) => !process.env[key] || !process.env[key].trim());
  if (missing.length > 0) {
    throw new Error(`Variaveis de ambiente obrigatorias ausentes: ${missing.join(', ')}`);
  }
}

const dataDir = path.resolve(process.env.DATA_DIR || './data');

const paths = {
  dataDir,
  dbFile: path.join(dataDir, 'database.sqlite'),
  backupsDir: path.join(dataDir, 'backups'),
  transcriptsDir: path.join(dataDir, 'transcripts'),
  medDir: path.join(dataDir, 'med'),
  logsDir: path.join(dataDir, 'logs'),
};

function ensureStorageDirectories() {
  const dirs = [
    paths.dataDir,
    paths.backupsDir,
    paths.transcriptsDir,
    paths.medDir,
    paths.logsDir,
  ];
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }
}

module.exports = {
  validateEnv,
  ensureStorageDirectories,
  paths,
  env: {
    discordToken: process.env.DISCORD_TOKEN,
    discordClientId: process.env.DISCORD_CLIENT_ID,
    discordGuildId: process.env.DISCORD_GUILD_ID || '',
    port: Number(process.env.PORT || 3000),
    publicBaseUrl: (process.env.PUBLIC_BASE_URL || '').replace(/\/+$/, ''),
    webhookSecret: process.env.WEBHOOK_SECRET || 'default_webhook_secret_change_me',
    encryptionKey: process.env.ENCRYPTION_KEY || 'dev_insecure_key_change_in_prod',
    timezone: process.env.TZ || 'America/Sao_Paulo',
  },
};
