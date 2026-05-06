// src/core/embedding.js
// 记忆大脑 v3.0 — 智谱 Embedding-3 客户端（优雅降级）

const path = require('path');
const https = require('https');
const http = require('http');
const { PLUGIN_ROOT, DATA_DIR } = require('./constants');

// 读取配置
const { loadYamlConfig } = require('./yaml-config');
const config = loadYamlConfig(path.join(DATA_DIR, 'config.yaml'));

// Embedding 配置（含默认值）
const rawBatchSize = config.embedding?.batchSize;
const batchSize = Number.isInteger(rawBatchSize) && rawBatchSize > 0 ? rawBatchSize : 16;

const EMBEDDING_CONFIG = {
  apiBase: config.embedding?.apiBase || 'https://open.bigmodel.cn/api/paas/v4',
  model: config.embedding?.model || 'embedding-3',
  apiKey: config.embedding?.apiKey || '',
  batchSize,
};

/**
 * 发起 HTTP/HTTPS 请求（使用内置模块，零外部依赖）
 * @param {string} url - 请求 URL
 * @param {object} options - 请求选项
 * @param {string} body - 请求体
 * @returns {Promise<string>} 响应体
 */
function request(url, options, body) {
  return new Promise((resolve, reject) => {
    const protocol = url.startsWith('https') ? https : http;
    const req = protocol.request(url, options, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const responseBody = Buffer.concat(chunks).toString('utf-8');
        if (res.statusCode >= 200 && res.statusCode < 300) {
          resolve(responseBody);
        } else {
          reject(new Error(`API 返回 ${res.statusCode}: ${responseBody.slice(0, 200)}`));
        }
      });
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

/**
 * 调用 Embedding API 获取向量
 * @param {string|string[]} input - 单条文本或文本数组
 * @returns {Promise<number[][]>} 向量数组
 */
async function callEmbeddingAPI(input) {
  const apiKey = EMBEDDING_CONFIG.apiKey;
  if (!apiKey) {
    console.warn('[znsb-memory-brain] embedding: config.yaml 缺少 embedding.apiKey');
    return [];
  }

  const url = EMBEDDING_CONFIG.apiBase.replace(/\/$/, '') + '/embeddings';
  const body = JSON.stringify({
    model: EMBEDDING_CONFIG.model,
    input: input,
  });

  const options = {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`,
    },
  };

  try {
    const response = await request(url, options, body);
    const data = JSON.parse(response);
    if (!data.data || !Array.isArray(data.data)) {
      console.warn('[znsb-memory-brain] embedding: API 返回格式异常');
      return [];
    }
    // 按 index 排序并提取 embedding
    return data.data
      .sort((a, b) => a.index - b.index)
      .map((item) => item.embedding);
  } catch (err) {
    console.warn('[znsb-memory-brain] embedding: API 调用失败 -', err.message);
    return [];
  }
}

/**
 * 嵌入单条文本
 * @param {string} text - 待嵌入文本
 * @returns {Promise<number[]>} 向量；失败时返回空数组 []
 */
async function embed(text) {
  if (!text || typeof text !== 'string') return [];
  const results = await callEmbeddingAPI(text);
  if (results.length === 0) return [];
  return results[0];
}

/**
 * 批量嵌入多条文本（按 batchSize 分块调用）
 * @param {string[]} texts - 待嵌入文本数组
 * @returns {Promise<number[][]>} 向量数组；失败时返回空数组 []
 */
async function embedBatch(texts) {
  if (!Array.isArray(texts) || texts.length === 0) return [];

  const batchSize = EMBEDDING_CONFIG.batchSize;
  const allEmbeddings = [];

  for (let i = 0; i < texts.length; i += batchSize) {
    const chunk = texts.slice(i, i + batchSize);
    const chunkResults = await callEmbeddingAPI(chunk);
    if (chunkResults.length === 0) {
      // 单批次失败时整个 batch 降级返回空数组
      return [];
    }
    allEmbeddings.push(...chunkResults);
  }

  return allEmbeddings;
}

module.exports = { embed, embedBatch };
