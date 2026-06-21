// parse-ideapotheosis-locations.ts
//
// 数据驱动的"按▼地点分片"解析器 —— 修正 parse-ideapotheosis.ts 的"1章1场景"压缩塌缩。
// 方法论见记忆 scenario-import-compression：scene 粒度对齐"可玩单位"(▼地点)，而非文本标记(■章节)。
//
// 跑法: npm run parse:idea-loc -- east        (只重做东部)
//       npm run parse:idea-loc -- all         (全部, 待扩展)
//
// 策略:
//   1. SCENE_PLAN 手工定义每个 scene 覆盖的原文行范围(对齐▼地点) + id/name/exits
//   2. 逐 scene 把对应原文片段发 LLM, maxTokens 给足(8000), 不做章节合并决策
//   3. 把生成结果替换/插入 ideapotheosis.json 中对应位置

import { readFile, writeFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { OpenAICompatibleProvider } from '../src/llm/openai-compatible.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(__dirname, '..');
const TXT_PATH = resolve(PROJECT_ROOT, '.test-scenarios/ideapotheosis/Ideapotheosis.txt');
const JSON_PATH = resolve(PROJECT_ROOT, 'src/scenarios/ideapotheosis.json');

// ── LLM ────────────────────────────────────────────────
const baseUrl = process.env['LLM_BASE_URL'];
const apiKey = process.env['LLM_API_KEY'];
const model = process.env['LLM_MODEL'] ?? 'deepseek-chat';
if (!baseUrl || !apiKey) { console.error('❌ 缺 LLM_BASE_URL / LLM_API_KEY'); process.exit(1); }
const provider = new OpenAICompatibleProvider({ baseUrl: baseUrl!, apiKey: apiKey!, model, timeoutMs: 180_000 });

async function llm(system: string, user: string): Promise<string> {
  const msgs = [{ role: 'system' as const, content: system }, { role: 'user' as const, content: user }];
  const resp = await provider.chat(msgs, { maxTokens: 8000, temperature: 0.3 });
  return resp.content.trim();
}
function stripJson(raw: string): string {
  return raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/i, '').trim();
}

// ── SCENE_PLAN：手工定义的地点级骨架（行范围基于原文 grep 勘察）──
interface PlanItem {
  id: string;
  name: string;
  lineStart: number;   // 1-based, 含
  lineEnd: number;     // 1-based, 含
  exits: Array<{ toScene: string; condition: string }>;
  note: string;        // 给 LLM 的本地点定位提示
}

const PLAN_EAST: PlanItem[] = [
  {
    id: 'scene_monastery', name: '尤斯修道院',
    lineStart: 286, lineEnd: 473,
    exits: [
      { toScene: 'scene_celephais', condition: '前往塞勒菲斯求见库拉涅斯王' },
      { toScene: 'scene_nirvash', condition: '前往尼西-瓦什求见雕刻家雅-沃' },
    ],
    note: '起点。调查员在此醒来被称为BAKU化身，修道士指引去找库拉涅斯王(塞勒菲斯)与雅-沃(尼西-瓦什)，并赠予行李(银戒指MP+50等)。含"途中"商队旅途的氛围。',
  },
  {
    id: 'scene_celephais', name: '塞勒菲斯',
    lineStart: 474, lineEnd: 638,
    exits: [
      { toScene: 'scene_serannian', condition: '随库拉涅斯王前往塞拉尼安博物馆' },
      { toScene: 'scene_hlanith', condition: '前往海兰里斯寻找回清醒世界的方法' },
    ],
    note: '玫瑰水晶之城。核心是七十的欢喜宫殿求见卧病的库拉涅斯王，他讲述做梦人/造梦/伦道夫·卡特/卡达斯，并可带你去塞拉尼安。还有歌鸟/羊肉/宝石三个市场。',
  },
  {
    id: 'scene_nirvash', name: '尼西-瓦什',
    lineStart: 639, lineEnd: 859,
    exits: [
      { toScene: 'scene_mhol', condition: '前往穆霍地区的夜之山谷' },
      { toScene: 'scene_hlanith', condition: '前往海兰里斯寻找回清醒世界的方法' },
    ],
    note: '雕刻家雅-沃之城。雅-沃曾把自己肖像创造成神明，能给"人类创造神明"的意见。盖提克的店。可引出穆霍地区(咏唱接触奈亚拉托提普)。',
  },
  {
    id: 'scene_serannian', name: '塞拉尼安',
    lineStart: 860, lineEnd: 937,
    exits: [
      { toScene: 'scene_hlanith', condition: '前往海兰里斯寻找回清醒世界的方法' },
    ],
    note: '云端空中之城，库拉涅斯王统治的另一地区。核心是博物馆(一楼/二三楼)，藏有了解调查员现状的线索。',
  },
  {
    id: 'scene_mhol', name: '穆霍地区',
    lineStart: 938, lineEnd: 1045,
    exits: [
      { toScene: 'scene_hlanith', condition: '前往海兰里斯寻找回清醒世界的方法' },
    ],
    note: '黑暗的夜之山谷 + 菌类森林。可使用咒文咏唱接触奈亚拉托提普(高理智风险)。氛围阴森。',
  },
  {
    id: 'scene_hlanith', name: '海兰里斯',
    lineStart: 1046, lineEnd: 1197,
    exits: [
      { toScene: 'scene_kingsport', condition: '穿过时间钟表前往清醒世界(金斯波特)' },
    ],
    note: '东部出口。酒馆"安静的讨论"亭找到信使神赫尔墨斯，他家中有[时间钟表]，通向清醒世界的金斯波特(找艾希琳)。火神卡拉卡尔神殿。奥卡诺兹河是休息地。赫尔墨斯点明调查员正被巨大神明附身。',
  },
];

