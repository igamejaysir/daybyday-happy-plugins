'use strict';

// src/hooks/session-summarize.js
// 记忆大脑 v3.1 — 会话摘要生成 hook（调度器）
// fork session-summarizer.js 生成会话摘要

const child_process = require('child_process');
const path = require('path');

const SUMMARIZER = path.join(__dirname, 'stop', 'session-summarizer.js');

child_process.fork(SUMMARIZER);
