// CLI: 把一个手写的 scenario JSON 直接 build 成 WebGAL game, 不走 LLM
//
// 用于:
//   - 手写完 kohaku.v2.scenario.json 后, 想立刻看 flag/分支/ending router 是否正确工作
//   - 跳过 gen:ai-game 的 LLM 调用 (省钱 + 省时)
//   - 用 scene.description (或 originalText 前 200 字) 作为占位 narrate, 玩起来不漂亮但能验证 routing
//
// 跑法: npm run build:test <scenario-path>
// 例:   npm run build:test .test-scenarios/csc-kohaku/kohaku.v2.scenario.json

import { readFile, writeFile, access, copyFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadScenarioFromJson } from '../src/engine/scenario-validator.js';
import { buildScenarioGame } from '../src/adapter/webgal-script-builder.js';
import { runCombat } from '../src/engine/combat-loop.js';
import { SeededRng } from '../src/engine/rng.js';
import { buildJourneyRecap } from '../src/adapter/build-journey-recap.js';
import type { EnemyDef } from '../src/types/combat.js';
import { updateWebGalConfig } from '../src/adapter/webgal-config.js';
import { installWebgalTheme } from '../src/adapter/install-theme.js';
import { installCharacterCard, buildCharacterCardData } from '../src/adapter/install-character-card.js';
// B 路: coc-ui 已搬进 WebGAL 内部组件, 不再外挂
// import { installCocUi } from '../src/adapter/install-coc-ui.js';
import { recomputeDerivedStats } from '../src/types/character.js';
import type { Character } from '../src/types/character.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(__dirname, '..');
const WEBGAL_SCENE_DIR = join(
  PROJECT_ROOT,
  'external/WebGAL/packages/webgal/public/game/scene',
);

const args = process.argv.slice(2);
if (args.length === 0) {
  console.error('用法: npm run build:test <scenario-path>');
  process.exit(1);
}

const scenarioPath = resolve(args[0]!);

async function backupIfNeeded(path: string): Promise<void> {
  const backup = `${path}.original`;
  try { await access(backup); } catch {
    try { await access(path); await copyFile(path, backup); }
    catch {}
  }
}

function makeDefaultChar(): Character {
  const c: Character = {
    id: 'test-char',
    name: '林夏',
    occupation: '记者',
    age: 28,
    gender: '女',
    luck: 40,
    attributes: {
      STR: 60, CON: 60, SIZ: 60, DEX: 60,
      APP: 60, INT: 80, POW: 60, EDU: 80,
    },
    maxHp: 0, currentHp: 0,
    maxMp: 0, currentMp: 0,
    maxSanity: 0, currentSanity: 0,
    movement: 0, dodge: 0, brawl: 0,
    skills: new Map([
      ['language_own', { key: 'language_own', name: '母语', base: 0, occupational: 80, personal: 0 }],
      ['spot_hidden',  { key: 'spot_hidden',  name: '侦查', base: 25, occupational: 40, personal: 0 }],
      ['library_use',  { key: 'library_use',  name: '图书馆使用', base: 20, occupational: 40, personal: 0 }],
      ['psychology',   { key: 'psychology',   name: '心理学', base: 10, occupational: 40, personal: 0 }],
      ['persuade',     { key: 'persuade',     name: '说服', base: 10, occupational: 40, personal: 0 }],
      ['listen',       { key: 'listen',       name: '聆听', base: 20, occupational: 25, personal: 0 }],
      ['brawl',        { key: 'brawl',        name: '格斗', base: 25, occupational: 35, personal: 0 }],
      // 剧本 initialFlag hasGun=true → 调查员持枪. 手枪 1D10, 让战斗对得起一个普通人 vs 怪物.
      ['firearms_handgun', { key: 'firearms_handgun', name: '手枪', base: 20, occupational: 35, personal: 0 }],
      ['dodge',        { key: 'dodge',        name: '闪避', base: 30, occupational: 0, personal: 0 }],
      ['first_aid',    { key: 'first_aid',    name: '急救', base: 30, occupational: 0, personal: 0 }],
      ['computer_use', { key: 'computer_use', name: '计算机使用', base: 5, occupational: 40, personal: 0 }],
    ]),
    inventory: [],
    conditions: [],
  };
  recomputeDerivedStats(c);
  c.currentHp = c.maxHp;
  c.currentMp = c.maxMp;
  c.currentSanity = c.maxSanity;
  return c;
}

