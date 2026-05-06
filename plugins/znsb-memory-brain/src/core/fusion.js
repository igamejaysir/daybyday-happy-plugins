// src/core/fusion.js
// 记忆大脑 v2.0 — 内容融合：接收 AI 生成的完整内容并写入
// 旧版 promote 追加逻辑已移除，融合决策全部由 AI 完成

const context = require('./context');

/**
 * 写入 AI 生成的完整内容
 * @param {object} args
 * @param {string} args.target - 'global' | 'project' | 'profile'
 * @param {string} [args.slug] - 项目标识（target 为 project 时必填）
 * @param {string} args.content - AI 生成的完整文件内容（含 frontmatter）
 * @returns {Promise<{ok: boolean, target?: string, path?: string, size?: number, error?: string}>}
 */
async function writeFull(args) {
  const { target, slug, content } = args;

  if (!target || !content) {
    return { ok: false, error: '缺少必要参数: target, content' };
  }

  const result = await context.writeFull(target, slug, content);
  if (!result.ok) {
    return result;
  }

  return { ok: true, target, path: result.path, size: result.size };
}

// ─── 命令分发入口 ─────────────────────────────────────

/**
 * 命令分发
 * @param {string} command - 命令名称
 * @param {object} args - 命令参数
 * @returns {Promise<{ok: boolean, ...}>}
 */
async function handleCommand(command, args) {
  if (command === 'writeFull') {
    return writeFull(args);
  }

  return { ok: false, error: `未知命令: ${command}` };
}

// ─── CLI 入口 ─────────────────────────────────────────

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
      process.exit(result.ok ? 0 : 1);
    })
    .catch((err) => {
      console.log(JSON.stringify({ ok: false, error: err.message }));
      process.exit(1);
    });
}

module.exports = {
  writeFull,
  handleCommand,
};
