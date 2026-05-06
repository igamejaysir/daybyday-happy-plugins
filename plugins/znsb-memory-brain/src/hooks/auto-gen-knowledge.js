// src/hooks/auto-gen-knowledge.js
// 记忆大脑 v3.0 — 自动生成知识和记忆 hook
// 捕获工具调用数据，发送到 Worker 服务的 observations 端点

const http = require('http');
const fs = require('fs');
const path = require('path');
const { WORKER, PLUGIN_ROOT, DATA_DIR } = require('../core/constants');
const { loadYamlConfig } = require('../core/yaml-config');
const { createLogger } = require('../core/logger');

// ─── 配置 ──────────────────────────────────────────────────

const configPath = path.join(DATA_DIR, 'config.yaml');
const config = loadYamlConfig(configPath);
const TIMEOUT_MS = 5000;
const log = createLogger('hook', 'auto-gen-knowledge.log');

// ─── stdin 读取 ────────────────────────────────────────────

function readStdin() {
  return new Promise((resolve) => {
    const chunks = [];
    process.stdin.setEncoding('utf-8');
    process.stdin.on('data', (chunk) => chunks.push(chunk));
    process.stdin.on('end', () => resolve(chunks.join('')));
    process.stdin.on('error', () => resolve(''));
  });
}

// ─── 发送到 Worker ─────────────────────────────────────────

function sendToWorker(data) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(data);
    const startedAt = Date.now();
    log.debug(`POST → http://${WORKER.HOST}:${WORKER.PORT}/api/observations (${body.length} bytes)`);

    const req = http.request(
      {
        hostname: WORKER.HOST,
        port: WORKER.PORT,
        path: '/api/observations',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
        },
        timeout: TIMEOUT_MS,
      },
      (res) => {
        let responseBody = '';
        res.on('data', (chunk) => { responseBody += chunk; });
        res.on('end', () => {
          const elapsed = Date.now() - startedAt;
          log.debug(`Worker 响应: ${res.statusCode} ${responseBody.slice(0, 200)}`);
          resolve({
            statusCode: res.statusCode,
            body: responseBody,
            elapsed,
          });
        });
      },
    );

    req.on('error', (err) => reject(err));
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('timeout'));
    });

    req.write(body);
    req.end();
  });
}

// ─── 主流程 ────────────────────────────────────────────────

async function main() {
  try {
    // 1. 读取 stdin（Claude Code 传入 JSON）
    const rawInput = await readStdin();
    if (!rawInput || !rawInput.trim()) {
      log.debug('stdin 为空，跳过');
      return;
    }

    log.debug(`stdin 长度: ${rawInput.length}`);

    // 2. 解析 JSON
    let data;
    try {
      data = JSON.parse(rawInput);
    } catch (e) {
      log.debug(`JSON 解析失败: ${e.message}`);
      return;
    }

    // 3. 基本校验：必须有 tool_name
    if (!data.tool_name) {
      log.debug(`缺少 tool_name，跳过 (keys: ${Object.keys(data).join(',')})`);
      return;
    }

    // 3.5. 工具类型白名单筛选
    const ALLOWED_TOOLS = new Set([
      'Read', 'Write', 'Edit', 'MultiEdit', 'Bash',
      'Grep', 'Glob',
      'WebSearch', 'WebFetch',
      'Agent',
    ]);
    if (!ALLOWED_TOOLS.has(data.tool_name)) {
      log.debug(`tool_name=${data.tool_name} 不在白名单，跳过`);
      return;
    }

    // 3.6. 元观测过滤：跳过对 vault 文件本身的操作
    const VAULT_PATTERNS = ['01-core/', '03-projects/', '04-knowledge/', '05-sessions/'];
    if (['Read', 'Write', 'Edit', 'MultiEdit'].includes(data.tool_name)) {
      const filePath = data.tool_input?.file_path || data.tool_input?.path || '';
      if (filePath && VAULT_PATTERNS.some(p => filePath.includes(p))) {
        log.debug(`元观测跳过: ${data.tool_name} → ${filePath}`);
        return;
      }
    }

    // 4. 发送到 Worker
    log.debug(`原始消息:\ntool=${data.tool_name}\ncwd=${data.cwd || ''}\ninput=${JSON.stringify(data.tool_input, null, 2)}\noutput=${typeof data.tool_output === 'string' ? data.tool_output : JSON.stringify(data.tool_output, null, 2)}`);
    const response = await sendToWorker(data);

    let responseJson;
    try {
      responseJson = response.body ? JSON.parse(response.body) : {};
    } catch (e) {
      log.warn(`Worker 响应 JSON 解析失败: ${e.message}`);
      responseJson = {};
    }

    const queueSize = responseJson.queueSize ?? '?';

    if (response.statusCode !== 200) {
      log.warn(`Worker 返回异常: ${response.statusCode} ${response.body.slice(0, 200)}`);
      return;
    }

    if (responseJson.dedup) {
      log.info(`${data.tool_name} 被去重跳过, queueSize=${queueSize}`);
      return;
    }

    log.info(`${data.tool_name} 已发送到 Worker, queueSize=${queueSize}, 耗时${response.elapsed}ms`);
  } catch (err) {
    const code = err.code || '';
    const msg = err.message || '';
    const isNetworkError = code === 'ECONNREFUSED' || code === 'ECONNRESET' || code === 'ETIMEDOUT'
      || code === 'ENOTFOUND' || code === 'EAI_AGAIN' || msg === 'timeout';
    if (isNetworkError) {
      log.warn(`Worker 不可达: ${code || msg}`);
    } else {
      log.error(`unexpected: ${msg || code || err}`);
    }
  }
}

main();
