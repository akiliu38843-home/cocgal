// Scenario 数据模型 —— "AI 当 Keeper 跑的剧本"的结构化定义
//
// 设计原则:
// - 给 LLM 的是"作者意图"，不是"硬编流程"
//   场景里包含: 描述 / 暗示给 LLM 的提示 / 期望可能触发的检定 / 分支条件
// - LLM 看到这些后自己叙事；引擎只校验状态变化（jumpScene / setFlag 等是否合法）
// - 不强求作者写得多详细 —— LLM 能补足合理的细节

import type { Difficulty } from './rules.js';

// ─── 检定预设（场景里可能触发的） ────────────────────

export interface CheckDef {
  /** 技能 key，如 "spot_hidden" / "listen" / "library_use" / "psychology" */
  skill: string;
  /** 默认难度 —— LLM 可根据玩家描述上下浮动 */
  difficulty: Difficulty;
  /** 这次检定的语义：要找什么 / 看什么 / 听什么 */
  reason: string;
  /** 成功时触发的 flag 改变 / 跳转（可选 —— 给 LLM 做参考）*/
  onSuccess?: {
    setFlags?: Record<string, boolean | number | string>;
    jumpScene?: string;
    revealText?: string;  // 给玩家看的成功后线索文本
  };
  /** 失败时（可选）*/
  onFailure?: {
    setFlags?: Record<string, boolean | number | string>;
    jumpScene?: string;
    revealText?: string;
  };
}

// ─── 作者预写的探索动作（V3：探索意义化） ────────────

/**
 * 作者在 scenario JSON 里手写的探索按钮。
 *
 * 点选后玩家看 resultNarrate 一段, 然后:
 *   - sets 里的 flag 自动 setVar (后续场景的 exit.requires / ending.conditionExpr 用得上)
 *   - 跳回探索子菜单 (hub-spoke 模式) 或 hub (单层模式)
 *
 * 例: 仓库的"翻箱子":
 *   { label: '翻箱子', resultNarrate: '...你在角落找到一把手枪.', sets: { hasGun: true } }
 *
 * label ≤ 14 字 (builder 会自动截断, 但作者最好自控).
 * resultNarrate 一段完整旁白, builder 用 splitIntoPages 自动分页.
 */
export interface InSceneActionDef {
  label: string;
  resultNarrate: string;
  /** 点选后自动 set 的 flag */
  sets?: Record<string, boolean | number | string>;
}

// ─── 心智耗损触发（场景里的恐怖刺激）─────────────────

export interface SanityTrigger {
  /** 触发条件，自由文本给 LLM 参考 */
  trigger: string;
  /** 心智检定参数（"X/YdZ" 格式）*/
  lossOnSuccess: number;
  /** "1d4" / "1d6" 等记法，或固定数字 */
  lossOnFailureRoll: string | number;
  /** 触发时给玩家看的提示 */
  description?: string;
}

// ─── NPC 定义 ───────────────────────────────────────

export interface NpcDef {
  id: string;
  name: string;
  /** 给 LLM 的人设 prompt */
  persona: string;
  /** 初始态度 -100~100，默认 0 */
  initialAttitude?: number;
  /** 已知信息（NPC 可能说出来的话题列表）*/
  knowledge?: { topic: string; willing: 'always' | 'if_friendly' | 'if_check'; content: string }[];
  /** 立绘资源 ID（V0 用文件名）*/
  portraitId?: string;
}

// ─── 场景定义 ───────────────────────────────────────

export interface Scene {
  /** 场景唯一 ID */
  id: string;
  /** 场景名 (UI 展示用) */
  name: string;
  /** 给 LLM 的场景背景描述 */
  description: string;
  /**
   * V1: 此场景对应的原作完整段落 (parser 切段时保留, 不再压缩).
   *
   * 跟 description 的区别:
   *   - description: 2-4 句压缩摘要, 给 LLM 看建立场景认知
   *   - originalText: 原作 800-2000 字完整段落, 给 LLM 在 enterScene 时
   *     做"忠实改编"参考, 让 narrate 贴近原作具体情节
   *
   * 不在 V0 路径上的 scenario (手写本) 可以省略, builder 自动 fallback 用 description.
   */
  originalText?: string;
  /**
   * V1: 此场景必须发生的强制事件 (战斗 / 检定), 不放进可选 4 个行动里.
   * builder 自动把这些塞进 main narrate 而非 in-scene action.
   *
   * 例: { kind: 'combat', skill: 'brawl', narrate: '走廊尽头扑上来一只...' }
   */
  mandatoryEvents?: MandatoryEvent[];
  /** 作者埋的暗示 (给 LLM 看, 不直接给玩家) */
  hints?: string[];
  /** 此场景里 NPC 列表（id 引用 scenario.npcs）*/
  npcs?: string[];
  /** 可能触发的检定（给 LLM 参考；LLM 也可以临时定其他检定）*/
  expectedChecks?: CheckDef[];
  /** 心智耗损触发点 */
  sanityTriggers?: SanityTrigger[];
  /**
   * 从这个场景能跳到哪些场景（白名单 —— LLM 不能擅自跳到不在这里的场景）.
   *
   * V2 (branching L2):
   *   - requires: 这个 exit 只有 flags 满足时才显示给玩家. 例: `{ hasKey: true }` 只在拿到钥匙后才能"开锁"
   *   - sets:     玩家走这个 exit 时设置 flag. 例: `{ choseToFight: true }` 让后续场景知道玩家选了硬刚
   */
  exits?: {
    toScene: string;
    condition: string;
    requires?: Record<string, boolean | number | string>;
    sets?: Record<string, boolean | number | string>;
  }[];
  /**
   * V3 (探索意义化): 作者预写的"探索动作", 玩家点选后看 resultNarrate + 自动 set flag.
   * builder 渲染 hub-spoke 2 层菜单时, 这些会出现在 "· 探索这里 ·" 子菜单.
   *
   * 跟 exits 的区别:
   *   - exits: 推进剧情 / 离开本场景
   *   - inSceneActions: 留在场景里探索 / 拿道具 / 触发 SAN, 走完循环回探索菜单
   *
   * sets 让"探索 = 拿钥匙 / 拿资料"成立 (原作里几乎所有关键 flag 都来自房间探索).
   * 一次性 (oneShot): 点过的探索按钮在子菜单里 disabled, 不让玩家无限循环看废话.
   */
  inSceneActions?: InSceneActionDef[];
  /** 进入此场景前必须满足的 flags（用于引擎校验）*/
  requiredFlags?: Record<string, boolean | number | string>;
  /** 此场景的 BGM / 背景图（资源 ID） */
  bgm?: string;
  background?: string;
  /** 场景氛围 —— 给 builder 选默认 BGM 用 */
  mood?: SceneMood;
}

