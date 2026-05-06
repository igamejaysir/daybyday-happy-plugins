# 记忆大脑 (znsb-memory-brain)

Claude Code 长期记忆插件 —— 通过 Obsidian Vault 让 AI 在不同会话间积累、检索和复用知识经验。

## 核心能力

- **自动捕获**：监听 Claude Code 工具调用（Read/Write/Edit/Bash），经 AI 判断后提取为知识卡片或融合进记忆
- **语义注入**：会话启动和用户提问时，自动检索相关知识并通过 `<system-reminder>` 注入上下文
- **会话总结**：会话结束时自动生成结构化摘要，存入 Obsidian Vault
- **手动命令**：五个 slash 命令支持手动提取知识、添加知识、注册项目、打开配置页面、管理向量知识
- **Web 管理**：内置配置引导页面和向量知识管理页面，通过斜杠命令一键打开
- **无额外 npm 依赖**：核心代码仅使用 Bun/Node 内置模块 + `bun:sqlite`，无需额外执行 `npm install`

## 全局架构

```mermaid
graph TB
    subgraph Triggers["触发层 — Claude Code Hooks"]
        A1["🟢 SessionStart<br/>加载记忆上下文"]
        A2["🔵 UserPromptSubmit<br/>语义搜索注入"]
        A3["🟡 PostToolUse<br/>捕获工具调用"]
        A4["🔴 Stop<br/>生成会话摘要"]
    end

    subgraph Worker["Worker 后台服务 (port 37777)"]
        B1["SQLite 持久化队列"]
        B2["AI 知识提取"]
        B3["三路分发"]
    end

    subgraph Storage["存储层"]
        C1["📓 Obsidian Vault<br/>(Markdown 真相源)"]
        C2["🔍 ChromaDB<br/>(向量索引)"]
    end

    A1 -->|读记忆 + 读卡片| C1
    A1 -->|语义查询| C2
    A2 -->|语义查询| C2
    A3 -->|观察数据| B1
    A4 -->|会话记录| B2
    B1 --> B2 --> B3
    B3 -->|card: 知识卡片| C1
    B3 -->|card: 向量同步| C2
    B3 -->|memory: 记忆融合| C1
```

## 数据流详解

### 1. 知识自动生成

用户的每次工具调用（Read/Write/Edit/Bash）都会被 `PostToolUse` hook 捕获，经 AI 分析后决定是否提取为知识。

```mermaid
sequenceDiagram
    participant CC as Claude Code
    participant AGK as auto-gen-knowledge.js
    participant W as Worker
    participant Q as SQLite 队列
    participant AI as AI 模型 (Tool Use Agent)

    CC->>AGK: PostToolUse (stdin: tool JSON)
    AGK->>W: POST /api/observations
    W->>Q: 去重 (SHA256 fingerprint, 30s 窗口)
    W->>Q: 入队 pending_messages
    W->>W: 启动/唤醒 session consumer

    loop 每条消息
        Q-->>W: claimNextMessage()
        W->>AI: processObservation(rawData) + 注入 5 个工具

        loop Agentic Loop（AI 自主循环）
            AI->>AI: 判断是否值得记录
            alt 创建知识卡片
                AI->>AI: write_vault_file → card.writeCard()
                Note right of AI: 写入 Vault + Chroma 同步
            else 融合进记忆
                AI->>AI: read_memory → write_vault_file
                Note right of AI: 读现有记忆 → AI 重写 → 写回
            else 跳过
                AI-->>W: 不调用工具，直接结束
            end
        end

        W->>Q: confirmProcessed()
    end
```

**关键设计点：**

- **Tool Use Agent**：AI 通过 Agentic Loop 自主决定对每条观察的处理方式——创建知识卡片、融合进记忆或跳过，无需外部解析中间格式
- **持久化队列**：观察数据先写入 SQLite，保证 Worker 重启后不丢失；每条消息最多重试 3 次
- **去重窗口**：同一工具调用的 SHA256 指纹在 30 秒内只处理一次
- **记忆融合**：不是追加，而是 AI 读取现有全文后重写，保证记忆的连贯和精炼

### 2. 上下文注入

两个时机自动注入相关知识：

```mermaid
sequenceDiagram
    participant CC as Claude Code
    participant CL as context-loader.js
    participant MIK as match-inject-knowledge.js
    participant CTX as context.js
    participant CQ as chroma-query.js
    participant V as Obsidian Vault
    participant CH as ChromaDB

    Note over CC: 会话启动 (SessionStart)
    CC->>CL: inject-context.js fork
    CL->>V: 读 global_memory.md
    CL->>V: 读项目 memory.md
    CL->>V: 读最近 N 个 session-*.md
    CL->>CQ: getRecent(20 张卡片)
    CQ->>CH: 向量/时间查询
    CL->>CC: stdout → system-reminder (完整上下文)

    Note over CC: 用户提问 (UserPromptSubmit)
    CC->>MIK: stdin: {prompt}
    MIK->>CQ: query(prompt) — 直接向量搜索
    MIK->>MIK: POST /api/search/enhance — AI 扩展关键词 + 搜索
    MIK->>MIK: 合并去重 (by vault_path)
    MIK->>CC: stdout → system-reminder (匹配卡片表)
```

