// LlmAdapter —— 高层接口，外部代码只跟这个打交道
//
// 职责：
// 1. 解析 LLM JSON 输出成结构化 LlmAction
// 2. 提供 narrate / resolvePlayerAction / narrateCheckResult 等业务方法
// 3. 统一错误处理：JSON parse 失败 / 字段缺失 / 类型不对 都降级处理

import type { LlmProvider, ChatMessage } from './provider.js';
import type { Difficulty } from '../types/rules.js';
import {
  SYSTEM_PROMPT_NARRATOR,
  buildSceneContext,
  userTurnPrompt,
  checkResultPrompt,
  type BuildSceneContextParams,
} from './prompts.js';

// ─── SuggestedAction 类型 (suggestActions 输出) ──────

import type { Difficulty as DifficultyTy } from '../types/rules.js';

export type SuggestedAction =
  | { kind: 'simple'; label: string; resultNarrate: string; sanityCost?: SanityCostSpec; damageCost?: DamageCostSpec }
  | {
      kind: 'check';
      label: string;
      check: { skill: string; difficulty: DifficultyTy };
      successNarrate: string;
      failNarrate: string;
      sanityCost?: SanityCostSpec;
      damageCost?: DamageCostSpec;
    };

/** 心智耗损规格 "X/YdZ" 风格 (COC 7e) */
export interface SanityCostSpec {
  /** 通过 SAN check 时损失（固定数字）*/
  onSuccess: number;
  /** 失败时损失（"1d4" / "1d6" 等记法，或固定数字）*/
  onFailure: string | number;
}

/** HP 伤害规格 */
export interface DamageCostSpec {
  /** 通过 (e.g. 闪避成功) 时伤害（数字或骰子记法）*/
  onSuccess: string | number;
  /** 失败时伤害 */
  onFailure: string | number;
  /** 是否物理伤害（影响重伤判定）*/
  physical?: boolean;
}

function parseSuggestedAction(raw: unknown): SuggestedAction[] {
  if (typeof raw !== 'object' || raw === null) return [];
  const o = raw as Record<string, unknown>;
  if (typeof o['label'] !== 'string') return [];
  const label = o['label'] as string;

  // 解析可选 sanityCost / damageCost
  const sanityCost = parseSanityCost(o['sanityCost']);
  const damageCost = parseDamageCost(o['damageCost']);

  // 含 check 字段 → check 型
  const check = o['check'];
  if (
    typeof check === 'object' && check !== null &&
    typeof (check as Record<string, unknown>)['skill'] === 'string' &&
    typeof (check as Record<string, unknown>)['difficulty'] === 'string' &&
    ['normal', 'hard', 'extreme'].includes((check as Record<string, unknown>)['difficulty'] as string) &&
    typeof o['successNarrate'] === 'string' &&
    typeof o['failNarrate'] === 'string'
  ) {
    const action: SuggestedAction = {
      kind: 'check',
      label,
      check: {
        skill: (check as Record<string, unknown>)['skill'] as string,
        difficulty: (check as Record<string, unknown>)['difficulty'] as DifficultyTy,
      },
      successNarrate: o['successNarrate'] as string,
      failNarrate: o['failNarrate'] as string,
    };
    if (sanityCost) action.sanityCost = sanityCost;
    if (damageCost) action.damageCost = damageCost;
    return [action];
  }

  // 普通行动
  if (typeof o['resultNarrate'] === 'string') {
    const action: SuggestedAction = { kind: 'simple', label, resultNarrate: o['resultNarrate'] as string };
    if (sanityCost) action.sanityCost = sanityCost;
    if (damageCost) action.damageCost = damageCost;
    return [action];
  }
  return [];
}

function parseSanityCost(raw: unknown): SanityCostSpec | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const o = raw as Record<string, unknown>;
  if (typeof o['onSuccess'] !== 'number') return null;
  const onFail = o['onFailure'];
  if (typeof onFail !== 'string' && typeof onFail !== 'number') return null;
  return { onSuccess: o['onSuccess'] as number, onFailure: onFail };
}

