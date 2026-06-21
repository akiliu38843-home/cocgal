// reparse-ideapotheosis-rich.ts
//
// 用"精解析"提示词重做压缩比 > 1.8x 的 scene，保留全部◎调查对象/检定揭示/NPC台词。
// 旧提示词: description 150-300字, hints 1-3句/条, 5-12条 → 严重损失调查细节。
// 新提示词: description 400-700字（提及所有可探索对象），hints 无条数上限，每条3-8句，逐◎对象展开。
//
// 跑法:
//   npm run reparse:idea-rich -- monastery        （单个）
//   npm run reparse:idea-rich -- all              （全部 15 个压缩严重的 scene）

import { readFile, writeFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { OpenAICompatibleProvider } from '../src/llm/openai-compatible.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(__dirname, '..');
const TXT_PATH = resolve(PROJECT_ROOT, '.test-scenarios/ideapotheosis/Ideapotheosis.txt');
const JSON_PATH = resolve(PROJECT_ROOT, 'src/scenarios/ideapotheosis.json');

const baseUrl = process.env['LLM_BASE_URL'];
const apiKey = process.env['LLM_API_KEY'];
const model = process.env['LLM_MODEL'] ?? 'deepseek-chat';
if (!baseUrl || !apiKey) { console.error('❌ 缺 LLM_BASE_URL / LLM_API_KEY'); process.exit(1); }
const provider = new OpenAICompatibleProvider({ baseUrl: baseUrl!, apiKey: apiKey!, model, timeoutMs: 300_000 });

async function llm(system: string, user: string): Promise<string> {
  const msgs = [{ role: 'system' as const, content: system }, { role: 'user' as const, content: user }];
  const resp = await provider.chat(msgs, { maxTokens: 12000, temperature: 0.2 });
  return resp.content.trim();
}
function stripJson(raw: string): string {
  return raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/i, '').trim();
}
function parseDie(v: unknown): number {
  if (typeof v === 'number') return Math.round(v);
  if (typeof v === 'string') { const m = v.match(/(\d+)/); return m ? parseInt(m[1], 10) : 0; }
  return 0;
}

// ── 精解析系统提示 ──────────────────────────────────────────
const RICH_SYSTEM = `你是 CoC TRPG 场景精解析器，处理《Ideapotheosis》(幻梦境模组)的【一个地点】。
把该地点的原文转换为结构化的 Scene JSON，要求**内容完整，不能遗漏任何调查点、检定结果、NPC台词或重要设定**。

== Scene JSON schema ==
{
  "id": "(用我给你的预定 id，原样输出)",
  "name": "(用我给你的预定 name，原样输出)",

  "description": "
    玩家进入场景时看到的叙事文字（400-700字，第二人称'你'）。
    必须包含：
    ① 场景的整体氛围与感官细节（视觉/听觉/气味）
    ② 所有【可探索的物件/区域/出入口】的简要外观（◎标注的每个对象都要提及）
    ③ 场景内能直接看到的NPC外貌与状态
    不写：检定结果、KP机密信息、具体数值。
  ",

  "hints": [
    "给AI KP看的详细素材。格式: [对象名/NPC名/设定名] 开头，每条3-8句，内容完整。
     必须为每个◎调查对象单独写一条，包含：
       - 外观/初始状态
       - 触发何种检定（技能名+难度）
       - 检定成功揭示的具体信息（verbatim或意译）
       - 检定失败的结果（如有）
     必须为每个■/---编号节的重要设定写一条。
     必须为每个关键NPC写一条，包含：外表、台词摘要（重要对话尽量verbatim）、能提供的信息。
     条数不限，15-35条均可，宁多勿少。宁可重复也不能遗漏。"
  ],

  "expectedChecks": [
    {
      "skill": "skill_key",
      "difficulty": "normal|hard|extreme",
      "reason": "玩家做什么动作/调查什么对象会触发",
      "onSuccess": { "revealText": "成功后揭示的具体信息（原文内容，不要概括）" },
      "onFailure": { "revealText": "失败后的描述（如有）" }
    }
  ],

  "sanityTriggers": [
    { "trigger": "触发场景描述", "lossOnSuccess": 0, "lossOnFailureRoll": "1d6" }
  ],

  "exits": "(用我给你的预定 exits，原样输出)"
}

== 技能 key（小写英文，不要用中文）==
spot_hidden / listen / library_use / psychology / occult / medicine / first_aid /
persuade / fast_talk / natural_world / navigate / track / language_other /
dream_lore / dream / biology / english / riding / anthropology / history /
cthulhu_mythos / idea / knowledge / art / locksmith / stealth / climb / jump

== 难度 ==
只能用: normal / hard / extreme

== 硬规则 ==
- lossOnSuccess 必须是整数（不是"1d10"字符串），不确定填 0
- hints 中不得省略任何◎调查对象
- 只输出严格 JSON，不要 markdown code block，不要任何解释`;

