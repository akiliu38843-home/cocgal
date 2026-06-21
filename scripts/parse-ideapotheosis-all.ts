// parse-ideapotheosis-all.ts
//
// 全章节"按▼地点分片"解析器 —— 覆盖 Ideapotheosis 除东部以外的所有章节
// 跑法:
//   npm run parse:idea-all -- kingsport   (■03 金斯波特)
//   npm run parse:idea-all -- west        (■04 幻梦境西部)
//   npm run parse:idea-all -- factory     (■05 工厂[B])
//   npm run parse:idea-all -- kadath      (■06 伊夏拉/卡达斯)
//   npm run parse:idea-all -- endings     (■07 结局)
//   npm run parse:idea-all -- all         (全部依次跑)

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

interface PlanItem {
  id: string;
  name: string;
  lineStart: number;
  lineEnd: number;
  exits: Array<{ toScene: string; condition: string }>;
  note: string;
}

// ── 系统提示（所有章节通用）─────────────────────────────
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

skill key(小写英文): spot_hidden/listen/library_use/psychology/occult/medicine/first_aid/persuade/fast_talk/natural_world/navigate/track/language_other/dream_lore/dream/biology/english/riding/anthropology/history/cthulhu_mythos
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
  scene['id'] = plan.id;
  scene['name'] = plan.name;
  scene['exits'] = plan.exits;
  if (Array.isArray(scene['sanityTriggers'])) {
    for (const t of scene['sanityTriggers'] as Array<Record<string, unknown>>) {
      t['lossOnSuccess'] = parseDie(t['lossOnSuccess']);
    }
  }
  return scene;
}

