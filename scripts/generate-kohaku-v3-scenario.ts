// generate-kohaku-v3-scenario.ts
//
// 把 v3 的 annotations + expansions + dialogues + endings 注入到 kohaku.v2.scenario.json,
// 输出 kohaku.v3.scenario.json (与 v2 同构, 但 narrate/inSceneActions/endings 由 v3 metadata 填).
//
// 跑完后用现有的 build:test 路径就能产 WebGAL start.txt.

import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(__dirname, '..');
const KOHAKU_DIR = join(PROJECT_ROOT, '.test-scenarios/csc-kohaku');

const SEG_ZERO_MARKER = '调查员醒来时';

interface Annotation {
  tags: string[];
  check?: string;
  flag?: string;
  enemy?: string;
  enemyDataRef?: string;
  expandKey?: string;
  dialogueKey?: string;
  speaker?: string;
  reason?: string;
}

interface ExpandEntry {
  kind: 'A' | 'B' | 'C' | 'D';
  paragraphs?: string[];
  buttonLabel?: string;
  successParas?: string[];
  failParas?: string[];
  buttons?: Array<{ label: string; successParas: string[] }>;
  distractor?: { label: string; resultParas: string[] };
}

interface DialogueLine {
  speaker: string;
  text?: string;
  verbatimFromIdx?: string;
  stripPrefix?: string;
}

interface Chapter {
  title: string;
  sceneId: string | null;
  range: string;
}

interface EndingDef {
  id: string;
  priority?: number;
  name: string;
  type: 'bad' | 'happy' | 'normal';
  triggerExpr: string;
  outro: string[];
  footStamp?: string;
}

interface Scene {
  id: string;
  name: string;
  description: string;
  originalText?: string;
  inSceneActions?: Array<{ label: string; resultNarrate: string; sets?: Record<string, boolean | number | string> }>;
  exits?: Array<{ toScene: string; condition: string; requires?: Record<string, boolean | number | string>; sets?: Record<string, boolean | number | string> }>;
  [k: string]: unknown;
}

interface Scenario {
  scenes: Scene[];
  endings?: Array<Record<string, unknown>>;
  [k: string]: unknown;
}

async function loadSegments(): Promise<string[]> {
  const raw = await readFile(join(KOHAKU_DIR, 'kohaku.zh.txt'), 'utf-8');
  const lines = raw.split(/\r?\n/);
  const blocks: string[] = [];
  let buf: string[] = [];
  for (const line of lines) {
    if (line.trim() === '') {
      if (buf.length > 0) { blocks.push(buf.join('\n').trim()); buf = []; }
    } else { buf.push(line); }
  }
  if (buf.length > 0) blocks.push(buf.join('\n').trim());
  const filtered = blocks.filter((b) => !/^【.+】\s*$/.test(b) && !/^-{3,}$/.test(b));
  const z = filtered.findIndex((b) => b.includes(SEG_ZERO_MARKER));
  return z < 0 ? filtered : filtered.slice(z);
}

function parseRange(r: string): [number, number] {
  const [a, b] = r.split('-').map((x) => parseInt(x, 10));
  return [a, b];
}

function transformVerbatim(text: string): string {
  // 用户规则: "调查员" → "林夏"
  return text.replace(/调查员/g, '林夏');
}

// 手工改编的玩家向叙事 —— 给原作里几乎全是 KP 指令、无法靠 annotation 自动改编的场景.
// 这些场景的 v2 originalText 是「如果调查员…就跳到」这类主持人手册原文, 直接给玩家看是 bug.
// 按原作机制改写成第二人称沉浸叙事 (具体分支结果由 exits/flags + ending router 决定, 这里只铺场).
const MANUAL_NARRATE: Record<string, string> = {
  scene_president_office:
    '总裁室的门在身后合拢。房间尽头，川上瑞己缓缓转过身——\n\n' +
    '那已经不再是一张人脸。皮肤下有东西在游动，鳞片顺着脖颈一路爬上下颌，他的瞳孔竖成一道细缝。\n\n' +
    '「你来得太晚了。」他的声音里混着嘶嘶的气音，「不过没关系——教团等这一天，已经很久了。」\n\n' +
    '系统监察室的密码就藏在这间屋子里。但要拿到它，你必须先面对眼前这头正在褪去人形的东西。',
  scene_roof_path:
    '你选择了屋顶。\n\n' +
    '直升机停在五十层的停机坪上，旋翼在夜风里轻轻晃动——如果伊藤还活着、还愿意信你，他能开走它。这是你们唯一的退路。\n\n' +
    '可那东西不会放你们走。它会撕开每一扇门追上来。总得有人挡在它面前，哪怕只换来几十秒。\n\n' +
    '系统监察室的自爆装置一旦启动，倒计时六十秒——刚好够你冲上屋顶。\n\n' +
    '你深吸一口气，握紧了手里的东西。',
  scene_first_floor_path:
    '你选择了一楼。\n\n' +
    '电梯门合拢的瞬间，井道里钻出蛇来——一条，两条，缠上你的脚踝。你只能死死撑住，等电梯落到底。\n\n' +
    '一楼大厅在爆炸的余波里震颤，身后的蛇群随着建筑的崩塌一同消失。\n\n' +
    '可大门之外，是整条街的丧尸，它们已经闻到了活人的气味。\n\n' +
    '你想起手里那包死之粉——撒在自己身上，它们就会把你当成同类。这是你走出这扇门唯一的办法。',
  scene_sample_vault:
    '这个房间冷得刺骨，温度计停在 -20℃。\n\n' +
    '四壁的架子上排满了样本。你在层层冰霜之间仔细翻找，终于摸到两只小瓶，里面是暗红色的液体。\n\n' +
    '瓶身上贴着标签——一只写着「伊藤敦」，另一只，写着你自己的名字。',
};

