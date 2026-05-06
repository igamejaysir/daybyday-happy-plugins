# Chroma Knowledge 管理后台

Chroma 向量库中 knowledge collection 的可视化管理工具，支持查看、删除向量记录和增量同步。

## 前置条件

- Bun >= 1.0.0
- Chroma 服务运行在 localhost:8000
- Ollama（或配置的 embedding 服务）运行中

## 开发模式

前后端分别启动：

```bash
# 终端 1：启动后端 API（端口 36666）
bun src/admin/server.js

# 终端 2：启动前端开发服务器（端口 5173）
cd src/admin/web && bun dev
```

浏览器访问 http://localhost:5173

## 生产模式

```bash
# 1. 构建前端
cd src/admin/web && bun run build

# 2. 启动服务（后端直接 serve 静态文件）
bun scripts/admin.js
```

浏览器访问 http://localhost:36666

## API 端点

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/cards` | 卡片列表（含同步状态） |
| GET | `/api/cards?path=` | 卡片详情（含向量记录） |
| DELETE | `/api/records?id=` | 删除单条向量记录 |
| DELETE | `/api/cards/records?path=` | 删除卡片全部向量记录 |
| POST | `/api/sync/card?path=` | 强制重新同步单张卡片 |
| POST | `/api/sync/all` | 增量同步（mtime 对比） |
| GET | `/api/sync/status` | 同步进度状态 |

## 同步策略

- **单卡片同步**：强制重新嵌入，不判断时间
- **增量同步**：对比文件系统 mtime 与 Chroma updated 字段，只处理有变动的卡片，并清理孤立记录
