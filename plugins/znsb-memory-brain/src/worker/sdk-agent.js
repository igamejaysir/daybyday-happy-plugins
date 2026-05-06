'use strict';

/**
 * SDK Agent — Tool Use 模式的知识提取引擎
 *
 * 通过 AI provider 的 chatWithTools 实现 Agentic Loop，
 * AI 自主决定调用 write_vault_file / read_memory / search_chroma / build_link 等工具完成知识提取。
 *
 * 导出：
 *  - processObservation(rawData)  → Promise<object|null>
 *  - processSessionSummary(transcript, options)  → Promise<object|null>
 *  - isAvailable()  → boolean
 *  - getStatus()  → { available, model, provider, idleMs }
 */

const path = require('path');
const { WORKER, PLUGIN_ROOT, DATA_DIR, OBSERVATION_TYPES, OBSERVATION_CONCEPTS } = require('../core/constants');
const { loadYamlConfig } = require('../core/yaml-config');
const { createLogger } = require('../core/logger');
const log = createLogger('sdk');

const { createProvider } = require('./ai-provider');
const obsidian = require('../core/obsidian');
const linking = require('../core/linking');
const contextLib = require('../core/context');
const projectDetect = require('../core/project-detect');
const chromaQuery = require('../core/chroma-query');
const card = require('../core/card');
const vaultFs = require('../core/vault-fs');
const sessionLib = require('../core/session');

// ─── 配置 ───────────────────────────────────────────────────

const config = loadYamlConfig(path.join(DATA_DIR, 'config.yaml'));
const agentConfig = config.agent || {};
const provider = createProvider(agentConfig);

let lastActivity = 0;

// ─── Prompt 模板 ─────────────────────────────────────────────

const _typesStr = (OBSERVATION_TYPES || []).join('|');
const _conceptsStr = (OBSERVATION_CONCEPTS || []).join('|');

const OBSERVATION_PROMPT = `你是记忆大脑的知识提取引擎。分析以下工具调用数据，自主完成知识提取。

## 可用工具

- **search_chroma(query, limit)** — 搜索已有知识（用于查重或参考）
- **read_vault_file(path)** — 读取 Vault 文件内容
- **write_vault_file(path, content)** — 写入文件（含完整 Markdown + frontmatter）
- **read_memory(target, project_slug)** — 读取全局/项目记忆
- **build_link(card_path, project_slug, card_title)** — 建立卡片与项目的双向链接

## 操作指引

### 写知识卡片
当发现独立、可独立理解的知识点时：
1. 可先用 search_chroma 检查是否已存在相似知识
2. 调用 write_vault_file 写入，路径格式: "04-knowledge/标题.md"
3. content 需包含完整 frontmatter:
   ---
   title: 简明中文标题
   type: ${_typesStr} 之一
   concepts: [${_conceptsStr} 中的零到多个]
   summary: 100字以内摘要
   facts:
     - 独立可理解的事实陈述
   tags:
    - 标签1
   source_type: auto
   ---
   然后是 Markdown 正文（保留关键细节，目标读者是3个月后的你自己）
4. 如果与项目相关（cwd 指向具体项目），调用 build_link 建立链接

### 更新记忆
当代码风格/模式/项目技术栈/用户要求保存时：
1. 调用 read_memory 读取当前记忆内容
2. 将新信息融合进现有记忆（保持原有内容不丢失，自然融入，合并重复）
3. 调用 write_vault_file 写回:
   - 全局记忆: "01-core/global_memory.md"
   - 项目记忆: "03-projects/{project_slug}/memory.md"

### 跳过
无实质内容的操作（无洞见的读取、简单搜索、无实质输出）→ 直接回复 "skip"

## 判断规则

### 优先记录（高价值知识）
- 项目特有的编码规范、命名约定、目录结构约束
- Bug/错误的根因和修复方案（不是错误本身，是为什么错）
- 架构决策及其理由（为什么选 A 不选 B）
- 用户明确表达的偏好、要求、约束
- 业务领域知识（表结构、接口契约、配置项含义）
- 第三方库/框架在项目中的特殊用法（非文档里的标准用法）

### 不记录 → 直接回复 "skip"
- 通用编程概念（设计模式原理、算法原理、语言特性）
- AI 自身使用的工具/框架的通用知识
- 可从官方文档直接查到的标准用法
- 纯粹的代码阅读（没有发现新洞见的 Read 操作）
- 重复的、无新信息的操作

### 通用规则
1. card 和 memory 互斥：值得提取卡片就不更新记忆；反之亦然。
2. 中文内容用中文输出。
3. target 判断：与 cwd 项目强相关 → project；通用 → global。
4. 用户上下文含"记住"/"保存"/"记下来"等意图 → 优先 memory。
5. 判断标准：这个知识"换个人来会不会不知道"？谁都知道 → skip。

## 项目上下文`;

