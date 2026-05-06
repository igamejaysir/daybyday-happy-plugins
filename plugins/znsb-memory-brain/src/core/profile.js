// src/core/profile.js
// 记忆大脑 v2.0 — 用户画像处理：init, read, section-level update

const obsidian = require('./obsidian');
const vaultFs = require('./vault-fs');
const { TEMPLATES } = require('./constants');
const { parseFrontmatter, extractSection } = require('./context');

const PROFILE_FILE = '01-core/user.md';

// ─── 核心函数 ────────────────────────────────────────────

/**
 * 初始化用户画像文件（单文件）
 * 检查文件是否存在，不存在则创建
 * @returns {Promise<{ok: boolean, created?: boolean, error?: string}>}
 */
async function initProfiles() {
  if (vaultFs.existsSync(PROFILE_FILE)) {
    return { ok: true, created: false };
  }

  try {
    vaultFs.writeFile(PROFILE_FILE, TEMPLATES.userProfile());
  } catch (e) {
    return { ok: false, error: `创建用户画像失败: ${e.message}` };
  }

  return { ok: true, created: true };
}

/**
 * 读取用户画像
 * @param {string} [category] - 可选的画像分类（如 '技术画像'），不传则读取整个文件
 * @returns {Promise<{ok: boolean, content?: string, error?: string}>}
 */
async function readProfile(category) {
  const readResult = await obsidian.read(PROFILE_FILE);
  if (!readResult.ok) {
    return { ok: false, error: `读取用户画像失败: ${readResult.error}` };
  }

  if (!category) {
    return readResult;
  }

  // 提取指定 category 的 section
  const { body } = parseFrontmatter(readResult.content);
  const section = extractSection(body, category);
  if (!section) {
    return { ok: false, error: `未找到分类: ${category}` };
  }

  return { ok: true, content: section.content };
}

/**
 * 写入 AI 生成的完整用户画像内容（覆盖写入）
 * @param {string} content - AI 生成的完整用户画像内容（含 frontmatter）
 * @returns {Promise<{ok: boolean, path?: string, size?: number, error?: string}>}
 */
async function writeFull(content) {
  if (!content) {
    return { ok: false, error: '缺少必要参数: content' };
  }

  try {
    vaultFs.writeFile(PROFILE_FILE, content);
  } catch (e) {
    return { ok: false, error: `写入用户画像失败: ${e.message}` };
  }

  return { ok: true, path: PROFILE_FILE, size: content.length };
}

// ─── 命令入口 ────────────────────────────────────────────

/**
 * 处理画像命令
 * @param {string} command - 'init' | 'read' | 'writeFull'
 * @param {Object} args - 命令参数
 * @returns {Promise<{ok: boolean, ...}>}
 */
async function handleCommand(command, args) {
  switch (command) {
    case 'init':
      return initProfiles();

    case 'read':
      return readProfile(args && args.category);

    case 'writeFull':
      if (!args || !args.content) {
        return { ok: false, error: 'writeFull 命令需要 content 参数' };
      }
      return writeFull(args.content);

    default:
      return { ok: false, error: `未知命令: ${command}` };
  }
}

// ─── CLI 入口 ────────────────────────────────────────────

if (require.main === module && process.argv[2]) {
  const command = process.argv[2];
  const args = process.argv[3] ? JSON.parse(process.argv[3]) : {};

  handleCommand(command, args)
    .then((result) => {
      console.log(JSON.stringify(result));
    })
    .catch((err) => {
      console.log(JSON.stringify({ ok: false, error: err.message }));
    });
}

// ─── 导出 ──────────────────────────────────────────────

module.exports = {
  PROFILE_FILE,
  initProfiles,
  readProfile,
  writeFull,
  handleCommand,
};
