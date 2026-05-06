// src/admin/server.js
// 记忆大脑 v3.0 — 管理后台 API 服务（Bun 原生 HTTP）

const http = require('http');
const fs = require('fs');
const path = require('path');
const url = require('url');
const os = require('os');
const crypto = require('crypto');
const { execSync } = require('child_process');

const { PLUGIN_ROOT, DATA_DIR, VAULT_ROOT, DIR, CHROMA, TEMPLATES } = require('../core/constants');
const { syncCard, deleteCardByPrefix, parseFrontmatter, ensureCollections } = require('../core/chroma-sync');
const { embed } = require('../core/embedding');
const { readFileSync: vaultRead, resolvePath, existsSync: vaultExists } = require('../core/vault-fs');
const { parseYaml, dumpYaml, loadYamlConfig } = require('../core/yaml-config');

// ---------------------------------------------------------------------------
// 常量
// ---------------------------------------------------------------------------

const PORT = 36666;
const V2_BASE = '/api/v2/tenants/default_tenant/databases/default_database';
const WEB_DIST = path.join(import.meta.dir, 'web', 'dist');

// 同步状态（用于异步同步任务）
let syncStatus = {
  running: false,
  total: 0,
  processed: 0,
  synced: 0,
  failed: 0,
  message: '',
};

// SSE 客户端连接池
const sseClients = new Set();

/** 向所有 SSE 客户端广播同步状态 */
function broadcastSync() {
  const data = JSON.stringify(syncStatus);
  for (const client of sseClients) {
    try {
      client.write(`data: ${data}\n\n`);
    } catch {
      sseClients.delete(client);
    }
  }
}

/** 更新 syncStatus 并广播 */
function updateSync(patch) {
  Object.assign(syncStatus, patch);
  broadcastSync();
}

// ---------------------------------------------------------------------------
// 工具函数
// ---------------------------------------------------------------------------

/** 格式化时间为 YYYY-MM-DD HH:mm:ss */
function formatTime(date) {
  const pad = n => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/** 统一 JSON 响应 */
function jsonReply(res, statusCode, data, error = null) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  });
  res.end(JSON.stringify({ ok: statusCode < 400, data, error }));
}

/** 解析请求体为 JSON */
function parseBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf-8');
      if (!raw) return resolve(null);
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

/** 解析 query string 为对象 */
function parseQuery(reqUrl) {
  return Object.fromEntries(new URL(reqUrl, 'http://localhost').searchParams);
}

// ---------------------------------------------------------------------------
// Chroma HTTP 请求封装
// ---------------------------------------------------------------------------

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
      res.on('data', chunk => chunks.push(chunk));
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
// Vault 扫描
// ---------------------------------------------------------------------------

/** 递归扫描 04-knowledge/ 下所有 .md 文件 */
function scanKnowledgeDir() {
  const results = [];
  const knowledgeDir = DIR.KNOWLEDGE;
  const relPrefix = '04-knowledge';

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
        const relFromBase = path.relative(knowledgeDir, fullPath);
        results.push({
          absPath: fullPath,
          vaultPath: relPrefix + '/' + relFromBase.replace(/\\/g, '/'),
        });
      }
    }
  }

  walk(knowledgeDir);
  return results;
}

// ---------------------------------------------------------------------------
// API Handlers
// ---------------------------------------------------------------------------

/**
 * GET /api/cards — 卡片列表（含 Chroma 同步状态）
 */
