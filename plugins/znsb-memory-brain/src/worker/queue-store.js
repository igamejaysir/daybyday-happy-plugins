'use strict';

const crypto = require('crypto');
const { getDb } = require('./db');
const { createLogger } = require('../core/logger');
const { WORKER } = require('../core/constants');
const log = createLogger('queue');

const STALE_PROCESSING_THRESHOLD_MS = 60_000;
const MAX_RETRIES = 3;

// ─── 指纹去重 ────────────────────────────────────────────

function inputFingerprint(data) {
  const raw = JSON.stringify({
    tool_name: data.tool_name || '',
    tool_input: data.tool_input,
  });
  return crypto.createHash('sha256').update(raw).digest('hex');
}

function isDuplicate(fingerprint) {
  const row = getDb().prepare(
    'SELECT 1 FROM dedup_fingerprints WHERE fingerprint = ?'
  ).get(fingerprint);
  return !!row;
}

function recordFingerprint(fingerprint) {
  const now = Date.now();
  getDb().prepare(
    'INSERT OR IGNORE INTO dedup_fingerprints (fingerprint, created_at_epoch) VALUES (?, ?)'
  ).run(fingerprint, now);
}

function cleanExpiredFingerprints() {
  const cutoff = Date.now() - WORKER.DEDUP_WINDOW_MS;
  const result = getDb().prepare(
    'DELETE FROM dedup_fingerprints WHERE created_at_epoch < ?'
  ).run(cutoff);
  if (result.changes > 0) {
    log.debug(`cleaned ${result.changes} expired fingerprints`);
  }
}

// ─── 队列操作 ────────────────────────────────────────────

function enqueue(sessionDbId, message) {
  const db = getDb();
  const now = Date.now();
  const result = db.prepare(`
    INSERT INTO pending_messages (
      session_db_id, message_type, status,
      tool_name, tool_input, tool_output, cwd,
      retry_count, created_at_epoch
    ) VALUES (?, 'observation', 'pending', ?, ?, ?, ?, 0, ?)
  `).run(
    sessionDbId,
    message.tool_name || null,
    message.tool_input != null ? JSON.stringify(message.tool_input) : null,
    message.tool_output != null ? JSON.stringify(message.tool_output) : null,
    message.cwd || null,
    now,
  );
  log.debug(`enqueue: sessionDbId=${sessionDbId}, messageId=${result.lastInsertRowid}, tool=${message.tool_name || '?'}`);
  return result.lastInsertRowid;
}

function claimNextMessage(sessionDbId) {
  const db = getDb();
  const now = Date.now();
  const staleCutoff = now - STALE_PROCESSING_THRESHOLD_MS;

  // 自愈：重置当前 session 的 stale processing 消息
  const resetResult = db.prepare(`
    UPDATE pending_messages
    SET status = 'pending', started_processing_at_epoch = NULL
    WHERE session_db_id = ? AND status = 'processing'
      AND started_processing_at_epoch < ?
  `).run(sessionDbId, staleCutoff);
  if (resetResult.changes > 0) {
    log.info(`self-heal: reset ${resetResult.changes} stale processing messages for session ${sessionDbId}`);
  }

  // peek 最老 pending 消息
  const msg = db.prepare(`
    SELECT * FROM pending_messages
    WHERE session_db_id = ? AND status = 'pending'
    ORDER BY id ASC LIMIT 1
  `).get(sessionDbId);

  if (!msg) return null;

  // claim：标记为 processing
  db.prepare(`
    UPDATE pending_messages
    SET status = 'processing', started_processing_at_epoch = ?
    WHERE id = ?
  `).run(now, msg.id);

  log.debug(`claim: messageId=${msg.id}, tool=${msg.tool_name || '?'}`);

  // 反序列化 JSON 字段
  if (msg.tool_input) {
    try { msg.tool_input = JSON.parse(msg.tool_input); } catch {}
  }
  if (msg.tool_output) {
    try { msg.tool_output = JSON.parse(msg.tool_output); } catch {}
  }

  return msg;
}

function confirmProcessed(messageId) {
  const result = getDb().prepare(
    'DELETE FROM pending_messages WHERE id = ?'
  ).run(messageId);
  if (result.changes > 0) {
    log.debug(`confirm: messageId=${messageId} deleted`);
  }
}

function markFailed(messageId) {
  const db = getDb();
  const msg = db.prepare('SELECT retry_count FROM pending_messages WHERE id = ?').get(messageId);
  if (!msg) return;

  if (msg.retry_count < MAX_RETRIES) {
    db.prepare(`
      UPDATE pending_messages
      SET status = 'pending', retry_count = retry_count + 1, started_processing_at_epoch = NULL
      WHERE id = ?
    `).run(messageId);
    log.debug(`markFailed: messageId=${messageId} retry (${msg.retry_count + 1}/${MAX_RETRIES})`);
  } else {
    db.prepare(`
      UPDATE pending_messages SET status = 'failed' WHERE id = ?
    `).run(messageId);
    log.warn(`markFailed: messageId=${messageId} exceeded max retries, marked failed`);
  }
}

function resetStaleProcessing() {
  const result = getDb().prepare(`
    UPDATE pending_messages
    SET status = 'pending', started_processing_at_epoch = NULL
    WHERE status = 'processing'
  `).run();
  if (result.changes > 0) {
    log.info(`resetStaleProcessing: reset ${result.changes} processing messages`);
  }
  return result.changes;
}

function getPendingCount(sessionDbId) {
  const row = getDb().prepare(`
    SELECT COUNT(*) as count FROM pending_messages
    WHERE session_db_id = ? AND status IN ('pending', 'processing')
  `).get(sessionDbId);
  return row ? row.count : 0;
}

module.exports = {
  inputFingerprint,
  isDuplicate,
  recordFingerprint,
  cleanExpiredFingerprints,
  enqueue,
  claimNextMessage,
  confirmProcessed,
  markFailed,
  resetStaleProcessing,
  getPendingCount,
};
