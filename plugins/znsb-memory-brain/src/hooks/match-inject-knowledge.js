// src/hooks/match-inject-knowledge.js
// 记忆大脑 v3.0 — 匹配注入知识 hook
// UserPromptSubmit hook: 对用户 prompt 做语义搜索，注入相关记忆到上下文

const path = require('path');
const chromaQuery = require('../core/chroma-query');
const { VAULT_NAME, PLUGIN_ROOT, DATA_DIR } = require('../core/constants');
const { loadYamlConfig } = require('../core/yaml-config');

// ---------------------------------------------------------------------------
// 配置
// ---------------------------------------------------------------------------

const CONFIG_PATH = path.join(DATA_DIR, 'config.yaml');

function loadConfig() {
  return loadYamlConfig(CONFIG_PATH);
}

// ---------------------------------------------------------------------------
// stdin 读取
// ---------------------------------------------------------------------------

function readStdin() {
  return new Promise((resolve) => {
    const chunks = [];
    process.stdin.setEncoding('utf-8');
    process.stdin.on('data', (chunk) => chunks.push(chunk));
    process.stdin.on('end', () => resolve(chunks.join('')));
    process.stdin.on('error', () => resolve(''));
  });
}

// ---------------------------------------------------------------------------
// 输出格式化
// ---------------------------------------------------------------------------

function formatOutput(results) {
  const lines = [
    '<system-reminder>',
    '## 相关知识（语义匹配）',
    '',
    '| 相关度 | 标题 | 路径 | 摘要 | 匹配fact |',
    '|--------|------|------|------|----------|',
  ];

  for (const item of results) {
    const score = item.score.toFixed(2);
    const title = item.metadata?.name || '（无标题）';
    const vaultPath = item.metadata?.vault_path || '';
    const summary = (item.metadata?.summary || '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
    const matchContent = (item.document || '').replace(/\|/g, '\\|').replace(/\n/g, ' ').slice(0, 200);
    lines.push(`| ${score} | ${title} | ${vaultPath} | ${summary} | ${matchContent} |`);
  }

  lines.push(`需要细节: obsidian vault=${VAULT_NAME} read "path=..."`);
  lines.push('</system-reminder>');

  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------

async function main() {
  try {
    const rawInput = await readStdin();
    if (!rawInput) return;

    let input;
    try {
      input = JSON.parse(rawInput);
    } catch {
      return;
    }

    const promptText = input.prompt;
    if (!promptText || typeof promptText !== 'string' || !promptText.trim()) return;

    const available = await chromaQuery.isAvailable();
    if (!available) return;

    const config = loadConfig();
    const injectCount = config.context?.semanticInjectCount || 3;

    const results = await chromaQuery.query(promptText, { limit: injectCount });
    if (results.length === 0) return;

    const final = results.slice(0, injectCount);
    const output = formatOutput(final);
    process.stdout.write(output + '\n');
  } catch {
    // 任何异常 → 静默跳过
  }
}

main();
