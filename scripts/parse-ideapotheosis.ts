// parse-ideapotheosis.ts
// 专用于《Ideapotheosis》（幻梦境剧本）中文版的分章解析器
//
// 跑法：npm run parse:idea
//
// 策略：
//   1. 读取 txt，按 ■ 章节标记分割成 7 章
//   2. Pass 1：发 meta 头部（作者信息 + 背景 + NPC 列表）给 LLM 生成骨架
//   3. Pass 2：逐章发送章节正文，提取场景 description / hints / expectedChecks
//   4. 合并输出 .test-scenarios/ideapotheosis/ideapotheosis.scenario.json

import { readFile, writeFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { OpenAICompatibleProvider } from '../src/llm/openai-compatible.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(__dirname, '..');

const TXT_PATH = resolve(PROJECT_ROOT, '.test-scenarios/ideapotheosis/Ideapotheosis.txt');
const OUT_PATH = resolve(PROJECT_ROOT, '.test-scenarios/ideapotheosis/ideapotheosis.scenario.json');

// ── LLM 配置 ────────────────────────────────────────────────

const baseUrl = process.env['LLM_BASE_URL'];
const apiKey  = process.env['LLM_API_KEY'];
const model   = process.env['LLM_MODEL'] ?? 'deepseek-chat';
if (!baseUrl || !apiKey) { console.error('❌ 缺 LLM_BASE_URL / LLM_API_KEY'); process.exit(1); }

const provider = new OpenAICompatibleProvider({ baseUrl: baseUrl!, apiKey: apiKey!, model, timeoutMs: 120_000 });

async function llm(system: string, user: string): Promise<string> {
  const msgs = [{ role: 'system' as const, content: system }, { role: 'user' as const, content: user }];
  const resp = await provider.chat(msgs, { maxTokens: 6000, temperature: 0.3 });
  return resp.content.trim();
}

function stripJson(raw: string): string {
  return raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/i, '').trim();
}

// ── 分章 ────────────────────────────────────────────────────

function splitChapters(text: string): Array<{ title: string; body: string }> {
  const lines = text.split('\n');
  const chapters: Array<{ title: string; startLine: number }> = [];

  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!.trim();
    if (/^■\d+\./.test(l)) chapters.push({ title: l, startLine: i });
  }

  return chapters.map((ch, idx) => {
    const end = idx + 1 < chapters.length ? chapters[idx + 1]!.startLine : lines.length;
    return { title: ch.title, body: lines.slice(ch.startLine, end).join('\n') };
  });
}

function getMeta(text: string): string {
  // 截取 ■00 之前的所有内容（作者信息 / 背景 / NPC / 框架）
  const idx = text.indexOf('\n■00.');
  return idx === -1 ? text.slice(0, 3000) : text.slice(0, idx);
}

// ── Pass 1：骨架 ────────────────────────────────────────────

const SKELETON_SYSTEM = `你是 CoC TRPG 剧本解析器，专门处理《Ideapotheosis》（幻梦境模组）。
根据提供的"剧本 meta 信息"输出整个剧本的骨架 JSON。

输出严格 JSON（不加 markdown code block），字段：
{
  "id": "ideapotheosis",
  "title": "Ideapotheosis",
  "author": "作者名",
  "setting": "现代日本+幻梦境，克苏鲁神话 TRPG KPless 单人本，异世界幻想冒险",
  "authorNotes": "核心真相与结构概述（给后续 LLM 读，不给玩家）",
  "startSceneId": "scene_intro",
  "npcs": [
    { "id": "npc_xxx", "name": "NPC名", "persona": "身份+性格+目的+知道什么" }
  ]
}

authorNotes 要包含：
- 调查员为何到幻梦境
- 貘（BAKU）是什么
- 幻梦境与平行世界的关系
- 主线目标
- 各结局的触发条件概述`;

async function buildSkeleton(meta: string) {
  console.log('  [Pass 1] 生成骨架...');
  const raw = await llm(SKELETON_SYSTEM, `【剧本 meta】\n${meta}`);
  return JSON.parse(stripJson(raw));
}

// ── Pass 2：逐章生成场景 ─────────────────────────────────────