// ══════════════════════════════════════════════════════
// ■03 金斯波特（9个地点）
// ══════════════════════════════════════════════════════
const PLAN_KINGSPORT: PlanItem[] = [
  {
    id: 'scene_kingsport_arrival', name: '抵达金斯波特',
    lineStart: 1197, lineEnd: 1291,
    exits: [
      { toScene: 'scene_aislinn_study', condition: '在艾希琳书斋中查阅书籍' },
      { toScene: 'scene_north_lighthouse', condition: '前往北点灯塔' },
      { toScene: 'scene_history_museum', condition: '前往金斯波特历史协会博物馆' },
    ],
    note: '穿过时间钟表来到清醒世界的金斯波特。艾希琳·德·玛里尼在此迎接调查员。她是精神科医生兼魔女，持有时间钟表、往来幻梦境与清醒世界。她介绍金斯波特各调查地点（书斋/北点灯塔/历史协会博物馆/Curious&Gift/公理会医院），可陪同调查。',
  },
  {
    id: 'scene_aislinn_study', name: '艾希琳的书斋',
    lineStart: 1292, lineEnd: 1356,
    exits: [
      { toScene: 'scene_north_lighthouse', condition: '前往北点灯塔调查回忆' },
      { toScene: 'scene_history_museum', condition: '前往历史协会博物馆' },
    ],
    note: '西区豪华宅邸的书斋，满是书籍与未完稿。<图书馆>/<侦查>可找到关于神明、梦境、卡达斯的资料。可找到关于奈亚拉托提普附身人类的记述。艾希琳可以提供信息与协助。',
  },
  {
    id: 'scene_seeds_harvest', name: 'Seeds Harvest',
    lineStart: 1357, lineEnd: 1391,
    exits: [
      { toScene: 'scene_north_lighthouse', condition: '前往北点灯塔' },
      { toScene: 'scene_fog_house', condition: '前往雾中怪屋调查' },
    ],
    note: '南岸餐厅。艾希琳请客吃饭的地方。在这里与艾希琳交谈可获得关于金斯波特居民、魔女社群和幻梦境研究的信息。也可能在此遭遇其他奇异的金斯波特居民。',
  },
  {
    id: 'scene_north_lighthouse', name: '北点灯塔',
    lineStart: 1392, lineEnd: 1426,
    exits: [
      { toScene: 'scene_aislinn_study', condition: '返回艾希琳书斋' },
      { toScene: 'scene_history_museum', condition: '前往历史协会博物馆' },
    ],
    note: '俯瞰大海的灯塔。艾希琳提到这里可以帮助调查员找回记忆。<灵感>/<心理学>/<梦>检定在此有特殊效果——能触及被吞噬的恐惧记忆，理解自身处境，可能引发与奈亚拉托提普附身相关的启示。SAN检定触发点。',
  },
  {
    id: 'scene_artist_street', name: '艺术家街道',
    lineStart: 1427, lineEnd: 1456,
    exits: [
      { toScene: 'scene_fog_house', condition: '循线前往雾中怪屋' },
      { toScene: 'scene_history_museum', condition: '前往历史协会博物馆' },
    ],
    note: '金斯波特的艺术家聚集街道，有异样氛围。可接触当地艺术家和奇怪的作品。画作/雕塑中隐藏着关于梦境与神明的隐喻。<侦查>/<艺术>可发现线索指向雾中怪屋。',
  },
  {
    id: 'scene_history_museum', name: '金斯波特历史协会博物馆',
    lineStart: 1457, lineEnd: 1504,
    exits: [
      { toScene: 'scene_curious_gift', condition: '前往Curious&Gift购买道具' },
      { toScene: 'scene_fog_house', condition: '循线索前往雾中怪屋' },
    ],
    note: '历史协会博物馆。<图书馆>/<历史>可找到关于金斯波特异教徒历史、梦境神明崇拜记录。可能找到关于BAKU/貘作为神话存在的文献。艾希琳推荐必去地点。',
  },
  {
    id: 'scene_curious_gift', name: 'Curious & Gift',
    lineStart: 1505, lineEnd: 1522,
    exits: [
      { toScene: 'scene_hospital', condition: '前往公理会医院恢复状态' },
      { toScene: 'scene_fog_house', condition: '前往雾中怪屋调查' },
    ],
    note: '出售魔法道具的神秘小店。可购买特殊道具（详见模组道具列表）。店主知道一些关于幻梦境和梦境神明的秘闻。艾希琳推荐必去地点。',
  },
  {
    id: 'scene_hospital', name: '公理会医院',
    lineStart: 1523, lineEnd: 1533,
    exits: [
      { toScene: 'scene_fog_house', condition: '状态恢复后前往雾中怪屋' },
    ],
    note: '可在此恢复HP和SAN（治疗用，有检定）。也可能遇到其他被幻梦境卷入的人。短暂的休憩之所。',
  },
  {
    id: 'scene_fog_house', name: '雾中怪屋',
    lineStart: 1534, lineEnd: 1618,
    exits: [
      { toScene: 'scene_west_zak', condition: '循怪屋的门返回幻梦境西部（扎克）' },
    ],
    note: '金斯波特郊区被浓雾笼罩的奇怪房屋。内部有关于梦境世界与貘的关键线索——可能包含调查员进入貘腹部(工厂)的方法，以及关于奈亚拉托提普附身和驱逐方法的暗示。重要的情报集中点。有SAN检定触发。通向幻梦境西部的出口。',
  },
];

