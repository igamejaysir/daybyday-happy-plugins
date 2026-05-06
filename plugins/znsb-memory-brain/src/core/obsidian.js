// src/core/obsidian.js
// 记忆大脑 v2.0 — Obsidian CLI Promise 封装
// 所有 Vault 操作的统一入口

const path = require('path');
const { execFile } = require('child_process');
const { OBSIDIAN_CLI, VAULT_NAME } = require('./constants');

/**
 * 核心执行函数
 * @param {string[]} args - CLI 参数数组
 * @param {number} [timeout=10000] - 超时毫秒数
 * @returns {Promise<{ok: boolean, stdout: string, stderr: string, error?: string}>}
 */
function exec(args, timeout = 10000) {
  return new Promise((resolve) => {
    const fullArgs = [`vault=${VAULT_NAME}`, ...args];

    execFile(OBSIDIAN_CLI, fullArgs, { timeout }, (error, stdout, stderr) => {
      if (error) {
        resolve({
          ok: false,
          stdout: stdout || '',
          stderr: stderr || '',
          error: error.message || String(error),
        });
        return;
      }

      resolve({
        ok: true,
        stdout: stdout || '',
        stderr: stderr || '',
      });
    });
  });
}

/**
 * 读取文件内容
 * @param {string} filePath - Vault 相对路径
 * @returns {Promise<{ok: boolean, content?: string, error?: string}>}
 */
async function read(filePath) {
  const result = await exec(['read', `path=${filePath}`]);
  if (!result.ok) {
    return { ok: false, error: result.stderr || result.error };
  }
  // Obsidian CLI may return error messages as stdout with exit code 0
  if (result.stdout.startsWith('Error:')) {
    return { ok: false, error: result.stdout.trim() };
  }
  return { ok: true, content: result.stdout };
}

/**
 * 创建文件
 * @param {string} filePath - Vault 相对路径
 * @param {string} content - 文件内容
 * @param {boolean} [overwrite=false] - 是否覆盖
 * @returns {Promise<{ok: boolean, error?: string}>}
 */
async function create(filePath, content, overwrite = false) {
  const args = ['create', `path=${filePath}`, `content=${content}`];
  if (overwrite) {
    args.push('overwrite');
  }
  const result = await exec(args);
  if (!result.ok) {
    return { ok: false, error: result.stderr || result.error };
  }
  return { ok: true };
}

/**
 * 搜索 Vault
 * @param {string} query - 搜索查询
 * @param {string} [folder] - 限制搜索文件夹
 * @param {number} [limit] - 结果数量限制
 * @param {string} [format='json'] - 输出格式
 * @returns {Promise<{ok: boolean, results?: any[], error?: string}>}
 */
async function search(query, folder, limit, format = 'json') {
  const args = ['search', `query=${query}`, `format=${format}`];
  if (folder) {
    args.push(`path=${folder}`);
  }
  if (limit) {
    args.push(`limit=${limit}`);
  }
  const result = await exec(args);
  if (!result.ok) {
    return { ok: false, error: result.stderr || result.error };
  }

  try {
    const results = JSON.parse(result.stdout);
    return { ok: true, results };
  } catch {
    return { ok: true, results: [] };
  }
}

/**
 * 检查 CLI 是否可用
 * @returns {Promise<boolean>}
 */
function isAvailable() {
  return new Promise((resolve) => {
    execFile(OBSIDIAN_CLI, ['version'], { timeout: 5000 }, (error, stdout) => {
      resolve(!error && typeof stdout === 'string' && stdout.length > 0);
    });
  });
}

/**
 * 增强版读取：读取文件并解析 wiki 链接，返回链接文件的内容
 * @param {string} filePath - Vault 相对路径（不含 .md 后缀）
 * @returns {Promise<{ok: boolean, content?: string, links?: Array<{path: string, display: string, body: string}>, error?: string}>}
 */
async function readWithLinks(filePath) {
  const result = await read(filePath);
  if (!result.ok) {
    return result;
  }

  const content = result.content;

  // 提取所有 [[path]] 和 [[path|display]] 格式的 wiki 链接
  const wikilinkRegex = /\[\[([^\]|]+?)(?:\|([^\]]+?))?\]\]/g;
  const seenPaths = new Set();
  const links = [];
  let match;

  while ((match = wikilinkRegex.exec(content)) !== null) {
    const rawPath = match[1].trim();
    const display = match[2] ? match[2].trim() : rawPath.split('/').pop();

    // 跳过文件夹引用（以 / 结尾）和已处理的路径
    if (rawPath.endsWith('/') || seenPaths.has(rawPath)) continue;
    seenPaths.add(rawPath);

    // 读取链接文件
    const linkFilePath = rawPath.endsWith('.md') ? rawPath : rawPath + '.md';
    const linkResult = await read(linkFilePath);
    if (!linkResult.ok) continue;

    // 解析 frontmatter，提取 body
    const body = parseBody(linkResult.content);
    if (!body) continue;

    // 单文件截断 2000 字符
    const trimmed = body.length > 2000 ? body.slice(0, 2000) + '\n...(已截断)' : body;
    links.push({ path: rawPath, display, body: trimmed });
  }

  return { ok: true, content, links };
}

/**
 * 从文件内容中提取 body（去掉 frontmatter）
 * @param {string} content - 完整文件内容
 * @returns {string}
 */
function parseBody(content) {
  if (!content || typeof content !== 'string') return '';
  const match = content.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/);
  return match ? content.slice(match[0].length) : content;
}

/**
 * 解析 backlinks 命令的标准输出
 * @param {string} stdout
 * @returns {string[]}
 */
function parseBacklinksOutput(stdout) {
  return stdout.split('\n').map(l => l.trim()).filter(Boolean);
}

/**
 * 查找指向目标文件的反向链接
 * @param {string} filePath - Vault 相对路径或文件名
 * @returns {Promise<{ok: boolean, links?: string[], error?: string}>}
 */
async function backlinks(filePath) {
  // 优先用 file= 按名称查找（支持 wikilink 语义解析）
  const baseName = path.basename(filePath, '.md');
  const nameResult = await exec(['backlinks', `file=${baseName}`]);
  if (nameResult.ok && nameResult.stdout.trim() && !nameResult.stdout.startsWith('No ')) {
    return { ok: true, links: parseBacklinksOutput(nameResult.stdout) };
  }

  // fallback: 尝试 path= 按路径查找
  const pathResult = await exec(['backlinks', `path=${filePath}`]);
  if (!pathResult.ok) {
    return { ok: false, error: pathResult.stderr || pathResult.error };
  }
  if (pathResult.stdout.trim() === '' || pathResult.stdout.startsWith('No ')) {
    return { ok: true, links: [] };
  }
  return { ok: true, links: parseBacklinksOutput(pathResult.stdout) };
}

module.exports = {
  exec,
  read,
  create,
  search,
  backlinks,
  isAvailable,
  readWithLinks,
};
