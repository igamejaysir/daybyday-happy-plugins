// src/core/constants.js
// 记忆大脑 v3.0 — 常量定义（从 config.yaml 读取 vault 路径）
const path = require('path');
const os = require('os');
const fs = require('fs');
const { loadYamlConfig } = require('./yaml-config');

const UNCONFIGURED_VAULT_ROOT = path.join(path.sep, '__znsb_memory_brain_unconfigured_vault__');

// 插件根目录（动态解析，支持 marketplace 安装和本地开发）
const PLUGIN_ROOT = path.resolve(__dirname, '..', '..');

// 持久化数据目录（跨版本更新保留）
const DATA_DIR = path.join(os.homedir(), '.znsb-memory-brain');
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

// 读取用户配置（从持久化目录，不在插件安装目录）
const configPath = path.join(DATA_DIR, 'config.yaml');
const config = loadYamlConfig(configPath);

if (Object.keys(config).length === 0) {
  console.error(`[znsb-memory-brain] 配置文件不存在或为空: ${configPath}，请运行 /znsb-memory-brain config`);
}

// Vault 路径和名称（从 config.yaml 读取）
const configuredVaultPath = typeof config.vaultPath === 'string' ? config.vaultPath.trim() : '';
const hasValidVaultRoot = configuredVaultPath && path.isAbsolute(configuredVaultPath);
const VAULT_ROOT = hasValidVaultRoot ? configuredVaultPath : UNCONFIGURED_VAULT_ROOT;

if (!hasValidVaultRoot) {
  console.error(`[znsb-memory-brain] 配置缺少有效的绝对路径 vaultPath: ${configPath}`);
}

const VAULT_NAME = config.vaultName || path.basename(VAULT_ROOT);

// Obsidian CLI 路径
const OBSIDIAN_CLI = config.obsidianCliPath || 'obsidian';

// Vault 目录
const DIR = {
  CORE:      path.join(VAULT_ROOT, '01-core'),
  SESSIONS:  path.join(VAULT_ROOT, '02-sessions'),
  PROJECTS:  path.join(VAULT_ROOT, '03-projects'),
  KNOWLEDGE: path.join(VAULT_ROOT, '04-knowledge'),
};

// Observation 类型枚举（替代 KNOWLEDGE_TYPES + EXPERIENCE_TYPES）
const OBSERVATION_TYPES = config.context?.observationTypes || ['knowledge', 'bugfix', 'feature', 'refactor', 'change', 'discovery', 'decision'];

// 概念标签枚举
const OBSERVATION_CONCEPTS = config.context?.observationConcepts || ['how-it-works', 'gotcha', 'pattern', 'problem-solution'];

// Chroma 常量（从 config 读取，含默认值）
const CHROMA = {
  HOST: config.chroma?.host || 'localhost',
  PORT: config.chroma?.port || 8000,
  COLLECTIONS: {
    KNOWLEDGE: 'knowledge',
  },
};

// Worker 常量
const WORKER = {
  PORT: 37777,
  HOST: 'localhost',
  AGENT_MAX_IDLE_MS: 10 * 60 * 1000,  // 10 分钟空闲回收
  DEDUP_WINDOW_MS: 30 * 1000,          // 30 秒去重窗口
};

// SQLite 数据库路径
const DB_PATH = path.join(DATA_DIR, 'memory-brain.db');

// 关键文件名
const FILE = {
  GLOBAL_MEMORY:  'global_memory.md',
  PROJECT_MEMORY: 'memory.md',
  PROJECT_META:   '_project.yaml',
  USER_PROFILE:   'user.md',
  REGISTRY:       '_registry.json',
};

// Frontmatter 模板

function formatDatetime(date) {
  const pad = n => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

const TEMPLATES = {
  globalContext: () => {
    const now = formatDatetime(new Date());
    return `---\ntype: global-memory\ncreated: ${now}\n---\n`;
  },
  projectContext: (slug, uuid) => {
    const now = formatDatetime(new Date());
    return `---\ntype: project-memory\nslug: ${slug}\nuuid: ${uuid}\nstatus: active\ncreated: ${now}\n---\n`;
  },
  userProfile: () => {
    const now = formatDatetime(new Date());
    return `---\ntype: user-profile\ncreated: ${now}\nmodified: ${now}\n---\n`;
  },
};

module.exports = {
  PLUGIN_ROOT,
  DATA_DIR,
  VAULT_ROOT,
  VAULT_NAME,
  OBSIDIAN_CLI,
  DIR,
  FILE,
  OBSERVATION_TYPES,
  OBSERVATION_CONCEPTS,
  CHROMA,
  WORKER,
  TEMPLATES,
  DB_PATH,
};