// ══════════════════════════════════════════════════════
// ■04 幻梦境西部（6个地点）
// ══════════════════════════════════════════════════════
const PLAN_WEST: PlanItem[] = [
  {
    id: 'scene_west_zak', name: '扎克',
    lineStart: 1619, lineEnd: 1683,
    exits: [
      { toScene: 'scene_west_yenon', condition: '乘船前往延农' },
      { toScene: 'scene_west_cathuria', condition: '前往卡瑟里亚' },
    ],
    note: '幻梦境西部的城市。南海边的贸易港口城市，有帆船。可打听关于幻梦境西部地理、传说的信息。存在关于纳格河和卡瑟里亚的传言——人们讳莫如深。可能遇到西部的梦境居民和独特NPC。',
  },
  {
    id: 'scene_west_yenon', name: '延农',
    lineStart: 1684, lineEnd: 1740,
    exits: [
      { toScene: 'scene_west_cathuria', condition: '跟随线索前往卡瑟里亚' },
      { toScene: 'scene_west_ussas', condition: '前往乌撒' },
    ],
    note: '西部的古老城市。有关于幻梦境西部历史的深层知识。这里的居民对"外来者"很敏感。可能有神明（奈亚拉托提普）踪迹相关的隐秘信息。<说服>/<心理学>可获取深层信息。',
  },
  {
    id: 'scene_west_cathuria', name: '卡瑟里亚',
    lineStart: 1741, lineEnd: 1845,
    exits: [
      { toScene: 'scene_west_oukranides', condition: '沿奥卡诺兹河离开' },
      { toScene: 'scene_west_dylath_leen', condition: '前往狄拉斯-琳' },
    ],
    note: '关键地点。纳格河的源头，传说中的希望之地。喝下纳格河水可能引发不同结局分支（CHILDHOOD/DREAM）。河边有洞中兽等危险（END-D2）。<灵感>检定决定命运走向。此处有关于BAKU本质和驱逐方法的深刻揭示。SAN检定触发点。',
  },
  {
    id: 'scene_west_ussas', name: '乌撒',
    lineStart: 1846, lineEnd: 1927,
    exits: [
      { toScene: 'scene_west_cathuria', condition: '前往卡瑟里亚' },
      { toScene: 'scene_west_oukranides', condition: '前往奥卡诺兹河' },
    ],
    note: '西部的海港城市，与幻梦境深处连结。这里的商人和旅行者带来外界的消息。可能获得关于卡达斯和幻梦境最深处的传言与地图信息。',
  },
  {
    id: 'scene_west_oukranides', name: '奥卡诺兹河',
    lineStart: 1928, lineEnd: 1959,
    exits: [
      { toScene: 'scene_west_dylath_leen', condition: '沿河顺流前往狄拉斯-琳' },
    ],
    note: '连接西部各地的大河，途中的休憩与过渡地带。河上有渡船，可以思考和整理情报。可能在此遇到关于幻梦境西部地理的最终线索，以及前往工厂内部(狄拉斯-琳)的指引。',
  },
  {
    id: 'scene_west_dylath_leen', name: '狄拉斯-琳',
    lineStart: 1960, lineEnd: 1987,
    exits: [
      { toScene: 'scene_factory_nose', condition: '进入貘的身体——工厂内部' },
    ],
    note: '西部出口。阴暗的港口城市，有来自未知地方的黑色帆船。这里是进入貘腹内部（工厂）的入口。氛围压迫，居民有某种秘密。这座城市本身就与BAKU/貘的身体结构有关联。通向工厂[B]的最终出口。',
  },
];

// ══════════════════════════════════════════════════════
// ■05 工厂[B]（6个地点）
// ══════════════════════════════════════════════════════
const PLAN_FACTORY: PlanItem[] = [
  {
    id: 'scene_factory_nose', name: '鼻部生产线',
    lineStart: 1988, lineEnd: 2033,
    exits: [
      { toScene: 'scene_factory_tail', condition: '深入工厂前往尾部生产线' },
      { toScene: 'scene_factory_body', condition: '进入体部生产线' },
    ],
    note: '工厂[B]入口——貘的鼻部。调查员在繁星照耀下的工厂中醒来，携带着幻梦境的装备。鼻部生产线：生产线机器运作着不明物质，气味诡异。可调查机器、工厂结构、了解这里究竟是什么。这是貘的身体内部，制造"吞噬噩梦"的产物。',
  },
  {
    id: 'scene_factory_tail', name: '尾部生产线',
    lineStart: 2034, lineEnd: 2048,
    exits: [
      { toScene: 'scene_factory_body', condition: '前往体部生产线' },
      { toScene: 'scene_factory_nose', condition: '返回鼻部' },
    ],
    note: '貘的尾部区域。比较短小的区域，存在特定的机械装置或工人，提示这座工厂是活着的生物的一部分。<神话>/<博物学>可理解这里的生物学意义。',
  },
  {
    id: 'scene_factory_body', name: '体部生产线',
    lineStart: 2049, lineEnd: 2066,
    exits: [
      { toScene: 'scene_factory_legs', condition: '前往腿部生产线' },
      { toScene: 'scene_factory_head', condition: '直接前往头部' },
    ],
    note: '貘的体部中心。生产规模最大，运作着核心的噩梦处理流程。调查员能感受到整个工厂是有意识的生命体。有关于BAKU本质和其吞噬噩梦机制的揭示性线索。',
  },
  {
    id: 'scene_factory_legs', name: '腿部生产线',
    lineStart: 2067, lineEnd: 2081,
    exits: [
      { toScene: 'scene_factory_head', condition: '通过腿部到达头部' },
    ],
    note: '貘的腿部区域，工厂的支撑结构。这里有关于工厂如何移动、如何进入人类梦境的线索。结构相对简单但有隐藏的要道通向头部。',
  },
  {
    id: 'scene_factory_head', name: '头部生产线',
    lineStart: 2082, lineEnd: 2137,
    exits: [
      { toScene: 'scene_factory_secret', condition: '发现隐藏的机密室' },
    ],
    note: '貘的头部——工厂的控制核心。这里有最密集的机械和运作，也是调查员理解BAKU本质的关键。可能遭遇工厂的"管理者"或幻象。有重要的SAN检定触发。能找到机密室的入口。含驱逐BAKU方法的线索揭示。',
  },
  {
    id: 'scene_factory_secret', name: '机密室',
    lineStart: 2138, lineEnd: 2181,
    exits: [
      { toScene: 'scene_isharla', condition: '掌握真相，前往幻梦境深处的伊夏拉' },
    ],
    note: '工厂最深处的机密室。存放着关于BAKU真实身份和调查员被附身全貌的核心档案。驱逐BAKU/与BAKU融合的具体方法在此揭示。这是离开工厂通向卡达斯之路的出口——前往幻梦境最深处的伊夏拉港口。',
  },
];