async function handleListCards(req, res) {
  const files = scanKnowledgeDir();

  // 获取 collection ID
  let collectionId = null;
  try {
    const colRes = await chromaRequest('GET', `${V2_BASE}/collections/${CHROMA.COLLECTIONS.KNOWLEDGE}`);
    if (colRes.status === 200 && colRes.data && colRes.data.id) {
      collectionId = colRes.data.id;
    }
  } catch {
    // Chroma 不可达
  }

  // 批量查询 Chroma 中所有 knowledge 记录（分页拉取）
  const chromaMap = new Map(); // vault_path -> { records: [], latestUpdated: '' }
  if (collectionId) {
    let offset = 0;
    const limit = 1000;
    let hasMore = true;
    while (hasMore) {
      try {
        const getRes = await chromaRequest('POST', `${V2_BASE}/collections/${collectionId}/get`, {
          limit,
          offset,
          include: ['metadatas'],
        });
        if (getRes.status !== 200 || !getRes.data || !getRes.data.ids) break;

        const { ids, metadatas } = getRes.data;
        for (let i = 0; i < ids.length; i++) {
          const meta = metadatas[i] || {};
          const vp = meta.vault_path;
          if (!vp) continue;
          if (!chromaMap.has(vp)) {
            chromaMap.set(vp, { count: 0, latestUpdated: '' });
          }
          const entry = chromaMap.get(vp);
          entry.count++;
          const updated = meta.updated || '';
          if (updated > entry.latestUpdated) {
            entry.latestUpdated = updated;
          }
        }

        if (ids.length < limit) {
          hasMore = false;
        } else {
          offset += limit;
        }
      } catch {
        hasMore = false;
      }
    }
  }

  const cards = [];
  for (const file of files) {
    let frontmatter = {};
    try {
      const content = fs.readFileSync(file.absPath, 'utf-8');
      ({ frontmatter } = parseFrontmatter(content));
    } catch {
      frontmatter = {};
    }

    const stat = fs.statSync(file.absPath);
    const vaultMtime = formatTime(stat.mtime);
    const chromaInfo = chromaMap.get(file.vaultPath);
    const chromaRecords = chromaInfo ? chromaInfo.count : 0;
    const chromaUpdated = chromaInfo ? chromaInfo.latestUpdated : '';

    let syncStatus = 'unsynced';
    if (chromaRecords > 0) {
      if (vaultMtime <= chromaUpdated) {
        syncStatus = 'synced';
      } else {
        syncStatus = 'outdated';
      }
    }

    cards.push({
      vault_path: file.vaultPath,
      title: frontmatter.title || path.basename(file.vaultPath, '.md'),
      type: frontmatter.type || '',
      facts: frontmatter.facts || [],
      summary: frontmatter.summary || '',
      vault_mtime: vaultMtime,
      chroma_records: chromaRecords,
      chroma_updated: chromaUpdated,
      sync_status: syncStatus,
    });
  }

  jsonReply(res, 200, cards);
}

/**
 * GET /api/cards/:path — 卡片详情（含 Chroma 向量记录）
 */
async function handleGetCard(req, res, query) {
  const vaultPath = query.path;
  if (!vaultPath) {
    return jsonReply(res, 400, null, 'Missing query param: path');
  }

  // 检查文件是否存在
  if (!vaultExists(vaultPath)) {
    return jsonReply(res, 404, null, `File not found: ${vaultPath}`);
  }

  const content = vaultRead(vaultPath);
  const { frontmatter, body } = parseFrontmatter(content);
  const absPath = resolvePath(vaultPath);
  const stat = fs.statSync(absPath);
  const vaultMtime = formatTime(stat.mtime);

  // 查询 Chroma 记录
  let records = [];
  try {
    const colRes = await chromaRequest('GET', `${V2_BASE}/collections/${CHROMA.COLLECTIONS.KNOWLEDGE}`);
    if (colRes.status === 200 && colRes.data && colRes.data.id) {
      const colId = colRes.data.id;
      const getRes = await chromaRequest('POST', `${V2_BASE}/collections/${colId}/get`, {
        where: { vault_path: vaultPath },
        include: ['metadatas', 'documents'],
      });
      if (getRes.status === 200 && getRes.data && getRes.data.ids) {
        records = getRes.data.ids.map((id, i) => ({
          id,
          document: getRes.data.documents ? getRes.data.documents[i] : '',
          metadata: getRes.data.metadatas ? getRes.data.metadatas[i] : {},
        }));
      }
    }
  } catch {
    // Chroma 不可达
  }

  jsonReply(res, 200, {
    vault_path: vaultPath,
    title: frontmatter.title || path.basename(vaultPath, '.md'),
    type: frontmatter.type || '',
    facts: frontmatter.facts || [],
    summary: frontmatter.summary || '',
    body,
    raw: content,
    vault_mtime: vaultMtime,
    records,
  });
}

/**
 * DELETE /api/records?id=xxx — 删除单条
 * DELETE /api/records (body: { ids: [...] }) — 批量删除
 */
