# 战斗系统实现规格 · ai-coc-keeper

> **本文档用途**：指导实现者（低模型/协作者）为本项目加入 COC 战斗系统。  
> **不要自行设计**，按本文档指定的类型/文件名/函数签名实现。有歧义先停下来问。

---

## 0. 前置：读这些文件再动手

实现前必须读懂以下文件，否则会冲突：

| 文件 | 要理解的内容 |
|---|---|
| `src/engine/skill-check.ts` | `rollCheck()` 签名、`CheckResult` 结构 |
| `src/engine/damage.ts` | `applyDamage()`、`DamageResult`、`hasCondition()` |
| `src/engine/dice.ts` | `rollDice(spec, rng)` 的格式与**限制**（见 §3.4.1，只支持单组骰） |
| `src/engine/rng.ts` | `Rng` 接口（`next()` + `rollInt()` 两个方法都必须实现）；测试用 `ScriptedRng` |
| `src/engine/sanity.ts` | `rollSanityCheck()` + `applySanityLoss()`，**SAN 损耗必须复用这两个，不准自己算** |
| `src/types/character.ts` | `Character`、`ConditionType`、`skillTotal()` |
| `src/types/scenario.ts` | `MandatoryEvent`（`kind: 'combat'` 分支的字段） |
| `src/engine/in-memory-narrative-state.ts` | `setFlag()` / `getFlag()` 接口 |
| `.test-scenarios/csc-kohaku/enemies.json` | 敌人数据格式（实现 EnemyDef 的参考样本） |

---

## 1. 要新建的文件清单

```
src/
  types/
    combat.ts          ← 所有战斗相关类型（新建）
  engine/
    combat-loop.ts     ← 战斗主循环逻辑（新建）
    combat-resolver.ts ← mandatoryEvent 'combat' → CombatOutcome 的适配层（新建）
tests/
  combat-loop.test.ts  ← 单元测试（新建）
```

**不要修改** `skill-check.ts`、`damage.ts`、`dice.ts`、`rng.ts`。  
**不要修改** `types/character.ts`、`types/scenario.ts`（已定义的类型不动）。

---

## 2. `src/types/combat.ts` — 类型定义

```typescript
// ─── 敌人定义（从 enemies.json 读入） ─────────────────────────

export interface EnemySkill {
  name: string;
  value: number;           // 技能值 (0-100)
  damage?: string;         // 伤害骰记法，如 "1D6" / "1D8+1+DB"
  trigger?: string;        // 特殊触发条件（纯文本备注，不影响逻辑）
}

export interface EnemyDef {
  name: string;
  category: 'human' | 'monster' | 'deity' | 'ally';
  sanLoss?: string;        // "X/YdZ" 格式，如 "0/1D8"
  attributes?: {
    STR?: number; CON?: number; SIZ?: number;
    DEX?: number; POW?: number; INT?: number;
    APP?: number; EDU?: number;
  };
  hp?: number;             // ⚠️ 可选！snake_1f 这类"撑 N 轮"敌人没有 hp 字段
  db?: string;             // 伤害加值骰，如 "+1D4" / "0" / "+2D6"
  mp?: number;
  skills: EnemySkill[];
  armor?: string | null;   // 纯文本说明，如 "鳞片 6 点" → 解析为数字
  armorValue?: number;     // 从 armor 字段解析出来的数字减伤值（实现时解析；条件型装甲为 null）
  drops?: string[];
  spawn?: string;          // 如 "1D3"（多只敌人时用）
  rounds?: number;         // 必须撑的固定轮数（snake_1f 类型，无 hp，撑过即算赢）
  notes?: string;
  sources?: string[];
}
// 注意：enemies.json 里 category === 'ally' 的条目（如 ito_atsushi）不是战斗对象，
// 不会进战斗循环。它放在 enemies.json 只是复用数值表结构。

// ─── 战斗参与者（战斗开始时创建，不直接修改 Character） ─────

export interface Combatant {
  kind: 'player' | 'enemy';
  /** 玩家角色时是 Character.id；敌人时是 enemies.json 的 key */
  id: string;
  name: string;
  currentHp: number;
  maxHp: number;
  /** 用于先攻排序的 DEX。
   *  玩家取 player.attributes.DEX；
   *  敌人取 enemyDef.attributes?.DEX，缺失时（如 snake_1f）默认 50。 */
  dex: number;
  /** 敌人定义（玩家侧为 null） */
  enemyDef: EnemyDef | null;
  /** 是否已倒下 */
  isDown: boolean;
}

// ─── 单回合行动记录 ────────────────────────────────────────────

export interface CombatAction {
  round: number;
  actorId: string;          // Combatant.id
  actorName: string;
  actionType: 'attack' | 'dodge' | 'flee';
  skillUsed: string;        // 技能名（中文，用于日志展示）
  roll: number;             // D100 投出的数字
  target: number;           // 技能值
  outcome: string;          // CheckOutcome 转中文
  damageRolled?: number;    // 本次造成伤害（打到对方的）
  damageReceived?: number;  // 本次承受伤害（对方打到自己的）
  newConditions?: string[]; // 触发的新状态（中文名）
  narrate: string;          // 这个行动的叙事描述（1-2 句，给 WebGAL 展示用）
}

// ─── 战斗状态（整场战斗的运行时快照） ──────────────────────────

export interface CombatState {
  combatId: string;
  enemyId: string;          // enemies.json 的 key
  round: number;
  maxRounds: number;        // 超过则强制结束（防止死循环，默认 10）
  combatants: Combatant[];
  actionLog: CombatAction[];
  status: 'ongoing' | 'player_won' | 'player_fled' | 'player_down' | 'timeout';
  /** 战斗结束后写入叙事状态的 flag（由上层填入） */
  resultFlags?: Record<string, boolean | number | string>;
}

// ─── 战斗最终结果（传给叙事层） ─────────────────────────────────

export interface CombatOutcome {
  status: 'won' | 'fled' | 'down' | 'timeout';
  roundsElapsed: number;
  playerHpRemaining: number;
  playerSanityLost: number;
  enemyDefeated: boolean;
  /** drops 道具列表（胜利时从 enemyDef.drops 取） */
  drops: string[];
  /** 战斗日志摘要（给叙事层拼 WebGAL 台词用） */
  actionLog: CombatAction[];
}
```