interface RichPlanItem {
  id: string;
  name: string;
  lineStart: number;
  lineEnd: number;
  note: string;
}

// ── 需要精解析的 scene 列表（压缩比 > 1.8x）────────────────
const RICH_PLANS: RichPlanItem[] = [
  // ■02 幻梦境东部
  {
    id: 'scene_monastery', name: '尤斯修道院',
    lineStart: 286, lineEnd: 473,
    note: '起点。调查员醒在BAKU圣堂中。有 ◎圣堂整体/◎祭坛/◎工作台/◎雕像/◎门 五个调查点。中世纪欧洲风修道士出现，称调查员为"BAKU的化身"，建议去塞勒菲斯见库拉涅斯王或尼西-瓦什见雅-沃，并赠行李（银戒指MP+50、幻梦境东部地图等）。包含■01梦之区域/■02梦为何物/■03BAKU神殿/■04BAKU姿态 四段背景设定。途中章节描述商队旅途氛围。',
  },
  {
    id: 'scene_celephais', name: '塞勒菲斯',
    lineStart: 474, lineEnd: 638,
    note: '玫瑰水晶之城。核心是七十的欢喜宫殿——卧病的库拉涅斯王。王讲述BAKU/做梦人/伦道夫·卡特/卡达斯，可带调查员去塞拉尼安。有 ◎玫瑰水晶之城（城市外观）/◎七十的欢喜宫殿（宫殿外观）/◎库拉涅斯王（NPC）/◎歌鸟市场/◎羊肉市场/◎宝石市场 等调查点。',
  },
  {
    id: 'scene_nirvash', name: '尼西-瓦什',
    lineStart: 639, lineEnd: 859,
    note: '雕刻家雅-沃之城。雅-沃曾将自己肖像创造为神明，能给"人类创造神明"的见解。有盖提克的店。可引出穆霍地区（咏唱接触奈亚拉托提普）。有大量◎调查点和■设定节，尤其是关于奈亚拉托提普的信息。这是全剧本原文最长的单个地点（5007字）。',
  },
  {
    id: 'scene_serannian', name: '塞拉尼安',
    lineStart: 860, lineEnd: 937,
    note: '云端空中之城，库拉涅斯王统治。核心是博物馆（一楼/二三楼），藏有了解调查员现状的线索。有◎博物馆一楼/◎博物馆二三楼 等调查点。',
  },
  {
    id: 'scene_hlanith', name: '海兰里斯',
    lineStart: 1046, lineEnd: 1197,
    note: '东部出口。"安静的讨论"酒馆找到信使神赫尔墨斯，他家有[时间钟表]通向清醒世界金斯波特。火神卡拉卡尔神殿。奥卡诺兹河可休息。赫尔墨斯点明调查员被巨大神明附身（奈亚拉托提普）。有◎城市/◎酒馆/◎赫尔墨斯/◎时间钟表/◎卡拉卡尔神殿/◎奥卡诺兹河 等调查点。',
  },
  // ■03 金斯波特
  {
    id: 'scene_kingsport_arrival', name: '抵达金斯波特',
    lineStart: 1197, lineEnd: 1291,
    note: '穿过时间钟表到清醒世界。艾希琳·德·玛里尼迎接调查员，介绍金斯波特和各调查地点（书斋/北点灯塔/历史协会博物馆/Curious&Gift/公理会医院）。◎艾希琳（NPC：精神科医生兼魔女，有时间钟表，讲述平行世界/BAKU/调查员现状等重要信息）。',
  },
  {
    id: 'scene_aislinn_study', name: '艾希琳的书斋',
    lineStart: 1292, lineEnd: 1356,
    note: '艾希琳西区豪华宅邸的书斋。满是书籍资料。◎书斋（<图书馆>/<侦查>检定），可找到关于神明、梦境、卡达斯的资料，以及关于奈亚拉托提普附身人类的文献。',
  },
  {
    id: 'scene_fog_house', name: '雾中怪屋',
    lineStart: 1534, lineEnd: 1618,
    note: '金斯波特郊区被浓雾笼罩的奇怪房屋。含进入貘腹内部（工厂）的方法，以及关于奈亚拉托提普附身和驱逐方法的暗示。重要的情报集中点，多个◎调查点，有SAN检定。通向幻梦境西部的出口。',
  },
  // ■04 幻梦境西部
  {
    id: 'scene_west_cathuria', name: '卡瑟里亚',
    lineStart: 1741, lineEnd: 1845,
    note: '纳格河源头，传说中的希望之地。喝下纳格河水触发结局分支（CHILDHOOD/DREAM）。河边有洞中兽等危险（END-D2）。<灵感>检定决定命运走向。有关于BAKU本质和驱逐方法的深刻揭示。多个◎调查点和■设定节，SAN检定触发点。',
  },
  {
    id: 'scene_west_ussas', name: '乌撒',
    lineStart: 1846, lineEnd: 1927,
    note: '西部海港城市。有商人和旅行者带来关于卡达斯/幻梦境深处的消息。有关于西部地理和前往卡达斯的情报。多个◎调查点和NPC。',
  },
  {
    id: 'scene_west_yenon', name: '延农',
    lineStart: 1684, lineEnd: 1740,
    note: '西部古老城市。居民对外来者敏感，有神明（奈亚拉托提普）踪迹的隐秘信息。<说服>/<心理学>可获取深层情报。有◎调查点和NPC。',
  },
  {
    id: 'scene_history_museum', name: '金斯波特历史协会博物馆',
    lineStart: 1457, lineEnd: 1504,
    note: '历史协会博物馆。<图书馆>/<历史>可找到关于金斯波特异教徒历史、梦境神明崇拜记录，以及关于BAKU/貘作为神话存在的文献。艾希琳推荐必去地点。',
  },
  // ■05 工厂[B]
  {
    id: 'scene_factory_head', name: '头部生产线',
    lineStart: 2082, lineEnd: 2137,
    note: '貘的头部——工厂控制核心。最密集的机械和运作，理解BAKU本质的关键地点。有工厂"管理者"或幻象。重要SAN检定触发。能找到机密室入口。含驱逐BAKU方法的线索揭示。多个◎调查点。',
  },
  {
    id: 'scene_factory_secret', name: '机密室',
    lineStart: 2138, lineEnd: 2181,
    note: '工厂最深处机密室。存放BAKU真实身份和调查员被附身全貌的核心档案。驱逐BAKU/与BAKU融合的具体方法在此揭示。通向卡达斯的出口。多个◎调查点。',
  },
  // ■06 卡达斯
  {
    id: 'scene_kadath', name: '卡达斯',
    lineStart: 2283, lineEnd: 2381,
    note: '冷冽的高原要塞，诸神之所在。调查员面对BAKU本质和自身命运的最终抉择。极寒、广阔、孤独。诸神真面目在此揭示。玩家所有选择在此收束，决定进入哪个结局分支。高强度SAN检定。有多个◎调查点和关键设定节。',
  },
];

