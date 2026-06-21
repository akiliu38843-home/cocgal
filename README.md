# cocgal

> AI 担当 KP，把 CoC TRPG 剧本变成单人可玩的 galgame。

玩家自带本子，本地运行，AI 实时生成叙事、推荐行动、扮演 NPC、掷骰子。  
**不卖本子。不卖账号。Code is law、Content is yours。**

---

## 现在能做什么

- **进场叙事**：进入每个地点时，AI 根据场景描述生成沉浸式叙事（200-500 字）
- **行动建议**：AI 从 KP 情报库出发，推荐 4 个锚定剧本内容的可选行动
- **自由行动**：玩家可以输入任意行动，AI 判断是否触发检定
- **COC 骰子**：D100 检定动画，成功/失败揭示不同叙事
- **多结局路由**：根据玩家积累的 flag 走向不同结局
- **galgame UI**：基于 WebGAL，对话框两行分页显示，支持立绘/背景/BGM

当前内置剧本：《Ideapotheosis》（幻梦境，东部章节可玩）

---

## 快速开始

### 环境要求

- Node.js 20+，Bun 或 npm
- 任意 OpenAI 兼容的 LLM API（OpenAI / DeepSeek / Anthropic / 聚合器）

### 安装

```bash
git clone https://github.com/akiliu38843-home/cocgal.git
cd cocgal
npm install
cd external/WebGAL && yarn install && cd ../..
```

### 配置 .env

```env
LLM_BASE_URL=https://api.deepseek.com/v1
LLM_API_KEY=sk-xxx
LLM_MODEL=deepseek-chat
```

`.env` 已在 `.gitignore`，永不入 git。

### 跑起来

```bash
# 终端 1：AI 后端
npm run server:live          # 起在 :4500

# 终端 2：WebGAL 前端
cd external/WebGAL && yarn dev   # 起在 :3000

# 浏览器打开 http://localhost:3000
```

---

## 接入新剧本

完整流程见 [`docs/16-scenario-import-guide.md`](docs/16-scenario-import-guide.md)。

核心是三步：

1. **解析**：把 PDF/TXT 原文用 LLM 解析成 `src/scenarios/<name>.json`（每个▼地点 → 一个 Scene）
2. **体检**：确认地点数、字数没有被过度压缩
3. **构建**：`npm run build:webgal -- src/scenarios/<name>.json`，校验并生成 WebGAL 场景文件

Scenario JSON 关键字段：`id / title / setting / startSceneId / styleGuide / npcs / scenes`

---

## 目录结构

```
cocgal/
├── src/
│   ├── server/           AI 后端（WebSocket + HTTP，端口 4500）
│   ├── llm/              LLM 适配层（prompt 构建、结果解析）
│   ├── engine/           规则引擎（D100、HP、SAN、NarrativeState）
│   ├── scenarios/        剧本 JSON（幻梦境等）
│   ├── character/        调查员存档
│   └── types/            TypeScript 接口定义
├── scripts/              开发工具脚本（parse / build / test）
├── external/WebGAL/      WebGAL fork（galgame 渲染层，MPL-2.0）
├── docs/                 设计文档
└── .test-scenarios/      私有测试本（不入 git）
```

---

## 开发命令速查

```bash
npm test                  # 单测
npm run typecheck         # TS 类型检查
npm run create:character  # CLI 调查员创建向导
npm run build:webgal      # 把 scenario JSON 构建成 WebGAL 场景
npm run build:dist        # 完整生产构建（输出纯静态）
npm run serve:dist        # 本地预览生产版（:4300）
npm run test:narration    # 测试 AI 叙事质量（需 .env）
```

---

## 部署

`npm run build:dist` 输出纯静态文件到 `external/WebGAL/packages/webgal/dist/`，可以扔到任何静态托管：

- **Vercel / Netlify**：把 dist/ 目录拖进去
- **Cloudflare Pages**：连 git 仓库自动部署
- **GitHub Pages**：commit dist 到 gh-pages 分支
- **本机**：`npm run serve:dist`（:4300）

---

## 协议

| 模块 | 协议 |
|---|---|
| 主仓 / 引擎核心 | MIT |
| `external/WebGAL/` fork 改动 | MPL-2.0（WebGAL 上游要求） |

### 法律边界

- 开发期本机测试 OK
- 永不打包任何第三方剧本进产品分发
- 不使用 Chaosium 商标：SAN → 心智耗损，Investigator → 调查员
- 克苏鲁神话原文（Lovecraft）中国境内公有领域
