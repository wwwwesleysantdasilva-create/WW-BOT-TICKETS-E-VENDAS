const path = require('path');
const Database = require('better-sqlite3');
const { paths, ensureStorageDirectories } = require('../config/env');
const { SCHEMA_SQL, DEFAULT_SETTINGS } = require('./schema');

let dbInstance = null;

function initDatabase() {
  if (dbInstance) return dbInstance;

  ensureStorageDirectories();

  dbInstance = new Database(paths.dbFile);
  dbInstance.pragma('journal_mode = WAL');
  dbInstance.pragma('foreign_keys = ON');
  dbInstance.pragma('busy_timeout = 5000');

  dbInstance.exec(SCHEMA_SQL);

  const insertSetting = dbInstance.prepare(
    'INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)'
  );
  const seedTransaction = dbInstance.transaction((entries) => {
    for (const [key, value] of entries) {
      insertSetting.run(key, String(value));
    }
  });
  seedTransaction(Object.entries(DEFAULT_SETTINGS));

  return dbInstance;
}

function getDb() {
  if (!dbInstance) {
    return initDatabase();
  }
  return dbInstance;
}

function getSetting(key, fallback = null) {
  const db = getDb();
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : fallback;
}

function getSettingBool(key, fallback = false) {
  const val = getSetting(key);
  if (val === null) return fallback;
  return val === 'true' || val === '1';
}

function getSettingNumber(key, fallback = 0) {
  const val = getSetting(key);
  const num = Number(val);
  return Number.isFinite(num) ? num : fallback;
}

function getSettingJson(key, fallback = []) {
  const val = getSetting(key);
  if (!val) return fallback;
  try {
    return JSON.parse(val);
  } catch {
    return fallback;
  }
}

function setSetting(key, value) {
  const db = getDb();
  const strValue = typeof value === 'string' ? value : JSON.stringify(value);
  db.prepare(
    `INSERT INTO settings (key, value, updated_at)
     VALUES (?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
  ).run(key, strValue);
}

function getAllSettings() {
  const db = getDb();
  const rows = db.prepare('SELECT key, value FROM settings').all();
  return rows.reduce((acc, row) => {
    acc[row.key] = row.value;
    return acc;
  }, {});
}

async function backupDatabase(label = 'auto') {
  const db = getDb();
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const filePath = path.join(paths.backupsDir, `backup_${label}_${stamp}.sqlite`);
  await db.backup(filePath);
  return filePath;
}

function closeDatabase() {
  if (dbInstance) {
    try {
      dbInstance.pragma('wal_checkpoint(TRUNCATE)');
      dbInstance.close();
    } catch (err) {
      console.error('[DB] Erro ao encerrar SQLite:', err.message);
    } finally {
      dbInstance = null;
    }
  }
}

module.exports = {
  initDatabase,
  getDb,
  getSetting,
  getSettingBool,
  getSettingNumber,
  getSettingJson,
  setSetting,
  getAllSettings,
  backupDatabase,
  closeDatabase,
};
