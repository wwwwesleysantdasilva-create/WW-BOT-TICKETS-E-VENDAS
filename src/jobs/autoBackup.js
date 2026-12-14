const fs = require('fs');
const path = require('path');
const { backupDatabase } = require('../database/db');
const { paths } = require('../config/env');

let intervalHandle = null;

function pruneOldBackups(keepCount = 14) {
  try {
    const files = fs
      .readdirSync(paths.backupsDir)
      .filter((f) => f.endsWith('.sqlite'))
      .map((name) => ({
        name,
        fullPath: path.join(paths.backupsDir, name),
        mtime: fs.statSync(path.join(paths.backupsDir, name)).mtimeMs,
      }))
      .sort((a, b) => b.mtime - a.mtime);

    for (const old of files.slice(keepCount)) {
      fs.unlinkSync(old.fullPath);
    }
  } catch (err) {
    console.warn('[BACKUP] Erro ao limpar backups antigos:', err.message);
  }
}

async function runBackupNow(label = 'auto') {
  const filePath = await backupDatabase(label);
  pruneOldBackups(14);
  return filePath;
}

function startAutoBackupJob(intervalMs = 6 * 60 * 60 * 1000) {
  if (intervalHandle) clearInterval(intervalHandle);
  intervalHandle = setInterval(() => {
    runBackupNow('auto')
      .then((p) => console.log(`[BACKUP] Backup automatico salvo em ${p}`))
      .catch((err) => console.error('[BACKUP] Falha no backup automatico:', err.message));
  }, intervalMs);
  console.log('[JOB] Auto-backup SQLite iniciado (a cada 6h).');
}

function stopAutoBackupJob() {
  if (intervalHandle) {
    clearInterval(intervalHandle);
    intervalHandle = null;
  }
}

module.exports = {
  runBackupNow,
  startAutoBackupJob,
  stopAutoBackupJob,
};
