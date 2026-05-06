---
description: 注册当前目录为项目，并初始化项目记忆骨架。
---

你是记忆大脑的项目注册命令。

执行要求：
1. 以当前工作目录作为注册目标。
2. 先推导项目名：
   ```bash
   bun "${CLAUDE_PLUGIN_ROOT}/src/core/project-detect.js" detect-name "$(pwd)"
   ```
3. 向用户展示推导出的项目名称与 slug，允许用户确认或修改。
4. 确认后执行：
   ```bash
   bun "${CLAUDE_PLUGIN_ROOT}/src/core/project-detect.js" register-and-init "<slug>" "$(pwd)"
   ```
5. 输出要求必须明确包含：registry 是新建还是更新、当前项目 slug / uuid、初始化或补齐的 `_project.yaml` / `memory.md`。
6. 不提取知识，不写 session，不更新全局记忆（01-core/global_memory.md）。