---

## 3. `src/engine/combat-loop.ts` — 战斗主循环

### 3.1 对外接口

```typescript
import type { Character } from '../types/character.js';
import type { EnemyDef, CombatOutcome, CombatState } from '../types/combat.js';
import type { Rng } from './rng.js';

/**
 * 执行一场完整的 COC 7e 回合制战斗，返回最终结果。
 *
 * ⚠️ 同步函数，不要写 async —— 战斗循环里没有任何异步操作（禁止调 LLM，
 *    见 §8）。这跟 NarrativeState「所有方法同步」的契约保持一致。
 *
 * 调用者负责：
 *   1. 从 enemies.json 加载 EnemyDef（用 loadEnemies）
 *   2. 传入玩家的 Character（引用，函数会直接修改 currentHp / currentSanity / conditions）
 *   3. 拿到 CombatOutcome 后决定写什么 flag / 走哪个剧情分支
 */
export function runCombat(
  player: Character,
  enemyDef: EnemyDef,
  enemyId: string,
  rng: Rng,
  options?: CombatOptions,
): CombatOutcome;

export interface CombatOptions {
  /** 最大轮数，默认 10 */
  maxRounds?: number;
  /** 玩家本轮使用的技能 key（由调用者/LLM 指定）；不传则由引擎自动选默认技能 */
  playerSkillOverride?: string;
}
```

### 3.2 战斗轮流程（每轮的执行顺序）

⚠️ **关键不对称**：`applyDamage()`（damage.ts）的入参是 `Character`，会算重伤/昏迷/濒死。
玩家是 `Character`，敌人是 `Combatant`（无 conditions 系统）。所以：
- **敌人挨打** → 直接 `enemy.currentHp = Math.max(0, enemy.currentHp - 净伤害)`，`<=0` 时置 `isDown=true`。**不调 applyDamage**。
- **玩家挨打** → 调 `applyDamage(player, { amount, source, physical: true })`，靠它产出重伤/昏迷 condition。