async function handleDeleteRecord(req, res, query) {
  let ids = [];
  if (query.id) {
    ids = [query.id];
  } else if (req.method === 'DELETE') {
    const body = await parseBody(req);
    if (body?.ids?.length) {
      ids = body.ids;
    }
  }
  if (ids.length === 0) {
    return jsonReply(res, 400, null, 'Missing record ids');
  }

  try {
    const colRes = await chromaRequest('GET', `${V2_BASE}/collections/${CHROMA.COLLECTIONS.KNOWLEDGE}`);
    if (colRes.status !== 200 || !colRes.data || !colRes.data.id) {
      return jsonReply(res, 500, null, 'Failed to get collection');
    }
    const colId = colRes.data.id;
    const delRes = await chromaRequest('POST', `${V2_BASE}/collections/${colId}/delete`, { ids });
    if (delRes.status >= 300) {
      return jsonReply(res, 500, null, `Chroma delete failed: HTTP ${delRes.status}`);
    }
    jsonReply(res, 200, { deleted: ids });
  } catch (err) {
    jsonReply(res, 500, null, err.message);
  }
}

/**
 * DELETE /api/cards/:path/records — 删除卡片所有 Chroma 记录
 */
async function handleDeleteCardRecords(req, res, query) {
  const vaultPath = query.path;
  if (!vaultPath) {
    return jsonReply(res, 400, null, 'Missing query param: path');
  }

  try {
    // 删除 Chroma 向量记录
    await deleteCardByPrefix(vaultPath);

    // 删除 Vault 文件
    const absPath = resolvePath(vaultPath);
    if (vaultExists(vaultPath)) {
      fs.unlinkSync(absPath);
    }

    jsonReply(res, 200, { deleted: vaultPath });
  } catch (err) {
    jsonReply(res, 500, null, err.message);
  }
}

/**
 * POST /api/sync/card — 强制重新同步单张卡片
 */
async function handleSyncCard(req, res, query) {
  const vaultPath = query.path;
  if (!vaultPath) {
    return jsonReply(res, 400, null, 'Missing query param: path');
  }
  if (!vaultExists(vaultPath)) {
    return jsonReply(res, 404, null, `File not found: ${vaultPath}`);
  }
  if (syncStatus.running) {
    return jsonReply(res, 409, null, 'Another sync is in progress');
  }

  // 先设置状态，再返回响应
  const title = vaultPath.split('/').pop().replace('.md', '');
  updateSync({ running: true, total: 0, processed: 0, synced: 0, failed: 0, message: `准备同步: ${title}` });

  jsonReply(res, 200, { message: 'Sync started' });

  (async () => {
    try {
      await ensureCollections();

      // 1. 读取文件
      updateSync({ message: `读取文件: ${title}` });
      const content = vaultRead(vaultPath);
      const { frontmatter, body } = parseFrontmatter(content);
      const facts = frontmatter.facts || [];
      const hasSummary = !!frontmatter.summary;
      const totalSteps = facts.length + (hasSummary ? 1 : 0) + 1;
      updateSync({ total: totalSteps });

      // 2. 删除旧记录
      updateSync({ message: `删除旧记录: ${title}` });
      await deleteCardByPrefix(vaultPath);

      // 3. 获取 collection ID
      const colRes = await chromaRequest('GET', `${V2_BASE}/collections/${CHROMA.COLLECTIONS.KNOWLEDGE}`);
      const colId = (colRes.status === 200 && colRes.data?.id) ? colRes.data.id : null;
      if (!colId) throw new Error('Knowledge collection not found');

      // 4. 逐条 embed
      const ids = [];
      const embeddings = [];
      const documents = [];
      const metadatas = [];

      const baseMeta = {
        name: frontmatter.title || title,
        type: frontmatter.type || 'knowledge',
        vault_path: vaultPath,
        summary: frontmatter.summary || '',
        concepts: Array.isArray(frontmatter.concepts) ? frontmatter.concepts.join(',') : '',
        created: frontmatter.created || formatTime(new Date()),
        updated: formatTime(new Date()),
      };

      // Embed facts
      for (let i = 0; i < facts.length; i++) {
        updateSync({ message: `嵌入 Fact ${i + 1}/${facts.length}: ${title}` });
        const vec = await embed(facts[i]);
        if (vec.length > 0) {
          ids.push(crypto.randomUUID());
          embeddings.push(vec);
          documents.push(facts[i]);
          metadatas.push({ ...baseMeta, field_type: 'fact', fact_index: i });
        }
        updateSync({ processed: syncStatus.processed + 1 });
      }

      // Embed summary
      if (hasSummary) {
        updateSync({ message: `嵌入 Summary: ${title}` });
        const vec = await embed(frontmatter.summary);
        if (vec.length > 0) {
          ids.push(crypto.randomUUID());
          embeddings.push(vec);
          documents.push(frontmatter.summary);
          metadatas.push({ ...baseMeta, field_type: 'summary' });
        }
        updateSync({ processed: syncStatus.processed + 1 });
      }

      // 5. Upsert
      if (ids.length > 0) {
        updateSync({ message: `写入 ${ids.length} 条记录到 Chroma: ${title}` });
        await chromaRequest('POST', `${V2_BASE}/collections/${colId}/upsert`, {
          ids, embeddings, documents, metadatas,
        });
      }

      updateSync({ processed: totalSteps, synced: 1, message: `同步完成: ${title} (${ids.length} 条记录)` });
    } catch (err) {
      updateSync({ failed: 1, message: `同步失败: ${title} — ${err.message}` });
    } finally {
      updateSync({ running: false, processed: syncStatus.total });
    }
  })();
}

