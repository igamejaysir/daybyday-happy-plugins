'use strict';

/**
 * 响应处理器 — 观察去重
 *
 * 提供：
 *  - isDuplicate()  内容去重
 */

const crypto = require('crypto');
const { WORKER } = require('../core/constants');

/**
 * 重复检测 — 基于 title + narrative 的 SHA256 哈希
 *
 * @param {Object}  observation  — observation 对象
 * @param {Object[]} recentCache — `{ hash: string, timestamp: number }[]`
 * @returns {{ isDup: boolean, hash: string }}
 */
function isDuplicate(observation, recentCache) {
  const hash = crypto
    .createHash('sha256')
    .update((observation.title || '') + (observation.narrative || ''))
    .digest('hex');

  const now = Date.now();
  const windowMs = WORKER.DEDUP_WINDOW_MS;

  const isDup = Array.isArray(recentCache) && recentCache.some(
    entry => entry.hash === hash && (now - entry.timestamp) < windowMs
  );

  return { isDup, hash };
}

module.exports = { isDuplicate };