```
每轮开始：
  1. 先攻：比较玩家 DEX vs 敌人 DEX，高者先行动；相等则玩家先
  2. 先手攻击：
       a. 选技能（见 3.3）
       b. rollCheck()（玩家用技能值；敌人用 EnemySkill.value）
       c. 若成功：rollDamage() 算伤害 → 减装甲 → 砸到对方
            · 打敌人：直接扣 enemy.currentHp（见上方不对称说明）
            · 打玩家：applyDamage(player, ...)
       d. 若失败：无伤害
  3. 后手攻击（若对方还没倒，即 enemy.isDown=false 且 player.currentHp>0）：同 2
  4. 记录 CombatAction 到 actionLog
  5. 若 enemyDef.rounds 存在且 round >= enemyDef.rounds（固定轮数型如 snake_1f）→ status: 'timeout'

每轮结束前检查（任一满足即退出循环）：
  - 玩家 currentHp <= 0 → status: 'player_down'
  - 敌人 isDown（currentHp <= 0）→ status: 'player_won'
  - round >= maxRounds → status: 'timeout'
```

### 3.3 技能选择规则

**玩家侧**（按优先级）：
1. 若 `options.playerSkillOverride` 存在 → 用指定技能 key
2. 否则按以下顺序选：
   - `firearms_handgun` / `firearms_rifle` / `firearms_shotgun` —— 这些在 `player.skills` Map 里，
     用 `skillTotal(player.skills.get(key))` 取值；只在 Map 里有该条目时才考虑
   - `brawl`（近战）—— ⚠️ **不在 skills Map 里**，直接读 `player.brawl`（Character 顶层数字字段）
   - `dodge`（兜底）—— ⚠️ 同样读 `player.dodge`（顶层字段），不是 `player.skills.get('dodge')`
3. 取值规则：firearms 走 `skillTotal()`；brawl/dodge 走 Character 顶层字段。
   技能名（中文，给日志）统一过 `skillIdToZh()`（来自 skill-check.ts）。

**敌人侧**：
- 从 `enemyDef.skills` 中选 `value` 最高的一个（且有 `damage` 字段的优先）
- 若无带 damage 的技能，取 value 最高的

### 3.4 伤害计算细节

#### 3.4.1 ⚠️ 关键：rollDice 的解析限制（不读这段必踩坑）

`parseDice` 的正则是 `^(\d+)d(\d+)([+-]\d+)?$` —— **只支持「单组骰 + 最多一个整数修正」**。

下列写法会**直接抛异常**，不能整串丢给 `rollDice`：
- `"1D8+1+DB"`（僵尸大棍棒）—— 有 `DB` 字面量 + 双修正
- `"2D6+1D4"`（多组骰相加）
- `"1D3 × 蛇数"`（snake_1f，带乘号和中文）

**正确做法**：写一个 `rollDamage(damageSpec, dbSpec, rng)` 辅助函数，分段处理：

```typescript
function rollDamage(damageSpec: string, dbSpec: string | undefined, rng: Rng): number {
  let spec = damageSpec.trim();
  let total = 0;

  // 1. 抽出 "+DB" / "+db" 字面量，单独用 dbSpec 骰
  const hasDb = /\+\s*db/i.test(spec);
  spec = spec.replace(/\+\s*db/i, '').trim();
  if (hasDb) total += rollDb(dbSpec, rng);

  // 2. 处理「毒 POT10」「× 蛇数」等中文尾巴 —— 截到第一个非骰字符为止
  //    （毒、窒息、胃酸等特殊效果本期不实现，只取基础物理骰；在 narrate 里文字提示即可）
  const m = spec.match(/^\d+d\d+([+-]\d+)?/i);
  if (m) total += rollDice(m[0], rng);

  return Math.max(0, total);
}

// DB 单独骰：null / "0" → 0；"+1D4" → 骰 "1d4"；"+2D6" → 骰 "2d6"；"-1D6" → 负但最低 0
function rollDb(dbSpec: string | undefined, rng: Rng): number {
  if (!dbSpec || dbSpec.trim() === '0') return 0;
  const sign = dbSpec.trim().startsWith('-') ? -1 : 1;
  const dice = dbSpec.replace(/^[+-]/, '').trim();   // "1D4"
  return sign * rollDice(dice, rng);
}
```

> snake_1f 的 `"1D3 × 蛇数"`：先 `rollDice("1d3")` 再乘以本场蛇数（`spawn` 骰出的条数）。
> 这条单独在 snake_1f 分支里处理，不要塞进通用 `rollDamage`。

#### 3.4.2 装甲减伤
- `enemyDef.armor` 是纯文本，需要解析成数字：
  - `"鳞片 X 点"` → 减 X
  - `"贯穿武器仅 1 点伤害, 其他武器伤害减半"` → 作为特殊逻辑：近战伤害减半，玩家选远程则仅 1 点
  - `null` → 0
- 伤害 = max(0, 骰出伤害 - 装甲值)