/**
 * POST /api/sync/all — 增量同步（异步执行）
 */
async function handleSyncAll(req, res) {
  if (syncStatus.running) {
    return jsonReply(res, 409, null, 'Sync already in progress');
  }

  updateSync({ running: true, total: 0, processed: 0, synced: 0, failed: 0, message: '扫描文件中...' });

  jsonReply(res, 200, { message: 'Sync started' });

  try {
    await ensureCollections();

    const files = scanKnowledgeDir();

    // 获取 Chroma 中所有记录的 vault_path → latestUpdated 映射
    const chromaMap = new Map();
    try {
      const colRes = await chromaRequest('GET', `${V2_BASE}/collections/${CHROMA.COLLECTIONS.KNOWLEDGE}`);
      if (colRes.status === 200 && colRes.data && colRes.data.id) {
        const colId = colRes.data.id;
        let offset = 0;
        const limit = 1000;
        let hasMore = true;
        while (hasMore) {
          const getRes = await chromaRequest('POST', `${V2_BASE}/collections/${colId}/get`, {
            limit,
            offset,
            include: ['metadatas'],
          });
          if (getRes.status !== 200 || !getRes.data || !getRes.data.ids) break;
          for (const meta of (getRes.data.metadatas || [])) {
            if (meta && meta.vault_path) {
              const prev = chromaMap.get(meta.vault_path) || '';
              if ((meta.updated || '') > prev) {
                chromaMap.set(meta.vault_path, meta.updated || '');
              }
            }
          }
          if (getRes.data.ids.length < limit) {
            hasMore = false;
          } else {
            offset += limit;
          }
        }
      }
    } catch {
      // 继续
    }

    // 清理孤立记录：Chroma 有但 Vault 没有的
    const vaultPathSet = new Set(files.map(f => f.vaultPath));
    for (const [chromaPath] of chromaMap) {
      if (!vaultPathSet.has(chromaPath)) {
        try {
          await deleteCardByPrefix(chromaPath);
          chromaMap.delete(chromaPath);
        } catch {}
      }
    }

    // 筛选出需要同步的文件
    const pendingFiles = [];
    for (const file of files) {
      const stat = fs.statSync(file.absPath);
      const vaultMtime = formatTime(stat.mtime);
      const chromaUpdated = chromaMap.get(file.vaultPath) || '';
      if (!chromaMap.has(file.vaultPath) || vaultMtime > chromaUpdated) {
        pendingFiles.push(file);
      }
    }

    const totalToSync = pendingFiles.length;
    if (totalToSync === 0) {
      updateSync({ running: false, message: '所有卡片已是最新，无需同步' });
      return;
    }

    updateSync({ total: totalToSync, message: `需要同步 ${totalToSync} 张卡片（共 ${files.length} 张）` });

    // 逐张同步
    for (const file of pendingFiles) {
      try {
        const content = fs.readFileSync(file.absPath, 'utf-8');
        const { frontmatter, body } = parseFrontmatter(content);

        updateSync({ message: `同步中 (${syncStatus.processed + 1}/${totalToSync}): ${file.vaultPath}` });

        const ok = await syncCard(file.vaultPath, frontmatter, body);
        if (ok) {
          updateSync({ processed: syncStatus.processed + 1, synced: syncStatus.synced + 1 });
        } else {
          updateSync({ processed: syncStatus.processed + 1, failed: syncStatus.failed + 1 });
        }
      } catch (err) {
        updateSync({ processed: syncStatus.processed + 1, failed: syncStatus.failed + 1, message: `失败: ${file.vaultPath} - ${err.message}` });
      }
    }

    updateSync({ message: `同步完成: ${syncStatus.synced} 成功, ${syncStatus.failed} 失败, ${files.length - totalToSync} 跳过` });
  } catch (err) {
    updateSync({ message: `同步出错: ${err.message}` });
  } finally {
    updateSync({ running: false });
  }
}