const CHAPTER_SYSTEM = `你是 CoC TRPG 场景解析器，正在处理《Ideapotheosis》（幻梦境模组）的一个章节。

将该章节文本转换为 1 个 Scene JSON 对象（如果是结局章则最多 3 个）。

Scene JSON schema：
{
  "id": "scene_xxx",
  "name": "场景显示名（中文，给玩家看）",
  "description": "场景进入时的叙事文本（100-200 字，保留原文意境，不含 KP 信息，不含检定触发条件）",
  "hints": [
    "包含各▼地点的核心信息（每条 1-2 句），用于 AI KP 动态生成行动选项",
    "格式：[地点名] 核心信息"
  ],
  "expectedChecks": [
    {
      "skill": "spot_hidden",
      "difficulty": "normal",
      "reason": "触发条件（玩家选了什么行动）",
      "onSuccess": { "revealText": "成功揭示的信息" },
      "onFailure": { "revealText": "失败时的描述" }
    }
  ],
  "sanityTriggers": [
    { "trigger": "场景描述", "lossOnSuccess": 0, "lossOnFailureRoll": "1d6" }
  ],
  "exits": [
    { "toScene": "scene_yyy", "condition": "进入下一章的条件" }
  ]
}

skill key 规范（小写英文）：
spot_hidden / listen / library_use / psychology / occult / medicine / first_aid /
brawl / firearms_handgun / dodge / sneak / persuade / fast_talk / natural_world /
navigate / track / language_other / dream_lore（梦的知识）/ dream（造梦）/ biology / english / riding

difficulty 只能是 normal / hard / extreme

【关键规则】
1. 一个 ■ 章节 → 一个 Scene（结局章 ■07 可拆成多个）
2. 每个 ▼ 地点精炼成 hints 里的 1-2 条信息
3. 检定从原文 ＜技能名＞ 提取，映射为上述 skill key
4. description 给玩家看，不含 KP 机密信息（不写结局条件）
5. hints 给 AI KP 看，可以含剧透信息
6. exits.toScene 用你约定的 ID（后续会统一校正）
7. 只输出严格 JSON，不加 markdown code block，不加解释`;

// 章节 → Scene ID 映射（预定义，保证 exits 引用正确）
const CHAPTER_IDS: Record<string, string> = {
  '■01.导入':         'scene_intro',
  '■02.调查1-幻梦境':  'scene_dreamlands_east',
  '■03.调查2-金斯波特': 'scene_kingsport',
  '■04.调查3-幻梦境':  'scene_dreamlands_west',
  '■05.调查4-工厂［B］': 'scene_factory_b',
  '■06.调查5-幻梦境':  'scene_kadath_approach',
  '■07.结局':         'scene_ending',
};

async function parseChapter(
  chapter: { title: string; body: string },
  allChapterTitles: string[],
  authorNotes: string,
  index: number,
): Promise<unknown[]> {
  const assignedId = CHAPTER_IDS[chapter.title] ?? `scene_ch${index}`;
  const nextChapter = allChapterTitles[index + 1];
  const nextId = nextChapter ? (CHAPTER_IDS[nextChapter] ?? `scene_ch${index + 1}`) : 'scene_ending';

  const context = `【本章预定 ID】${assignedId}
【下一章 ID】${nextId}
【全章标题列表】${allChapterTitles.join(' → ')}
【剧本核心背景（KP 私密）】${authorNotes.slice(0, 600)}`;

  const userMsg = `${context}\n\n【章节正文】\n${chapter.body}`;
  const raw = await llm(CHAPTER_SYSTEM, userMsg);
  const parsed = JSON.parse(stripJson(raw));

  // 支持单个 Scene 或 Scene[]
  if (Array.isArray(parsed)) return parsed;
  return [parsed];
}

// ── 组装 & 输出 ────────────────────────────────────────────

async function main() {
  const text = await readFile(TXT_PATH, 'utf-8');
  console.log(`📄 读取 ${text.length} 字符`);

  const meta = getMeta(text);
  const chapters = splitChapters(text);
  console.log(`✂️  分割出 ${chapters.length} 章：${chapters.map(c => c.title).join(', ')}`);

  // Pass 1：骨架
  const skeleton = await buildSkeleton(meta);
  console.log(`✅ 骨架完成 — ${skeleton.npcs?.length ?? 0} 个 NPC`);

  // Pass 2：逐章
  const allScenes: unknown[] = [];
  const chapterTitles = chapters.map(c => c.title);

  for (let i = 0; i < chapters.length; i++) {
    const ch = chapters[i]!;
    console.log(`  [Pass 2.${i}] ${ch.title}（${ch.body.length} 字）...`);
    try {
      const scenes = await parseChapter(ch, chapterTitles, skeleton.authorNotes ?? '', i);
      allScenes.push(...scenes);
      console.log(`     → ${scenes.length} 个场景`);
    } catch (e) {
      console.error(`     ❌ 失败: ${(e as Error).message}`);
    }
    // 避免 rate limit
    await new Promise(r => setTimeout(r, 1000));
  }

  // 组装最终 scenario
  const scenario = {
    schemaVersion: 1,
    ...skeleton,
    scenes: allScenes,
  };

  const json = JSON.stringify(scenario, null, 2);
  await writeFile(OUT_PATH, json, 'utf-8');
  console.log(`\n🎉 输出 → ${OUT_PATH}`);
  console.log(`   ${allScenes.length} 个场景 · ${json.length} 字节`);
}

main().catch(e => { console.error(e); process.exit(1); });
