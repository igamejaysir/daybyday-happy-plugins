// src/core/session.js
// 记忆大脑 v2.0 — 会话文件处理模块
// 负责：创建会话摘要、搜索、读取、按项目列表

const obsidian = require('./obsidian');
const vaultFs = require('./vault-fs');

/**
 * 生成会话文件 Vault 相对路径
 * @param {string} sessionId - 会话 ID
 * @returns {string} Vault 相对路径
 */
function sessionPath(sessionId) {
  return `02-sessions/session-${sessionId}.md`;
}

/**
 * 移除 body 中的 ## 关联笔记 节（由本模块统一管理）
 * @param {string} body - 正文内容
 * @returns {string} 清理后的正文
 */
function removeRelatedNotesSection(body) {
  // 匹配 "## 关联笔记" 及其后面的所有内容直到下一个 ## 或文件末尾
  return body.replace(/\n*## 关联笔记[\s\S]*?(?=\n## |\n*$)/, '').trimEnd();
}

/**
 * 组装会话文件的完整内容（frontmatter + body + 关联笔记 footer）
 * @param {object} args
 * @param {string} args.sessionId - 会话 ID
 * @param {string} args.projectUuid - 项目 UUID
 * @param {string} args.projectSlug - 项目标识
 * @param {string} args.body - AI 生成的正文内容
 * @param {string[]} [args.relatedLinks] - 可选的关联链接列表
 * @returns {{content: string, filePath: string}}
 */
function assembleContent({ sessionId, projectUuid, projectSlug, body, relatedLinks }) {
  const now = new Date();
  const date = now.toISOString().slice(0, 10);

  // 移除 body 中可能已有的 关联笔记 节
  const cleanBody = removeRelatedNotesSection(body);

  // 组装 frontmatter
  const frontmatter = [
    '---',
    'type: dialogue',
    `title: "${date} 会话摘要"`,
    `project: ${projectSlug}`,
    `project_uuid: ${projectUuid}`,
    `日期: ${date}`,
    'tags:',
    '  - 对话',
    `created: ${date}`,
    `modified: ${date}`,
    '---',
    '',
  ].join('\n');

  // 组装关联笔记 footer
  const footerLines = [
    '',
    '## 关联笔记',
    `- [[03-projects/${projectSlug}/memory|项目记忆]]`,
  ];

  if (Array.isArray(relatedLinks) && relatedLinks.length > 0) {
    for (const link of relatedLinks) {
      // 如果已经是 [[...]] 格式则直接使用，否则包装
      if (link.startsWith('[[') && link.endsWith(']]')) {
        footerLines.push(`- ${link}`);
      } else {
        footerLines.push(`- [[${link}]]`);
      }
    }
  }

  const footer = footerLines.join('\n') + '\n';

  const content = frontmatter + cleanBody + footer;
  const filePath = sessionPath(sessionId);

  return { content, filePath };
}

/**
 * 创建会话文件
 * @param {object} args
 * @param {string} args.sessionId - 会话 ID
 * @param {string} args.projectUuid - 项目 UUID
 * @param {string} args.projectSlug - 项目标识
 * @param {string} args.body - AI 生成的正文内容
 * @param {string[]} [args.relatedLinks] - 可选的关联链接列表
 * @returns {Promise<{ok: boolean, path?: string, size?: number, error?: string}>}
 */
async function create(args) {
  const { sessionId, projectUuid, projectSlug, body } = args;

  if (!sessionId || !projectUuid || !projectSlug || !body) {
    return { ok: false, error: '缺少必要参数: sessionId, projectUuid, projectSlug, body' };
  }

  try {
    const { content, filePath } = assembleContent(args);
    try {
      vaultFs.writeFile(filePath, content);
    } catch (e) {
      return { ok: false, error: `创建会话文件失败: ${e.message}` };
    }

    return { ok: true, path: filePath, size: content.length };
  } catch (err) {
    return { ok: false, error: `创建会话文件异常: ${err.message}` };
  }
}

/**
 * 搜索会话文件
 * @param {string} keyword - 搜索关键词
 * @returns {Promise<{ok: boolean, matches: Array<{path: string, title: string}>}>}
 */
async function search(keyword) {
  const folder = '02-sessions';

  const result = await obsidian.search(keyword, folder, 10, 'json');

  if (!result.ok) {
    return { ok: false, matches: [] };
  }

  const matches = [];

  try {
    let items = [];

    // 鲁棒解析：处理多种可能的返回格式
    if (Array.isArray(result.results)) {
      items = result.results;
    } else if (result.results && typeof result.results === 'object') {
      if (Array.isArray(result.results.files)) {
        items = result.results.files;
      } else if (Array.isArray(result.results.items)) {
        items = result.results.items;
      } else {
        const vals = Object.values(result.results);
        const firstArr = vals.find((v) => Array.isArray(v));
        if (firstArr) items = firstArr;
      }
    }

    for (const item of items) {
      if (typeof item === 'string') {
        const title = item
          .split('/')
          .pop()
          .replace(/\.md$/, '');
        matches.push({ path: item, title });
      } else if (item && typeof item === 'object') {
        const p = item.path || item.filename || item.file || '';
        if (!p) continue;
        const title = item.title || p.split('/').pop().replace(/\.md$/, '');
        matches.push({ path: p, title });
      }
    }
  } catch {
    // 解析失败，返回空
  }

  return { ok: true, matches };
}

/**
 * 读取指定会话文件
 * @param {string} sessionId - 会话 ID
 * @returns {Promise<{ok: boolean, content?: string, path?: string, error?: string}>}
 */
async function read(sessionId) {
  if (!sessionId) {
    return { ok: false, error: '缺少必要参数: sessionId' };
  }

  const filePath = sessionPath(sessionId);
  const result = await obsidian.read(filePath);

  if (!result.ok) {
    return { ok: false, error: `读取会话文件失败: ${result.error}` };
  }

  return { ok: true, content: result.content, path: filePath };
}

/**
 * 按项目 UUID 列出所有会话文件
 * @param {string} projectUuid - 项目 UUID
 * @returns {Promise<{ok: boolean, sessions?: Array<{path: string, title: string}>, error?: string}>}
 */
async function listByProject(projectUuid) {
  if (!projectUuid) {
    return { ok: false, error: '缺少必要参数: projectUuid' };
  }

  // 优先用 project_uuid 直接搜索，回退到全量搜索+过滤
  const folder = '02-sessions';
  let result = await obsidian.search(`project_uuid: ${projectUuid}`, folder, 50, 'json');

  // 如果精确搜索无结果，回退到搜索所有 session 再逐个检查
  if (!result.ok || !extractItems(result.results).length) {
    result = await obsidian.search('type: dialogue', folder, 50, 'json');
    if (!result.ok) {
      return { ok: false, error: `搜索会话文件失败: ${result.error}` };
    }

    const allItems = extractItems(result.results);
    const filtered = [];
    for (const p of allItems) {
      const readResult = await obsidian.read(p);
      if (!readResult.ok) continue;
      if (readResult.content.includes(`project_uuid: ${projectUuid}`)) {
        filtered.push(p);
      }
    }
    const sessions = filtered.map(p => ({
      path: p,
      title: p.split('/').pop().replace(/\.md$/, ''),
    }));
    sessions.sort((a, b) => b.title.localeCompare(a.title));
    return { ok: true, sessions };
  }

  const sessions = extractItems(result.results).map(p => ({
    path: p,
    title: typeof p === 'string' ? p.split('/').pop().replace(/\.md$/, '') : (p.title || ''),
  }));
  sessions.sort((a, b) => b.title.localeCompare(a.title));
  return { ok: true, sessions };
}

/**
 * 从搜索结果中提取文件路径数组
 */
function extractItems(results) {
  const items = [];
  if (Array.isArray(results)) {
    for (const item of results) {
      if (typeof item === 'string') items.push(item);
      else if (item && typeof item === 'object') {
        const p = item.path || item.filename || item.file || '';
        if (p) items.push(p);
      }
    }
  } else if (results && typeof results === 'object') {
    for (const key of ['files', 'items']) {
      if (Array.isArray(results[key])) {
        for (const item of results[key]) {
          if (typeof item === 'string') items.push(item);
          else if (item && typeof item === 'object') {
            const p = item.path || item.filename || item.file || '';
            if (p) items.push(p);
          }
        }
      }
    }
    if (!items.length) {
      const vals = Object.values(results);
      const firstArr = vals.find(v => Array.isArray(v));
      if (firstArr) {
        for (const item of firstArr) {
          if (typeof item === 'string') items.push(item);
          else if (item && typeof item === 'object') {
            const p = item.path || item.filename || item.file || '';
            if (p) items.push(p);
          }
        }
      }
    }
  }
  return items;
}

/**
 * 主命令处理入口
 * @param {string} command - 命令类型: 'create' | 'search' | 'read' | 'listByProject'
 * @param {object} args - 命令参数
 * @returns {Promise<{ok: boolean, ...}>}
 */
async function handleCommand(command, args) {
  if (command === 'create') {
    return create(args);
  }

  if (command === 'search') {
    const result = await search(args.keyword);
    return { ok: result.ok, matches: result.matches };
  }

  if (command === 'read') {
    return read(args.sessionId);
  }

  if (command === 'listByProject') {
    return listByProject(args.projectUuid);
  }

  return { ok: false, error: `未知命令: ${command}` };
}

// CLI 入口
if (require.main === module) {
  const command = process.argv[2];
  let args = {};
  try {
    args = JSON.parse(process.argv[3] || '{}');
  } catch {
    args = {};
  }

  handleCommand(command, args)
    .then((result) => {
      console.log(JSON.stringify(result));
    })
    .catch((err) => {
      console.log(JSON.stringify({ ok: false, error: err.message }));
    });
}

module.exports = {
  sessionPath,
  removeRelatedNotesSection,
  assembleContent,
  create,
  search,
  read,
  listByProject,
  handleCommand,
};
