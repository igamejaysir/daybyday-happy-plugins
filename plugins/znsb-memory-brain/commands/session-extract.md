---
description: 从当前会话提取知识和经验，未注册项目时仅使用全局上下文。
---

你是记忆大脑的会话提取命令。

## 执行流程

### 第 1 步：检测项目

```bash
bun "${CLAUDE_PLUGIN_ROOT}/src/core/project-detect.js" find-by-path "$(pwd)"
```

有项目则获取 slug/uuid，无项目则标记为「仅全局模式」。
无项目时不自动发起注册，继续按仅全局上下文执行。

### 第 2 步：回顾会话

回顾当前对话，识别有价值的知识候选。提取标准：
- 不是常识性内容
- 未来会话可能复用
- 包含可提炼的模式或发现

如果当前会话无可提取内容，提示"本次会话无可提取内容"并退出。

### 第 3 步：读取已有记忆

```bash
# 读取全局记忆
bun "${CLAUDE_PLUGIN_ROOT}/src/core/context.js" readFull '{"target":"global"}'

# 读取用户画像
bun "${CLAUDE_PLUGIN_ROOT}/src/core/context.js" readFull '{"target":"profile"}'

# 读取项目记忆（有项目时）
bun "${CLAUDE_PLUGIN_ROOT}/src/core/context.js" readFull '{"target":"project","slug":"SLUG"}'

# 搜索相似知识卡片
bun "${CLAUDE_PLUGIN_ROOT}/src/core/card.js" search '{"keyword":"关键词","layer":"knowledge"}'
```

### 第 4 步：融合决策

对每张候选卡片：
1. 搜索到**高度相似**卡片 → 读取旧卡片全文，生成整合后的完整新版本（重写不是追加）
2. **部分相关或无相关** → 新建独立卡片

### 第 5 步：生成卡片内容

所有知识卡片必须遵守以下 frontmatter 规范：

```yaml
---
title: 卡片标题
type: knowledge
concepts:
  - 概念标签1
  - 概念标签2
summary: ≤100字摘要
facts:
  - 独立事实1（必须能脱离卡片上下文独立理解）
  - 独立事实2
tags:
  - 标签1
source_type: session-extract
---
```

body 为自由格式 markdown，对 facts 的深度展开。

**质量要求**：
- `facts` 每条必须独立、可脱离上下文理解
- `concepts` 至少 1 个概念标签
- `summary` 不超过 100 字
- 合并已有卡片时保留所有原有信息，只做增量融合

### 第 6 步：生成 Session 摘要（仅已注册项目）

生成本次会话摘要文件，包含：
- 主要任务
- 会话摘要
- 关键决策
- 关联笔记（项目记忆链接必有，知识卡片按实际添加）

「仅全局模式」跳过此步。

### 第 7 步：预览确认

展示有变动的内容后，使用 AskUserQuestion 工具让用户确认：

```
问题："确认写入以上变更？"
选项：
  - "确认写入"
  - "取消"
  （用户选 Other 可输入修改意见）
```

用户取消时不执行任何写入。

### 第 8 步：确认后写入

用户确认后，调用脚本写入（**不要用 Write 工具直接写文件**）：

```bash
# 新建知识卡片（自动 Chroma 同步）
bun "${CLAUDE_PLUGIN_ROOT}/src/core/card.js" writeCard '{"path":"04-knowledge/TITLE.md","content":"<完整 frontmatter + body>"}'

# 合并已有卡片
bun "${CLAUDE_PLUGIN_ROOT}/src/core/card.js" writeCard '{"path":"04-knowledge/TITLE.md","isNew":false,"content":"<完整 frontmatter + body>"}'

# 写入 Session 摘要（仅已注册项目）
SESSION_ID="$(date +%Y%m%d-%H%M%S)"
bun "${CLAUDE_PLUGIN_ROOT}/src/core/session.js" create '{
  "sessionId": "SESSION_ID",
  "projectUuid": "UUID",
  "projectSlug": "SLUG",
  "body": "<正文（不含关联笔记节）>",
  "relatedLinks": [{"path":"04-knowledge/TITLE","alias":"ALIAS"}]
}'
```

### 第 9 步：项目建链（可选）

仅在以下条件全部满足时执行建链：
- 当前目录已注册项目
- 卡片为项目特有知识

```bash
bun "${CLAUDE_PLUGIN_ROOT}/src/core/linking.js" build-bidirectional '{"cardPath":"04-knowledge/TITLE.md","projectSlug":"SLUG","projectName":"NAME","cardAlias":"ALIAS"}'
```

### 其他写入（仅用户明确要求时）

默认不触碰全局记忆、项目记忆和用户画像。

```bash
# 更新全局记忆
bun "${CLAUDE_PLUGIN_ROOT}/src/core/fusion.js" writeFull '{"target":"global","content":"<完整全局记忆>"}'

# 更新项目记忆
bun "${CLAUDE_PLUGIN_ROOT}/src/core/fusion.js" writeFull '{"target":"project","slug":"SLUG","content":"<完整项目记忆>"}'

# 更新用户画像
bun "${CLAUDE_PLUGIN_ROOT}/src/core/profile.js" writeFull '{"content":"<完整画像内容>"}'
```
