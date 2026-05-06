// src/core/vault-fs.js
// 记忆大脑 v3.0 — Vault 文件系统操作层（fs 封装）

const fs = require('fs');
const path = require('path');
const { VAULT_ROOT } = require('./constants');

function resolvePath(vaultRelPath) {
  return path.join(VAULT_ROOT, vaultRelPath);
}

function ensureDir(vaultRelPath) {
  const abs = resolvePath(vaultRelPath);
  fs.mkdirSync(abs, { recursive: true });
  return abs;
}

function writeFile(vaultRelPath, content) {
  const abs = resolvePath(vaultRelPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, 'utf-8');
  return abs;
}

function existsSync(vaultRelPath) {
  return fs.existsSync(resolvePath(vaultRelPath));
}

function readFileSync(vaultRelPath) {
  return fs.readFileSync(resolvePath(vaultRelPath), 'utf-8');
}

module.exports = {
  resolvePath,
  ensureDir,
  writeFile,
  existsSync,
  readFileSync,
};