// 清洗残留的 KP 原文痕迹 (给没进 MANUAL_NARRATE 的场景兜底). 只删「绝对是主持人向」的结构:
//   数值卡头 ＜蛇人＞马勒乌斯 p104 / 单独的 SAN 检查·骰子记法 / 页码 pNNN /
//   "如果调查员…跳到…" 跳转指令 / 伊藤承伤注 / KP 兜底注 / "＜技能＞成功的话," 检定话术
function sanitizeKeeperText(text: string): string {
  let t = text;
  t = t.replace(/＜[^＞\n]+＞[^\n]*?p\d{2,4}/g, '');     // 数值卡头 + 页码
  t = t.replace(/\bp\d{2,4}\b/g, '');                    // 残留页码
  t = t.replace(/[^。！？\n]*?如果(调查员|林夏)[^。！？\n]*?跳到[^。！？\n]*?[。！？]?/g, ''); // 跳转指令
  t = t.replace(/（?伊藤(本回合)?(必须)?承受?\s*\d*\s*回?合?[^）。\n]*）?/g, '');  // 承伤注
  t = t.replace(/（[^）\n]*?KP\s*兜底[^）\n]*?）/g, '');   // (是 KP 兜底)
  t = t.replace(/[^。！？\n]*?是\s*KP\s*兜底[^。！？\n]*?[。！？]?/g, '');
  t = t.replace(/＜[^＞\n]+＞\s*成功的话，?/g, '');         // "＜目星＞成功的话，" → 删话术前缀
  t = t.replace(/^[ \t]*SAN\s*值?\s*检[查定][ \t]*$/gm, ''); // 单独的 SAN 检定行
  t = t.replace(/^[ \t]*\d+\s*\/\s*\d*[dD]?\d+[ \t]*$/gm, ''); // 单独的骰子记法行 0/1D6
  t = t.replace(/\n{3,}/g, '\n\n').replace(/[ \t]+\n/g, '\n').trim(); // 收拢空白
  return t;
}