/**
 * GET /api/sync/status — 返回同步进度
 */
async function handleSyncStatus(req, res) {
  jsonReply(res, 200, { ...syncStatus });
}

/**
 * GET /api/sync/events — SSE 实时推送同步进度
 */
function handleSyncEvents(req, res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
    'Access-Control-Allow-Origin': '*',
  });
  res.write(`data: ${JSON.stringify(syncStatus)}\n\n`);

  sseClients.add(res);
  req.on('close', () => {
    sseClients.delete(res);
  });
}

// ---------------------------------------------------------------------------
// 新增 API Handlers
// ---------------------------------------------------------------------------

/**
 * GET /api/status/env — 环境依赖检测
 */
async function handleStatusEnv(req, res, query) {
  const host = query.host || 'localhost';
  const port = query.port || '8000';

  // Bun
  let bunVersion = null;
  try {
    if (typeof Bun !== 'undefined') bunVersion = Bun.version;
  } catch {}

  // Obsidian CLI
  let obsidianPath = null;
  try {
    obsidianPath = execSync(
      process.platform === 'win32' ? 'where.exe obsidian 2>nul' : 'which obsidian 2>/dev/null',
      { encoding: 'utf-8', timeout: 3000 }
    ).trim();
  } catch {}

  // Chroma
  let chromaAvailable = false;
  try {
    await new Promise((resolve, reject) => {
      const chromaReq = http.get(`http://${host}:${port}/api/v2`, { timeout: 3000 }, (chromaRes) => {
        chromaRes.resume();
        if (chromaRes.statusCode < 500) {
          chromaAvailable = true;
        }
        resolve();
      });
      chromaReq.on('timeout', () => { chromaReq.destroy(); reject(new Error('timeout')); });
      chromaReq.on('error', reject);
    });
  } catch {}

  jsonReply(res, 200, {
    bun: { available: !!bunVersion, version: bunVersion },
    obsidian: { available: !!obsidianPath, path: obsidianPath },
    chroma: { available: chromaAvailable, host, port },
    sqlite: { available: true },
  });
}

/**
 * GET /api/config — 获取当前配置（API key 脱敏）
 */
async function handleGetConfig(req, res) {
  const configPath = path.join(DATA_DIR, 'config.yaml');
  const config = loadYamlConfig(configPath);

  if (!config || Object.keys(config).length === 0) {
    return jsonReply(res, 200, null);
  }

  // 脱敏：对 API key 显示前4位 + **** + 后4位
  const maskKey = (key) => {
    if (!key || typeof key !== 'string' || key.length <= 8) return key ? '****' : '';
    return key.slice(0, 4) + '****' + key.slice(-4);
  };

  const masked = JSON.parse(JSON.stringify(config));
  if (masked.embedding?.apiKey) masked.embedding.apiKey = maskKey(masked.embedding.apiKey);
  if (masked.agent?.apiKey) masked.agent.apiKey = maskKey(masked.agent.apiKey);

  jsonReply(res, 200, masked);
}

/**
 * POST /api/config — 保存配置
 */
async function handleSaveConfig(req, res) {
  const body = await parseBody(req);
  if (!body || typeof body !== 'object') {
    return jsonReply(res, 400, null, 'Invalid config body');
  }

  try {
    const yamlStr = dumpYaml(body);
    const configPath = path.join(DATA_DIR, 'config.yaml');
    fs.writeFileSync(configPath, yamlStr, 'utf-8');
    jsonReply(res, 200, { saved: true });
  } catch (err) {
    jsonReply(res, 500, null, `Failed to save config: ${err.message}`);
  }
}

/**
 * POST /api/setup — 首次配置向导
 */
