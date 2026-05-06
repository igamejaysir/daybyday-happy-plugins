'use strict';

const { getDb } = require('./db');
const { createLogger } = require('../core/logger');
const log = createLogger('session');

function findOrCreateSession(contentSessionId, projectName, projectGuid) {
  const db = getDb();
  const now = Date.now();

  const existing = db.prepare(
    'SELECT * FROM sessions WHERE content_session_id = ?'
  ).get(contentSessionId);

  if (existing) {
    db.prepare(
      'UPDATE sessions SET last_activity_epoch = ? WHERE id = ?'
    ).run(now, existing.id);
    return existing;
  }

  const result = db.prepare(`
    INSERT INTO sessions (content_session_id, project_name, project_guid, status, created_at_epoch, last_activity_epoch)
    VALUES (?, ?, ?, 'active', ?, ?)
  `).run(contentSessionId, projectName || null, projectGuid || null, now, now);

  log.info(`session 创建: id=${result.lastInsertRowid}, project=${projectName || '?'}`);
  return { id: result.lastInsertRowid, content_session_id: contentSessionId, project_name: projectName, project_guid: projectGuid, status: 'active' };
}

function updateActivity(sessionDbId) {
  getDb().prepare(
    'UPDATE sessions SET last_activity_epoch = ? WHERE id = ?'
  ).run(Date.now(), sessionDbId);
}

function getActiveSessions() {
  return getDb().prepare(
    "SELECT * FROM sessions WHERE status = 'active'"
  ).all();
}

function markSessionStatus(id, status) {
  getDb().prepare(
    'UPDATE sessions SET status = ? WHERE id = ?'
  ).run(status, id);
}

function getSessionsWithPendingMessages() {
  const rows = getDb().prepare(`
    SELECT DISTINCT session_db_id FROM pending_messages
    WHERE status IN ('pending', 'processing')
  `).all();
  return rows.map(r => r.session_db_id);
}

function cleanStaleSessions(maxAgeMs = 6 * 60 * 60 * 1000) {
  const cutoff = Date.now() - maxAgeMs;
  const result = getDb().prepare(`
    UPDATE sessions SET status = 'idle'
    WHERE status = 'active' AND last_activity_epoch < ?
  `).run(cutoff);
  if (result.changes > 0) {
    log.info(`cleaned ${result.changes} stale sessions`);
  }
  return result.changes;
}

module.exports = {
  findOrCreateSession,
  updateActivity,
  getActiveSessions,
  markSessionStatus,
  getSessionsWithPendingMessages,
  cleanStaleSessions,
};