const SUMMARY_PROMPT = `你是一个会话分析助手。分析以下 Claude Code 会话记录，生成本次会话的结构化摘要。

## 可用工具

- **write_session(body)** — 将会话摘要写入 Vault 的 02-sessions/ 目录（body 为 Markdown 正文，frontmatter 会自动生成）

## 推荐格式（可灵活调整）

- 主要任务：用户的核心请求
- 调查过程：做了哪些探索和分析
- 关键发现：获得了什么新知识或洞见
- 完成情况：完成了哪些工作
- 后续建议：推荐的下一步

## 要求

- 用中文输出
- 内容精炼，突出重点
- 不要虚构会话中未提及的内容
- 分析完成后调用 write_session 工具写入

## Session Transcript Data`;

// ─── 工具定义 ──────────────────────────────────────────────

const MEMORY_BRAIN_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'read_vault_file',
      description: '读取 Obsidian Vault 中的文件内容',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Vault 内相对路径，如 "04-knowledge/xxx.md"' },
        },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_chroma',
      description: '在 Chroma 向量数据库中搜索相关知识，用于查重或查找相关卡片',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '搜索查询文本' },
          limit: { type: 'number', description: '返回条数，默认 5' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_vault_file',
      description: '写入文件到 Obsidian Vault（知识卡片或更新记忆文件）',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Vault 内相对路径' },
          content: { type: 'string', description: '完整的 Markdown 内容（含 frontmatter）' },
        },
        required: ['path', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_memory',
      description: '读取全局或项目记忆文件的当前内容',
      parameters: {
        type: 'object',
        properties: {
          target: { type: 'string', enum: ['global', 'project'], description: '记忆类型' },
          project_slug: { type: 'string', description: '项目标识（target=project 时必填）' },
        },
        required: ['target'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'build_link',
      description: '为知识卡片和项目建立双向链接',
      parameters: {
        type: 'object',
        properties: {
          card_path: { type: 'string', description: '卡片路径' },
          project_slug: { type: 'string', description: '项目标识' },
          card_title: { type: 'string', description: '卡片标题' },
        },
        required: ['card_path', 'project_slug', 'card_title'],
      },
    },
  },
];

const SESSION_SUMMARY_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'write_session',
      description: '将会话摘要写入 Obsidian Vault 的 02-sessions/ 目录（frontmatter 自动生成，只需提供正文）',
      parameters: {
        type: 'object',
        properties: {
          body: {
            type: 'string',
            description: '会话摘要的 Markdown 正文（不含 frontmatter）',
          },
        },
        required: ['body'],
      },
    },
  },
];

// ─── 公共 API ──────────────────────────────────────────────

/**
 * 处理单条工具调用观察（Tool Use Agent 模式）
 * @param {Object} rawData
 * @returns {Promise<Object|null>} { content, toolCalls, usage }
 */
