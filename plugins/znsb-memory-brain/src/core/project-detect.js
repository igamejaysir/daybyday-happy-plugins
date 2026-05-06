// src/core/project-detect.js
// 记忆大脑 v2.0 — 项目发现与注册

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DIR, FILE, TEMPLATES, VAULT_ROOT } = require('./constants');
const obsidian = require('./obsidian');
const vaultFs = require('./vault-fs');

/**
 * 从目录名生成 fallback slug
 * @param {string} projectDir - 项目目录绝对路径
 * @returns {string} slug
 */
function detectFromDirectory(projectDir) {
  return path.basename(projectDir);
}

/**
 * 从配置文件检测项目名
 * 按优先级：package.json > pom.xml > Cargo.toml
 * @param {string} projectDir - 项目目录绝对路径
 * @returns {string|null} 项目名或 null
 */
function detectFromConfig(projectDir) {
  // package.json -> pkg.name（去掉 @scope/ 前缀）
  const pkgPath = path.join(projectDir, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
      if (pkg.name) {
        // 去掉 @scope/ 前缀
        return pkg.name.replace(/^@[^/]+\//, '');
      }
    } catch {
      // 解析失败，继续下一个
    }
  }

  // pom.xml -> 第一个 <artifactId> 内容
  const pomPath = path.join(projectDir, 'pom.xml');
  if (fs.existsSync(pomPath)) {
    try {
      const content = fs.readFileSync(pomPath, 'utf-8');
      const match = content.match(/<artifactId>([^<]+)<\/artifactId>/);
      if (match) {
        return match[1];
      }
    } catch {
      // 读取失败，继续下一个
    }
  }

  // Cargo.toml -> [package] 段的 name = "xxx"
  const cargoPath = path.join(projectDir, 'Cargo.toml');
  if (fs.existsSync(cargoPath)) {
    try {
      const content = fs.readFileSync(cargoPath, 'utf-8');
      // 找到 [package] 段，在其中查找 name
      const packageSection = content.match(/\[package\][\s\S]*?(?=\[|$)/);
      if (packageSection) {
        const nameMatch = packageSection[0].match(/^name\s*=\s*"([^"]+)"/m);
        if (nameMatch) {
          return nameMatch[1];
        }
      }
    } catch {
      // 读取失败
    }
  }

  return null;
}

/**
 * 检测项目名称
 * @param {string} projectDir - 项目目录绝对路径
 * @returns {string} 项目 slug
 */
function detectName(projectDir) {
  return detectFromConfig(projectDir) || detectFromDirectory(projectDir);
}

/**
 * 生成 UUID
 * @returns {string} UUID v4
 */
function generateUUID() {
  return crypto.randomUUID();
}

/**
 * 读取项目注册表
 * @returns {{projects: Array}} 注册表对象
 */
function readRegistry() {
  const registryPath = path.join(DIR.PROJECTS, FILE.REGISTRY);
  if (!fs.existsSync(registryPath)) {
    return { projects: [] };
  }
  try {
    const content = fs.readFileSync(registryPath, 'utf-8');
    const data = JSON.parse(content);
    return data && Array.isArray(data.projects) ? data : { projects: [] };
  } catch {
    return { projects: [] };
  }
}

/**
 * 写入项目注册表
 * @param {{projects: Array}} registry - 注册表对象
 */
function writeRegistry(registry) {
  // 确保 DIR.PROJECTS 目录存在
  if (!fs.existsSync(DIR.PROJECTS)) {
    fs.mkdirSync(DIR.PROJECTS, { recursive: true });
  }
  const registryPath = path.join(DIR.PROJECTS, FILE.REGISTRY);
  fs.writeFileSync(registryPath, JSON.stringify(registry, null, 2), 'utf-8');
}

/**
 * 通过项目绝对路径查找已注册项目
 * @param {string} cwd - 项目目录绝对路径
 * @returns {{found: boolean, slug?: string, uuid?: string, path?: string, status?: string}}
 */