**玩家造成的伤害**：
- 暂不实现武器系统（道具栏没有武器词条时）
- 默认用 `brawl` 时伤害为 `"1D3"` + 玩家 DB（见下），用 `rollDamage("1D3", playerDbSpec(player), rng)`
- `playerSkillOverride` 指向 firearms 时，伤害骰用 `"1D10"`（手枪标准），firearms **不加 DB**
- **玩家 DB 由 STR+SIZ 派生**（COC 7e 标准表），写一个 `playerDbSpec(player): string` 返回 db 记法：

  | STR+SIZ | DB |
  |---|---|
  | 2–64 | `"-2"` |
  | 65–84 | `"-1"` |
  | 85–124 | `"0"` |
  | 125–164 | `"+1D4"` |
  | 165–204 | `"+1D6"` |
  | 205–284 | `"+2D6"` |

  > 本期玩家体型基本落在 85–164，多数情况 DB = 0 或 +1D4。表写全是为了正确，别图省事硬编码 `"+0"`。

### 3.5 SAN 损耗（**必须复用 sanity.ts，不准自己算**）

战斗开始时触发一次（不每轮触发）。**不要自己写 `currentSanity -= X`**——
项目已有 `rollSanityCheck()` + `applySanityLoss()`（`src/engine/sanity.ts`），它们还顺带处理
临时/长期疯狂的 condition，自己算会漏掉。

- 若 `enemyDef.sanLoss` 存在（如 `"1/1D8"`，格式 `"成功固定值/失败骰记法"`）：
  1. 拆出 `lossOnSuccess`（`/` 前，转 number）和 `lossOnFailureRoll`（`/` 后，字符串）
  2. 调 `rollSanityCheck({ currentSanity: player.currentSanity, lossOnSuccess, lossOnFailureRoll, reason: \`战斗:${enemyDef.name}\` }, rng)`
     —— ⚠️ `reason` 是 `SanityCheckParams` 必填字段，别漏
  3. 把结果传给 `applySanityLoss(player, result, { rng })`，它会改 `player.currentSanity` 并加 condition
  4. `CombatOutcome.playerSanityLost = result.actualLoss`

### 3.6 特殊敌人：yig（不可战胜型）

- `enemyDef.category === 'deity'` 时，第 1 轮结束后强制 `status: 'player_fled'`
- 叙事层看到 `fled` 应跳转逃跑分支，不走胜负判定

---

## 4. `src/engine/combat-resolver.ts` — 适配层

这个文件负责把 `Scene.mandatoryEvents` 里的 `kind: 'combat'` 事件接入战斗循环，然后把结果写成 flag 和叙事指令。

### 4.1 对外接口

```typescript
import type { Character } from '../types/character.js';
import type { MandatoryEvent } from '../types/scenario.js';
import type { NarrativeState } from '../types/narrative.js';
import type { Rng } from './rng.js';
import type { CombatOutcome, EnemyDef } from '../types/combat.js';

/**
 * 从 enemies.json 加载某个场景的敌人数据。
 * scenarioId 对应 .test-scenarios/<scenarioId>/enemies.json
 *
 * ⚠️ 文件根对象形如 { $schema, scenarioId, enemies: { staff: {...}, ... } }，
 *    要返回的是 **parsed.enemies 子对象**，不是整个 parsed。
 * 用 readFileSync 同步读（跟 console-demo.ts 一致），保持 resolver 全同步。
 */
export function loadEnemies(scenarioId: string): Record<string, EnemyDef>;

/**
 * 处理一个 mandatoryEvent { kind: 'combat' }，执行战斗，写 flag，返回结果。
 * ⚠️ 同步函数。enemyDef 由调用方先用 loadEnemies 取好后传入（便于单测注入）。
 *
 * 写入的 flag（state.setFlag）：
 *   - `combat_<enemyId>_status`  → 'won' | 'fled' | 'down' | 'timeout'
 *   - `combat_<enemyId>_done`    → true
 *   - `playerHp`                 → player.currentHp（战后同步）
 *   - `playerSanity`             → player.currentSanity（战后同步）
 *   若胜利且有 drops：
 *   - 每个 drop 对应的 flag 见第 5 节的映射表
 */
export function resolveCombatEvent(
  event: Extract<MandatoryEvent, { kind: 'combat' }>,
  enemyId: string,            // 从 annotations.json 或外层传入
  enemyDef: EnemyDef,         // 调用方用 loadEnemies(scenarioId)[enemyId] 取好传入
  player: Character,
  state: NarrativeState,
  rng: Rng,
): CombatOutcome;
```