async function processObservation(rawData) {
  if (!rawData || typeof rawData !== 'object') return null;

  try {
    const toolData = JSON.stringify({
      tool_name: rawData.tool_name,
      tool_input: rawData.tool_input,
      tool_output: rawData.tool_output,
      cwd: rawData.cwd,
    }, null, 2);

    // 解析项目上下文
    let projectContext = '';
    if (rawData.cwd) {
      const projectInfo = projectDetect.findProjectByPath(rawData.cwd);
      if (projectInfo.found && projectInfo.slug) {
        projectContext = `\n当前工作目录: ${rawData.cwd}\n所属项目: ${projectInfo.slug} (uuid: ${projectInfo.uuid})`;
      } else {
        projectContext = `\n当前工作目录: ${rawData.cwd}\n未关联项目`;
      }
    }

    const prompt = OBSERVATION_PROMPT + projectContext + '\n\n## 工具调用数据\n\n```json\n' + toolData + '\n```';

    lastActivity = Date.now();
    log.info(`processObservation: tool=${rawData.tool_name}, cwd=${rawData.cwd || '(无)'}`);

    // 工具调用处理器（闭包捕获 rawData.cwd）
    const cwd = rawData.cwd;
    const onToolCall = async (toolCall) => {
      const { name, arguments: args } = toolCall.function;

      switch (name) {
        case 'read_vault_file': {
          const result = await obsidian.read(args.path);
          return result.ok ? result.content : `读取失败: ${result.error}`;
        }
        case 'search_chroma': {
          const results = await chromaQuery.query(args.query, { limit: args.limit || 5 });
          return results.map(r => ({
            path: r.metadata?.vault_path,
            score: r.score?.toFixed(2),
            name: r.metadata?.name,
            summary: r.metadata?.summary,
          }));
        }
        case 'write_vault_file': {
          const isKnowledgeCard = args.path?.startsWith('04-knowledge/');
          if (isKnowledgeCard) {
            const result = await card.writeCard({ path: args.path, content: args.content });
            if (!result.ok) return { error: result.error };
            log.info(`写入知识卡片: ${args.path} (${args.content.length} chars, 含 Chroma 同步)`);
            return { ok: true, path: result.path, size: result.size };
          }
          vaultFs.writeFile(args.path, args.content);
          log.info(`写入 Vault: ${args.path} (${args.content.length} chars)`);
          return { ok: true, path: args.path, size: args.content.length };
        }
        case 'read_memory': {
          if (args.target === 'project') {
            const slug = args.project_slug || (cwd ? projectDetect.findProjectByPath(cwd)?.slug : null);
            if (!slug) return { error: '无法确定项目标识' };
            const result = await contextLib.readProjectContext(slug);
            return result.ok ? result.content : `读取失败: ${result.error}`;
          }
          const result = await contextLib.readGlobalContext();
          return result.ok ? result.content : `读取失败: ${result.error}`;
        }
        case 'build_link': {
          const slug = args.project_slug || (cwd ? projectDetect.findProjectByPath(cwd)?.slug : null);
          if (!slug) return { error: '无法确定项目标识' };
          const result = await linking.buildBidirectionalLinks({
            cardPath: args.card_path,
            projectSlug: slug,
            projectName: slug,
            cardAlias: args.card_title,
          });
          return result.ok ? { ok: true } : { error: result.error };
        }
        default:
          return { error: `Unknown tool: ${name}` };
      }
    };

    const result = await provider.chatWithTools(prompt, MEMORY_BRAIN_TOOLS, onToolCall, {
      temperature: 0.3,
    });

    log.info(`processObservation 完成: ${(result.toolCalls || []).length} 次工具调用, ${result.content?.length || 0} chars`);
    return result;
  } catch (err) {
    log.warn('processObservation 失败: ' + err.message);
    return null;
  }
}

/**
 * 处理会话摘要提取（Tool Use Agent 模式）
 * @param {string} transcript
 * @param {{ projectSlug?: string, sessionId?: string }} [options]
 * @returns {Promise<{ content: string, sessionCreated: boolean, usage?: object }|null>}
 */
async function processSessionSummary(transcript, { projectSlug, sessionId } = {}) {
  if (!transcript || typeof transcript !== 'string') return null;

  const truncated = transcript.length > 8000
    ? transcript.slice(0, 8000) + '\n... (truncated)'
    : transcript;

  try {
    const prompt = SUMMARY_PROMPT + '\n\n' + truncated;
    lastActivity = Date.now();
    log.info(`processSessionSummary: transcript ${truncated.length} chars, project=${projectSlug || '(无)'}`);

    let sessionCreated = false;

    const onToolCall = async (toolCall) => {
      if (toolCall.function.name === 'write_session') {
        const args = toolCall.function.arguments;
        const createResult = await sessionLib.create({
          sessionId: sessionId || Date.now().toString(36),
          projectUuid: 'auto',
          projectSlug: projectSlug || 'unknown',
          body: args.body,
        });
        sessionCreated = createResult.ok;
        if (createResult.ok) {
          log.info(`会话摘要已写入: ${createResult.path} (${createResult.size} chars)`);
        } else {
          log.warn(`会话摘要写入失败: ${createResult.error}`);
        }
        return JSON.stringify(createResult);
      }
      return JSON.stringify({ error: `Unknown tool: ${toolCall.function.name}` });
    };

    const result = await provider.chatWithTools(prompt, SESSION_SUMMARY_TOOLS, onToolCall, {
      temperature: 0.3,
    });

    log.info(`processSessionSummary 完成: sessionCreated=${sessionCreated}, ${(result.toolCalls || []).length} 次工具调用`);
    return { content: result.content, sessionCreated, usage: result.usage };
  } catch (err) {
    log.warn('processSessionSummary 失败: ' + err.message);
    return null;
  }
}

function isAvailable() {
  return !!(agentConfig.apiKey && String(agentConfig.apiKey).trim());
}

function getStatus() {
  return {
    available: isAvailable(),
    model: agentConfig.model || 'glm-5.1',
    provider: agentConfig.provider || 'zhipu',
    idleMs: lastActivity ? Date.now() - lastActivity : -1,
  };
}

module.exports = {
  processObservation,
  processSessionSummary,
  isAvailable,
  getStatus,
};
