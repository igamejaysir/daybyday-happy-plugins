'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { PLUGIN_ROOT, DATA_DIR } = require('./constants');
const { loadYamlConfig } = require('./yaml-config');

const configPath = path.join(DATA_DIR, 'config.yaml');
const config = loadYamlConfig(configPath);
const LEVELS = { error: 0, warn: 1, info: 2, debug: 3 };
const currentLevel = LEVELS[config.logLevel] ?? LEVELS.info;
const LOG_DIR = path.join(os.homedir(), '.znsb-memory-brain', 'logs');

function formatTimestamp(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function createLogger(tag, logFileName = 'worker.log') {
  const logFilePath = path.join(LOG_DIR, logFileName);

  function writeLog(level, message) {
    if (LEVELS[level] > currentLevel) return;

    try {
      fs.mkdirSync(LOG_DIR, { recursive: true });
      const line = `[${formatTimestamp(new Date())}] [${level.toUpperCase()}] [${tag}] ${message}\n`;
      fs.appendFileSync(logFilePath, line);
    } catch {
      // 日志写入失败 → 静默跳过
    }
  }

  return {
    error: (message) => writeLog('error', message),
    warn: (message) => writeLog('warn', message),
    info: (message) => writeLog('info', message),
    debug: (message) => writeLog('debug', message),
  };
}

module.exports = {
  createLogger,
};
