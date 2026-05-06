'use strict';

const http = require('http');
const url = require('url');
const { EventEmitter } = require('events');

const sdkAgent = require('./sdk-agent');
const sessionLib = require('../core/session');
const { WORKER } = require('../core/constants');
const contextLib = require('../core/context');
const chromaQuery = require('../core/chroma-query');
const { createLogger } = require('../core/logger');
const log = createLogger('worker');

const db = require('./db');
const sessionStore = require('./session-store');
const queueStore = require('./queue-store');
const { createIterator } = require('./queue-processor');

// ─── 消费者管理 ──────────────────────────────────────────

// 活跃的消费者: sessionDbId -> { emitter, abortController, promise }
const activeConsumers = new Map();

let shuttingDown = false;
let server = null;
let cleanupInterval = null;

// ─── 工具函数 ──────────────────────────────────────────

function parseBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf-8');
      if (!raw.trim()) { resolve({}); return; }
      try { resolve(JSON.parse(raw)); } catch (err) { reject(new Error(`Invalid JSON: ${err.message}`)); }
    });
    req.on('error', reject);
  });
}

function jsonResponse(res, statusCode, data) {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function isWorthExtracting(item) {
  if (!item) return false;
  if (!item.tool_output) return false;
  if (item.tool_name === 'read' && typeof item.tool_output === 'string' && item.tool_output.length < 50) return false;
  return true;
}

// ─── 消费者生命周期 ──────────────────────────────────────

function startConsumer(sessionDbId) {
  if (shuttingDown) return;
  if (activeConsumers.has(sessionDbId)) return;

  const emitter = new EventEmitter();
  const abortController = new AbortController();

  log.info(`startConsumer: sessionDbId=${sessionDbId}`);

  const consumerPromise = (async () => {
    try {
      for await (const msg of createIterator(sessionDbId, emitter, abortController.signal, () => {
        log.info(`consumer idle timeout: sessionDbId=${sessionDbId}`);
      })) {
        if (shuttingDown || abortController.signal.aborted) break;

        try {
          await processMessage(msg);
        } catch (err) {
          log.warn(`processMessage failed: messageId=${msg.id}, ${err.message}`);
          queueStore.markFailed(msg.id);
        }
      }
    } catch (err) {
      log.warn(`consumer error: sessionDbId=${sessionDbId}, ${err.message}`);
    } finally {
      activeConsumers.delete(sessionDbId);
      log.info(`consumer exited: sessionDbId=${sessionDbId}`);

      // 如果还有 pending 消息，重启消费者
      if (!shuttingDown) {
        const pending = queueStore.getPendingCount(sessionDbId);
        if (pending > 0) {
          log.info(`restarting consumer: sessionDbId=${sessionDbId}, pending=${pending}`);
          setTimeout(() => startConsumer(sessionDbId), 1000);
        }
      }
    }
  })();

  activeConsumers.set(sessionDbId, { emitter, abortController, promise: consumerPromise });
}

function ensureConsumerRunning(sessionDbId) {
  if (!activeConsumers.has(sessionDbId)) {
    startConsumer(sessionDbId);
  }
}

async function processMessage(msg) {
  if (!isWorthExtracting(msg)) {
    queueStore.confirmProcessed(msg.id);
    return;
  }

  const result = await sdkAgent.processObservation(msg);
  if (!result || !result.content) {
    queueStore.markFailed(msg.id);
    return;
  }

  log.info(`processMessage 完成: tool=${msg.tool_name}, 工具调用 ${(result.toolCalls || []).length} 次`);
  queueStore.confirmProcessed(msg.id);
}

// ─── 请求路由 ──────────────────────────────────────────

async function handleHealth(req, res) {
  const agentStatus = sdkAgent.getStatus();
  const agentState = !agentStatus.available
    ? 'unavailable'
    : agentStatus.idleMs >= 0 ? 'idle' : 'processing';

  // 统计所有 session 的 pending 总数
  const sessionsWithPending = sessionStore.getSessionsWithPendingMessages();
  let totalPending = 0;
  for (const sid of sessionsWithPending) {
    totalPending += queueStore.getPendingCount(sid);
  }

  jsonResponse(res, 200, {
    status: 'ok',
    queue: totalPending,
    activeConsumers: activeConsumers.size,
    agent: agentState,
  });
}

async function handleObservationsPost(req, res) {
  const body = await parseBody(req);

  if (!body.tool_name) {
    jsonResponse(res, 400, { ok: false, error: 'Missing required field: tool_name' });
    return;
  }

  // 去重检查
  const fp = queueStore.inputFingerprint(body);
  if (queueStore.isDuplicate(fp)) {
    jsonResponse(res, 200, { ok: true, dedup: true });
    return;
  }
  queueStore.recordFingerprint(fp);

  // 查找或创建 session
  const contentSessionId = body.session_id || body.cwd || 'default';
  const projectName = body.project_name || null;
  const projectGuid = body.project_guid || null;
  const session = sessionStore.findOrCreateSession(contentSessionId, projectName, projectGuid);

  // 持久化入队
  const messageId = queueStore.enqueue(session.id, {
    tool_name: body.tool_name,
    tool_input: body.tool_input,
    tool_output: body.tool_output,
    cwd: body.cwd,
  });

  const queueSize = queueStore.getPendingCount(session.id);

  // 零延迟唤醒消费者
  const consumer = activeConsumers.get(session.id);
  if (consumer) {
    consumer.emitter.emit('message');
  }

  // 确保消费者在运行
  ensureConsumerRunning(session.id);

  jsonResponse(res, 200, { ok: true, messageId, queueSize });
}

async function handleObservationsProcess(req, res) {
  // 保留为手动调试接口：从任意 session 取一条处理
  const sessions = sessionStore.getSessionsWithPendingMessages();
  if (sessions.length === 0) {
    jsonResponse(res, 200, { ok: true, processed: 0, remaining: 0 });
    return;
  }

  const sessionDbId = sessions[0];
  const msg = queueStore.claimNextMessage(sessionDbId);
  if (!msg) {
    jsonResponse(res, 200, { ok: true, processed: 0, remaining: 0 });
    return;
  }

  try {
    await processMessage(msg);
    jsonResponse(res, 200, { ok: true, processed: 1, remaining: queueStore.getPendingCount(sessionDbId) });
  } catch (err) {
    queueStore.markFailed(msg.id);
    jsonResponse(res, 500, { ok: false, error: err.message });
  }
}

async function handleObservationsDump(req, res) {
  // 导出所有 session 的所有 pending/processing 消息并清空
  const sessions = sessionStore.getSessionsWithPendingMessages();
  const allMessages = [];
  const dbInst = db.getDb();
  for (const sid of sessions) {
    const msgs = dbInst.prepare(
      "SELECT * FROM pending_messages WHERE session_db_id = ? AND status IN ('pending', 'processing')"
    ).all(sid);
    allMessages.push(...msgs);
  }
  // 清空
  dbInst.run("DELETE FROM pending_messages WHERE status IN ('pending', 'processing')");
  jsonResponse(res, 200, { ok: true, count: allMessages.length, items: allMessages });
}

async function handleSessionSummarize(req, res) {
  const body = await parseBody(req);
  if (!body.transcript) {
    jsonResponse(res, 400, { ok: false, error: 'Missing required field: transcript' });
    return;
  }
  try {
    const result = await sdkAgent.processSessionSummary(body.transcript, {
      projectSlug: body.projectSlug || 'unknown',
      sessionId: body.sessionId,
    });
    jsonResponse(res, 200, {
      ok: true,
      summaryCreated: result?.sessionCreated || false,
    });
  } catch (err) {
    log.warn(`session summarize error: ${err.message}`);
    jsonResponse(res, 500, { ok: false, error: err.message });
  }
}

async function handleContextInject(req, res) {
  try {
    const parsedUrl = url.parse(req.url, true);
    const projectSlug = parsedUrl.query.projectSlug || '';
    const parts = [];
    const globalResult = await contextLib.readGlobalContext();
    if (globalResult.ok && globalResult.content) {
      parts.push('## Global Memory', globalResult.content, '');
    }
    if (projectSlug) {
      const projectResult = await contextLib.readProjectContext(projectSlug);
      if (projectResult.ok && projectResult.content) {
        parts.push('## Project Memory', projectResult.content, '');
      }
      const sessionsResult = await contextLib.readRecentSessions(projectSlug, 1);
      if (sessionsResult.ok && sessionsResult.sessions && sessionsResult.sessions.length > 0) {
        parts.push('## 最近会话');
        for (const session of sessionsResult.sessions) { parts.push(session.content); }
        parts.push('');
      }
    }
    jsonResponse(res, 200, { ok: true, context: parts.join('\n') });
  } catch (err) {
    jsonResponse(res, 500, { ok: false, error: err.message });
  }
}

async function handleContextSemantic(req, res) {
  const body = await parseBody(req);
  if (!body.query) {
    jsonResponse(res, 400, { ok: false, error: 'Missing required field: query' });
    return;
  }
  try {
    const results = await chromaQuery.query(body.query, { limit: body.limit || 5 });
    jsonResponse(res, 200, { ok: true, results });
  } catch (err) {
    jsonResponse(res, 500, { ok: false, error: err.message });
  }
}

// ─── 路由分发 ──────────────────────────────────────────

async function route(req, res) {
  const parsedUrl = url.parse(req.url, true);
  const pathname = parsedUrl.pathname;
  const method = req.method;

  try {
    if (method === 'GET' && pathname === '/api/health') return await handleHealth(req, res);
    if (method === 'POST' && pathname === '/api/observations/process') return await handleObservationsProcess(req, res);
    if (method === 'POST' && pathname === '/api/observations') return await handleObservationsPost(req, res);
    if (method === 'GET' && pathname === '/api/observations/dump') return await handleObservationsDump(req, res);
    if (method === 'POST' && pathname === '/api/sessions/summarize') return await handleSessionSummarize(req, res);
    if (method === 'GET' && pathname === '/api/context/inject') return await handleContextInject(req, res);
    if (method === 'POST' && pathname === '/api/context/semantic') return await handleContextSemantic(req, res);
    jsonResponse(res, 404, { ok: false, error: `Not found: ${method} ${pathname}` });
  } catch (err) {
    log.warn(`unhandled error: ${err.message}`);
    if (!res.headersSent) jsonResponse(res, 500, { ok: false, error: 'Internal server error' });
  }
}

// ─── 生命周期 ──────────────────────────────────────────

function start() {
  return new Promise((resolve, reject) => {
    if (server) { resolve(); return; }

    // 1. 初始化 SQLite
    db.open();

    // 2. 重置 stale processing 消息
    queueStore.resetStaleProcessing();

    // 3. 启动 HTTP 服务器
    server = http.createServer(route);
    server.on('error', (err) => {
      log.error(`server error: ${err.message}`);
      server = null;
      reject(err);
    });
    server.listen(WORKER.PORT, WORKER.HOST, () => {
      log.info(`listening on http://${WORKER.HOST}:${WORKER.PORT}`);

      // 4. 启动时恢复：为有 pending 消息的 session 启动消费者
      const sessionsWithPending = sessionStore.getSessionsWithPendingMessages();
      for (const sid of sessionsWithPending) {
        log.info(`startup recovery: starting consumer for sessionDbId=${sid}`);
        startConsumer(sid);
      }

      // 5. 定期清理
      cleanupInterval = setInterval(() => {
        sessionStore.cleanStaleSessions();
        queueStore.cleanExpiredFingerprints();
      }, 5 * 60 * 1000);

      resolve();
    });
  });
}

async function stop() {
  shuttingDown = true;

  if (cleanupInterval) {
    clearInterval(cleanupInterval);
    cleanupInterval = null;
  }

  // 中止所有消费者
  for (const [sid, consumer] of activeConsumers) {
    consumer.abortController.abort();
    consumer.emitter.emit('message'); // 唤醒阻塞中的 waitForMessage
  }

  // 等待消费者退出（最多 10 秒）
  const waitPromises = [];
  for (const [sid, consumer] of activeConsumers) {
    waitPromises.push(
      Promise.race([
        consumer.promise,
        new Promise(resolve => setTimeout(resolve, 10000)),
      ])
    );
  }
  await Promise.all(waitPromises);

  // 关闭 HTTP server
  if (server) {
    await new Promise((resolve) => {
      server.close(() => {
        log.info('server stopped');
        server = null;
        resolve();
      });
      setTimeout(() => { server = null; resolve(); }, 5000);
    });
  }

  // 关闭 SQLite
  db.close();
}

function isRunning() {
  return server !== null && server.listening;
}

// ─── CLI 入口 ──────────────────────────────────────────

if (require.main === module) {
  start()
    .then(() => log.info('started successfully'))
    .catch((err) => {
      log.error(`failed to start: ${err.message}`);
      process.exit(1);
    });

  process.on('SIGINT', async () => { await stop(); process.exit(0); });
  process.on('SIGTERM', async () => { await stop(); process.exit(0); });
}

module.exports = { start, stop, isRunning };