/**
 * V1: 此场景必须发生的强制事件 (战斗 / 检定 / 心智冲击).
 *
 * 跟 expectedChecks 的区别:
 *   - expectedChecks: LLM 可能在 in-scene action 里建议的检定 (玩家选了才发生)
 *   - mandatoryEvents: builder 强制塞进 main narrate (玩家无法跳过)
 *
 * 用于"原作明确说战斗必然发生"的场景 (例: 琥珀の牢 在総裁室必须打 boss).
 */
export type MandatoryEvent =
  | { kind: 'combat'; skill: string; narrate: string; enemyId?: string; onSuccess?: string; onFailure?: string; damageOnFailure?: string }
  | { kind: 'check'; skill: string; difficulty?: 'normal' | 'hard' | 'extreme'; narrate: string }
  | { kind: 'sanity'; trigger: string; lossOnSuccess: number; lossOnFailureRoll: string };

/** 场景氛围分类，决定默认 BGM */
export type SceneMood =
  | 'calm'        // 开场 / 平和 / 探索初期
  | 'mystery'     // 谜团 / 调查 / 线索
  | 'tension'     // 紧张 / 监视 / 即将出事
  | 'horror'      // 直面恐怖 / 心智冲击
  | 'climax'      // 高潮 / 战斗 / 仪式
  | 'ending';     // 结局 / 余韵

// ─── 整本剧本 ───────────────────────────────────────

export interface Scenario {
  /** 剧本唯一 ID */
  id: string;
  /** 标题 */
  title: string;
  /** 作者（可选，作者可放署名）*/
  author?: string;
  /** 设定背景（年代 / 地点 / 风格）*/
  setting: string;
  /** 给 LLM 看的剧本"作者意图"概述 */
  authorNotes?: string;
  /**
   * 给 LLM 看的"整体叙事风格指南"——基调 / 视角 / 意象 / 恐怖强度。
   * 决定 AI 用什么"嗓音"主持整本，让叙事气质对齐原作而非套通用模板。
   */
  styleGuide?: string;
  /** 起点场景 ID */
  startSceneId: string;
  /** 所有场景 */
  scenes: Scene[];
  /** 所有 NPC */
  npcs: NpcDef[];
  /**
   * V2 (branching L2): 起始 flag 状态.
   * 整本游戏开始时设到 WebGAL setVar, 后续场景的 exit.requires 用这些做条件.
   * 例: `{ hasKey: false, choseToTrust: false, sawEvidence: 0 }`
   */
  initialFlags?: Record<string, boolean | number | string>;
  /**
   * V2 (endings L2-L3): 多结局定义.
   *
   * 玩家走完最后一个场景, terminalExit 跳到 ending_router, router 按顺序检查每个
   * ending 的 conditionExpr (WebGAL -when= 表达式), **第一个匹配的 ending 触发**.
   *
   * 至少一个 ending 必须是 fallback (无 conditionExpr) 兜底, 否则 router 可能跳空.
   *
   * 不传时 builder 自动生成 2 个默认 ending (好结局 / 普通结局).
   */
  endings?: EndingDef[];
  /** Scenario 文件的 schema version（未来兼容用）*/
  schemaVersion: 1;
}

/**
 * V2 (endings L2-L3): 结局定义.
 *
 * id 用 kebab-case (例: 'good_end' / 'true_end' / 'normal_end' / 'secret_end').
 * conditionExpr 是 WebGAL when 语法的字符串, 例:
 *   - `currentHp>=8 && currentSanity>=40`
 *   - `sawAllEvidence==true`
 *   - 不写或空串 = fallback (router 最后 fallthrough 跳到这)
 *
 * narrate 是 intro 多行卡内容 (每段一行, builder 用 | 拼接).
 */
export interface EndingDef {
  id: string;
  name: string;
  narrate: string[];
  conditionExpr?: string;
  /** 字色 (rgba), 不传按结局类型自动 — good/暖光, normal/灰烬, secret/暗紫, true/金 */
  fontColor?: string;
  /** 字号 small / medium / large, 默认 large */
  fontSize?: 'small' | 'medium' | 'large';
}