// ─── 主合并逻辑 ──────────────────────────────────
async function main() {
  const segments = await loadSegments();
  const annotationsRaw = JSON.parse(await readFile(join(KOHAKU_DIR, 'annotations.json'), 'utf-8'));
  const annotations: Record<string, Annotation> = annotationsRaw.annotations;
  const chapters: Chapter[] = annotationsRaw.chapters;
  const expansions: Record<string, ExpandEntry> = JSON.parse(await readFile(join(KOHAKU_DIR, 'expansions.json'), 'utf-8')).expansions;
  const dialogues: Record<string, { lines: DialogueLine[] }> = JSON.parse(await readFile(join(KOHAKU_DIR, 'dialogues.json'), 'utf-8')).dialogues;
  const endingsRaw = JSON.parse(await readFile(join(KOHAKU_DIR, 'endings.json'), 'utf-8'));
  const endings: EndingDef[] = endingsRaw.endings;
  const enemyDefs: Record<string, unknown> = JSON.parse(await readFile(join(KOHAKU_DIR, 'enemies.json'), 'utf-8')).enemies;
  const ENEMY_KEYS = new Set(Object.keys(enemyDefs));

  const v2: Scenario = JSON.parse(await readFile(join(KOHAKU_DIR, 'kohaku.v2.scenario.json'), 'utf-8'));
  console.log(`📖 v2: ${v2.scenes.length} 场景 · ${segments.length} 源段 · ${Object.keys(annotations).length} 标注`);

  const renderedDialogues = new Set<string>();

  // 每个 scene id 收集 narrate / inSceneActions
  const sceneNarrate = new Map<string, string[]>();
  const sceneInScene = new Map<string, Array<{ label: string; resultNarrate: string; sets?: Record<string, boolean | number | string> }>>();

  for (const ch of chapters) {
    if (!ch.sceneId) continue;
    const [start, end] = parseRange(ch.range);
    const lines = sceneNarrate.get(ch.sceneId) ?? [];

    for (let i = start; i <= end; i++) {
      const idx = String(i).padStart(3, '0');
      const ann = annotations[idx];
      if (!ann) continue;
      if (ann.tags.includes('d')) continue;
      const raw = segments[i] ?? '';

      // 优先级: ec dialogue > eb explore > expand A/D > verbatim > combat/check/flag
      if (ann.tags.includes('ec') && ann.dialogueKey) {
        if (renderedDialogues.has(ann.dialogueKey)) continue;
        renderedDialogues.add(ann.dialogueKey);
        const dlg = dialogues[ann.dialogueKey];
        if (dlg) {
          for (const l of dlg.lines) {
            let text = l.text;
            if (!text && l.verbatimFromIdx) {
              const sIdx = parseInt(l.verbatimFromIdx, 10);
              text = segments[sIdx];
              if (l.stripPrefix && text?.startsWith(l.stripPrefix)) text = text.slice(l.stripPrefix.length).trim();
              if (text) text = transformVerbatim(text);
            }
            if (text) lines.push(`${l.speaker}:${text}`);
          }
        }
        continue;
      }

      if (ann.expandKey && (ann.tags.includes('ea') || ann.tags.includes('ed'))) {
        const exp = expansions[ann.expandKey];
        if (exp?.paragraphs) lines.push(...exp.paragraphs);
        continue;
      }

      if (ann.expandKey && ann.tags.includes('eb')) {
        const exp = expansions[ann.expandKey];
        if (!exp) continue;
        if (exp.buttons && exp.buttons.length > 0) {
          for (const btn of exp.buttons) {
            sceneInScene.set(ch.sceneId, [
              ...(sceneInScene.get(ch.sceneId) ?? []),
              {
                label: btn.label,
                resultNarrate: btn.successParas.join(' '),
                ...(ann.flag ? { sets: parseFlagSets(ann.flag) } : {}),
              },
            ]);
          }
        } else if (exp.buttonLabel && exp.successParas) {
          const sets = ann.flag ? parseFlagSets(ann.flag) : undefined;
          sceneInScene.set(ch.sceneId, [
            ...(sceneInScene.get(ch.sceneId) ?? []),
            { label: exp.buttonLabel, resultNarrate: exp.successParas.join(' '), ...(sets ? { sets } : {}) },
          ]);
          if (exp.distractor) {
            sceneInScene.set(ch.sceneId, [
              ...(sceneInScene.get(ch.sceneId) ?? []),
              { label: exp.distractor.label, resultNarrate: exp.distractor.resultParas.join(' ') },
            ]);
          }
        }
        continue;
      }

      if (ann.tags.includes('v')) {
        if (raw) lines.push(transformVerbatim(raw));
        continue;
      }

      // combat / check / flag 不带 verbatim 时, 只 setVar (narrate 留给场景的主线)
      if (ann.tags.includes('c') && (ann.enemy || ann.enemyDataRef)) {
        // 战斗段不重复 narrate (已在前面战斗 narrate 处理), 跳过
        continue;
      }
    }

    sceneNarrate.set(ch.sceneId, lines);
  }

  // ── 折叠战斗段 → mandatoryEvents ──────────────────
  // 一个场景里同一敌人的多段战斗 = 一场仗（按首段顺序排）。
  // 只接受 enemies.json 精确匹配的 enemyId；对不上的（混合波 / 剧情桥段）跳过并打日志，不静默丢。
  interface CombatEvent { kind: 'combat'; skill: string; narrate: string; enemyId: string }
  // 按类别生成开场白（原文首段是数值卡，不能直接用）
  const combatIntro = (name: string, category: string): string => {
    if (category === 'human') return `${name}挡住了去路，朝你逼近——战斗无法避免。`;
    if (category === 'deity') return `${name}缓缓转向你。空气仿佛凝固，理智在尖叫着后退。`;
    return `${name}从阴影里扑了出来！`; // monster 等
  };
  const sceneCombat = new Map<string, CombatEvent[]>();
  const skippedRefs = new Set<string>(); // 按 场景:敌人(原因) 去重，避免连续多段刷屏
  for (const ch of chapters) {
    if (!ch.sceneId) continue;
    const [start, end] = parseRange(ch.range);
    const firstSeg = new Map<string, number>(); // enemyId → 首段 index
    for (let i = start; i <= end; i++) {
      const a = annotations[String(i).padStart(3, '0')];
      if (!a || !a.tags.includes('c')) continue;
      const ref = a.enemy ?? a.enemyDataRef;
      if (!ref) continue;
      if (!ENEMY_KEYS.has(ref)) { skippedRefs.add(`${ch.sceneId}:${ref}(未知)`); continue; }
      const def = enemyDefs[ref] as { name?: string; category?: string };
      if (def.category === 'ally') { skippedRefs.add(`${ch.sceneId}:${ref}(盟友非敌人)`); continue; }
      if (!firstSeg.has(ref)) firstSeg.set(ref, i);
    }
    if (firstSeg.size === 0) continue;
    const evs: CombatEvent[] = [...firstSeg.entries()]
      .sort((x, y) => x[1] - y[1])
      .map(([enemyId]) => {
        const def = enemyDefs[enemyId] as { name?: string; category?: string };
        return {
          kind: 'combat' as const,
          skill: '', // 留空 = 引擎自动选技能（有枪用枪，否则斗殴）
          enemyId,
          narrate: combatIntro(def.name ?? enemyId, def.category ?? 'monster'),
        };
      });
    sceneCombat.set(ch.sceneId, evs);
  }
  const totalFights = [...sceneCombat.values()].reduce((n, e) => n + e.length, 0);
  console.log(`⚔️  ${totalFights} 场战斗注入 ${sceneCombat.size} 个场景`);
  if (skippedRefs.size) console.log(`⚠️  跳过 ${skippedRefs.size} 类战斗引用: ${[...skippedRefs].join(', ')}`);

  // 把 sceneNarrate 写入对应 v2 scene
  let updated = 0;
  for (const scene of v2.scenes) {
    const lines = sceneNarrate.get(scene.id);
    if (lines && lines.length > 0) {
      const v3Text = lines.join('\n\n');
      scene.description = v3Text;
      // builder 的 pickPlaceholderNarrate 优先用 originalText, 必须同时覆盖
      scene.originalText = v3Text;
      updated++;
    }
    const inSceneActions = sceneInScene.get(scene.id);
    if (inSceneActions && inSceneActions.length > 0) {
      // 合并已有 (例如 v2 已经手写过的) + v3
      scene.inSceneActions = [...(scene.inSceneActions ?? []), ...inSceneActions];
    }
    const combatEvents = sceneCombat.get(scene.id);
    if (combatEvents && combatEvents.length > 0) {
      const existing = (scene.mandatoryEvents as CombatEvent[] | undefined) ?? [];
      scene.mandatoryEvents = [...existing, ...combatEvents];
    }
  }
  console.log(`✏️  ${updated} 场景的 description 被 v3 narrate 覆盖`);

  // 终洗：手工改编覆盖 + KP 原文清洗（修复"跑团原文泄漏给玩家"的 bug）
  let overridden = 0;
  let cleaned = 0;
  for (const scene of v2.scenes) {
    const manual = MANUAL_NARRATE[scene.id];
    if (manual) {
      scene.description = manual;
      scene.originalText = manual;
      overridden++;
    } else {
      const before = (scene.originalText ?? scene.description ?? '') as string;
      const after = sanitizeKeeperText(before);
      if (after !== before) {
        scene.description = after;
        scene.originalText = after;
        cleaned++;
      }
    }
  }
  console.log(`🧹 ${overridden} 场景手工改编覆盖 · ${cleaned} 场景清洗 KP 原文`);

  // 更新 endings (替换 v2.endings)
  v2.endings = endings.map((e) => ({
    id: e.id,
    name: e.name,
    narrate: e.outro,
    conditionExpr: e.triggerExpr === 'true' ? '' : e.triggerExpr,
  }));
  console.log(`🎯 ${endings.length} 结局已注入`);

  const outPath = join(KOHAKU_DIR, 'kohaku.v3.scenario.json');
  await writeFile(outPath, JSON.stringify(v2, null, 2), 'utf-8');
  console.log(`✅ 写入 ${outPath}`);
  console.log(`\n下一步: npm run build:test .test-scenarios/csc-kohaku/kohaku.v3.scenario.json`);
}

function parseFlagSets(spec: string): Record<string, boolean> {
  // "hasGun=true" / "hasGun,hasDoctrine" → {hasGun:true, hasDoctrine:true}
  const sets: Record<string, boolean> = {};
  for (const part of spec.split(/[,\s]+/)) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    if (trimmed.includes('=')) {
      const [k, v] = trimmed.split('=');
      sets[k.trim()] = v.trim() === 'true';
    } else if (/^[a-zA-Z_]\w*$/.test(trimmed)) {
      sets[trimmed] = true;
    }
  }
  return sets;
}

await main().catch((e: unknown) => {
  console.error('❌', e instanceof Error ? e.stack ?? e.message : String(e));
  process.exit(1);
});