const COMBAT_STATUS_ZH: Record<string, string> = {
  won: '胜利', fled: '逃脱', down: '倒下', timeout: '撑过',
};

/** 浅克隆角色（含独立 Map/数组），让预演不污染原 char。runCombat 只改标量/conditions。*/
function cloneChar(c: Character): Character {
  return {
    ...c,
    attributes: { ...c.attributes },
    skills: new Map(c.skills),
    conditions: [...c.conditions],
    inventory: [...c.inventory],
  };
}

/**
 * 预演一个场景里的所有 mandatoryEvent 战斗（按顺序、共享同一个 char）。
 * char 的 HP/SAN 被 runCombat 就地修改。
 *
 * 返回 { watch, skip, defeated }：
 *   - watch: 完整战报（开场白 + 逐回合掷骰徽章 + 结果），玩家选「观看战斗」走这条
 *   - skip:  开场白 + 结果（无逐回合），玩家选「跳过战斗」走这条
 *   - defeated: 是否有一场打到 status='down'（玩家倒下）→ 调用方据此触发 dead end。
 *     一旦倒下立即停止后续战斗（不让尸体继续空打）。
 *     注意：fled（逃离不可胜的敌人，如伊古）和 timeout（撑过/僵持）都不算战败。
 */
function prerollSceneCombat(
  scene: { id: string; mandatoryEvents?: Array<Record<string, unknown>> },
  enemies: Record<string, EnemyDef>,
  char: Character,
  rng: SeededRng,
): { watch: string[]; skip: string[]; defeated: boolean } {
  const watch: string[] = [];
  const skip: string[] = [];
  let defeated = false;
  for (const ev of scene.mandatoryEvents ?? []) {
    if (ev.kind !== 'combat') continue;
    const enemyId = ev.enemyId as string | undefined;
    if (!enemyId) continue;
    const enemyDef = enemies[enemyId];
    if (!enemyDef) { const m = `（缺敌人数据: ${enemyId}，跳过战斗）`; watch.push(m); skip.push(m); continue; }

    const opts = ev.skill ? { playerSkillOverride: ev.skill as string } : {};
    const outcome = runCombat(char, enemyDef, enemyId, rng, opts);

    // 开场白：两条路都看
    if (ev.narrate) { watch.push(ev.narrate as string); skip.push(ev.narrate as string); }
    // 逐回合战报：只在「观看」里。玩家攻击带 [技能 骰值/目标 结果] 徽章 → 掷骰动画；
    // 敌人攻击保持大白话（不出骰子，避免一场仗演 20 次）。
    for (const ca of outcome.actionLog) {
      if (ca.actorId === char.id) {
        watch.push(`[${ca.skillUsed} ${ca.roll}/${ca.target} ${ca.outcome}] ${ca.narrate}`);
      } else {
        watch.push(ca.narrate);
      }
    }
    // 结果：两条路都看
    const sanTail = outcome.playerSanityLost > 0 ? `，心智 -${outcome.playerSanityLost}` : '';
    const summary = `（${enemyDef.name} · ${COMBAT_STATUS_ZH[outcome.status] ?? outcome.status}　` +
      `HP ${char.currentHp}/${char.maxHp}${sanTail}）`;
    watch.push(summary); skip.push(summary);

    if (outcome.status === 'down') {
      defeated = true;
      const m = `${enemyDef.name}的最后一击将你掀翻在地。视野迅速变黑——你再也没能站起来。`;
      watch.push(m); skip.push(m);
      break; // 倒下后不再打后续敌人
    }
  }
  return { watch, skip, defeated };
}