// ══════════════════════════════════════════════════════
// ■06 卡达斯（2个地点）
// ══════════════════════════════════════════════════════
const PLAN_KADATH: PlanItem[] = [
  {
    id: 'scene_isharla', name: '伊夏拉',
    lineStart: 2182, lineEnd: 2282,
    exits: [
      { toScene: 'scene_kadath', condition: '登上黄昏帆船前往卡达斯高原' },
    ],
    note: '幻梦境最深处、冷漠时代的港口城市。异样的居民，月兽曾统治此地。调查员需要弄清进入卡达斯的方法（可能需要月兽的船）。这里有关于卡达斯和诸神的最终情报。有关于调查员选择（驱逐BAKU/融合/逃离）的最终暗示。SAN检定触发。',
  },
  {
    id: 'scene_kadath', name: '卡达斯',
    lineStart: 2283, lineEnd: 2381,
    exits: [
      { toScene: 'scene_end_endroll', condition: '驱逐了BAKU，选择回到清醒世界' },
      { toScene: 'scene_end_dream', condition: '驱逐了BAKU，选择留在幻梦境' },
      { toScene: 'scene_end_free', condition: '驱逐了BAKU，选择前往平行世界' },
      { toScene: 'scene_end_baku', condition: '与BAKU融为一体' },
      { toScene: 'scene_end_akumu', condition: '未能抵达真相，陷入噩梦' },
    ],
    note: '终点——冷冽的高原要塞，诸神之所在。调查员在此面对BAKU本质和自身命运的最终抉择。极寒、广阔、孤独的空间。诸神的真面目在此揭示。玩家的所有选择在此收束，决定进入哪个结局分支。高强度SAN检定。这是整个旅程的终焉。',
  },
];

// ══════════════════════════════════════════════════════
// ■07 结局（7条路线）
// ══════════════════════════════════════════════════════
const PLAN_ENDINGS: PlanItem[] = [
  {
    id: 'scene_end_akumu', name: 'END-A：恶梦（AKUMU）',
    lineStart: 2382, lineEnd: 2395,
    exits: [],
    note: '【条件】未能抵达关于貘的真相，或HP/SAN归零。调查员意识扩大稀释，人类的噩梦——奈亚拉托提普——从梦境中显现。撕卡结局。意象：永久的扩大感、意识溶解、迷失自我。',
  },
  {
    id: 'scene_end_baku', name: 'END-B：貘（BAKU）',
    lineStart: 2396, lineEnd: 2409,
    exits: [],
    note: '【条件】与貘融为一体。调查员成为"某物"——有牛尾/斑驳身体/象鼻/虎肢。张嘴吞下邪恶的梦境与现实。只是一只貘。撕卡结局。意象：模糊的动物意象、身份消解、吞噬。',
  },
  {
    id: 'scene_end_childhood', name: 'END-C：童年（CHILDHOOD）',
    lineStart: 2410, lineEnd: 2421,
    exits: [],
    note: '【条件】在卡瑟里亚喝下纳格河水，<灵感>失败或未检定。调查员身体融化，失去人类轮廓，回归诞生前的原形质，化为光粒融入卡瑟里亚的空气。撕卡结局。意象：液体/流动/融化/光粒/河水声。',
  },
  {
    id: 'scene_end_dream', name: 'END-D：梦境生活（DREAM）',
    lineStart: 2422, lineEnd: 2452,
    exits: [],
    note: '【条件D1】卡瑟里亚喝水+<灵感>成功+选择幻梦境生活；或驱除BAKU+选择幻梦境生活。调查员选择留在幻梦境生活，但回清醒世界的手段突然断绝（赫尔墨斯失踪）。可作为幻梦境调查员继续使用。【条件D2】喝水+<灵感>成功，但被洞中兽杀死。调查员成为负面情感本身，最终溶解绝望中。撕卡。',
  },
  {
    id: 'scene_end_endroll', name: 'END-E：片尾曲（END ROLL）',
    lineStart: 2453, lineEnd: 2473,
    exits: [],
    note: '【条件】驱逐了BAKU，选择回到清醒世界。调查员醒来在医院，据说是卷入了工厂爆炸事故。调查员奇迹般无伤，获得了工厂的赔偿金。从今往后，梦境记得你。无论何时都在未知的卡达斯。生还结局——最完整的好结局。',
  },
  {
    id: 'scene_end_free', name: 'END-F：自由（FREE）',
    lineStart: 2474, lineEnd: 2492,
    exits: [],
    note: '【条件】驱逐了BAKU，选择前往平行世界。调查员抵达期望的地方，那里存在应有的事物与人。失去了一些，得到了一些。一切记忆化作梦境散开。你是自由的。PL可自行决定撕卡或继续。',
  },
];