function parseDamageCost(raw: unknown): DamageCostSpec | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const o = raw as Record<string, unknown>;
  const onSucc = o['onSuccess'];
  const onFail = o['onFailure'];
  if ((typeof onSucc !== 'string' && typeof onSucc !== 'number') ||
      (typeof onFail !== 'string' && typeof onFail !== 'number')) return null;
  const spec: DamageCostSpec = { onSuccess: onSucc, onFailure: onFail };
  if (typeof o['physical'] === 'boolean') spec.physical = o['physical'];
  return spec;
}

// ─── LlmAction 类型 ──────────────────────────────────

export type LlmAction =
  | { type: 'narrate'; text: string }
  | { type: 'dialogue'; text: string; speaker: string; expression?: string }
  | {
      type: 'request_check';
      text: string;
      skill: string;
      difficulty: Difficulty;
      rationale: string;
    }
  | { type: 'jump_scene'; text: string; toScene: string }
  | { type: 'set_flag'; text: string; flag: string; value: boolean | number | string };

// ─── 解析逻辑 ────────────────────────────────────────

/**
 * 把 LLM 输出（带可能的 markdown wrapper / 杂字符）解析成 LlmAction。
 * 解析失败时，降级为 narrate 包装整段原文。
 */
export function parseLlmAction(raw: string): LlmAction {
  // 剥 markdown code block
  const cleaned = raw
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```\s*$/, '')
    .trim();

  let obj: unknown;
  try {
    obj = JSON.parse(cleaned);
  } catch {
    // JSON 解析失败 → 降级 narrate
    return { type: 'narrate', text: raw };
  }

  if (typeof obj !== 'object' || obj === null) {
    return { type: 'narrate', text: raw };
  }

  const o = obj as Record<string, unknown>;
  const type = typeof o['type'] === 'string' ? (o['type'] as string) : '';
  const text = typeof o['text'] === 'string' ? (o['text'] as string) : '';

  switch (type) {
    case 'narrate':
      return { type: 'narrate', text };

    case 'dialogue': {
      const speaker =
        typeof o['speaker'] === 'string' ? (o['speaker'] as string) : '???';
      const action: LlmAction = { type: 'dialogue', text, speaker };
      if (typeof o['expression'] === 'string') {
        (action as { expression?: string }).expression = o['expression'] as string;
      }
      return action;
    }

    case 'request_check': {
      const skill = typeof o['skill'] === 'string' ? (o['skill'] as string) : 'unknown';
      const difficulty = (typeof o['difficulty'] === 'string' &&
      ['normal', 'hard', 'extreme'].includes(o['difficulty'] as string)
        ? (o['difficulty'] as Difficulty)
        : 'normal');
      const rationale =
        typeof o['rationale'] === 'string' ? (o['rationale'] as string) : '';
      return { type: 'request_check', text, skill, difficulty, rationale };
    }

    case 'jump_scene': {
      const toScene =
        typeof o['toScene'] === 'string' ? (o['toScene'] as string) : '';
      if (!toScene) {
        return { type: 'narrate', text };
      }
      return { type: 'jump_scene', text, toScene };
    }

    case 'set_flag': {
      const flag = typeof o['flag'] === 'string' ? (o['flag'] as string) : '';
      const value = o['value'];
      if (!flag || (typeof value !== 'boolean' && typeof value !== 'number' && typeof value !== 'string')) {
        return { type: 'narrate', text };
      }
      return { type: 'set_flag', text, flag, value };
    }

    default:
      return { type: 'narrate', text: text || raw };
  }
}

// ─── LlmAdapter 主类 ─────────────────────────────────

export interface LlmAdapterConfig {
  provider: LlmProvider;
  /** 每次调用的温度，默认 0.8 */
  temperature?: number;
  /** 历史消息上限，超过裁剪（防 prompt 膨胀）*/
  historyLimit?: number;
}

export class LlmAdapter {
  private provider: LlmProvider;
  private temperature: number;
  private historyLimit: number;
  private history: ChatMessage[] = [];

  constructor(cfg: LlmAdapterConfig) {
    this.provider = cfg.provider;
    this.temperature = cfg.temperature ?? 0.8;
    this.historyLimit = cfg.historyLimit ?? 20;
  }

  /** 重置对话历史（新场景开始时调用，避免 prompt 越积越长）*/
  resetHistory(): void {
    this.history = [];
  }

  /**
   * 进入新场景。
   *
   * - 第一次调用 (history 为空): 注入 system prompt + 场景上下文
   * - 后续调用 (history 已有): 不重置, 只追加"进入新场景 X"消息,
   *   让 LLM 看得到前面 scene 的对话流, 写出更连贯的叙事
   * - 想强制重置历史 (新 session): 先调 resetHistory()
   */
  async enterScene(
    sceneContextParams: BuildSceneContextParams,
  ): Promise<LlmAction> {
    const ctx = buildSceneContext(sceneContextParams);
    if (this.history.length === 0) {
      // 首次进场: 完整 system + user
      this.history = [
        { role: 'system', content: SYSTEM_PROMPT_NARRATOR },
        { role: 'user', content: `${ctx}\n\n请以场景描述开始 narrate 这个场景。按 system prompt 的 narrate 规则——进场首次叙述写完整、有画面感（200–500字），把氛围、可探索对象、在场 NPC 交代清楚。文本会自动分页，不要怕长。输出 JSON。` },
      ];
    } else {
      // 后续进场: 追加, 保持对话流; trim 防膨胀
      this.history.push({
        role: 'user',
        content: `[场景切换]\n${ctx}\n\n请以场景描述继续 narrate 这个新场景。注意 reflect 玩家之前的经历 / 选择 / 心智状态。按 system prompt 的 narrate 规则写完整的进场叙述（200–500字），文本会自动分页。输出 JSON。`,
      });
      this.trimHistory();
    }
    const res = await this.provider.chat(this.history, {
      temperature: this.temperature,
      jsonMode: true,
    });
    this.history.push({ role: 'assistant', content: res.content });
    return parseLlmAction(res.content);
  }

  /** 玩家输入一个行动 */
  async resolvePlayerAction(playerInput: string): Promise<LlmAction> {
    this.history.push({ role: 'user', content: userTurnPrompt(playerInput) });
    this.trimHistory();
    const res = await this.provider.chat(this.history, {
      temperature: this.temperature,
      jsonMode: true,
    });
    this.history.push({ role: 'assistant', content: res.content });
    return parseLlmAction(res.content);
  }

  /**
   * 让 LLM 基于当前 scene 给出 3-5 个"建议行动"+ 每个的结果叙事。
   * 用在"AI DM 提供选项"模式 —— 玩家不用自由输入。
   *
   * 输出包含:
   *   - label: 玩家看到的按钮文字（≤ 8 个字）
   *   - resultNarrate: 玩家点这个选项后看到的 AI 叙事
   *
   * 注意: 这些行动**不跳场景**, 都是当前 scene 内的探索 / 互动
   */
  async suggestActions(params: {
    sceneContext: string;
    count?: number;
  }): Promise<Array<SuggestedAction>> {
    const count = params.count ?? 4;
    const msg = `请基于上面那个场景, 生成最多 ${count} 个"玩家可能想做的小行动" + 结果叙事。

【取材铁律 · 最重要】
0. 每个行动**必须锚定到上文【本场景 KP 情报库】里的某个调查对象 / NPC / 线索, 或【本场景预设检定】里的某一项**。
   - resultNarrate / successNarrate **必须复述对应那条情报的真实内容**(保留作者写的细节: 物件、台词、设定), 不是你另写的新剧情。
   - failNarrate 可以是"没查清/被误导/错过", 但也不能引入情报库里不存在的新事物。
   - **严禁发明情报库里没有的物件、线索、NPC、事件、地点。** 这是改编不是创作。
   - 【预设检定】里的每一项都应尽量转成一个带 check 的行动(技能/难度照搬)。
   - 宁可**少给几个**行动(情报库里有几个可玩对象就给几个), 也**绝不编造**凑满 ${count} 个。情报库只够 2 个就只给 2 个。

【硬约束】
1. 行动**不能跳场景** —— 只在当前 scene 内的探索 / 观察 / 简短对话 / 尝试小动作
2. 行动 label ≤ 8 个汉字, 像 "查抽屉" / "看照片" / "撬抽屉"
3. **如果这个行动需要技能 / 运气 / 体能** (撬锁/侦查暗格/聆听细微声音/说服 NPC/快速躲避/识别异常) —— 加 check 字段：
   - skill: 用小写英文 (spot_hidden / listen / locksmith / psychology / persuade / sneak / climb / first_aid / occult / library_use / brawl / dodge ...)
   - difficulty: normal / hard / extreme
   - successNarrate: 检定成功后的叙事 (约 60–150字, 有画面感, 透露更多线索 / 揭示真相; 文本会自动分页, 不必怕长)
   - failNarrate: 检定失败后的叙事 (约 60–150字, 模糊 / 误导 / 错过线索 / 出小事故)
4. 如果是不需要技能的纯观察 / 闻气味 / 摸表面 —— 不加 check, 只用 resultNarrate（约 60–150字, 写出细节与氛围）
5. **永远不要在 narrate 里写"投出 X" / "你成功了" / "你失败了"** —— 引擎会丢骰子, 你只写叙事的 atmosphere
6. 带不带 check 由情报库决定: 凡对应【预设检定】或情报里写明"需要某技能"的, 就带 check; 纯看/闻/摸的就不带。不要为了凑数硬加或硬减 check。
7. **如果行动会接触恐怖元素**（看尸体 / 看挖空眼洞 / 触摸不该存在的纹路 / 听到不属于人类的声音 / 读禁书残页 / 闻腐肉味）—— 加 sanityCost 字段:
   - onSuccess: 通过 SAN check 时损失（数字，COC 惯例 0 或 1）
   - onFailure: 失败时损失（"1d2" / "1d4" / "1d6" 等记法）
   - 强度参考: 不寻常的细节 0/1d2 / 怪异污渍 0/1d3 / 尸体 0/1d4 / 怪物 1/1d6+ / Cthulhu 级 1d10/1d100
8. **如果行动有 HP 受伤风险**（搏斗 / 被击中 / 摔倒 / 烧伤 / 被锁链拖拽 / 触碰危险机关）—— 加 damageCost:
   - onSuccess: 闪避/dodge 成功时也可能小伤 (0 或 "1d2")
   - onFailure: 失败时伤害 ("1d3" 摔擦 / "1d4" 拳脚 / "1d6" 刀棍 / "1d8" 重击 / "1d10+" 致命)
   - physical: true (默认), 非物理 (毒气 / 火焰窒息) 设 false
9. **不要每个行动都加 cost** —— 4 个里 0-2 个有就够, 让代价有节制. cost 字段都是可选的, 大部分行动只用 resultNarrate

【输出 JSON schema】 (严格 JSON, 不带 markdown wrapper)
{
  "actions": [
    { "label": "看照片", "resultNarrate": "那两个被挖空的眼洞...",
      "sanityCost": { "onSuccess": 0, "onFailure": "1d2" } },
    { "label": "撬抽屉", "check": { "skill": "locksmith", "difficulty": "hard" },
      "successNarrate": "锁芯咔哒一声...", "failNarrate": "撬棒滑脱..." },
    { "label": "硬挡一刀", "check": { "skill": "fighting", "difficulty": "normal" },
      "successNarrate": "...", "failNarrate": "...",
      "damageCost": { "onSuccess": "1d3", "onFailure": "1d6", "physical": true } },
    ...
  ]
}`;

    this.history.push({ role: 'user', content: msg });
    this.trimHistory();
    const res = await this.provider.chat(this.history, {
      temperature: this.temperature,
      jsonMode: true,
    });
    this.history.push({ role: 'assistant', content: res.content });

    const cleaned = res.content
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```\s*$/, '')
      .trim();
    try {
      const parsed = JSON.parse(cleaned) as { actions?: unknown };
      if (!Array.isArray(parsed.actions)) return [];
      return parsed.actions.flatMap((raw: unknown) => parseSuggestedAction(raw)).slice(0, count);
    } catch {
      return [];
    }
  }

  /** 玩家做了一个选择 / 过渡，要 LLM 写过渡叙事（1-3 句） */
  async narrateTransition(params: {
    fromScene: string;
    toScene: string;
    choiceText: string;
  }): Promise<LlmAction> {
    this.history.push({
      role: 'user',
      content: `玩家做了选择："${params.choiceText}"。这个选择把他从场景 ${params.fromScene} 带向 ${params.toScene}。请用 1-3 句话写一段过渡叙事，描述他做出动作的瞬间到抵达新场景前的感受 / 视觉 / 声音。不要描述目标场景的内容（那是下一个 scene 的事）。**只输出 narrate type**——不要用 jump_scene，jumpLabel 由代码处理。`,
    });
    this.trimHistory();
    const res = await this.provider.chat(this.history, {
      temperature: this.temperature,
      jsonMode: true,
    });
    this.history.push({ role: 'assistant', content: res.content });
    const action = parseLlmAction(res.content);
    // 防御：LLM 偶尔返回 jump_scene type，强制降级为 narrate
    if (action.type !== 'narrate' && action.type !== 'dialogue') {
      return { type: 'narrate', text: action.text };
    }
    return action;
  }

  /** 检定刚出结果，请 LLM 叙事 */
  async narrateCheckResult(
    checkResult: import('../types/rules.js').CheckResult,
    context: { skill: string; intent: string },
  ): Promise<LlmAction> {
    this.history.push({
      role: 'user',
      content: checkResultPrompt(checkResult, context),
    });
    this.trimHistory();
    const res = await this.provider.chat(this.history, {
      temperature: this.temperature,
      jsonMode: true,
    });
    this.history.push({ role: 'assistant', content: res.content });
    return parseLlmAction(res.content);
  }

  /**
   * 记录玩家刚执行的行动 + 结果到对话历史。
   * 用于"同一场景多轮探索"：让随后的 suggestActions 知道已经做过什么，
   * 生成不重复的新行动，把单次探索延展成连续调查。
   */
  noteActionTaken(label: string, resultNarrate: string): void {
    this.history.push({
      role: 'user',
      content: `玩家刚刚执行了行动「${label}」。结果：${resultNarrate}\n请记住这一进展。接下来如果让你再生成行动，要基于已发生的剧情，给出**与已做过的不重复**的新探索方向。`,
    });
    this.trimHistory();
  }

  /** 取当前 history（用于 debug / 存档）*/
  getHistory(): ReadonlyArray<ChatMessage> {
    return this.history;
  }

  /** 修剪历史，保留 system + 最近 N 轮 */
  private trimHistory(): void {
    if (this.history.length <= this.historyLimit) return;
    const system = this.history.filter((m) => m.role === 'system');
    const recent = this.history.slice(-this.historyLimit);
    // 确保 system 在最前
    if (recent[0]?.role !== 'system' && system.length > 0) {
      this.history = [system[0]!, ...recent];
    } else {
      this.history = recent;
    }
  }
}
