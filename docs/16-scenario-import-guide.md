# 剧本导入指南 · 从原文 PDF/TXT 到可玩游戏

> 适用于 cocgal。处理任何新 CoC 剧本，照这个流程走。

---

## 整体管线一览

```
原文（PDF / TXT）
  ↓  Step 1: 提取 & 勘察
原文 TXT（.test-scenarios/<name>/）
  ↓  Step 2: 建 parse 脚本
src/scenarios/<name>.json
  ↓  Step 3: 压缩比体检
（通过）
  ↓  Step 4: 构建 WebGAL
external/WebGAL/.../public/game/scene/  ← 开发时预览
  ↓  Step 5: 同步 dist
external/WebGAL/.../dist/game/scene/    ← 服务端 / 上线
```

---

## Step 1：提取原文 & 勘察

### 1a 提取 TXT

把 PDF 或源文件放到 `.test-scenarios/<剧本名>/`，如果是 PDF：

```bash
# 用 pdfjs-dist（项目已依赖）提取
node --import tsx scripts/parse-text.ts .test-scenarios/<name>/<file>.pdf
# 输出同目录下的 <file>.txt
```

### 1b 勘察原文结构（关键！）

打开 TXT，**人工数一遍**，填下表：

| 项目 | 数量 |
|---|---|
| ■ 章节（幕/区域）数 | ? |
| ▼ 地点数（每章） | ? 总计 ? |
| ◎ 调查对象/关键词数 | ? |
| 总叙事字数（粗估） | ? |
| 预计游玩时长（原文估算） | ? h |

**原则**：`scene 数 ≈ ▼地点数`，不是章节数。一个 8 小时的本至少 20 个 scene。

---

## Step 2：建 Parse 脚本

### 已有现成脚本可参考

| 脚本 | 用途 |
|---|---|
| `scripts/parse-ideapotheosis-all.ts` | 通用"按▼地点分片"解析器（推荐参考） |
| `scripts/parse-scenario.ts` | 早期单章版（结构简单，适合短本） |
| `scripts/reparse-ideapotheosis-rich.ts` | 对已有 JSON 补充 hints/checks |

### 新剧本推荐做法：复制 `parse-ideapotheosis-all.ts`

核心思路是**两阶段**：

**阶段 A（规划）**：先让 LLM 读整章原文，输出"地点规划表"（每个地点的 id/name/行号范围/exits/note），JSON 数组。

**阶段 B（逐地点解析）**：按规划表，逐地点把对应行号的原文切片发给 LLM，让它输出一个完整 Scene JSON。

Scene JSON schema（每个字段的含义）：

```json
{
  "id": "scene_xxx",
  "name": "地点显示名",
  "description": "进入场景给玩家看的叙事（150-300字，第二人称，不含KP机密）",
  "hints": [
    "[对象名] KP看的调查提示，可含剧透，1-3句/条，一个地点通常5-12条"
  ],
  "expectedChecks": [
    {
      "skill": "spot_hidden",
      "difficulty": "normal",
      "reason": "触发条件描述",
      "onSuccess": { "revealText": "成功揭示文本" },
      "onFailure": { "revealText": "失败描述" }
    }
  ],
  "exits": [
    { "toScene": "scene_yyy", "label": "前往某地" }
  ],
  "originalText": "（可选）该地点对应的原文片段，供 AI 生成叙事时参考"
}
```

### LLM 解析 prompt 要点

- 让 AI 用第二人称「你」写 description，保留画面感，不剧透 KP 专属信息
- hints 里放 KP 能看的一切：物件、NPC 台词、数值线索、隐藏信息
- exits 的 `toScene` 必须和其他地点的 `id` 严格对齐（不然后面 validate 报错）
- `maxTokens` 建议 8000，一个地点的完整 JSON 约 500-1500 tokens

---

## Step 3：运行解析 & 压缩比体检

```bash
# 设好 .env 里的 LLM_BASE_URL / LLM_API_KEY / LLM_MODEL
npm run parse:idea-all -- kingsport   # ideapotheosis 示例
# 或自己写的脚本
node --env-file=.env --import tsx scripts/parse-<name>.ts
```

解析完之后**必须做压缩比体检**：

```
原文地点数  vs  JSON scene 数        → 理想 1:1，警戒线 < 0.5
原文叙事字数 vs  description 总字数   → 单场景压缩比 > 10× 是危险信号
```

如果压缩比过高：回头拆脚本，改用"按行号逐地点"的方式重跑，不要让一个 AI 调用处理超过 1 个地点。

---

## Step 4：校验 Scenario JSON

```bash
# 校验器在 src/engine/scenario-validator.ts，build-webgal-game 会自动跑
npm run build:webgal -- src/scenarios/<name>.json
```

常见报错：

| 报错 | 原因 | 修法 |
|---|---|---|
| `exit toScene 'scene_xxx' not found` | exits 里写了不存在的 id | 检查拼写，或把目标 scene 补上 |
| `startSceneId not found` | 入口 scene id 写错 | 对齐 JSON 里 scenes[0].id |
| `description empty` | 解析时 description 被截断或为空 | 重跑该地点的解析 |

---

## Step 5：构建 WebGAL & 预览

```bash
# 构建（写入 public/game/scene/）
npm run build:webgal -- src/scenarios/<name>.json

# 同时起后端和前端
npm run server:live &     # 端口 4500
# 在 external/WebGAL/packages/webgal 目录下
yarn dev                  # 端口 3000
```

浏览器打开 `http://localhost:3000`，进场景，观察：
- description 是否完整展示
- 选项（exits）是否全部出现
- AI 行动建议是否引用了 hints 里的线索（取材铁律）

---

## Step 6：同步到 dist（上线 / 服务器）

```bash
# 把 public/game 内容同步到 dist/game（用于 serve:dist / 部署）
cp -r external/WebGAL/packages/webgal/public/game \
      external/WebGAL/packages/webgal/dist/
```

或者跑完整构建：

```bash
npm run build:dist        # 构建 WebGAL + post-build 同步
npm run serve:dist        # 本地验证 dist 版本
```

---

## 常见坑（Ideapotheosis 血泪教训）

| 坑 | 症状 | 预防 |
|---|---|---|
| 章节 ≠ Scene | 8小时本变成 5 个 scene | 勘察时数▼地点数，不数■章节数 |
| maxTokens 太小 | description 被截断，hints 只有 2 条 | parse 脚本里 maxTokens ≥ 8000 |
| exits 拼错 id | validate 报 not found | 建规划表时先定好所有 id，解析时复用 |
| AI 总结倾向 | description 只有 50 字，丢了所有细节 | prompt 里明确要 150-300 字，"不要过度概括，保留画面感" |
| styleGuide 缺失 | 叙事基调和原著差距大 | 在 scenario JSON 顶层加 `styleGuide` 字段，描述文风/意象 |

---

## Scenario JSON 顶层结构速查

```json
{
  "id": "scenario_name",
  "title": "剧本中文标题",
  "setting": "一句话背景（显示在选择界面）",
  "startSceneId": "scene_first",
  "styleGuide": "文风描述：意象、基调、忌讳用语等（AI 叙事参考）",
  "authorNotes": "（可选）KP注意事项、剧情关键线索",
  "npcs": [
    { "id": "npc_xxx", "name": "NPC名", "persona": "性格/说话方式/秘密" }
  ],
  "scenes": [ /* ... */ ]
}
```