**注入内容组成：**

| 注入项 | 来源 | 时机 |
|--------|------|------|
| 全局记忆 | `01-core/global_memory.md` | SessionStart |
| 项目记忆 | `03-projects/{slug}/memory.md` | SessionStart |
| 用户画像 | `01-core/user.md` | SessionStart |
| 最近会话 | `02-sessions/session-*.md` | SessionStart |
| 知识索引表 | ChromaDB 近期卡片 (最多 20 条) | SessionStart |
| 语义匹配 | ChromaDB 向量搜索结果 | UserPromptSubmit |

### 3. 会话总结

```mermaid
sequenceDiagram
    participant CC as Claude Code
    participant SUM as session-summarizer.js
    participant W as Worker
    participant AI as AI 模型 (Tool Use Agent)

    CC->>SUM: Stop (stdin: transcript JSON)
    SUM->>W: POST /api/sessions/summarize
    W->>AI: processSessionSummary(transcript) + 注入 write_session 工具

    loop Agentic Loop
        AI->>AI: 分析会话，生成摘要
        AI->>AI: write_session({ body })
        Note right of AI: sessionLib.create() → 写入 Vault
    end

    W-->>SUM: { ok: true, summaryCreated: true }
```

## Vault 目录结构

```
记忆大脑/
├── 01-core/
│   ├── global_memory.md          # 全局记忆 (编码习惯、通用模式)
│   └── user.md                   # 用户画像
│
├── 02-sessions/
│   ├── session-abc123.md         # 会话摘要 (frontmatter + body)
│   └── ...
│
├── 03-projects/
│   ├── _registry.json            # 项目注册表 {slug, uuid, path, name}
│   ├── my-project/
│   │   ├── _project.yaml         # 项目元数据 (name, path, language, registered)
│   │   └── memory.md             # 项目专属记忆
│   └── ...
│
└── 04-knowledge/
    ├── some-pattern.md           # 知识卡片 (含 YAML frontmatter)
    ├── a-bugfix.md
    └── ...
```

**知识卡片 frontmatter 格式：**

```yaml
---
name: 卡片标题
type: knowledge | bugfix | feature | refactor | change | discovery | decision
concepts:
  - how-it-works
  - pattern
summary: 一句话摘要
facts:
  - 具体事实 1
  - 具体事实 2
created: 2026-04-28 10:00:00
updated: 2026-04-28 10:00:00
vault_path: 04-knowledge/some-pattern.md
---
```

## 模块速查

### Hook 入口层

| 文件 | Hook 类型 | 职责 |
|------|-----------|------|
| `hooks/inject-context.js` | SessionStart | 分发器：fork context-loader + worker-launcher |
| `hooks/session-start/context-loader.js` | SessionStart | 加载全部记忆上下文 → system-reminder |
| `hooks/session-start/worker-launcher.js` | SessionStart | 检查/启动 Worker 后台进程 |
| `hooks/auto-gen-knowledge.js` | PostToolUse | 捕获工具调用 → 发送至 Worker 队列 |
| `hooks/match-inject-knowledge.js` | UserPromptSubmit | 语义搜索用户 prompt → 注入匹配知识 |
| `hooks/session-summarize.js` | Stop | 分发器：fork session-summarizer |
| `hooks/stop/session-summarizer.js` | Stop | 发送会话记录至 Worker 生成摘要 |

### Core 层（共享业务逻辑）

| 文件 | 职责 |
|------|------|
| `core/constants.js` | 从 `~/.znsb-memory-brain/config.yaml` 读取并导出常量（路径、枚举、端口等） |
| `core/context.js` | 记忆读写核心：frontmatter 解析、section CRUD、渲染 |
| `core/obsidian.js` | Obsidian CLI 封装（read/create/search/backlinks） |
| `core/vault-fs.js` | 直接文件系统操作（绕过 CLI 的写操作） |
| `core/card.js` | 知识卡片生命周期：搜索、创建、写入 + Chroma 同步 |
| `core/embedding.js` | Embedding 客户端（ZhiPu Embedding-3） |
| `core/chroma-query.js` | ChromaDB 语义查询 |
| `core/chroma-sync.js` | Obsidian → ChromaDB 同步（per-fact embedding） |
| `core/linking.js` | 双向 wiki-link 管理（卡片 ↔ 项目） |
| `core/session.js` | 会话摘要文件管理 |
| `core/profile.js` | 用户画像文件管理 |
| `core/project-detect.js` | 项目发现、注册、语言检测 |
| `core/fusion.js` | 记忆融合的简化入口 |
| `core/yaml-config.js` | YAML 配置读写工具 |
| `core/logger.js` | 日志工具 |

