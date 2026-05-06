// src/hooks/inject-context.js
// 记忆大脑 v3.1 — 上下文注入 hook（调度器）
// fork context-loader.js + worker-launcher.js 并行执行

'use strict';

const child_process = require('child_process');
const path = require('path');

const CONTEXT_LOADER = path.join(__dirname, 'session-start', 'context-loader.js');
const WORKER_LAUNCHER = path.join(__dirname, 'session-start', 'worker-launcher.js');

// fork context-loader（同步输出到 stdout）
const loader = child_process.fork(CONTEXT_LOADER, [], { silent: false });

// fork worker-launcher（后台启动，不阻塞）
child_process.fork(WORKER_LAUNCHER, [], { silent: true });

loader.on('error', (err) => {
  console.error('[znsb-memory-brain] session-start: context-loader 错误 -', err.message);
});
