// src/hooks/session-start/context-loader.js
// 记忆大脑 v3.1 — 上下文加载器（由 session-start.js fork 调用）

const pathModule = require('path');
const obsidian = require('../../core/obsidian');
const projectDetect = require('../../core/project-detect');
const context = require('../../core/context');
const profile = require('../../core/profile');
const { FILE, VAULT_ROOT, VAULT_NAME, PLUGIN_ROOT, DATA_DIR } = require('../../core/constants');
const chromaQuery = require('../../core/chroma-query');
const { loadYamlConfig } = require('../../core/yaml-config');

async function main() {
  try {
    // 1. 检查 Obsidian CLI 可用性
    const available = await obsidian.isAvailable();
    if (!available) {
      console.log('<system-reminder>记忆大脑: Obsidian CLI 不可用，跳过上下文加载</system-reminder>');
      return;
    }

    // 2. 检测当前项目（仅查询，不注册）
    const projectDir = process.cwd();
    const projectInfo = projectDetect.findProjectByPath(projectDir);

    // 3. 确保用户画像文件存在
    await profile.initProfiles();

    // 读取配置
    const config = loadYamlConfig(pathModule.join(DATA_DIR, 'config.yaml'));
    const sessionCount = config.context?.sessionCount || 2;

    // 4. 读取全局记忆
    const globalResult = await context.readGlobalContext();
    const globalBody = globalResult.ok
      ? context.parseFrontmatter(globalResult.content).body
      : '';

    // 5. 项目相关内容（仅已注册项目加载）
    let projectBody = '';
    let sessions = [];
    let slug = null;
    let uuid = null;

    if (projectInfo.found) {
      slug = projectInfo.slug;
      uuid = projectInfo.uuid;

      // 5a. 读取项目记忆
      const projectResult = await context.readProjectContext(slug);
      projectBody = projectResult.ok
        ? context.parseFrontmatter(projectResult.content).body
        : '';

      // 5b. 读取最近 N 次会话
      const sessionsResult = await context.readRecentSessions(slug, sessionCount);
      if (sessionsResult.ok && sessionsResult.sessions && sessionsResult.sessions.length > 0) {
        sessions = sessionsResult.sessions;
      }
    }

    // 6. 知识索引（通过 Chroma getRecent 获取）
    const chromaOk = await chromaQuery.isAvailable();
    let knowledgeCards = [];
    let knowledgeDisplay = '';

    if (chromaOk) {
      try {
        const ctxConfig = config.context || {};
        const chromaResults = await chromaQuery.getRecent({
          limit: ctxConfig.totalCardCount || 20,
          types: ctxConfig.observationTypes,
        });
        // 适配为 renderKnowledgeIndex 格式
        // Chroma document 是为 embedding 拼接的文本，不用于展示
        // 展示信息全部来自 metadata（name/summary/type/updated）
        // 按卡片去重（字段级向量下同一卡片有多条记录）
        const seenCards = new Map();
        for (const r of chromaResults) {
          const vp = r.metadata.vault_path || r.id;
          if (!seenCards.has(vp)) {
            seenCards.set(vp, r);
          }
        }
        knowledgeCards = Array.from(seenCards.values()).map(r => ({
          path: r.metadata.vault_path || r.id,
          frontmatter: {
            type: r.metadata.type || 'knowledge',
            title: r.metadata.name || r.id,
            summary: r.metadata.summary || '',
            modified: r.metadata.updated || r.metadata.created || '',
            created: r.metadata.created || '',
          },
          body: '',
        }));
      } catch (e) {
        knowledgeDisplay = `（Chroma 查询失败: ${e.message}）`;
      }
    }

    if (!knowledgeDisplay) {
      if (knowledgeCards.length > 0) {
        knowledgeDisplay = context.renderKnowledgeIndex(knowledgeCards);
      } else if (chromaOk) {
        knowledgeDisplay = '（暂无知识卡片）';
      } else {
        knowledgeDisplay = '（Chroma 服务未启动。请运行: znsb-memory-brain chroma start）';
      }
    }

    // 7. 渲染各 section
    const globalDisplay = isMeaningfulContent(globalBody)
      ? globalBody
      : '（Global Memory 尚未建立，将在使用过程中自动积累）';

    const projectDisplay = projectInfo.found && isMeaningfulContent(projectBody)
      ? projectBody
      : '（项目活跃记忆尚未建立，将在使用过程中自动积累）';

    const sessionDisplay = sessions.length > 0
      ? context.renderRecentSessions(sessions)
      : '（暂无最近会话记录）';

    // 8. 格式化输出
    const output = [
      '<system-reminder>',
      '<EXTREMELY_IMPORTANT>',
      '记忆注入 — 这是你在每次会话开始时接收到的上下文信息，帮助你更好地理解当前环境和历史交互',
      '</EXTREMELY_IMPORTANT>',
      '',
      projectInfo.found
        ? `当前项目: ${slug} (UUID: ${uuid})`
        : '当前项目: 未注册（临时目录）',
      `Vault: ${VAULT_ROOT} (名称: ${VAULT_NAME})`,
      '',
      '## Global Memory',
      '---',
      globalDisplay,
      '',
      '## Project Memory',
      '---',
      projectDisplay,
      '',
      '## 最近会话',
      '---',
      sessionDisplay,
      '',
      '## 知识索引',
      '---',
      knowledgeDisplay,
      '',
      '---',
      '</system-reminder>',
    ].join('\n');

    console.log(output);
  } catch (err) {
    console.log(`<system-reminder>记忆大脑加载失败: ${err.message}</system-reminder>`);
  }
}

/**
 * 判断内容是否包含有意义的信息（去除空白和标题行后至少 50 个字符）
 */
function isMeaningfulContent(body) {
  if (!body || typeof body !== 'string') return false;
  const cleaned = body
    .split('\n')
    .map(line => line.trim())
    .filter(line => line && !line.startsWith('#') && line !== '---')
    .join('');
  return cleaned.length >= 50;
}

main();