const KEY_MAP: Record<string, string> = {
  'monastery': 'scene_monastery',
  'celephais': 'scene_celephais',
  'nirvash': 'scene_nirvash',
  'serannian': 'scene_serannian',
  'hlanith': 'scene_hlanith',
  'kingsport': 'scene_kingsport_arrival',
  'aislinn': 'scene_aislinn_study',
  'foghouse': 'scene_fog_house',
  'cathuria': 'scene_west_cathuria',
  'ussas': 'scene_west_ussas',
  'yenon': 'scene_west_yenon',
  'museum': 'scene_history_museum',
  'factoryhead': 'scene_factory_head',
  'factorysecret': 'scene_factory_secret',
  'kadath': 'scene_kadath',
};

async function genRichScene(
  plan: RichPlanItem,
  allLines: string[],
  existingScene: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const body = allLines.slice(plan.lineStart - 1, plan.lineEnd).join('\n');
  const existingExits = JSON.stringify(existingScene['exits'] ?? [], null, 0);
  const user = `【本地点预定 id】${plan.id}
【本地点预定 name】${plan.name}
【本地点定位与要点】${plan.note}
【本地点预定 exits（原样放入JSON）】${existingExits}

【地点原文（${body.length}字，请从中提取所有◎对象/■设定/NPC台词）】
${body}`;

  const raw = await llm(RICH_SYSTEM, user);
  const scene = JSON.parse(stripJson(raw)) as Record<string, unknown>;
  // 强制对齐 id/name/exits
  scene['id'] = plan.id;
  scene['name'] = plan.name;
  scene['exits'] = existingScene['exits'];
  // sanityTriggers 数字兜底
  if (Array.isArray(scene['sanityTriggers'])) {
    for (const t of scene['sanityTriggers'] as Array<Record<string, unknown>>) {
      t['lossOnSuccess'] = parseDie(t['lossOnSuccess']);
    }
  }
  return scene;
}

