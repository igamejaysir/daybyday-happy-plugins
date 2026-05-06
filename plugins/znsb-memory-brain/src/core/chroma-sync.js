// src/core/chroma-sync.js
// 记忆大脑 v3.0 — Vault → Chroma 同步模块
// 负责：单卡同步、全量同步、删除、集合管理

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { CHROMA, DIR } = require('./constants');
const { embed } = require('./embedding');

// ---------------------------------------------------------------------------
// Chroma HTTP 工具函数
// ---------------------------------------------------------------------------

/**
 * 发送 HTTP 请求到 Chroma 服务器
 * @param {string} method - HTTP 方法
 * @param {string} apiPath - API 路径（如 /api/v1/collections）
 * @param {object} [body] - 请求体对象
 * @returns {Promise<{status: number, data: object}>}
 */
// Chroma v2 API 基础路径
const V2_BASE = '/api/v2/tenants/default_tenant/databases/default_database';

function chromaRequest(method, apiPath, body) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const options = {
      hostname: CHROMA.HOST,
      port: CHROMA.PORT,
      path: apiPath,
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(payload ? { 'Content-Length': Buffer.byteLength(payload) } : {}),
      },
      timeout: 10000,
    };

    const req = http.request(options, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf-8');
        let data;
        try {
          data = JSON.parse(raw);
        } catch {
          data = raw;
        }
        resolve({ status: res.statusCode, data });
      });
    });

    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Chroma request timeout'));
    });

    req.on('error', reject);

    if (payload) req.write(payload);
    req.end();
  });
}

// ---------------------------------------------------------------------------
// 集合管理（带缓存）
// ---------------------------------------------------------------------------

/** 集合名 → UUID 缓存 */
const collectionCache = new Map();

/**
 * 根据 vault 路径判断所属集合名
 * @param {string} vaultPath - 相对路径（如 04-knowledge/xxx.md）
 * @returns {string} 集合名
 */
function collectionNameFromPath(_vaultPath) {
  return CHROMA.COLLECTIONS.KNOWLEDGE;
}

/**
 * 获取集合 UUID（优先从缓存读取）
 * @param {string} name - 集合名
 * @returns {Promise<string|null>} 集合 UUID；失败返回 null
 */
async function getCollectionId(name) {
  if (collectionCache.has(name)) return collectionCache.get(name);

  try {
    const res = await chromaRequest('GET', `${V2_BASE}/collections/${name}`);
    if (res.status === 200 && res.data && res.data.id) {
      collectionCache.set(name, res.data.id);
      return res.data.id;
    }
  } catch {
    // Chroma 不可达
  }
  return null;
}

/**
 * 创建集合（如不存在），并将其 UUID 缓存
 * @param {string} name - 集合名
 * @returns {Promise<string|null>} 集合 UUID
 */
async function createCollection(name) {
  try {
    const res = await chromaRequest('POST', `${V2_BASE}/collections`, { name });
    if ((res.status === 200 || res.status === 201) && res.data && res.data.id) {
      collectionCache.set(name, res.data.id);
      return res.data.id;
    }
    // 如果返回 409 说明已存在，尝试获取
    if (res.status === 409) {
      return getCollectionId(name);
    }
  } catch {
    // Chroma 不可达
  }
  return null;
}

/**
 * 确保所有集合都存在
 * @returns {Promise<void>}
 */
async function ensureCollections() {
  const id = await getCollectionId(CHROMA.COLLECTIONS.KNOWLEDGE);
  if (!id) {
    await createCollection(CHROMA.COLLECTIONS.KNOWLEDGE);
  }
}

// ---------------------------------------------------------------------------
// Frontmatter 解析
// ---------------------------------------------------------------------------

/**
 * 从 Markdown 内容中解析 frontmatter
 * @param {string} content - 完整文件内容
 * @returns {{frontmatter: object, body: string}}
 */
function parseFlowArrayItems(val) {
  const items = [];
  let current = '';
  let quote = null;

  for (let i = 0; i < val.length; i++) {
    const ch = val[i];

    if (quote === "'") {
      if (ch === "'" && val[i + 1] === "'") {
        current += "''";
        i++;
        continue;
      }
      if (ch === "'") {
        quote = null;
        current += ch;
        continue;
      }
      current += ch;
      continue;
    }

    if (quote === '"') {
      if (ch === '\\' && i + 1 < val.length) {
        current += ch + val[i + 1];
        i++;
        continue;
      }
      if (ch === '"') {
        quote = null;
        current += ch;
        continue;
      }
      current += ch;
      continue;
    }

    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
      continue;
    }

    if (ch === ',') {
      items.push(current.trim());
      current = '';
      continue;
    }

    current += ch;
  }

  if (current.trim() || val.endsWith(',')) {
    items.push(current.trim());
  }

  return items.filter(Boolean).map(normalizeScalarValue);
}

