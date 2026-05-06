// src/core/card.js
// 记忆大脑 v3.0 — 统一卡片处理模块（知识/经验）
// 负责：去重搜索、创建/合并、链接管理、写入 + Chroma 同步

const obsidian = require('./obsidian');
const vaultFs = require('./vault-fs');
const chromaSync = require('./chroma-sync');
const linking = require('./linking');

// 层级配置
const LAYERS = {
  knowledge: { collection: 'knowledge', path: '04-knowledge' },
};

/**
 * 格式化日期为 YYYY-MM-DD HH:mm:ss
 */
function formatDatetime(date) {
  const pad = n => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/**
 * 搜索相似卡片
 * @param {string} keyword - 搜索关键词
 * @param {string} layer - 'knowledge'
 * @returns {Promise<{ok: boolean, matches: Array<{path: string, title: string}>}>}
 */
async function searchSimilar(keyword, layer) {
  const config = LAYERS[layer];
  if (!config) return { ok: false, matches: [] };

  try {
    const chromaQuery = require('./chroma-query');
    const results = await chromaQuery.query(keyword, {
      collection: config.collection,
      limit: 5,
    });

    const matches = results.map(r => ({
      path: r.metadata?.vault_path || '',
      title: r.metadata?.name || r.metadata?.title || '',
    })).filter(m => m.path);

    return { ok: true, matches };
  } catch (err) {
    console.warn(`[znsb-memory-brain] card: searchSimilar 失败 (${layer}) -`, err.message);
    return { ok: false, matches: [] };
  }
}

/**
 * 生成卡片 Vault 相对路径
 * @param {string} layer - 'knowledge'
 * @param {string} title - 卡片标题
 * @returns {string} Vault 相对路径
 */
function cardPath(layer, title) {
  const config = LAYERS[layer];
  return config ? `${config.path}/${title}.md` : `${title}.md`;
}

/**
 * 写入卡片内容（含自动时间戳覆盖 + Chroma 同步）
 *
 * 行为：
 * - 自动将 frontmatter 中的 `modified` 覆盖为当前系统时间
 * - 保留 `created`（新卡片由调用方设定，合并卡片保留原值）
 * - 写入 Vault 并同步到 Chroma
 *
 * @param {object} args
 * @param {string} args.path - 卡片 Vault 相对路径
 * @param {string} args.content - 完整卡片内容（含 frontmatter）
 * @returns {Promise<{ok: boolean, path?: string, size?: number, error?: string}>}
 */
async function writeCard(args) {
  const { path: inputPath, content, isNew = true } = args;

  if (!inputPath || !content) {
    return { ok: false, error: '缺少必要参数: path, content' };
  }

  // 从 frontmatter 提取 title，确保文件名与 title 一致
  let actualPath = inputPath;
  try {
    const parsed = chromaSync.parseFrontmatter(content);
    const title = parsed.frontmatter?.title;
    if (title) {
      const dir = inputPath.substring(0, inputPath.lastIndexOf('/'));
      const safeName = String(title).replace(/[/\\:*?"<>|]/g, '');
      actualPath = `${dir}/${safeName}.md`;
    }
  } catch {}

  const now = formatDatetime(new Date());
  let updatedContent = content.replace(/\n---\n/, `\nmodified: "${now}"\n---\n`);

  if (isNew) {
    updatedContent = updatedContent.replace(/\n---\n/, `\ncreated: "${now}"\n---\n`);
  }

  try {
    vaultFs.writeFile(actualPath, updatedContent);
  } catch (e) {
    return { ok: false, error: `写入卡片失败: ${e.message}` };
  }

  // Sync to Chroma (best effort, non-blocking)
  try {
    const parsed = chromaSync.parseFrontmatter(updatedContent);
    chromaSync.syncCard(actualPath, parsed.frontmatter, parsed.body).catch(() => {});
  } catch {}

  return { ok: true, path: actualPath, size: updatedContent.length };
}

/**
 * 构建 Markdown 文件（frontmatter + body）— 供自动管道使用
 * @param {Object} frontmatter
 * @param {string} body
 * @returns {string}
 */
function buildMarkdown(frontmatter, body) {
  const lines = ['---'];
  for (const [key, value] of Object.entries(frontmatter)) {
    if (key === 'facts' && Array.isArray(value) && value.length > 0) {
      lines.push('facts:');
      for (const fact of value) {
        const escaped = String(fact).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
        lines.push(`  - "${escaped}"`);
      }
    } else if (Array.isArray(value)) {
      lines.push(`${key}: [${value.map(v => typeof v === 'string' ? `'${String(v).replace(/'/g, "''")}'` : v).join(', ')}]`);
    } else if (typeof value === 'string') {
      lines.push(`${key}: "${value.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/"/g, '\\"')}"`);
    } else {
      lines.push(`${key}: ${value}`);
    }
  }
  lines.push('---', '');
  lines.push(body);
  return lines.join('\n');
}

/**
 * 向卡片追加链接到指定节
 * @param {string} cardFilePath - 卡片 Vault 相对路径
 * @param {string} linkToAdd - 要添加的链接文本
 * @param {string} sectionTitle - 必填：节标题
 * @returns {Promise<{ok: boolean, error?: string}>}
 */
async function appendLink(cardFilePath, linkToAdd, sectionTitle) {
  const linkLine = `- [[${linkToAdd}]]`;
  return linking.appendLinkInSection(cardFilePath, sectionTitle, linkLine);
}

/**
 * 将卡片链接到项目记忆
 * @param {string} cardPath
 * @param {string} projectSlug
 * @param {string} projectName
 * @returns {Promise<{ok: boolean, error?: string}>}
 */
async function linkToProject(cardPath, projectSlug, projectName) {
  return linking.linkCardToProject({ cardPath, projectSlug, projectName });
}

/**
 * 主命令处理入口
 * @param {string} command
 * @param {object} args
 * @returns {Promise<{ok: boolean, ...}>}
 */
async function handleCommand(command, args) {
  if (command === 'search') {
    const result = await searchSimilar(args.keyword, args.layer);
    return { ok: result.ok, matches: result.matches };
  }

  if (command === 'writeCard') {
    return writeCard(args);
  }

  if (command === 'appendLink') {
    return appendLink(args.cardPath, args.link, args.sectionTitle);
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
    .then(result => console.log(JSON.stringify(result)))
    .catch(err => console.log(JSON.stringify({ ok: false, error: err.message })));
}

module.exports = {
  formatDatetime,
  searchSimilar,
  cardPath,
  writeCard,
  buildMarkdown,
  appendLink,
  linkToProject,
  handleCommand,
};
