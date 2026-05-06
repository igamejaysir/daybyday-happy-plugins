// src/hooks/session-start/worker-launcher.js
// 记忆大脑 — Worker 守护进程自动启动器
// SessionStart 时检测并启动 Worker 服务

'use strict';

const http = require('http');
const child_process = require('child_process');
const path = require('path');

const { WORKER } = require('../../core/constants');

const SERVER_PATH = path.resolve(__dirname, '..', '..', 'worker', 'server.js');
const HEALTH_TIMEOUT = 2000;
const STARTUP_TIMEOUT = 3000;
const POLL_INTERVAL = 300;

function checkHealth() {
  return new Promise((resolve) => {
    const req = http.get({
      hostname: WORKER.HOST,
      port: WORKER.PORT,
      path: '/api/health',
      timeout: HEALTH_TIMEOUT,
    }, (res) => {
      res.on('data', () => {});
      res.on('end', () => resolve(true));
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
  });
}

function spawnWorker() {
  return new Promise((resolve, reject) => {
    const child = child_process.spawn('bun', [SERVER_PATH], {
      detached: true,
      stdio: 'ignore',
    });
    child.unref();
    child.on('error', (err) => {
      console.error('[znsb-memory-brain] worker-launcher: 启动失败 -', err.message);
      reject(err);
    });
    setTimeout(resolve, 200);
  });
}

function waitForReady(deadline) {
  return new Promise(async (resolve) => {
    while (Date.now() < deadline) {
      const ok = await checkHealth();
      if (ok) { resolve(true); return; }
      await new Promise(r => setTimeout(r, POLL_INTERVAL));
    }
    resolve(false);
  });
}

async function main() {
  try {
    const running = await checkHealth();
    if (running) return;

    await spawnWorker();

    const deadline = Date.now() + STARTUP_TIMEOUT;
    const ready = await waitForReady(deadline);
    if (ready) {
      console.error('[znsb-memory-brain] worker-launcher: Worker 守护进程已启动');
    } else {
      console.error('[znsb-memory-brain] worker-launcher: Worker 启动超时');
    }
  } catch (err) {
    console.error('[znsb-memory-brain] worker-launcher: 异常 -', err.message);
  }
}

main();
