// src/core/chroma-query.js
// 记忆大脑 v3.0 — Chroma 语义查询模块
// 负责：可用性检测、向量查询、按类型/概念筛选

const http = require('http');
const { CHROMA } = require('./constants');
const { embed } = require('./embedding');

// ---------------------------------------------------------------------------
// Chroma HTTP 工具
// ---------------------------------------------------------------------------

/**
 * 发送 HTTP 请求到 Chroma 服务器
 * @param {string} method - HTTP 方法
 * @param {string} apiPath - API 路径
 * @param {object} [body] - 请求体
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
// 集合 ID 缓存
// ---------------------------------------------------------------------------

const collectionCache = new Map();

/**
 * 获取集合 UUID（带缓存）
 * @param {string} name - 集合名
 * @returns {Promise<string|null>}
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
    // 不可达
  }
  return null;
}

// ---------------------------------------------------------------------------
// 公开 API
// ---------------------------------------------------------------------------

/**
 * 检测 Chroma 服务器是否可达
 * @returns {Promise<boolean>}
 */
async function isAvailable() {
  try {
    const res = await chromaRequest('GET', '/api/v2');
    return res.status === 200;
  } catch {
    return false;
  }
}

/**
 * 语义查询
 * @param {string} text - 查询文本
 * @param {object} [options] - 查询选项
 * @param {string|string[]} [options.collection] - 集合名或集合名数组（默认 knowledge）
 * @param {number} [options.limit=5] - 最大返回条数
 * @param {object} [options.where] - Chroma where 过滤器
 * @param {object} [options.where_document] - Chroma 文档过滤器
 * @returns {Promise<Array<{id: string, score: number, metadata: object, document: string}>>}
 */
async function query(text, options = {}) {
  if (!text) return [];

  // 获取查询向量
  const vector = await embed(text);
  if (!vector || vector.length === 0) {
    console.warn('[znsb-memory-brain] chroma-query: 获取查询向量失败');
    return [];
  }

  // 确定查询的集合列表
  let collections = options.collection;
  if (!collections) {
    collections = [CHROMA.COLLECTIONS.KNOWLEDGE];
  } else if (typeof collections === 'string') {
    collections = [collections];
  }

  const limit = options.limit || 5;
  const allResults = [];

  // 对每个集合执行查询
  for (const collName of collections) {
    try {
      const collectionId = await getCollectionId(collName);
      if (!collectionId) continue;

      const queryBody = {
        query_embeddings: [vector],
        n_results: limit,
        include: ['documents', 'metadatas', 'distances'],
      };

      if (options.where) queryBody.where = options.where;
      if (options.where_document) queryBody.where_document = options.where_document;

      const res = await chromaRequest(
        'POST',
        `${V2_BASE}/collections/${collectionId}/query`,
        queryBody,
      );

      if (res.status !== 200 || !res.data) continue;

      const data = res.data;

      // Chroma 返回格式：每个字段是二维数组（外层对应 query，内层对应结果）
      const ids = data.ids && data.ids[0] ? data.ids[0] : [];
      const distances = data.distances && data.distances[0] ? data.distances[0] : [];
      const documents = data.documents && data.documents[0] ? data.documents[0] : [];
      const metadatas = data.metadatas && data.metadatas[0] ? data.metadatas[0] : [];

      for (let i = 0; i < ids.length; i++) {
        allResults.push({
          id: ids[i],
          score: distances[i] !== undefined ? 1 - distances[i] * distances[i] / 2 : 0,  // L2²→cosine (归一化向量)
          metadata: metadatas[i] || {},
          document: documents[i] || '',
          _collection: collName,
        });
      }
    } catch (err) {
      console.warn(`[znsb-memory-brain] chroma-query: 查询集合 ${collName} 失败 - ${err.message}`);
    }
  }

  // 按 vault_path 去重（同一卡片可能命中多个 fact/narrative，保留最佳得分）
  const seen = new Map();
  for (const item of allResults) {
    const vp = item.metadata?.vault_path;
    if (!vp) continue;
    if (!seen.has(vp) || seen.get(vp).score < item.score) {
      seen.set(vp, item);
    }
  }
  const deduped = Array.from(seen.values());
  deduped.sort((a, b) => b.score - a.score);
  return deduped.slice(0, limit);
}

/**
 * 按类型查询（简写）
 * @param {string} text - 查询文本
 * @param {string|string[]} types - 类型或类型数组
 * @param {number} [limit=5] - 最大返回条数
 * @returns {Promise<Array<{id: string, score: number, metadata: object, document: string}>>}
 */
async function queryByType(text, types, limit = 5) {
  const typeList = Array.isArray(types) ? types : [types];
  const where = {
    type: typeList.length === 1 ? typeList[0] : { $in: typeList },
  };
  return query(text, { where, limit });
}

/**
 * 按概念标签查询（简写）
 * @param {string} text - 查询文本
 * @param {string|string[]} concepts - 概念或概念数组
 * @param {number} [limit=5] - 最大返回条数
 * @returns {Promise<Array<{id: string, score: number, metadata: object, document: string}>>}
 */
async function queryByConcept(text, concepts, limit = 5) {
  const conceptList = Array.isArray(concepts) ? concepts : [concepts];
  // Chroma where document 过滤：匹配包含任一概念的文档
  const where_document = {
    $contains: conceptList.join(' '),
  };
  return query(text, { where_document, limit });
}

/**
 * 获取最近 N 条卡片（按时间排序，无向量查询）
 * @param {object} [options]
 * @param {string} [options.collection] - 限定 collection
 * @param {string[]} [options.types] - 按 type 过滤
 * @param {number} [options.limit=20] - 返回数量
 * @returns {Promise<Array<{id: string, metadata: object, document: string, _collection: string}>>}
 */
async function getRecent(options = {}) {
  const limit = options.limit || 20;
  const collections = options.collection
    ? [options.collection]
    : [CHROMA.COLLECTIONS.KNOWLEDGE];

  const results = [];
  for (const collName of collections) {
    const collectionId = await getCollectionId(collName);
    if (!collectionId) continue;

    const body = {
      limit,
      include: ['metadatas', 'documents'],
    };
    if (options.types && options.types.length > 0) {
      body.where = { type: { $in: options.types } };
    }

    const res = await chromaRequest(
      'POST',
      `${V2_BASE}/collections/${collectionId}/get`,
      body,
    );
    if (res.status !== 200 || !res.data || !res.data.ids) continue;

    for (let i = 0; i < res.data.ids.length; i++) {
      results.push({
        id: res.data.ids[i],
        metadata: res.data.metadatas?.[i] || {},
        document: res.data.documents?.[i] || '',
        _collection: collName,
      });
    }
  }

  results.sort((a, b) => {
    const ta = a.metadata.updated || a.metadata.created || '';
    const tb = b.metadata.updated || b.metadata.created || '';
    return tb.localeCompare(ta);
  });
  return results.slice(0, limit);
}

/**
 * 清除集合 ID 缓存（用于测试或集合重建后）
 */
function clearCache() {
  collectionCache.clear();
}

module.exports = {
  isAvailable,
  query,
  queryByType,
  queryByConcept,
  getRecent,
  clearCache,
};
