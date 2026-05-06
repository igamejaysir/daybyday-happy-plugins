'use strict';

// 记忆大脑 — 会话结束时生成摘要文件
// 只生成会话摘要到 02-sessions/，不做记忆融合

const http = require('http');
const pathModule = require('path');
const projectDetect = require('../../core/project-detect');
const { WORKER } = require('../../core/constants');

const WORKER_TIMEOUT = 10000;

async function main() {
  try {
    const chunks = [];
    for await (const chunk of process.stdin) {
      chunks.push(chunk);
    }
    const raw = Buffer.concat(chunks).toString('utf-8');

    let input = {};
    try {
      input = JSON.parse(raw || '{}');
    } catch {
      input = { transcript: raw };
    }

    if (input.reason === 'resume') return;

    const cwd = input.cwd || process.cwd();
    const projectInfo = projectDetect.findProjectByPath(cwd);
    const projectSlug = projectInfo.found ? projectInfo.slug : '';
    const sessionId = input.session_id || '';

    const transcript = input.transcript || '';
    if (!transcript || transcript.trim().length === 0) return;

    await sendToWorker(transcript, projectSlug, sessionId);
  } catch {
    // 永不抛出异常，不阻塞 Claude 停止
  }
}

function sendToWorker(transcript, projectSlug, sessionId) {
  return new Promise((resolve) => {
    const body = JSON.stringify({ transcript, projectSlug, sessionId });

    const req = http.request(
      {
        hostname: WORKER.HOST,
        port: WORKER.PORT,
        path: '/api/sessions/summarize',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
        },
        timeout: WORKER_TIMEOUT,
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          if (res.statusCode >= 200 && res.statusCode < 300) {
            try {
              const data = JSON.parse(Buffer.concat(chunks).toString('utf-8'));
              if (data.ok && data.summaryCreated) {
                console.error('[znsb-memory-brain] stop: 会话摘要已生成');
              }
            } catch {}
          }
          resolve(true);
        });
      }
    );

    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.write(body);
    req.end();
  });
}

main();
