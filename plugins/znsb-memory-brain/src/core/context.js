// src/core/context.js
// 记忆大脑 v2.0 — 记忆读写：section-level 操作
// 所有全局记忆、项目记忆的读写入口

const path = require('path');
const { loadYamlConfig } = require('./yaml-config');
const { FILE, TEMPLATES, VAULT_NAME, PLUGIN_ROOT, DATA_DIR } = require('./constants');
const config = loadYamlConfig(path.join(DATA_DIR, 'config.yaml'));
const CONTEXT_CONFIG = config.context || {};
const obsidian = require('./obsidian');
const vaultFs = require('./vault-fs');

// ─── Frontmatter 解析 ──────────────────────────────────

/**
 * 解析 `---\n...\n---\nbody` 格式的 Markdown
 * @param {string} content - 完整文件内容
 * @returns {{frontmatter: Object, body: string}}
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
  if (!content || typeof content !== 'string') {
    return { frontmatter: {}, body: '' };
  }

  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!match) {
    return { frontmatter: {}, body: content };
  }

  const raw = match[1];
  const body = content.slice(match[0].length);
  const frontmatter = {};
  const lines = raw.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const colonIdx = trimmed.indexOf(':');
    if (colonIdx === -1) continue;

    const key = trimmed.slice(0, colonIdx).trim();
    const rawVal = trimmed.slice(colonIdx + 1).trim();

    if (rawVal === '') {
      const items = [];
      while (i + 1 < lines.length) {
        const itemMatch = lines[i + 1].match(/^\s*-\s*(.*)$/);
        if (!itemMatch) break;
        items.push(normalizeScalarValue(itemMatch[1].trim()));
        i++;
      }
      frontmatter[key] = items.length > 0 ? items : '';
      continue;
    }

    const arrayVal = parseArrayValue(rawVal);
    frontmatter[key] = arrayVal !== null ? arrayVal : normalizeScalarValue(rawVal);
  }

  return { frontmatter, body };
}

/**
 * 从 frontmatter 对象重建 `---\nkey: value\n---\n` 前缀
 * @param {Object} fm
 * @returns {string}
 */