> 备注：`Extract<MandatoryEvent, { kind: 'combat' }>` 是从联合类型里取出 combat 那一支的
> 标准写法，比手写 `MandatoryEvent & { kind: 'combat' }` 更准（后者在严格模式下会保留其它支的字段约束）。

### 4.2 drops → flag 映射表

`enemies.json` 里 drops 是自然语言字符串，需要映射到机器 flag。在 `combat-resolver.ts` 里写死这张映射：

```typescript
const DROP_FLAG_MAP: Record<string, string> = {
  '卡钥匙': 'hasCardKey',
  '教团教义书 (战胜首个所员时)': 'hasDoctrine',
  'EV 万能钥匙': 'hasEvKey',
  '直升机钥匙': 'hasHelicopterKey',
  '系统监察室密码: hebi-teikoku': 'hasControlRoomPassword',
};
```

胜利时遍历 `enemyDef.drops`，每条在 map 里找到的就 `state.setFlag(flag, true)`。

---

## 5. 叙事集成：C 路——战斗结果 → 剧情分支

**核心原则**：战斗结束后，不是直接"游戏结束"或"继续"，而是通过 flag 让剧本走不同的 exit。

### 5.1 调用者（上层 game-server 或 scenario 引擎）的责任

1. 进入有 `mandatoryEvents` 的场景时，遍历事件列表
2. 对每个 `kind: 'combat'` 事件调用 `resolveCombatEvent()`
3. 拿到 `CombatOutcome` 后，查看 `status`：
   - `'won'`：继续正常 exits（标注的 `onSuccess` 场景）
   - `'down'`：跳转死亡结局（`onFailure` 场景，或 scenario 的 `death_end`）
   - `'fled'`：跳转逃跑分支（`onFailure` 里标注）
   - `'timeout'`：视 enemyDef.rounds 语义：snake_1f 撑过 2 轮算"成功"→ 走 onSuccess

### 5.2 MandatoryEvent.combat 字段补充（**不改 types/scenario.ts**，在 resolver 层消费）

现有字段已够用：

```typescript
{ 
  kind: 'combat', 
  skill: string,        // 玩家默认技能 key（可被 playerSkillOverride 覆盖）
  narrate: string,      // 战斗开场的叙事描述（战斗前展示给玩家）
  onSuccess?: string,   // 胜利后 jumpScene 的 sceneId
  onFailure?: string,   // 失败后 jumpScene 的 sceneId（down/fled 都走这里）
  damageOnFailure?: string  // 失败时额外伤害骰（除正常战斗外），如 "1d4"
}
```

`skill` 字段在 resolver 里当 `playerSkillOverride` 传给 `runCombat()`。

### 5.3 kohaku 场景的战斗→剧情映射（已知需要处理的）

| enemyId | 胜利结果 | 失败结果 | 特殊说明 |
|---|---|---|---|
| `staff` | 继续推进场景，set `hasCardKey` | 角色受伤但不必死亡 | 可多次出现，每次独立战斗 |
| `zombie` | 注射器解决则不需战斗，打赢正常继续 | 受重伤 | 装甲特殊处理 |
| `snakeman` | set `hasEvKey`, `hasHelicopterKey`, `hasControlRoomPassword` | 蛇人逃跑 → 召唤伊古 | 逃跑不等于玩家输，剧情走"蛇人逃走"分支 |
| `yig` | 不可能 | 强制逃跑（deity 特殊逻辑） | 第 1 轮结束立即设 status=fled |
| `snake_1f` | 撑 2 轮（timeout 算赢） | rounds 内倒下 | spawn=1D3 条，伤害乘以条数 |

---

## 6. 测试要求

在 `tests/combat-loop.test.ts` 写以下测试（用 vitest）：

```typescript
// 1. 玩家胜利（用 mock rng 让玩家每次 roll 1 → 大成功）
// 2. 玩家失败（mock rng 让玩家每次 roll 99 → 大失败，敌人必中）
// 3. 重伤触发（单次伤害 >= maxHp/2）
// 4. yig 强制逃跑（category=deity，第 1 轮后 fled）
// 5. snake_1f 固定轮数（rounds=2，2 轮后 timeout 视为成功）
// 6. 装甲减伤（snakeman 鳞片 1 点：伤害 3 → 实际 2）
// 7. SAN 损耗（有 sanLoss 的敌人，验证 playerSanityLost > 0）
// 8. drops flag 写入（打赢 snakeman → state.getFlag('hasEvKey') === true）
```

