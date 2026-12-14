const fs = require('fs');
const path = require('path');
const { getDb } = require('../database/db');
const { paths } = require('../config/env');

function logEvent({
  eventType,
  discordId = null,
  orderId = null,
  ticketId = null,
  actorId = null,
  details = null,
}) {
  try {
    const db = getDb();
    const detailsJson = details ? JSON.stringify(details) : null;
    db.prepare(
      `INSERT INTO audit_events (event_type, discord_id, order_id, ticket_id, actor_id, details_json)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(eventType, discordId, orderId, ticketId, actorId, detailsJson);

    const logLine = JSON.stringify({
      ts: new Date().toISOString(),
      eventType,
      discordId,
      orderId,
      ticketId,
      actorId,
      details,
    });
    const dailyFile = path.join(paths.logsDir, `audit_${new Date().toISOString().slice(0, 10)}.jsonl`);
    fs.appendFile(dailyFile, `${logLine}\n`, () => {});
  } catch (err) {
    console.error('[AUDIT] Falha ao gravar evento:', err.message);
  }
}

function getEventsByDiscord(discordId, limit = 30) {
  const db = getDb();
  return db
    .prepare(
      `SELECT * FROM audit_events WHERE discord_id = ? ORDER BY id DESC LIMIT ?`
    )
    .all(discordId, limit);
}

function getEventsByOrder(orderId, limit = 100) {
  const db = getDb();
  return db
    .prepare(
      `SELECT * FROM audit_events WHERE order_id = ? ORDER BY id ASC LIMIT ?`
    )
    .all(orderId, limit);
}

module.exports = {
  logEvent,
  getEventsByDiscord,
  getEventsByOrder,
};