function quoteYamlString(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

function quoteYamlScalar(value) {
  return `"${String(value)
    .replace(/\\/g, '\\\\')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/"/g, '\\"')}"`;
}

function buildFrontmatter(fm) {
  const lines = ['---'];
  for (const [key, value] of Object.entries(fm)) {
    if (Array.isArray(value)) {
      lines.push(`${key}: [${value.map(v => typeof v === 'string' ? quoteYamlString(v) : v).join(', ')}]`);
    } else if (typeof value === 'string') {
      lines.push(`${key}: ${quoteYamlScalar(value)}`);
    } else {
      lines.push(`${key}: ${value}`);
    }
  }
  lines.push('---', '');
  return lines.join('\n');
}

// ─── Section 提取与替换 ─────────────────────────────────

/**
 * 从 body 中提取指定 `## sectionName` 的内容
 * @param {string} body - Markdown body（不含 frontmatter）
 * @param {string} sectionName - 节标题（不含 ## 前缀）
 * @returns {{title: string, content: string, startIdx: number, endIdx: number}|null}
 */
function extractSection(body, sectionName) {
  if (!body) return null;

  // 匹配 ## sectionName 标题行
  const headingRegex = new RegExp(`^##[ \\t]+${escapeRegex(sectionName)}[ \\t]*$`, 'm');
  const headingMatch = body.match(headingRegex);
  if (!headingMatch) return null;

  const startIdx = headingMatch.index;

  // 找到下一个 ## 标题的位置
  const afterHeading = startIdx + headingMatch[0].length;
  const nextHeading = body.slice(afterHeading).match(/\n## /);
  const endIdx = nextHeading ? afterHeading + nextHeading.index : body.length;

  const sectionBlock = body.slice(startIdx, endIdx);
  const lines = sectionBlock.split('\n');
  const title = lines[0].trim();
  const content = lines.slice(1).join('\n').trim();

  return { title, content, startIdx, endIdx };
}

/**
 * 替换 body 中 `## sectionName` 的内容
 * 如果 section 不存在则追加到末尾
 * @param {string} body - Markdown body
 * @param {string} sectionName - 节标题
 * @param {string} newContent - 新内容（不含标题行）
 * @returns {string} 更新后的 body
 */
function replaceSection(body, sectionName, newContent) {
  if (!body) body = '';

  const section = extractSection(body, sectionName);

  if (section) {
    // 替换已有 section
    const replacement = `## ${sectionName}\n${newContent}`;
    return body.slice(0, section.startIdx) + replacement + body.slice(section.endIdx);
  }

  // 追加新 section
  const trimmed = body.trimEnd();
  const separator = trimmed.length > 0 ? '\n\n' : '';
  return trimmed + separator + `## ${sectionName}\n${newContent}\n`;
}

/**
 * 转义正则特殊字符
 */
function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// ─── 读取上下文 ─────────────────────────────────────────

/**
 * 读取全局记忆
 * @returns {Promise<{ok: boolean, content?: string, error?: string}>}
 */
async function readGlobalContext() {
  const filePath = `01-core/${FILE.GLOBAL_MEMORY}`;
  const result = await obsidian.read(filePath);

  if (result.ok) {
    return { ok: true, content: result.content };
  }

  // 文件不存在，创建初始版本
  const initial = TEMPLATES.globalContext();
  try {
    vaultFs.writeFile(filePath, initial);
  } catch (e) {
    return { ok: false, error: `创建全局记忆失败: ${e.message}` };
  }

  return { ok: true, content: initial };
}

/**
 * 读取项目记忆
 * @param {string} slug - 项目标识
 * @returns {Promise<{ok: boolean, content?: string, error?: string}>}
 */
async function readProjectContext(slug) {
  const filePath = `03-projects/${slug}/${FILE.PROJECT_MEMORY}`;
  return obsidian.read(filePath);
}

/**
 * 读取最近 N 次会话
 * @param {string} slug - 项目标识
 * @param {number} [count=1] - 读取数量
 * @returns {Promise<{ok: boolean, sessions?: Array<{name: string, content: string}>, error?: string}>}
 */
async function readRecentSessions(slug, count = 1) {
  const searchResult = await obsidian.search(
    `project: ${slug}`,
    '02-sessions',
    20,
    'json'
  );

  if (!searchResult.ok) {
    return { ok: false, error: searchResult.error };
  }

  const results = searchResult.results;
  if (!results || !Array.isArray(results) || results.length === 0) {
    return { ok: true, sessions: [] };
  }

  // 从搜索结果中提取文件路径，兼容多种返回格式
  const files = [];
  for (const item of results) {
    if (typeof item === 'string') {
      files.push(item);
    } else if (item && typeof item === 'object') {
      const p = item.path || item.filename || item.file || '';
      if (p) files.push(p);
    }
  }

  if (files.length === 0) {
    return { ok: true, sessions: [] };
  }

  // 按文件名降序排列（session-YYYYMMDD-HHMM 格式天然可排序）
  files.sort((a, b) => {
    const nameA = path.basename(a, '.md');
    const nameB = path.basename(b, '.md');
    return nameB.localeCompare(nameA);
  });

  // 取最近的 count 个
  const recent = files.slice(0, count);
  const sessions = [];

  for (const f of recent) {
    // 确保是 Vault 相对路径
    const relPath = f.startsWith('/') ? f.slice(1) : f;
    const readResult = await obsidian.read(relPath);
    sessions.push({
      name: path.basename(f, '.md'),
      content: readResult.ok ? readResult.content : '',
    });
  }

  return { ok: true, sessions };
}

// ─── 全文读写 API ─────────────────────────────────────

/**
 * 读取完整文件（含 frontmatter）
 * @param {string} target - 'global' | 'project' | 'profile'
 * @param {string} [slug] - 项目标识（target 为 project 时必填）
 * @returns {Promise<{ok: boolean, content?: string, error?: string}>}
 */
async function readFull(target, slug) {
  let filePath;
  switch (target) {
    case 'global':
      filePath = `01-core/${FILE.GLOBAL_MEMORY}`;
      break;
    case 'project':
      if (!slug) return { ok: false, error: 'readFull: project 需要 slug' };
      filePath = `03-projects/${slug}/${FILE.PROJECT_MEMORY}`;
      break;
    case 'profile':
      filePath = `01-core/${FILE.USER_PROFILE}`;
      break;
    default:
      return { ok: false, error: `readFull: 未知 target ${target}` };
  }
  return obsidian.read(filePath);
}

/**
 * 写入完整文件（覆盖写入）
 * @param {string} target - 'global' | 'project' | 'profile'
 * @param {string} [slug] - 项目标识（target 为 project 时必填）
 * @param {string} content - 完整文件内容（含 frontmatter）
 * @returns {Promise<{ok: boolean, path?: string, size?: number, error?: string}>}
 */
async function writeFull(target, slug, content) {
  let filePath;
  switch (target) {
    case 'global':
      filePath = `01-core/${FILE.GLOBAL_MEMORY}`;
      break;
    case 'project':
      if (!slug) return { ok: false, error: 'writeFull: project 需要 slug' };
      filePath = `03-projects/${slug}/${FILE.PROJECT_MEMORY}`;
      break;
    case 'profile':
      filePath = `01-core/${FILE.USER_PROFILE}`;
      break;
    default:
      return { ok: false, error: `writeFull: 未知 target ${target}` };
  }
  try {
    vaultFs.writeFile(filePath, content);
  } catch (e) {
    return { ok: false, error: e.message };
  }
  return { ok: true, path: filePath, size: content.length };
}

// ─── 写入上下文 ─────────────────────────────────────────

/**
 * 更新项目记忆的指定 section
 * @param {string} slug - 项目标识
 * @param {string} sectionName - 节标题
 * @param {string} newContent - 新内容
 * @returns {Promise<{ok: boolean, error?: string}>}
 */
async function updateProjectSection(slug, sectionName, newContent) {
  const filePath = `03-projects/${slug}/${FILE.PROJECT_MEMORY}`;
  const readResult = await obsidian.read(filePath);

  if (!readResult.ok) {
    return { ok: false, error: `读取项目记忆失败: ${readResult.error}` };
  }

  const { frontmatter, body } = parseFrontmatter(readResult.content);
  const updatedBody = replaceSection(body, sectionName, newContent);

  // 更新 modified 日期
  const now = new Date().toISOString().slice(0, 10);
  frontmatter.modified = now;

  const fullContent = buildFrontmatter(frontmatter) + updatedBody;
  try {
    vaultFs.writeFile(filePath, fullContent);
  } catch (e) {
    return { ok: false, error: `写入项目记忆失败: ${e.message}` };
  }

  return { ok: true };
}

/**
 * 更新全局记忆的指定 section
 * @param {string} sectionName - 节标题
 * @param {string} newContent - 新内容
 * @returns {Promise<{ok: boolean, error?: string}>}
 */
async function updateGlobalSection(sectionName, newContent) {
  const readResult = await readGlobalContext();
  if (!readResult.ok) {
    return { ok: false, error: readResult.error };
  }

  const { frontmatter, body } = parseFrontmatter(readResult.content);
  const updatedBody = replaceSection(body, sectionName, newContent);

  // 更新 modified 日期
  const now = new Date().toISOString().slice(0, 10);
  frontmatter.modified = now;

  const filePath = `01-core/${FILE.GLOBAL_MEMORY}`;
  const fullContent = buildFrontmatter(frontmatter) + updatedBody;
  try {
    vaultFs.writeFile(filePath, fullContent);
  } catch (e) {
    return { ok: false, error: `写入全局记忆失败: ${e.message}` };
  }

  return { ok: true };
}

// ─── 压缩 ──────────────────────────────────────────────

/**
 * 如果项目记忆超过 SIZE_LIMIT.PROJECT_MEMORY 则进行压缩
 * - 移除已完成任务（- [x] 行）
 * - 只保留最近 5 行结论表
 * - 只保留最近 3 个会话链接
 * @param {string} slug - 项目标识
 * @returns {Promise<{ok: boolean, compressed: boolean, error?: string}>}
 */
async function compressIfNeeded(slug) {
  const filePath = `03-projects/${slug}/${FILE.PROJECT_MEMORY}`;
  const readResult = await obsidian.read(filePath);

  if (!readResult.ok) {
    return { ok: false, compressed: false, error: `读取失败: ${readResult.error}` };
  }

  const content = readResult.content;
  const sizeLimit = CONTEXT_CONFIG.totalCardCount ? CONTEXT_CONFIG.totalCardCount * 250 : 5000;
  if (content.length <= sizeLimit) {
    return { ok: true, compressed: false };
  }

  const { frontmatter, body } = parseFrontmatter(content);
  let updated = body;

  // 1. 移除已完成任务行
  updated = updated
    .split('\n')
    .filter(line => !line.match(/^- \[x\]/))
    .join('\n');

  // 2. 压缩结论表 — 只保留最近 5 行数据
  const conclusionSection = extractSection(updated, '最近关键结论');
  if (conclusionSection) {
    const lines = conclusionSection.content.split('\n');
    const headerLines = [];
    const dataLines = [];

    for (const line of lines) {
      if (line.trim().startsWith('|:')) {
        headerLines.push(line);
      } else if (line.trim().startsWith('|') && line.trim().endsWith('|')) {
        if (headerLines.length === 0) {
          // 这是表头行
          headerLines.push(line);
        } else {
          dataLines.push(line);
        }
      } else if (line.trim()) {
        dataLines.push(line);
      }
    }

    // 分离表头和分隔行
    const tableHeader = headerLines.length >= 2
      ? headerLines.slice(0, 2).join('\n')
      : headerLines.join('\n');
    const keptData = dataLines.slice(-5);
    const newConclusion = keptData.length > 0
      ? tableHeader + '\n' + keptData.join('\n')
      : tableHeader;

    updated = replaceSection(updated, '最近关键结论', newConclusion);
  }

  // 3. 压缩最近会话 — 只保留最近 3 个链接
  const sessionSection = extractSection(updated, '最近会话');
  if (sessionSection) {
    const wikilinkRegex = /\[\[.*?\]\]/g;
    const links = [];
    let m;
    while ((m = wikilinkRegex.exec(sessionSection.content)) !== null) {
      links.push(m[0]);
    }

    if (links.length > 3) {
      const kept = links.slice(-3);
      const newSessionContent = kept.map(l => `- ${l}`).join('\n');
      updated = replaceSection(updated, '最近会话', newSessionContent);
    }
  }

  // 写回
  const now = new Date().toISOString().slice(0, 10);
  frontmatter.modified = now;
  const fullContent = buildFrontmatter(frontmatter) + updated;

  try {
    vaultFs.writeFile(filePath, fullContent);
  } catch (e) {
    return { ok: false, compressed: false, error: `写入失败: ${e.message}` };
  }

  return { ok: true, compressed: true };
}

// ─── CLI 入口 ───────────────────────────────────────────

if (require.main === module) {
  const command = process.argv[2];
  let args = {};
  try {
    args = JSON.parse(process.argv[3] || '{}');
  } catch {
    args = {};
  }

  if (command === 'readFull') {
    readFull(args.target, args.slug)
      .then((result) => console.log(JSON.stringify(result)))
      .catch((err) => console.log(JSON.stringify({ ok: false, error: err.message })));
  } else if (command === 'writeFull') {
    writeFull(args.target, args.slug, args.content)
      .then((result) => console.log(JSON.stringify(result)))
      .catch((err) => console.log(JSON.stringify({ ok: false, error: err.message })));
  } else {
    console.log(JSON.stringify({ ok: false, error: `未知命令: ${command}` }));
  }
}

// ─── 渐进式披露渲染 ──────────────────────────────────

const TYPE_EMOJI = {
  knowledge: '📖', bugfix: '🔴', feature: '🟣', refactor: '🔄',
  change: '✅', discovery: '🔵', decision: '⚖️',
};

/**
 * 渲染知识/经验卡片索引（表格格式）
 * @param {Array<{path: string, frontmatter: Object, body: string}>} cards
 * @returns {string}
 */
function renderKnowledgeIndex(cards) {
  if (!cards || cards.length === 0) return '';

  const lines = [
    'Legend: 📖knowledge 🔴bugfix 🟣feature 🔄refactor ✅change 🔵discovery ⚖️decision',
    `Fetch details: obsidian vault=${VAULT_NAME} read "path=..."`,
    '',
  ];

  // 按日期分组（updated 降序）
  const sorted = cards.slice().sort((a, b) => {
    const dateA = a.frontmatter.modified || a.frontmatter.created || '';
    const dateB = b.frontmatter.modified || b.frontmatter.created || '';
    return dateB.localeCompare(dateA);
  });

  let currentDate = '';
  const typeCounts = {};

  for (const card of sorted) {
    const ts = card.frontmatter.modified || card.frontmatter.created || '';
    const datePart = ts.slice(0, 10);
    const type = card.frontmatter.type || 'knowledge';
    const emoji = TYPE_EMOJI[type] || '📖';
    const typeLabel = `${emoji}${type}`;
    const title = card.frontmatter.title || card.path;
    const summary = (card.frontmatter.summary || '').replace(/\n/g, ' ').trim();
    const summaryDisplay = summary;
    const updated = ts;
    const vaultPath = card.path || '';

    typeCounts[type] = (typeCounts[type] || 0) + 1;

    // 日期分组
    if (datePart !== currentDate) {
      currentDate = datePart;
      if (currentDate) {
        lines.push(`### ${datePart}`);
        lines.push('| 标题 | 类型 | 摘要 | 最近更新 | 路径 |');
        lines.push('|------|------|------|----------|------|');
      }
    }

    lines.push(`| ${title} | ${typeLabel} | ${summaryDisplay} | ${updated} | ${vaultPath} |`);
  }

  // 底部统计
  const countParts = Object.entries(typeCounts).map(([t, c]) => `${t} ${c}`).join('、');
  lines.push('');
  lines.push(`💡 共 ${cards.length} 条知识（${countParts}）`);

  return lines.join('\n');
}

/**
 * 渲染语义匹配的相关记忆
 * @param {Array<{id: string, score: number, metadata: Object, document: string}>} results
 * @returns {string}
 */
function renderRelatedMemory(results) {
  if (!results || results.length === 0) return '';

  const lines = [
    '## 相关记忆（语义匹配）',
    '',
    '| 标题 | 相关度 | 摘要 | 路径 |',
    '|------|--------|------|------|',
  ];

  for (const r of results) {
    const score = r.score != null ? r.score.toFixed(2) : '?';
    const title = (r.metadata && (r.metadata.title || r.metadata.name)) || r.id || '';
    const summary = ((r.metadata && r.metadata.summary) || r.document || '').replace(/\n/g, ' ').trim().slice(0, 100).replace(/\|/g, '\\|');
    const vaultPath = (r.metadata && r.metadata.vault_path) || '';
    lines.push(`| ${title} | ${score} | ${summary} | ${vaultPath} |`);
  }

  lines.push(`需要细节: obsidian vault=${VAULT_NAME} read "path=..."`);

  return lines.join('\n');
}

/**
 * 渲染最近会话摘要
 * @param {Array<{name: string, content: string}>} sessions
 * @returns {string}
 */
function renderRecentSessions(sessions) {
  if (!sessions || sessions.length === 0) return '';

  const lines = ['## 最近会话'];

  for (const session of sessions) {
    const { frontmatter, body } = parseFrontmatter(session.content || '');
    const title = frontmatter.title || session.name || '';
    lines.push(`### ${title}`);

    // 取 body 前几行非空内容作为摘要
    if (body) {
      const bodyLines = body.split('\n').filter(l => l.trim()).slice(0, 3);
      for (const bl of bodyLines) {
        lines.push(bl);
      }
    }
    lines.push('');
  }

  return lines.join('\n');
}

// ─── 导出 ──────────────────────────────────────────────

module.exports = {
  parseFrontmatter,
  buildFrontmatter,
  extractSection,
  replaceSection,
  readGlobalContext,
  readProjectContext,
  readRecentSessions,
  readFull,
  writeFull,
  updateProjectSection,
  updateGlobalSection,
  compressIfNeeded,
  renderKnowledgeIndex,
  renderRelatedMemory,
  renderRecentSessions,
};
