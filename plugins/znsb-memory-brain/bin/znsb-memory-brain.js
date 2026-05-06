#!/usr/bin/env node
'use strict';

const { execSync, spawn } = require('child_process');
const path = require('path');
const http = require('http');

const PORT = 36666;
const route = process.argv[2] || '/admin';

function isOpen() {
  return new Promise((resolve) => {
    const req = http.request(
      { hostname: 'localhost', port: PORT, path: '/api/status/env', method: 'GET', timeout: 1000 },
      (res) => resolve(res.statusCode === 200)
    );
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.end();
  });
}

function openBrowser(url) {
  const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'start' : 'xdg-open';
  try { execSync(`${cmd} "${url}"`, { stdio: 'ignore' }); } catch {}
}

(async () => {
  const running = await isOpen();
  if (!running) {
    const serverPath = path.resolve(__dirname, '../src/admin/server.js');
    spawn(process.execPath, [serverPath], { detached: true, stdio: 'ignore' }).unref();
    for (let i = 0; i < 30; i++) {
      await new Promise(r => setTimeout(r, 500));
      if (await isOpen()) break;
    }
  }
  openBrowser(`http://localhost:${PORT}${route}`);
})();