function parseArrayValue(val) {
  if (Array.isArray(val)) return val;
  if (typeof val !== 'string') return null;

  const trimmed = val.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    return parseFlowArrayItems(trimmed.slice(1, -1));
  }

  return null;
}

function normalizeScalarValue(val) {
  if (typeof val !== 'string') return val;
  if (val.startsWith("'") && val.endsWith("'")) {
    return val.slice(1, -1).replace(/''/g, "'");
  }
  if (val.startsWith('"') && val.endsWith('"')) {
    return val.slice(1, -1)
      .replace(/\\r/g, '\r')
      .replace(/\\n/g, '\n')
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, '\\');
  }
  return val;
}

function parseFrontmatter(content) {
  const fmMatch = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!fmMatch) return { frontmatter: {}, body: content };

  const fmText = fmMatch[1];
  const body = content.slice(fmMatch[0].length);
  const frontmatter = {};
  const lines = fmText.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const m = line.match(/^(\w[\w_]*):\s*(.*)$/);
    if (!m) continue;

    const key = m[1];
    let val = m[2].trim();

    if (val === '') {
      const items = [];
      while (i + 1 < lines.length) {
        const nextLine = lines[i + 1];
        const itemMatch = nextLine.match(/^\s*-\s*(.*)$/);
        if (!itemMatch) break;
        items.push(normalizeScalarValue(itemMatch[1].trim()));
        i++;
      }
      frontmatter[key] = items.length > 0 ? items : '';
      continue;
    }

    const arrayVal = parseArrayValue(val);
    frontmatter[key] = arrayVal !== null ? arrayVal : normalizeScalarValue(val);
  }

  return { frontmatter, body };
}

// ---------------------------------------------------------------------------
// 核心同步函数
// ---------------------------------------------------------------------------

/**
 * 同步单张卡片到 Chroma
 * @param {string} vaultPath - 相对路径（如 04-knowledge/xxx.md）
 * @param {object} frontmatter - 解析后的 frontmatter
 * @param {string} body - 卡片正文
 * @returns {Promise<boolean>} 是否同步成功
 */
async function syncCard(vaultPath, frontmatter, body) {
  try {
    const collectionName = collectionNameFromPath(vaultPath);
    let collectionId = await getCollectionId(collectionName);

    if (!collectionId) {
      collectionId = await createCollection(collectionName);
    }
    if (!collectionId) {
      console.warn(`[znsb-memory-brain] chroma-sync: 无法获取集合 ${collectionName}，跳过同步 ${vaultPath}`);
      return false;
    }

    // 先删除该卡片的所有旧向量
    await deleteCardByPrefix(vaultPath);

    // 构建通用 metadata
    const concepts = Array.isArray(frontmatter.concepts) ? frontmatter.concepts : [];
    const title = frontmatter.title || path.basename(vaultPath, '.md');
    const d = new Date();
    const pad = n => String(n).padStart(2, '0');
    const nowStr = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;

    function buildBaseMetadata(fieldType, factIndex) {
      const meta = {
        name: title,
        type: frontmatter.type || '',
        vault_path: vaultPath,
        summary: frontmatter.summary || '',
        field_type: fieldType,
        concepts: concepts.join(','),
        created: frontmatter.created || '',
        updated: nowStr,
      };
      if (factIndex !== undefined) {
        meta.fact_index = factIndex;
      }
      for (const k of Object.keys(meta)) {
        if (meta[k] === '' || meta[k] === undefined || meta[k] === null) {
          delete meta[k];
        }
      }
      return meta;
    }

    const ids = [];
    const embeddings = [];
    const documents = [];
    const metadatas = [];

    // 每个 fact 独立嵌入
    const facts = Array.isArray(frontmatter.facts) ? frontmatter.facts : [];
    for (let i = 0; i < facts.length; i++) {
      const factText = String(facts[i]).trim();
      if (!factText) continue;

      const vector = await embed(factText);
      if (!vector || vector.length === 0) {
        console.warn(`[znsb-memory-brain] chroma-sync: ${vaultPath} fact_${i} 获取向量失败，跳过`);
        continue;
      }

      ids.push(crypto.randomUUID());
      embeddings.push(vector);
      documents.push(factText);
      metadatas.push(buildBaseMetadata('fact', i));
    }

    // summary 整体嵌入
    const summaryText = (frontmatter.summary || '').trim();
    if (summaryText) {
      const vector = await embed(summaryText);
      if (vector && vector.length > 0) {
        ids.push(crypto.randomUUID());
        embeddings.push(vector);
        documents.push(summaryText);
        metadatas.push(buildBaseMetadata('summary'));
      } else {
        console.warn(`[znsb-memory-brain] chroma-sync: ${vaultPath} summary 获取向量失败，跳过`);
      }
    }

    if (ids.length === 0) {
      console.warn(`[znsb-memory-brain] chroma-sync: ${vaultPath} 无有效嵌入内容，跳过`);
      return false;
    }

    const upsertRes = await chromaRequest('POST', `${V2_BASE}/collections/${collectionId}/upsert`, {
      ids,
      embeddings,
      documents,
      metadatas,
    });

    if (upsertRes.status >= 300) {
      console.warn(`[znsb-memory-brain] chroma-sync: upsert 失败 ${vaultPath} - HTTP ${upsertRes.status}: ${JSON.stringify(upsertRes.data).slice(0, 200)}`);
      return false;
    }

    return true;
  } catch (err) {
    console.warn(`[znsb-memory-brain] chroma-sync: syncCard 失败 ${vaultPath} - ${err.message}`);
    return false;
  }
}

