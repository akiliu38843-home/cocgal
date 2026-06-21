// 战斗系统类型定义 —— COC 7e 回合制战斗

// ─── 敌人定义（从 enemies.json 读入） ────────────────────────────

export interface EnemySkill {
  name: string;
  /** null = 只在特殊触发条件下使用（如吞食），不参与正常攻击轮 */
  value: number | null;
  damage?: string;    // 伤害骰记法，如 "1D6" / "1D8+1+DB" / "1D8 + 毒 POT10"
  trigger?: string;   // 特殊触发条件（纯文本备注，不影响逻辑）
}

export interface EnemyDef {
  name: string;
  category: 'human' | 'monster' | 'deity' | 'ally';
  sanLoss?: string;       // "X/YdZ" 格式，如 "1/1D8"
  attributes?: {
    STR?: number; CON?: number; SIZ?: number;
    DEX?: number; POW?: number; INT?: number;
    APP?: number; EDU?: number;
  };
  /** ⚠️ 可选：snake_1f 这类"撑 N 轮"敌人没有 hp 字段，视为 HP=999 */
  hp?: number;
  db?: string;            // 伤害加值骰，如 "+1D4" / "0" / "+2D6"
  mp?: number;
  skills: EnemySkill[];
  armor?: string | null;  // 纯文本，如 "鳞片 6 点" / "贯穿武器仅 1 点伤害, 其他武器伤害减半"
  drops?: string[];
  spawn?: string;         // 如 "1D3"（多只敌人时用）
  /** 必须撑的固定轮数（snake_1f 类型，无 hp，撑过即算赢，返回 timeout） */
  rounds?: number;
  notes?: string;
  sources?: string[];
}

// ─── 战斗参与者（战斗开始时从 Character/EnemyDef 创建） ───────────

export interface Combatant {
  kind: 'player' | 'enemy';
  id: string;
  name: string;
  currentHp: number;
  maxHp: number;
  /** 先攻排序用 DEX；敌人无 attributes.DEX 时默认 50 */
  dex: number;
  enemyDef: EnemyDef | null;
  isDown: boolean;
}

// ─── 单回合行动记录 ───────────────────────────────────────────────

export interface CombatAction {
  round: number;
  actorId: string;
  actorName: string;
  actionType: 'attack' | 'dodge' | 'flee';
  skillUsed: string;      // 中文技能名，如 "格斗"
  roll: number;           // D100 投出的数字
  target: number;         // 技能值
  outcome: string;        // CheckOutcome 转中文
  damageRolled?: number;  // 打到对方的最终伤害（含装甲减伤后）
  damageReceived?: number; // 自己承受的伤害
  newConditions?: string[]; // 触发的新状态（中文），如 ["重伤"]
  narrate: string;        // 给 WebGAL 展示的叙事短句
}

// ─── 战斗状态（整场战斗运行时快照） ────────────────────────────────

export interface CombatState {
  combatId: string;
  enemyId: string;
  round: number;
  maxRounds: number;
  combatants: Combatant[];
  actionLog: CombatAction[];
  status: 'ongoing' | 'player_won' | 'player_fled' | 'player_down' | 'timeout';
  resultFlags?: Record<string, boolean | number | string>;
}

// ─── 战斗最终结果（传给叙事层） ──────────────────────────────────

export interface CombatOutcome {
  status: 'won' | 'fled' | 'down' | 'timeout';
  roundsElapsed: number;
  playerHpRemaining: number;
  playerSanityLost: number;
  enemyDefeated: boolean;
  /** 胜利时从 enemyDef.drops 取；否则为空数组 */
  drops: string[];
  actionLog: CombatAction[];
}

export interface CombatOptions {
  /** 最大轮数，默认 10 */
  maxRounds?: number;
  /** 玩家本场使用的技能 key；不传则引擎自动选 */
  playerSkillOverride?: string;
}
