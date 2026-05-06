'use strict';

const path = require('path');
const { DB_PATH } = require('../core/constants');
const { createLogger } = require('../core/logger');
const log = createLogger('db');

let db = null;

function open() {
  if (db) return db;

  const { Database } = require('bun:sqlite');
  const fs = require('fs');
  const dir = path.dirname(DB_PATH);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  db = new Database(DB_PATH);
  db.run('PRAGMA journal_mode = WAL');
  db.run('PRAGMA synchronous = NORMAL');
  db.run('PRAGMA foreign_keys = ON');

  db.run(`
    CREATE TABLE IF NOT EXISTS sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      content_session_id TEXT UNIQUE,
      project_name TEXT,
      project_guid TEXT,
      status TEXT DEFAULT 'active',
      created_at_epoch INTEGER,
      last_activity_epoch INTEGER
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS pending_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_db_id INTEGER REFERENCES sessions(id),
      message_type TEXT DEFAULT 'observation',
      status TEXT DEFAULT 'pending',
      tool_name TEXT,
      tool_input TEXT,
      tool_output TEXT,
      cwd TEXT,
      retry_count INTEGER DEFAULT 0,
      created_at_epoch INTEGER,
      started_processing_at_epoch INTEGER
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS dedup_fingerprints (
      fingerprint TEXT PRIMARY KEY,
      created_at_epoch INTEGER
    )
  `);

  log.info(`SQLite 已打开: ${DB_PATH}`);
  return db;
}

function close() {
  if (db) {
    db.close();
    db = null;
    log.info('SQLite 已关闭');
  }
}

function getDb() {
  if (!db) throw new Error('Database not opened. Call open() first.');
  return db;
}

module.exports = { open, close, getDb };
