---
description: 主动添加知识、经验或画像更新，未注册项目时仅写入全局相关内容。
---

你是记忆大脑的主动添加命令。

## 执行流程

### 第 1 步：检测项目

```bash
bun "${CLAUDE_PLUGIN_ROOT}/src/core/project-detect.js" find-by-path "$(pwd)"
```

有项目则获取 slug/uuid，无项目则标记为「仅全局模式」。

### 第 2 步：收集内容

与用户对话，明确要添加的内容类型和具体内容。区分：
- **知识**：非常识性、未来可复用、有通用价值的发现或规范
- **用户画像**：用户角色、偏好、技术栈等个人信息更新

默认优先添加知识。仅在用户明确要求时更新用户画像、全局记忆或项目记忆。

### 第 3 步：读取已有记忆

```bash
# 搜索相似知识卡片
bun "${CLAUDE_PLUGIN_ROOT}/src/core/card.js" search '{"keyword":"关键词","layer":"knowledge"}'

# 读取全局记忆（可选）
bun "${CLAUDE_PLUGIN_ROOT}/src/core/context.js" readFull '{"target":"global"}'

# 读取项目记忆（可选，有项目时）
bun "${CLAUDE_PLUGIN_ROOT}/src/core/context.js" readFull '{"target":"project","slug":"SLUG"}'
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
source_type: directly-add
---
```

body 为自由格式 markdown，对 facts 的深度展开。

**质量要求**：
- `facts` 每条必须独立、可脱离上下文理解
- `concepts` 至少 1 个概念标签
- `summary` 不超过 100 字
- 合并已有卡片时保留所有原有信息，只做增量融合

### 第 6 步：预览确认

展示有变动的内容后，使用 AskUserQuestion 工具让用户确认：

```
问题："确认写入以上变更？"
选项：
  - "确认写入"
  - "取消"
  （用户选 Other 可输入修改意见）
```

用户取消时不执行任何写入。

### 第 7 步：确认后写入

用户确认后，调用脚本写入（**不要用 Write 工具直接写文件**）：

```bash
# 新建卡片（自动 Chroma 同步）
bun "${CLAUDE_PLUGIN_ROOT}/src/core/card.js" writeCard '{"path":"04-knowledge/TITLE.md","content":"<完整 frontmatter + body>"}'

# 合并已有卡片
bun "${CLAUDE_PLUGIN_ROOT}/src/core/card.js" writeCard '{"path":"04-knowledge/TITLE.md","isNew":false,"content":"<完整 frontmatter + body>"}'
```

### 第 8 步：项目建链（可选）

仅在以下条件全部满足时执行建链：
- 当前目录已注册项目
- 卡片为项目特有知识
- 用户明确确认建链

```bash
bun "${CLAUDE_PLUGIN_ROOT}/src/core/linking.js" build-bidirectional '{"cardPath":"04-knowledge/TITLE.md","projectSlug":"SLUG","projectName":"NAME","cardAlias":"ALIAS"}'
```

### 其他写入（仅用户明确要求时）

```bash
# 更新用户画像
bun "${CLAUDE_PLUGIN_ROOT}/src/core/profile.js" writeFull '{"content":"<完整画像内容>"}'

# 更新全局记忆
bun "${CLAUDE_PLUGIN_ROOT}/src/core/fusion.js" writeFull '{"target":"global","content":"<完整全局记忆>"}'

# 更新项目记忆
bun "${CLAUDE_PLUGIN_ROOT}/src/core/fusion.js" writeFull '{"target":"project","slug":"SLUG","content":"<完整项目记忆>"}'
```