### Worker 层（后台服务 port 37777）

| 文件 | 职责 |
|------|------|
| `worker/server.js` | HTTP 服务器，路由分发，核心处理循环 `processMessage()` |
| `worker/sdk-agent.js` | Tool Use Agent 模式：AI 自主调用工具完成知识提取（Agentic Loop） |
| `worker/response-processor.js` | 观察去重（SHA256 指纹检测） |
| `worker/queue-processor.js` | AsyncGenerator 消费者，轮询 SQLite 队列 |
| `worker/queue-store.js` | SQLite 持久化队列 + SHA256 去重 |
| `worker/session-store.js` | Worker 会话跟踪（注册、心跳、过期清理） |
| `worker/db.js` | SQLite 初始化（sessions + pending_messages + dedup_fingerprints） |
| `worker/ai-provider/` | AI Provider 抽象层（ZhiPu 实现） |

### Admin 层（Web 管理后台 port 36666）

| 文件 | 职责 |
|------|------|
| `admin/server.js` | Bun 原生 HTTP 服务器，提供 API + 静态文件服务 |
| `admin/web/src/views/SetupView.vue` | 首次配置引导页（4 步向导） |
| `admin/web/src/views/ConfigView.vue` | 配置管理 + 环境状态页 |
| `admin/web/src/views/KnowledgeView.vue` | 向量知识管理页（卡片列表、同步、删除） |

### Slash 命令

| 命令 | 职责 |
|------|------|
| `/znsb-memory-brain:session-extract` | 手动从当前会话提取知识（9 步交互流程） |
| `/znsb-memory-brain:directly-add` | 手动添加知识或更新用户画像 |
| `/znsb-memory-brain:project-register` | 注册当前目录为项目 |
| `/znsb-memory-brain:config` | 打开配置引导页面（首次引导或修改配置） |
| `/znsb-memory-brain:chroma-knowledge` | 打开向量知识管理页面 |

## 配置参考

配置文件位于持久化数据目录 `~/.znsb-memory-brain/config.yaml`（通过 `/znsb-memory-brain:config` 打开配置页面进行设置）：

```yaml
# Obsidian Vault
vaultPath: "/path/to/vault"       # Vault 绝对路径
vaultName: "记忆大脑"              # Vault 名称
obsidianCliPath: "/usr/local/bin/obsidian"

# 日志级别: error | warn | info | debug
logLevel: "debug"

# Chroma 向量数据库
chroma:
  host: "localhost"
  port: 8000
  dataDir: "~/.znsb-memory-brain/chroma_data"

# Embedding 模型
embedding:
  provider: "ollama"
  apiBase: "http://localhost:11434/v1"
  model: "bge-m3"
  batchSize: 16

# Agent SDK（AI 知识提取引擎）
agent:
  sdk: "@anthropic-ai/claude-agent-sdk"
  shim: "@khalilgao/openclaude-cn"
  model: "glm-5.1"
  apiBase: "https://open.bigmodel.cn/api/coding/paas/v4"
  allToolsBlocked: true              # 禁止 AI 调用外部工具（仅使用注入的本地工具）

# 上下文注入参数
context:
  totalCardCount: 20                 # 知识索引表最大卡片数
  fullDetailCount: 5                 # 完整详情注入条数
  sessionCount: 2                    # 最近会话加载数
  semanticInjectCount: 3             # 语义搜索注入条数
  observationTypes:                  # 知识观察类型枚举
    - knowledge | bugfix | feature | refactor | change | discovery | decision
  observationConcepts:               # 概念标签枚举
    - how-it-works | why-it-exists | what-changed | problem-solution | gotcha | pattern | trade-off
```

## 关键路径速查

| 你想了解的 | 看哪个文件 |
|------------|------------|
| 会话启动时注入了什么 | `hooks/session-start/context-loader.js` |
| 工具调用如何变成知识 | `worker/sdk-agent.js` → `processObservation()` (Tool Use Agent) |
| AI prompt 模板在哪 | `worker/sdk-agent.js` |
| 知识卡片怎么写入和同步 | `core/card.js` → `writeCard()` |
| 语义搜索怎么工作 | `core/chroma-query.js` → `query()` |
| 用户提问时怎么匹配知识 | `hooks/match-inject-knowledge.js` |
| 配置引导和 Web 管理 | `admin/server.js` + `admin/web/` |
| 开发模式 | `scripts/dev.js`（软链接开发仓库到插件目录） |