async function main() {
  console.log(`📖 加载 scenario: ${scenarioPath}`);
  const json = await readFile(scenarioPath, 'utf-8');
  const loaded = loadScenarioFromJson(json);
  if (!loaded.ok) {
    console.error('❌ 校验失败:');
    loaded.issues.forEach((i) => console.error(`   ${i.path}: ${i.message}`));
    process.exit(1);
  }
  const scenario = loaded.scenario;
  console.log(`   《${scenario.title}》 · ${scenario.scenes.length} 场景 · ${scenario.endings?.length ?? 0} 结局\n`);

  const char = makeDefaultChar();
  console.log(`👤 测试角色: ${char.name} (${char.occupation}, HP ${char.maxHp}, 心智 ${char.maxSanity})\n`);

  // 加载敌人数据（与 scenario 文件同目录的 enemies.json；没有就跳过战斗预演）
  let enemies: Record<string, EnemyDef> = {};
  try {
    const enemiesRaw = await readFile(join(dirname(scenarioPath), 'enemies.json'), 'utf-8');
    enemies = (JSON.parse(enemiesRaw) as { enemies: Record<string, EnemyDef> }).enemies;
  } catch { /* 本剧本无战斗数据 */ }

  // 预演式战斗（固定种子 → 每次打包结果一致，可复现）。
  // 规则 (v1)：HP 场景间回满（调查员喘息/急救），理智持续累积——身体能包扎，恐怖不会忘。
  //   → 公平：不会被多场累计失血不公平耗死，金种子能完整演示全程。
  //   → 但单个场景里的战斗仍可能要你命（运气差 → HP 归零 → dead end）。
  // 战败 → currentHp 必为 0 → builder 的 jumpLabel:bad_end_dead -when=currentHp<=0 自动触发.
  // 用克隆角色预演，原 char 保持满血供开场卡 / character.json 用。
  const combatRng = new SeededRng(20260620);
  const perSceneCombat = new Map<string, { watch: string[]; skip: string[] }>();
  const perSceneEndState = new Map();
  let totalFights = 0;
  let runningSanity = char.currentSanity; // 跨场景累积
  let minSanity = char.currentSanity;     // 全程最低（给结局回顾页）
  let minHp = char.currentHp;
  let deadAt: string | null = null;
  for (const s of scenario.scenes) {
    const mandatoryEvents = (s as { mandatoryEvents?: Array<Record<string, unknown>> }).mandatoryEvents;
    const hasCombat = mandatoryEvents?.some((e) => e.kind === 'combat');
    if (hasCombat && !deadAt) {
      const cc = cloneChar(char);          // 本场景满血起手
      cc.currentSanity = runningSanity;     // 但理智从上场带过来
      const { watch, skip, defeated } = prerollSceneCombat({ id: s.id, mandatoryEvents: mandatoryEvents! }, enemies, cc, combatRng);
      runningSanity = cc.currentSanity;     // 更新累积理智
      minSanity = Math.min(minSanity, cc.currentSanity);
      minHp = Math.min(minHp, cc.currentHp);
      if (watch.length > 0) {
        perSceneCombat.set(s.id, { watch, skip });
        totalFights += mandatoryEvents!.filter((e) => e.kind === 'combat').length;
      }
      perSceneEndState.set(s.id, {
        currentHp: cc.currentHp, currentSanity: cc.currentSanity,
        maxHp: cc.maxHp, maxSanity: cc.maxSanity,
      });
      if (defeated) { deadAt = s.id; console.log(`💀 ${s.id}: 战斗失败 → dead end（HP 0）`); break; }
    } else {
      perSceneEndState.set(s.id, {
        currentHp: char.maxHp, currentSanity: runningSanity,
        maxHp: char.maxHp, maxSanity: char.maxSanity,
      });
    }
  }
  if (totalFights > 0) {
    const fate = deadAt ? `在 ${deadAt} 战死 → dead end` : `存活 · 终局理智 ${runningSanity}/${char.maxSanity}（HP 场景间回满）`;
    console.log(`⚔️  预演 ${totalFights} 场战斗 · ${fate}\n`);
  }

  // V3 探索动作: 用作者手写的 scene.inSceneActions.
  // 没写就不塞 -- builder 会走单层 choose 模式 (纯导航 hub 适合这样).
  const perSceneInScene = new Map<string, Array<{ label: string; resultNarrate: string; sets?: Record<string, boolean | number | string> }>>();
  for (const s of scenario.scenes) {
    const authored = s.inSceneActions;
    if (authored && authored.length > 0) {
      perSceneInScene.set(s.id, authored.map((a) => ({
        label: a.label,
        resultNarrate: a.resultNarrate,
        ...(a.sets ? { sets: a.sets } : {}),
      })));
    }
  }

  const built = buildScenarioGame(scenario, new Map(), new Map(), perSceneInScene, {
    character: char,
    terminalExit: { buttonLabel: '结束这段旅程', target: 'journey_recap' },
    perSceneEndState,
    perSceneCombat,
    useAiExplore: true,  // 探索菜单改为 cocAI: 指令，由 AI 实时生成行动
  });

  const configPath = join(WEBGAL_SCENE_DIR, '..', 'config.txt');
  await backupIfNeeded(configPath);
  await updateWebGalConfig(configPath, { gameName: scenario.title });

  // 结局回顾页：所有结局 / terminalExit 都 jumpLabel:journey_recap，必须生成这个落点，
  // 否则结局播完跳到不存在的 label → 游戏卡死在 "..."（Bug 修复）。
  // 探索回响：让"翻箱子/救人/读日记"等探索发现在结局文案里留下痕迹（按 flag 增减）。
  // 这些 flag 不改结局分类，只在回顾页增减一行 —— 探索因此次次算数。
  const exploreEpilogue: Array<{ flag: string; line: string }> = [
    { flag: 'savedHuman',       line: '生化实验室里你救下的那个人，终究没有变成那些东西。' },
    { flag: 'savedOfficer',     line: '你放走的那名职员活了下来——他会记得是谁开的门。' },
    { flag: 'knowsTruth',       line: '你读懂了琥珀之蛇教团的真相，这场灾难不再是一团迷雾。' },
    { flag: 'hasDiary',         line: '伊藤敦的日记一直在你口袋里，字里行间全是这座牢笼的秘密。' },
    { flag: 'hasAntidoteBlood', line: '你带出的两瓶抗体血清，成了某些人活下去的机会。' },
    { flag: 'hasAntivenom',     line: '那支抗蛇毒血清，让你在毒牙之间多撑了几分。' },
    { flag: 'hasVaccineData',   line: '你手里那份疫苗数据，比你的命更重。' },
    { flag: 'hasZVirusData',    line: '你抄下的病毒制法，是一把谁都不敢轻易握住的双刃剑。' },
  ];

  const journeyRecap = buildJourneyRecap({
    character: char,
    initial: { sanity: char.maxSanity, hp: char.maxHp },
    finalSanity: runningSanity,
    finalHp: char.maxHp, // HP 场景间回满，存活通关即满血
    minSanity,
    minHp,
    sanityLossAccum: char.maxSanity - runningSanity,
    hpLossAccum: char.maxHp - minHp,
    conditions: [...char.conditions],
    visitedSceneNames: scenario.scenes.map((s) => s.name),
    conditionalEpilogue: exploreEpilogue,
  });

  const startTxtPath = join(WEBGAL_SCENE_DIR, 'start.txt');
  await backupIfNeeded(startTxtPath);
  const fullContent = `${built.startTxt}\n\n${built.sceneFiles.get('scenes')}\n\n${journeyRecap}`;
  await writeFile(startTxtPath, fullContent, 'utf-8');
  console.log(`✏️  写入 ${startTxtPath}`);
  console.log(`   ${fullContent.length} 字符\n`);

  await installWebgalTheme(PROJECT_ROOT);
  await installCharacterCard(PROJECT_ROOT, buildCharacterCardData(char));
  // await installCocUi(PROJECT_ROOT);  // B 路

  console.log(`\n✅ 完成 · 跑 npm run build:dist 或 cd external/WebGAL && yarn build 看效果`);
}

await main().catch((e: unknown) => {
  console.error('❌ 异常:', e instanceof Error ? e.stack ?? e.message : String(e));
  process.exit(1);
});