async function main() {
  const which = process.argv[2] ?? 'all';
  const txt = await readFile(TXT_PATH, 'utf-8');
  const allLines = txt.split('\n');
  const scenario = JSON.parse(await readFile(JSON_PATH, 'utf-8'));
  const scenes = scenario['scenes'] as Record<string, unknown>[];

  let targets: RichPlanItem[];
  if (which === 'all') {
    targets = RICH_PLANS;
  } else {
    const targetId = KEY_MAP[which] ?? which;
    targets = RICH_PLANS.filter(p => p.id === targetId);
    if (targets.length === 0) {
      const keys = Object.keys(KEY_MAP).join(' / ');
      console.error(`❌ 未知 scene "${which}"。可用缩写: ${keys} / all`);
      process.exit(1);
    }
  }

  console.log(`\n🔧 精解析 ${targets.length} 个 scene（压缩比 > 1.8x）\n`);

  for (const plan of targets) {
    const src = allLines.slice(plan.lineStart - 1, plan.lineEnd).join('\n');
    const existing = scenes.find(s => s['id'] === plan.id);
    if (!existing) {
      console.log(`  ⚠️  找不到 ${plan.id}，跳过`);
      continue;
    }
    const oldGameChars = ((existing['description'] as string ?? '').length
      + ((existing['hints'] as string[] ?? []).reduce((a: number, h: string) => a + h.length, 0)));

    process.stdout.write(`  [${plan.id}] ${plan.name} 原文${src.length}字 → 旧${oldGameChars}字... `);
    try {
      const newScene = await genRichScene(plan, allLines, existing);
      const newDesc = (newScene['description'] as string ?? '').length;
      const newHints = (newScene['hints'] as string[] ?? []).length;
      const newChecks = (newScene['expectedChecks'] as unknown[] ?? []).length;
      const newGameChars = newDesc + ((newScene['hints'] as string[] ?? []).reduce((a: number, h: string) => a + h.length, 0));
      const newRatio = src.length / newGameChars;

      const idx = scenes.findIndex(s => s['id'] === plan.id);
      scenes[idx] = newScene;
      console.log(`✓ 新${newGameChars}字 · desc${newDesc} · hints${newHints} · checks${newChecks} · 压缩比→${newRatio.toFixed(1)}x`);
    } catch (e) {
      console.log(`❌ ${(e as Error).message}`);
      console.error((e as Error).stack?.slice(0, 400));
    }
    await new Promise(r => setTimeout(r, 1000));
  }

  scenario['scenes'] = scenes;
  await writeFile(JSON_PATH, JSON.stringify(scenario, null, 2), 'utf-8');
  console.log(`\n✅ 写入 ${JSON_PATH}`);
}

main().catch(e => {
  console.error('❌', e instanceof Error ? e.stack ?? e.message : String(e));
  process.exit(1);
});
