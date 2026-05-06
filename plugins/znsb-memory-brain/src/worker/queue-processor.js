'use strict';

const { createLogger } = require('../core/logger');
const log = createLogger('processor');

const IDLE_TIMEOUT_MS = 3 * 60 * 1000; // 3 分钟

/**
 * 创建 AsyncGenerator 消费循环
 *
 * @param {number} sessionDbId
 * @param {EventEmitter} emitter - 用于零延迟唤醒
 * @param {AbortSignal} signal - 中止信号
 * @param {Function} onIdleTimeout - 空闲超时回调
 * @returns {AsyncIterableIterator}
 */
async function* createIterator(sessionDbId, emitter, signal, onIdleTimeout) {
  const queueStore = require('./queue-store');
  let lastActivityTime = Date.now();

  while (!signal.aborted) {
    try {
      const msg = queueStore.claimNextMessage(sessionDbId);

      if (msg) {
        lastActivityTime = Date.now();
        yield msg;
      } else {
        const receivedMessage = await waitForMessage(emitter, signal, IDLE_TIMEOUT_MS);

        if (!receivedMessage && !signal.aborted) {
          const idleDuration = Date.now() - lastActivityTime;
          if (idleDuration >= IDLE_TIMEOUT_MS) {
            log.info(`idle timeout: sessionDbId=${sessionDbId}, idle=${idleDuration}ms`);
            onIdleTimeout?.();
            return;
          }
          lastActivityTime = Date.now();
        }
      }
    } catch (err) {
      if (signal.aborted) return;
      log.warn(`processor error: ${err.message}`);
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
  }
}

/**
 * 等待消息事件
 * @returns {Promise<boolean>} true = 收到消息事件, false = 超时或中止
 */
function waitForMessage(emitter, signal, timeoutMs) {
  return new Promise((resolve) => {
    let timeoutId;

    const onMessage = () => { cleanup(); resolve(true); };
    const onAbort = () => { cleanup(); resolve(false); };
    const onTimeout = () => { cleanup(); resolve(false); };

    const cleanup = () => {
      if (timeoutId !== undefined) clearTimeout(timeoutId);
      emitter.off('message', onMessage);
      signal.removeEventListener('abort', onAbort);
    };

    emitter.once('message', onMessage);
    signal.addEventListener('abort', onAbort, { once: true });
    timeoutId = setTimeout(onTimeout, timeoutMs);
  });
}

module.exports = { createIterator };