function findProjectByPath(cwd) {
  const registry = readRegistry();
  const entry = registry.projects.find(e => e.path === cwd);
  if (!entry) {
    return { found: false };
  }
  return {
    found: true,
    slug: entry.slug,
    uuid: entry.uuid,
    path: entry.path,
    status: entry.status,
  };
}

/**
 * 通过 slug 查找已注册项目
 * @param {string} slug - 项目 slug
 * @returns {{uuid: string, slug: string, path: string, status: string}|null}
 */
function findBySlug(slug) {
  const registry = readRegistry();
  const entry = registry.projects.find(e => e.slug === slug);
  if (!entry) return null;
  return {
    uuid: entry.uuid,
    slug: entry.slug,
    path: entry.path,
    status: entry.status,
  };
}

/**
 * 注册项目（若已存在则更新路径）
 * @param {string} slug - 项目 slug
 * @param {string} projectDir - 项目目录绝对路径
 * @returns {{uuid: string, slug: string, path: string, isNew: boolean}}
 */
function registerProject(slug, projectDir) {
  const registry = readRegistry();
  const existingIndex = registry.projects.findIndex(e => e.slug === slug);

  if (existingIndex >= 0) {
    // 已存在：若路径变了则更新
    if (registry.projects[existingIndex].path !== projectDir) {
      registry.projects[existingIndex].path = projectDir;
      writeRegistry(registry);
    }
    const existing = registry.projects[existingIndex];
    return {
      uuid: existing.uuid,
      slug,
      path: projectDir,
      isNew: false,
    };
  }

  // 新项目
  const uuid = generateUUID();
  registry.projects.push({
    slug,
    uuid,
    path: projectDir,
    status: 'active',
    registered: new Date().toISOString().slice(0, 10),
  });
  writeRegistry(registry);

  return {
    uuid,
    slug,
    path: projectDir,
    isNew: true,
  };
}

/**
 * 注册并初始化项目；若初始化失败则回滚注册表
 * @param {string} slug - 项目 slug
 * @param {string} projectDir - 项目目录绝对路径
 * @returns {Promise<{uuid: string, slug: string, path: string, isNew: boolean, created: string[]}>}
 */
async function registerAndInitProject(slug, projectDir) {
  const registryBefore = readRegistry();
  const result = registerProject(slug, projectDir);
  let files = { created: [], cleanupPaths: [] };

  try {
    files = await ensureProjectFiles(result.slug, result.uuid, projectDir);
    return { ...result, created: files.created };
  } catch (error) {
    writeRegistry(registryBefore);
    rollbackCreatedPaths(error && error.cleanupPaths ? error.cleanupPaths : files.cleanupPaths);
    throw error;
  }
}

/**
 * 将任意错误值格式化为可输出字符串
 * @param {unknown} error - 捕获到的错误
 * @returns {string}
 */
function formatError(error) {
  if (error instanceof Error && error.message) {
    return error.message;
  }
  if (typeof error === 'string' && error) {
    return error;
  }
  if (error && typeof error === 'object') {
    try {
      const json = JSON.stringify(error);
      if (json && json !== '{}') {
        return json;
      }
    } catch {
      // ignore and fall through
    }
    if (typeof error.toString === 'function') {
      const text = error.toString();
      if (text && text !== '[object Object]') {
        return text;
      }
    }
  }
  return String(error);
}

/**
 * 检测项目主要编程语言
 * @param {string} projectDir - 项目目录绝对路径
 * @returns {string} 语言标识
 */
function detectLanguage(projectDir) {
  if (fs.existsSync(path.join(projectDir, 'pom.xml'))) return 'java';
  if (fs.existsSync(path.join(projectDir, 'package.json'))) return 'javascript';
  if (fs.existsSync(path.join(projectDir, 'Cargo.toml'))) return 'rust';
  if (fs.existsSync(path.join(projectDir, 'go.mod'))) return 'go';
  if (fs.existsSync(path.join(projectDir, 'requirements.txt'))) return 'python';
  return 'unknown';
}

/**
 * 回滚本次新建的文件系统副作用
 * @param {string[]} cleanupPaths - 需删除的路径列表（逆序）
 */