**测试用 RNG —— 不要自己写 mock**：`src/engine/rng.ts` 已经有现成的：

- `ScriptedRng([...])` —— 按序列返回每次 `rollInt`。**这是首选**，因为它强制你
  数清楚战斗每一步消耗几次骰（先攻不掷骰；攻击 1 次 d100；命中后 1+ 次伤害骰；
  SAN 检定 1 次 d100 + 可能 1 次损失骰）。序列给短了会抛"序列用完"，正好帮你查逻辑。
- `DefaultRng()` —— 真随机，只用于"冒烟跑通不崩"的宽松断言，别用于精确数值断言。

```typescript
import { ScriptedRng } from '../src/engine/rng.js';

// ⚠️ 不要手写只含 rollInt 的对象 —— Rng 接口要求 next() + rollInt() 两个方法，
//    少一个 TS 编译不过。需要"恒定值"时用下面这个完整实现：
class ConstRng implements Rng {
  constructor(private v: number) {}
  next() { return this.v / 100; }
  rollInt(_min: number, _max: number) { return this.v; }
}

// 例：玩家必中、敌人必失手 —— 用序列精确控制
// 第 1 次 rollInt = 玩家 d100（给 1 → 大成功），第 2 次 = 玩家伤害骰，第 3 次 = 敌人 d100（给 100 → 必败）...
const rng = new ScriptedRng([1, 3, 100, /* ...按实际消耗补齐 */]);
```

> 写测试时先跑一次看抛不抛"序列用完/序列不够"，据此回填序列长度——
> 这比凭空猜每场战斗掷几次骰更可靠。

---

## 7. 实现顺序（建议）

1. `src/types/combat.ts` — 先把类型建好，TypeScript 会帮你检查后续
2. `src/engine/combat-loop.ts` — 先实现 `rollDamage()`/`rollDb()`/`playerDbSpec()` 三个辅助，再实现 `runCombat()`（同步），先不接叙事
3. `tests/combat-loop.test.ts` — 跑通 1-7 号测试（用 `ScriptedRng`）
4. `src/engine/combat-resolver.ts` — 实现 `loadEnemies()`（同步 readFileSync，返回 `.enemies`）和 `resolveCombatEvent()`（同步）
5. 测试 8 号（drops flag 写入）
6. 与上层 game-server 接入（上层改动另出任务）

> 全程 `npx tsc --noEmit` 必须零报错；`Rng` 缺方法、`hp` 当必填用、漏 `reason` 这些坑 TS 都会替你拦下。

---

## 8. 禁止事项

- **不要**在 `combat-loop.ts` 里直接 `console.log`，用 `actionLog` 记录
- **不要**修改现有 `engine/` 文件中的任何函数签名
- **不要**在战斗循环里调用任何 LLM —— 所有叙事描述（`narrate` 字段）在本文档中是**模板字符串拼接**，LLM 叙事是上层的事
- **不要**把 `CombatState` 存进 `NarrativeState`，只把最终 flag 写进去
- **不要**新建 json schema 文件（已有 `enemies.schema.json`，不改它）

---

## 9. 叙事模板（narrate 字段怎么填）

`CombatAction.narrate` 是给 WebGAL 展示的短句，用模板拼接即可，**不调 LLM**：

```typescript
// 玩家攻击成功
`你出手攻击${enemyName}——${outcomeZh}！造成 ${damage} 点伤害。`

// 玩家攻击失败，敌人反击
`出手落空，${enemyName}随即反击，你受到 ${damage} 点伤害。`

// 重伤触发
`这一击造成重伤！你的身体严重受损，需要立刻就医。`

// 昏迷
`你失去了意识……`

// 胜利
`${enemyName}倒下了。`

// 逃跑（玩家主动 flee 时）
`你趁乱脱身，拼命跑离现场。`
```

---

## 附录：dice.ts 的 rollDice 接口（已确认）

`src/engine/dice.ts` 导出：

```typescript
rollDice(spec: string | ParsedDice, rng: Rng): number
```

参数名是 `spec`，不是 `notation`。文档其他地方提到 `rollDice` 时用 `spec` 传参。  
格式示例：`"1D6"`、`"2D6+1D4"`、`"1D3"`（大小写均可，`parseDice` 内部统一处理）。