const SCENE_SYSTEM = `你是 CoC TRPG 场景解析器，正在处理《Ideapotheosis》(幻梦境模组)的【一个地点】。
把该地点的原文转换为【一个】Scene JSON 对象。这是给 AI KP 实时主持用的素材，要保留原文的丰富细节，不要过度概括。

Scene JSON schema:
{
  "id": "(用我给你的预定 id)",
  "name": "(用我给你的预定 name)",
  "description": "场景进入时给玩家看的叙事(150-300字, 第二人称'你', 保留原文意境与画面感, 不含KP机密/不含检定触发条件/不含数值)",
  "hints": [
    "给AI KP看(可含剧透): 把该地点每个◎调查对象、关键NPC台词、关键设定各浓缩成1条信息, 1-3句。尽量多保留, 一个地点通常该有5-12条hints。格式可用[对象名]开头。"
  ],
  "expectedChecks": [
    { "skill": "spot_hidden", "difficulty": "normal", "reason": "玩家做什么会触发", "onSuccess": {"revealText": "成功揭示"}, "onFailure": {"revealText": "失败描述"} }
  ],
  "sanityTriggers": [
    { "trigger": "情境描述", "lossOnSuccess": 0, "lossOnFailureRoll": "1d6" }
  ],
  "exits": (用我给你的预定 exits, 原样输出)
}

skill key(小写英文): spot_hidden/listen/library_use/psychology/occult/medicine/first_aid/persuade/fast_talk/natural_world/navigate/track/language_other/dream_lore(梦的知识)/dream(造梦)/biology/english/riding/anthropology/history/cthulhu_mythos
difficulty 只能 normal/hard/extreme
【硬规则】lossOnSuccess 必须是数字(整数), 不能是"1d10"这种字符串; 不确定填 0。
只输出严格 JSON, 不要 markdown code block, 不要任何解释。`;

function parseDie(v: unknown): number {
  if (typeof v === 'number') return Math.round(v);
  if (typeof v === 'string') { const m = v.match(/(\d+)/); return m ? parseInt(m[1], 10) : 0; }
  return 0;
}

async function genScene(plan: PlanItem, allLines: string[]): Promise<Record<string, unknown>> {
  const body = allLines.slice(plan.lineStart - 1, plan.lineEnd).join('\n');
  const user = `【本地点预定 id】${plan.id}
【本地点预定 name】${plan.name}
【本地点定位】${plan.note}
【本地点预定 exits】${JSON.stringify(plan.exits, null, 0)}

【地点原文(${body.length}字)】
${body}`;
  const raw = await llm(SCENE_SYSTEM, user);
  const scene = JSON.parse(stripJson(raw)) as Record<string, unknown>;
  // 强制对齐 id/name/exits（不信任 LLM 改写）
  scene['id'] = plan.id;
  scene['name'] = plan.name;
  scene['exits'] = plan.exits;
  // sanityTriggers 数字兜底
  if (Array.isArray(scene['sanityTriggers'])) {
    for (const t of scene['sanityTriggers'] as Array<Record<string, unknown>>) {
      t['lossOnSuccess'] = parseDie(t['lossOnSuccess']);
    }
  }
  return scene;
}

async function main() {
  const which = process.argv[2] ?? 'east';
  if (which !== 'east') { console.error('目前只实现 east'); process.exit(1); }

  const txt = await readFile(TXT_PATH, 'utf-8');
  const allLines = txt.split('\n');
  const scenario = JSON.parse(await readFile(JSON_PATH, 'utf-8'));

  console.log(`🔧 重做东部: ${PLAN_EAST.length} 个地点 scene`);
  const newScenes: Record<string, unknown>[] = [];
  for (const plan of PLAN_EAST) {
    const src = allLines.slice(plan.lineStart - 1, plan.lineEnd).join('\n');
    process.stdout.write(`  [${plan.id}] ${plan.name} (原文${src.length}字)... `);
    try {
      const scene = await genScene(plan, allLines);
      newScenes.push(scene);
      const desc = (scene['description'] as string ?? '').length;
      const hints = (scene['hints'] as unknown[] ?? []).length;
      const checks = (scene['expectedChecks'] as unknown[] ?? []).length;
      console.log(`✓ desc ${desc}字 · hints ${hints} · checks ${checks}`);
    } catch (e) {
      console.log(`❌ ${(e as Error).message}`);
    }
    await new Promise(r => setTimeout(r, 800));
  }

  // 替换: 把原来的 scene_dreamlands_east 换成新的 6 个地点 scene
  const scenes = scenario.scenes as Record<string, unknown>[];
  const idx = scenes.findIndex(s => s['id'] === 'scene_dreamlands_east');
  if (idx === -1) {
    console.error('❌ 找不到 scene_dreamlands_east');
    process.exit(1);
  }
  // scene_intro 的出口本来指向 scene_dreamlands_east，改指向 scene_monastery
  const intro = scenes.find(s => s['id'] === 'scene_intro');
  if (intro && Array.isArray(intro['exits'])) {
    for (const ex of intro['exits'] as Array<Record<string, unknown>>) {
      if (ex['toScene'] === 'scene_dreamlands_east') ex['toScene'] = 'scene_monastery';
    }
  }
  scenes.splice(idx, 1, ...newScenes);
  scenario.scenes = scenes;

  await writeFile(JSON_PATH, JSON.stringify(scenario, null, 2), 'utf-8');
  console.log(`\n✅ 写入 ${JSON_PATH}`);
  console.log(`   东部 1 scene → ${newScenes.length} scene · 总 scene 数 ${scenes.length}`);
}

main().catch(e => { console.error('❌', e instanceof Error ? e.stack ?? e.message : String(e)); process.exit(1); });