async function handleSetup(req, res) {
  const body = await parseBody(req);
  if (!body) {
    return jsonReply(res, 400, null, 'Invalid request body');
  }

  const { vaultPath, vaultName, embedding, agent, chroma, obsidianCliPath } = body;

  if (!vaultPath || !vaultName) {
    return jsonReply(res, 400, null, 'Missing required fields: vaultPath, vaultName');
  }

  try {
    // 1. 创建 Vault 目录结构
    const dirs = ['01-core', '02-sessions', '03-projects', '04-knowledge'];
    for (const dir of dirs) {
      const fullPath = path.join(vaultPath, dir);
      if (!fs.existsSync(fullPath)) {
        fs.mkdirSync(fullPath, { recursive: true });
      }
    }

    // 2. 创建初始记忆文件（如果不存在）
    const globalMemoryPath = path.join(vaultPath, '01-core', 'global_memory.md');
    if (!fs.existsSync(globalMemoryPath)) {
      fs.writeFileSync(globalMemoryPath, TEMPLATES.globalContext(), 'utf-8');
    }

    const userMdPath = path.join(vaultPath, '01-core', 'user.md');
    if (!fs.existsSync(userMdPath)) {
      fs.writeFileSync(userMdPath, TEMPLATES.userProfile(), 'utf-8');
    }

    // 3. 构建完整配置对象并写入 config.yaml
    const fullConfig = {
      vaultPath,
      vaultName,
      obsidianCliPath: obsidianCliPath || '',
      version: '3.0.0',
      chroma: {
        host: chroma?.host || 'localhost',
        port: chroma?.port || 8000,
        dataDir: '~/.znsb-memory-brain/chroma_data',
      },
      embedding: {
        provider: 'zhipu',
        apiBase: embedding?.apiBase || '',
        model: embedding?.model || '',
        apiKey: embedding?.apiKey || '',
        batchSize: 16,
      },
      agent: {
        sdk: '@anthropic-ai/claude-agent-sdk',
        shim: '@khalilgao/openclaude-cn',
        model: agent?.model || '',
        apiBase: agent?.apiBase || '',
        apiKey: agent?.apiKey || '',
        allToolsBlocked: true,
        outputFormat: 'xml',
      },
      context: {
        totalCardCount: 20,
        fullDetailCount: 5,
        sessionCount: 2,
        observationTypes: ['knowledge', 'bugfix', 'feature', 'refactor', 'change', 'discovery', 'decision'],
        observationConcepts: ['how-it-works', 'why-it-exists', 'what-changed', 'problem-solution', 'gotcha', 'pattern', 'trade-off'],
        semanticInjectCount: 3,
      },
    };

    const configPath = path.join(DATA_DIR, 'config.yaml');
    fs.writeFileSync(configPath, dumpYaml(fullConfig), 'utf-8');

    jsonReply(res, 200, { setup: true, vaultPath, vaultName });
  } catch (err) {
    jsonReply(res, 500, null, `Setup failed: ${err.message}`);
  }
}

/**
 * GET /api/fs/browse — 文件系统目录浏览器（用于目录选择器）
 */
async function handleFsBrowse(req, res, query) {
  const rawPath = query.path || '~';
  const expandedPath = rawPath.startsWith('~') ? path.join(os.homedir(), rawPath.slice(1)) : rawPath;

  try {
    let resolved = path.resolve(expandedPath);

    // 如果路径不存在，向上查找最近存在的父目录
    let check = resolved;
    while (check && check !== path.dirname(check)) {
      try {
        const stat = fs.statSync(check);
        if (stat.isDirectory()) { resolved = check; break; }
      } catch {}
      check = path.dirname(check);
    }
    if (!check || check === path.dirname(check)) {
      // 降级到用户主目录
      try {
        fs.statSync(os.homedir());
        resolved = os.homedir();
      } catch {
        resolved = '/';
      }
    }

    const entries = fs.readdirSync(resolved, { withFileTypes: true });
    const dirs = entries
      .filter(e => e.isDirectory() && !e.name.startsWith('.'))
      .map(e => e.name)
      .sort();

    jsonReply(res, 200, { path: resolved, dirs });
  } catch (err) {
    jsonReply(res, 400, null, `Cannot read directory: ${err.message}`);
  }
}

// ---------------------------------------------------------------------------
// 静态文件服务（SPA fallback）
// ---------------------------------------------------------------------------

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js':   'application/javascript; charset=utf-8',
  '.mjs':  'application/javascript; charset=utf-8',
  '.css':  'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png':  'image/png',
  '.jpg':  'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg':  'image/svg+xml',
  '.ico':  'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf':  'font/ttf',
};