function rollbackCreatedPaths(cleanupPaths = []) {
  for (let i = cleanupPaths.length - 1; i >= 0; i -= 1) {
    const targetPath = cleanupPaths[i];
    if (!targetPath) continue;

    try {
      if (!fs.existsSync(targetPath)) continue;

      const stat = fs.statSync(targetPath);
      if (stat.isDirectory()) {
        fs.rmdirSync(targetPath);
      } else {
        fs.unlinkSync(targetPath);
      }
    } catch {
      // best effort rollback
    }
  }
}

/**
 * 确保项目目录和文件存在（async，使用 Obsidian CLI）
 * @param {string} slug - 项目 slug
 * @param {string} uuid - 项目 UUID
 * @param {string} projectDir - 项目目录绝对路径
 * @returns {Promise<{created: string[], cleanupPaths: string[]}>} 已创建路径与回滚路径
 */
async function ensureProjectFiles(slug, uuid, projectDir) {
  const created = [];
  const cleanupPaths = [];
  const projectVaultDir = path.join(DIR.PROJECTS, slug);

  // 1. 创建项目记忆文件（fs 会自动创建中间目录）
  const contextVaultPath = `03-projects/${slug}/${FILE.PROJECT_MEMORY}`;
  if (!fs.existsSync(path.join(projectVaultDir, FILE.PROJECT_MEMORY))) {
    const content = TEMPLATES.projectContext(slug, uuid);
    try {
      vaultFs.writeFile(contextVaultPath, content);
    } catch (e) {
      const createError = new Error(`创建项目记忆文件失败: ${contextVaultPath}: ${e.message}`);
      createError.cleanupPaths = [...cleanupPaths];
      throw createError;
    }
    created.push(contextVaultPath);
    cleanupPaths.push(path.join(VAULT_ROOT, contextVaultPath));
  }

  // 2. 创建 _project.yaml
  const metaPath = path.join(projectVaultDir, FILE.PROJECT_META);
  if (!fs.existsSync(metaPath)) {
    const now = new Date().toISOString().slice(0, 10);
    const language = detectLanguage(projectDir);
    const yaml = [
      `uuid: ${uuid}`,
      `name: ${slug}`,
      `slug: ${slug}`,
      `path: ${projectDir}`,
      `language: ${language}`,
      `created: ${now}`,
      `last_session: ${now}`,
      'status: active',
    ].join('\n');
    fs.writeFileSync(metaPath, yaml, 'utf-8');
    created.push(metaPath);
    cleanupPaths.push(metaPath);
  }

  return { created, cleanupPaths };
}

// CLI 入口
if (require.main === module) {
  const command = process.argv[2];
  const cwd = process.argv[3] || process.cwd();

  if (command === 'find-by-path') {
    const result = findProjectByPath(cwd);
    console.log(JSON.stringify(result));
  } else if (command === 'detect-name') {
    const name = detectName(cwd);
    console.log(JSON.stringify({ name, slug: name }));
  } else if (command === 'register') {
    const slug = process.argv[3];
    const projectDir = process.argv[4] || process.cwd();
    if (!slug) {
      console.error('用法: node project-detect.js register <slug> [cwd]');
      process.exit(1);
    }
    const result = registerProject(slug, projectDir);
    console.log(JSON.stringify(result));
  } else if (command === 'register-and-init') {
    const slug = process.argv[3];
    const projectDir = process.argv[4] || process.cwd();
    if (!slug) {
      console.error('用法: node project-detect.js register-and-init <slug> [cwd]');
      process.exit(1);
    }
    registerAndInitProject(slug, projectDir)
      .then(result => {
        console.log(JSON.stringify(result));
      })
      .catch(error => {
        console.error(formatError(error));
        process.exit(1);
      });
  } else {
    console.error('用法: node project-detect.js <find-by-path|detect-name|register|register-and-init> [args]');
    process.exit(1);
  }
}

module.exports = {
  detectFromDirectory,
  detectFromConfig,
  detectName,
  generateUUID,
  readRegistry,
  writeRegistry,
  findBySlug,
  findProjectByPath,
  registerProject,
  registerAndInitProject,
  detectLanguage,
  ensureProjectFiles,
  formatError,
};
