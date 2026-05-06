'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { createSymlink, removeSymlink } = require('../src/cli/platform');

const devRoot = process.argv[2] || process.cwd();
const srcHooks = path.join(devRoot, 'src', 'hooks');
const srcCommands = path.join(devRoot, 'commands');
const cacheRoot = path.join(os.homedir(), '.claude', 'plugins', 'cache');

// 从 marketplace 缓存中查找已安装版本
function findInstalledDir() {
  const marketplaces = fs.readdirSync(cacheRoot, { withFileTypes: true })
    .filter(d => d.isDirectory())
    .map(d => d.name);

  for (const mkt of marketplaces) {
    const pluginDir = path.join(cacheRoot, mkt, 'znsb-memory-brain');
    if (!fs.existsSync(pluginDir)) continue;
    const versions = fs.readdirSync(pluginDir, { withFileTypes: true })
      .filter(d => d.isDirectory())
      .map(d => d.name);
    if (versions.length > 0) return path.join(pluginDir, versions[versions.length - 1]);
  }
  return null;
}

const installedDir = findInstalledDir();
const configPath = installedDir
  ? path.join(installedDir, 'config.yaml')
  : null;

console.log('\n🧠 记忆大脑开发模式\n');

if (!fs.existsSync(path.join(srcHooks, 'session-start', 'worker-launcher.js'))) {
  console.error(`未找到开发仓库: ${srcHooks}`);
  process.exit(1);
}

if (!installedDir || !fs.existsSync(configPath)) {
  console.error('未检测到已安装的插件，请先通过 marketplace 安装一次');
  process.exit(1);
}

console.log(`已安装目录: ${installedDir}`);

// 将开发仓库的 config.yaml 符号链接到 src/ 以便开发时读取
const devConfigLink = path.join(devRoot, 'src', 'config.yaml');
const existingStat = fs.existsSync(devConfigLink) ? fs.lstatSync(devConfigLink) : null;
if (existingStat && !existingStat.isSymbolicLink()) {
  console.error(`${devConfigLink} 已存在且非符号链接`);
  process.exit(1);
}
removeSymlink(devConfigLink);
createSymlink(configPath, devConfigLink, 'file');
console.log(`✓ config.yaml → ${configPath}`);

// 将已安装目录的 hooks 替换为符号链接指向开发仓库
removeSymlink(path.join(installedDir, 'hooks'));
createSymlink(srcHooks, path.join(installedDir, 'hooks'), 'dir');
console.log(`✓ hooks → ${srcHooks}`);

// 将已安装目录的 commands 替换为符号链接指向开发仓库
removeSymlink(path.join(installedDir, 'commands'));
createSymlink(srcCommands, path.join(installedDir, 'commands'), 'dir');
console.log(`✓ commands → ${srcCommands}`);

console.log('\n✓ 开发模式已激活');
console.log('编辑 src/ 下的文件将立即生效');