function serveStatic(req, res, pathname) {
  // 安全：禁止路径遍历
  let filePath = path.resolve(WEB_DIST, pathname.slice(1));
  if (!filePath.startsWith(WEB_DIST)) {
    return jsonReply(res, 403, null, 'Forbidden');
  }

  // 如果文件不存在或是目录，fallback 到 index.html（SPA）
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(WEB_DIST, 'index.html');
  }

  if (!fs.existsSync(filePath)) {
    jsonReply(res, 404, null, 'Not found');
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';

  try {
    const content = fs.readFileSync(filePath);
    res.writeHead(200, {
      'Content-Type': contentType,
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-cache',
    });
    res.end(content);
  } catch {
    jsonReply(res, 500, null, 'Failed to read file');
  }
}

// ---------------------------------------------------------------------------
// 路由分发
// ---------------------------------------------------------------------------

async function handleRequest(req, res) {
  const parsedUrl = url.parse(req.url);
  const pathname = parsedUrl.pathname.replace(/\/+$/, '') || '/';
  const method = req.method;
  const query = parseQuery(req.url);

  // CORS preflight
  if (method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Max-Age': '86400',
    });
    res.end();
    return;
  }

  try {
    // --- API 路由 ---

    // GET /api/cards (列表) 或 GET /api/cards?path= (详情)
    if (pathname === '/api/cards' && method === 'GET') {
      if (query.path) {
        return await handleGetCard(req, res, query);
      }
      return await handleListCards(req, res);
    }

    // DELETE /api/cards/:path/records (删除卡片所有记录)
    if (pathname === '/api/cards/records' && method === 'DELETE') {
      if (query.path) {
        return await handleDeleteCardRecords(req, res, query);
      }
      return jsonReply(res, 400, null, 'Missing query param: path');
    }

    // DELETE /api/records?id=uuid
    if (pathname === '/api/records' && method === 'DELETE') {
      return await handleDeleteRecord(req, res, query);
    }

    // POST /api/sync/card?path=xxx
    if (pathname === '/api/sync/card' && method === 'POST') {
      return await handleSyncCard(req, res, query);
    }

    // POST /api/sync/all
    if (pathname === '/api/sync/all' && method === 'POST') {
      return await handleSyncAll(req, res);
    }

    // GET /api/sync/status
    if (pathname === '/api/sync/status' && method === 'GET') {
      return await handleSyncStatus(req, res);
    }

    // GET /api/sync/events — SSE
    if (pathname === '/api/sync/events' && method === 'GET') {
      return handleSyncEvents(req, res);
    }

    // GET /api/status/env — 环境依赖检测
    if (pathname === '/api/status/env' && method === 'GET') {
      return await handleStatusEnv(req, res, query);
    }

    // GET /api/config — 获取当前配置
    if (pathname === '/api/config' && method === 'GET') {
      return await handleGetConfig(req, res);
    }

    // POST /api/config — 保存配置
    if (pathname === '/api/config' && method === 'POST') {
      return await handleSaveConfig(req, res);
    }

    // POST /api/setup — 首次配置向导
    if (pathname === '/api/setup' && method === 'POST') {
      return await handleSetup(req, res);
    }

    // GET /api/fs/browse — 文件系统目录浏览
    if (pathname === '/api/fs/browse' && method === 'GET') {
      return await handleFsBrowse(req, res, query);
    }

    // --- 静态文件 / SPA fallback ---
    if (pathname.startsWith('/api/')) {
      return jsonReply(res, 404, null, `API not found: ${method} ${pathname}`);
    }

    serveStatic(req, res, pathname);
  } catch (err) {
    console.error(`[admin-server] Unhandled error: ${err.message}`);
    jsonReply(res, 500, null, err.message);
  }
}

// ---------------------------------------------------------------------------
// 启动服务
// ---------------------------------------------------------------------------

const server = http.createServer(handleRequest);

server.listen(PORT, () => {
  console.log(`[admin-server] Listening on http://localhost:${PORT}`);
  console.log(`[admin-server] Vault: ${VAULT_ROOT}`);
  console.log(`[admin-server] Chroma: http://${CHROMA.HOST}:${CHROMA.PORT}`);
});