// ══════════════════════════════════════════════════════
// 章节配置
// ══════════════════════════════════════════════════════
interface ChapterConfig {
  key: string;
  plan: PlanItem[];
  replaceId: string; // JSON 中要替换的旧 scene id
}

const CHAPTERS: ChapterConfig[] = [
  { key: 'kingsport', plan: PLAN_KINGSPORT, replaceId: 'scene_kingsport' },
  { key: 'west',      plan: PLAN_WEST,      replaceId: 'scene_dreamlands_west' },
  { key: 'factory',   plan: PLAN_FACTORY,   replaceId: 'scene_factory_b' },
  { key: 'kadath',    plan: PLAN_KADATH,    replaceId: 'scene_kadath_approach' },
  { key: 'endings',   plan: PLAN_ENDINGS,   replaceId: 'scene_ending' },
];

// ══════════════════════════════════════════════════════
// 主流程
// ══════════════════════════════════════════════════════
async function runChapter(cfg: ChapterConfig, allLines: string[], scenario: Record<string, unknown>) {
  const scenes = scenario['scenes'] as Record<string, unknown>[];
  console.log(`\n🗺  章节 [${cfg.key}]: ${cfg.plan.length} 个地点 → 替换 ${cfg.replaceId}`);

  const newScenes: Record<string, unknown>[] = [];
  for (const plan of cfg.plan) {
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
      console.error((e as Error).stack);
    }
    await new Promise(r => setTimeout(r, 800));
  }

  const idx = scenes.findIndex(s => s['id'] === cfg.replaceId);
  if (idx === -1) {
    console.error(`  ⚠️  找不到 ${cfg.replaceId}，跳过`);
    return;
  }
  scenes.splice(idx, 1, ...newScenes);
  console.log(`  ✅ ${cfg.replaceId} → ${newScenes.length} 个 scene，总 scene 数 ${scenes.length}`);
}

async function main() {
  const which = process.argv[2] ?? 'all';
  const txt = await readFile(TXT_PATH, 'utf-8');
  const allLines = txt.split('\n');
  const scenario = JSON.parse(await readFile(JSON_PATH, 'utf-8'));

  const targets = which === 'all'
    ? CHAPTERS
    : CHAPTERS.filter(c => c.key === which);

  if (targets.length === 0) {
    console.error(`❌ 未知章节 "${which}"，可选: ${CHAPTERS.map(c => c.key).join(' / ')} / all`);
    process.exit(1);
  }

  for (const cfg of targets) {
    await runChapter(cfg, allLines, scenario);
  }

  await writeFile(JSON_PATH, JSON.stringify(scenario, null, 2), 'utf-8');
  console.log(`\n✅ 写入 ${JSON_PATH}`);
  console.log(`   总 scene 数 ${(scenario['scenes'] as unknown[]).length}`);
}

main().catch(e => { console.error('❌', e instanceof Error ? e.stack ?? e.message : String(e)); process.exit(1); });