/**
 * 全量同步：扫描 vault 目录下所有 .md 文件并同步到 Chroma
 * @returns {Promise<{synced: number, failed: number, total: number}>}
 */
async function syncFull() {
  const dirs = [
    { abs: DIR.KNOWLEDGE, rel: '04-knowledge' },
  ];

  let synced = 0;
  let failed = 0;
  let total = 0;

  // 确保集合存在
  await ensureCollections();

  for (const dir of dirs) {
    if (!dir.abs) continue;

    let files;
    try {
      files = scanMarkdownFiles(dir.abs, dir.rel);
    } catch {
      console.warn(`[znsb-memory-brain] chroma-sync: 目录不可读 ${dir.abs}`);
      continue;
    }

    total += files.length;

    for (const file of files) {
      try {
        const content = fs.readFileSync(file.absPath, 'utf-8');
        const { frontmatter, body } = parseFrontmatter(content);
        const ok = await syncCard(file.vaultPath, frontmatter, body);
        if (ok) {
          synced++;
        } else {
          failed++;
        }
      } catch (err) {
        console.warn(`[znsb-memory-brain] chroma-sync: 读取失败 ${file.absPath} - ${err.message}`);
        failed++;
      }
    }
  }

  return { synced, failed, total };
}

/**
 * 从 Chroma 中删除一张卡片
 * @param {string} vaultPath - 卡片相对路径（用作 ID）
 * @returns {Promise<boolean>}
 */
async function deleteCard(vaultPath) {
  return deleteCardByPrefix(vaultPath);
}

async function deleteCardByPrefix(vaultPath) {
  try {
    const collectionName = collectionNameFromPath(vaultPath);
    const collectionId = await getCollectionId(collectionName);
    if (!collectionId) return false;

    await chromaRequest('POST', `${V2_BASE}/collections/${collectionId}/delete`, {
      where: { vault_path: vaultPath },
    });

    return true;
  } catch (err) {
    console.warn(`[znsb-memory-brain] chroma-sync: deleteCardByPrefix 失败 ${vaultPath} - ${err.message}`);
    return false;
  }
}

// ---------------------------------------------------------------------------
// 工具函数
// ---------------------------------------------------------------------------

/**
 * 递归扫描目录下所有 .md 文件
 * @param {string} absDir - 绝对路径目录
 * @param {string} relPrefix - vault 相对路径前缀
 * @returns {Array<{absPath: string, vaultPath: string}>}
 */
function scanMarkdownFiles(absDir, relPrefix) {
  const results = [];

  function walk(dir) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile() && entry.name.endsWith('.md')) {
        const relFromBase = path.relative(absDir, fullPath);
        results.push({
          absPath: fullPath,
          vaultPath: relPrefix + '/' + relFromBase.replace(/\\/g, '/'),
        });
      }
    }
  }

  walk(absDir);
  return results;
}

module.exports = {
  syncCard,
  syncFull,
  deleteCard,
  deleteCardByPrefix,
  ensureCollections,
  collectionNameFromPath,
  parseFrontmatter,
};
