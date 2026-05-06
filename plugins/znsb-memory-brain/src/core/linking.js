// src/core/linking.js
// 记忆大脑 v3.0 — 建链服务模块
// 集中管理知识/经验卡片与项目记忆之间的双向建链

const obsidian = require('./obsidian');
const vaultFs = require('./vault-fs');

/**
 * 向文件追加指定节和链接
 * @param {string} filePath - Vault 相对路径
 * @param {string} sectionTitle - 节标题（如 "## 知识总结"）
 * @param {string} linkLine - 完整的链接行（如 "- [[04-knowledge/xxx|别名]]"）
 * @returns {Promise<{ok: boolean, error?: string}>}
 */
async function appendLinkInSection(filePath, sectionTitle, linkLine) {
  const readResult = await obsidian.read(filePath);
  if (!readResult.ok) {
    return { ok: false, error: readResult.error };
  }

  let content = readResult.content;

  // 幂等检查：链接已存在则跳过
  if (content.includes(linkLine)) {
    return { ok: true };
  }

  // 查找指定节
  const sectionRegex = new RegExp(`(${escapeRegex(sectionTitle)}\\n)`);
  if (sectionRegex.test(content)) {
    content = content.replace(sectionRegex, `$1${linkLine}\n`);
  } else {
    // 节不存在，在末尾创建
    content = content.trimEnd() + '\n\n' + sectionTitle + '\n\n' + linkLine + '\n';
  }

  try {
    vaultFs.writeFile(filePath, content);
  } catch (e) {
    return { ok: false, error: e.message };
  }

  return { ok: true };
}

/**
 * 从文件指定节中删除链接
 * @param {string} filePath - Vault 相对路径
 * @param {string} sectionTitle - 节标题（如 "## 知识总结"）
 * @param {string} linkTarget - 要删除的链接目标文本
 * @returns {Promise<{ok: boolean, error?: string}>}
 */
async function removeLinkFromSection(filePath, sectionTitle, linkTarget) {
  const readResult = await obsidian.read(filePath);
  if (!readResult.ok) {
    return { ok: false, error: readResult.error };
  }

  let content = readResult.content;

  // 查找节内的链接行并删除
  const sectionRegex = new RegExp(
    `(${escapeRegex(sectionTitle)}\\n)([\\s\\S]*?)(?=\\n## |$)`,
    'm'
  );
  const match = content.match(sectionRegex);
  if (!match) {
    return { ok: true }; // 节不存在，无需删除
  }

  const sectionContent = match[2];
  const lines = sectionContent.split('\n');
  const filtered = lines.filter(line => !line.includes(linkTarget));

  if (filtered.length === lines.length) {
    return { ok: true }; // 没有匹配的链接
  }

  // 如果节内只剩空行，删除整个节
  const nonEmpty = filtered.filter(l => l.trim());
  if (nonEmpty.length === 0) {
    content = content.replace(new RegExp(`\\n*${escapeRegex(sectionTitle)}[\\s\\S]*?(?=\\n## |$)`, 'm'), '');
  } else {
    const newSection = `${sectionTitle}\n${filtered.join('\n')}`;
    content = content.replace(sectionRegex, newSection);
  }

  try {
    vaultFs.writeFile(filePath, content);
  } catch (e) {
    return { ok: false, error: e.message };
  }

  return { ok: true };
}

/**
 * 卡片 → 项目记忆（在卡片中添加 "## 源自项目" 节）
 * @param {Object} opts
 * @param {string} opts.cardPath - 卡片路径，如 "04-knowledge/卡片名.md"
 * @param {string} opts.projectSlug - 项目 slug
 * @param {string} opts.projectName - 项目显示名称
 * @returns {Promise<{ok: boolean, error?: string}>}
 */
async function linkCardToProject({ cardPath, projectSlug, projectName }) {
  const linkLine = `- [[03-projects/${projectSlug}/memory|${projectName}]]`;
  return appendLinkInSection(cardPath, '## 源自项目', linkLine);
}

/**
 * 项目记忆 → 卡片（在项目记忆中添加 "## 知识总结" 节）
 * @param {Object} opts
 * @param {string} opts.projectSlug - 项目 slug
 * @param {string} opts.cardPath - 卡片路径
 * @param {string} opts.cardAlias - 卡片显示别名
 * @returns {Promise<{ok: boolean, error?: string}>}
 */
async function linkProjectToCard({ projectSlug, cardPath, cardAlias }) {
  const projectMemoryPath = `03-projects/${projectSlug}/memory.md`;
  // cardPath 去掉 .md 后缀用于 wiki-link
  const linkTarget = cardPath.replace(/\.md$/, '');
  const linkLine = `- [[${linkTarget}|${cardAlias}]]`;
  return appendLinkInSection(projectMemoryPath, '## 知识总结', linkLine);
}

/**
 * 双向建链：卡片 ↔ 项目记忆
 * @param {Object} opts
 * @param {string} opts.cardPath - 卡片路径
 * @param {string} opts.projectSlug - 项目 slug
 * @param {string} opts.projectName - 项目显示名称
 * @param {string} opts.cardAlias - 卡片显示别名
 * @returns {Promise<{ok: boolean, error?: string}>}
 */
async function buildBidirectionalLinks({ cardPath, projectSlug, projectName, cardAlias }) {
  const cardResult = await linkCardToProject({ cardPath, projectSlug, projectName });
  if (!cardResult.ok) {
    return { ok: false, error: `linkCardToProject failed: ${cardResult.error}` };
  }

  const projectResult = await linkProjectToCard({ projectSlug, cardPath, cardAlias });
  if (!projectResult.ok) {
    return { ok: false, error: `linkProjectToCard failed: ${projectResult.error}` };
  }

  return { ok: true };
}

/**
 * 删除指定节中的链接
 * @param {Object} opts
 * @param {string} opts.filePath - Vault 相对路径
 * @param {string} opts.linkTarget - 要删除的链接目标文本
 * @param {string} opts.sectionTitle - 节标题
 * @returns {Promise<{ok: boolean, error?: string}>}
 */
async function removeLink({ filePath, linkTarget, sectionTitle }) {
  return removeLinkFromSection(filePath, sectionTitle, linkTarget);
}

/**
 * 转义正则特殊字符
 */
function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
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

  const commands = {
    'build-bidirectional': () => buildBidirectionalLinks(args),
    'link-card-to-project': () => linkCardToProject(args),
    'link-project-to-card': () => linkProjectToCard(args),
    'remove': () => removeLink(args),
  };

  const handler = commands[command];
  if (!handler) {
    console.log(JSON.stringify({ ok: false, error: `未知命令: ${command}` }));
    process.exit(1);
  }

  handler()
    .then(result => console.log(JSON.stringify(result)))
    .catch(err => console.log(JSON.stringify({ ok: false, error: err.message })));
}

module.exports = {
  appendLinkInSection,
  removeLinkFromSection,
  linkCardToProject,
  linkProjectToCard,
  buildBidirectionalLinks,
  removeLink,
};
