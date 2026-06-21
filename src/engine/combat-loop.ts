// COC 7e 回合制战斗主循环
//
// ⚠️ 全同步，禁止调 LLM，禁止 console.log。
// 敌人挨打：直接扣 Combatant.currentHp（无 conditions 系统）。
// 玩家挨打：走 applyDamage()，触发重伤/昏迷/濒死判定。

import { rollCheck, outcomeToZh, skillIdToZh } from './skill-check.js';
import { applyDamage } from './damage.js';
import { rollDice } from './dice.js';
import { rollSanityCheck, applySanityLoss } from './sanity.js';
import { skillTotal } from '../types/character.js';
import type { Character } from '../types/character.js';
import type { Rng } from './rng.js';
import type {
  EnemyDef,
  EnemySkill,
  Combatant,
  CombatAction,
  CombatOutcome,
  CombatOptions,
} from '../types/combat.js';

// ─── 玩家 DB 派生（COC 7e 标准表） ────────────────────────────────

export function playerDbSpec(player: Character): string {
  const sum = player.attributes.STR + player.attributes.SIZ;
  if (sum <= 64) return '-2';
  if (sum <= 84) return '-1';
  if (sum <= 124) return '0';
  if (sum <= 164) return '+1D4';
  if (sum <= 204) return '+1D6';
  return '+2D6';
}

// ─── 伤害计算辅助 ─────────────────────────────────────────────────

/**
 * 骰 DB 骰子，返回数值（可能为负，但最终伤害不低于 0 由调用方保证）。
 * dbSpec: "0" → 0；"+1D4" → 骰 1D4；"+2D6" → 骰 2D6；"-1D6" → 负值。
 */
function rollDb(dbSpec: string | undefined, rng: Rng): number {
  if (!dbSpec || dbSpec.trim() === '0') return 0;
  const trimmed = dbSpec.trim();
  const sign = trimmed.startsWith('-') ? -1 : 1;
  const dice = trimmed.replace(/^[+-]/, '').trim();
  return sign * rollDice(dice, rng);
}

/**
 * 骰伤害，正确处理复杂记法：
 * - "+DB" 字面量 → 单独用 dbSpec 骰
 * - "1D8 + 毒 POT10" → 只取骰子部分 "1D8"，毒等特效本期跳过
 * - "2D6+1D4" 等多组骰 → 不支持（本期没有此类敌人，遇到报警）
 */
export function rollDamage(damageSpec: string, dbSpec: string | undefined, rng: Rng): number {
  let spec = damageSpec.trim();
  let total = 0;

  // 1. 抽出 "+DB" 字面量
  const hasDb = /\+\s*db\b/i.test(spec);
  if (hasDb) {
    spec = spec.replace(/\+\s*db\b/i, '').trim();
    total += rollDb(dbSpec, rng);
  }

  // 2. 截取第一个合法骰子记法（忽略中文尾缀如"+ 毒 POT10"）
  const m = spec.match(/^(\d+d\d+(?:[+-]\d+)?)/i);
  if (m) {
    total += rollDice(m[1]!, rng);
  } else if (/^\d+$/.test(spec)) {
    // 纯数字（如 "3"）
    total += parseInt(spec, 10);
  }

  return Math.max(0, total);
}

// ─── 装甲减伤 ─────────────────────────────────────────────────────

/**
 * isRanged：玩家用远程武器（枪械）攻击时为 true，用于僵尸装甲特判。
 */
function applyArmor(rawDamage: number, armorStr: string | null | undefined, isRanged: boolean): number {
  if (!rawDamage || !armorStr) return rawDamage;

  // "鳞片 X 点"
  const scaleMatch = armorStr.match(/鳞片\s*(\d+)\s*点/);
  if (scaleMatch) {
    return Math.max(0, rawDamage - parseInt(scaleMatch[1]!, 10));
  }

  // 僵尸：贯穿武器(远程)仅 1 点，其他减半
  if (armorStr.includes('减半')) {
    if (isRanged) return 1;
    return Math.max(0, Math.floor(rawDamage / 2));
  }

  return rawDamage;
}

// ─── 技能选择 ─────────────────────────────────────────────────────

interface SelectedPlayerSkill {
  key: string;
  value: number;
  nameZh: string;
  isRanged: boolean;
}

function selectPlayerSkill(player: Character, options?: CombatOptions): SelectedPlayerSkill {
  const override = options?.playerSkillOverride;
  if (override) {
    const isRanged = ['firearms_handgun', 'firearms_rifle', 'firearms_shotgun'].includes(override);
    let value: number;
    if (isRanged) {
      const s = player.skills.get(override);
      value = s ? skillTotal(s) : 0;
    } else if (override === 'brawl') {
      value = player.brawl;
    } else if (override === 'dodge') {
      value = player.dodge;
    } else {
      const s = player.skills.get(override);
      value = s ? skillTotal(s) : 0;
    }
    return { key: override, value, nameZh: skillIdToZh(override), isRanged };
  }

  // 枪械（在 skills Map 里）
  for (const key of ['firearms_handgun', 'firearms_rifle', 'firearms_shotgun'] as const) {
    const skill = player.skills.get(key);
    if (skill) {
      return { key, value: skillTotal(skill), nameZh: skillIdToZh(key), isRanged: true };
    }
  }

  // brawl（顶层字段）
  if (player.brawl > 0) {
    return { key: 'brawl', value: player.brawl, nameZh: skillIdToZh('brawl'), isRanged: false };
  }

  // dodge（兜底）
  return { key: 'dodge', value: player.dodge, nameZh: skillIdToZh('dodge'), isRanged: false };
}

type AttackableSkill = EnemySkill & { value: number };

function selectEnemySkill(enemyDef: EnemyDef): AttackableSkill {
  const valid = enemyDef.skills.filter((s): s is AttackableSkill =>
    typeof s.value === 'number' && s.value > 0);
  if (valid.length === 0) return { name: '徒手', value: 25 };
  const withDamage = valid.filter(s => s.damage !== undefined);
  const pool = withDamage.length > 0 ? withDamage : valid;
  return pool.reduce((best, cur) => cur.value > best.value ? cur : best, pool[0]!);
}

// ─── 状态中文名 ───────────────────────────────────────────────────

const CONDITION_ZH: Record<string, string> = {
  major_wound: '重伤',
  minor_wound: '轻伤',
  unconscious: '失去意识',
  dying: '濒死',
  temp_insanity: '临时心智失常',
  indef_insanity: '长期心智失常',
};

// ─── 单次攻击执行 ─────────────────────────────────────────────────

function executePlayerAttack(
  player: Character,
  enemy: Combatant,
  enemyDef: EnemyDef,
  round: number,
  rng: Rng,
  options?: CombatOptions,
): CombatAction {
  const skill = selectPlayerSkill(player, options);
  const check = rollCheck({ target: skill.value }, rng);
  const outcomeZh = outcomeToZh(check.outcome);

  let damageRolled = 0;
  let narrate: string;

  if (check.succeeded) {
    const rawDamage = skill.isRanged
      ? rollDamage('1D10', playerDbSpec(player), rng)
      : rollDamage('1D3+DB', playerDbSpec(player), rng);
    const finalDamage = applyArmor(rawDamage, enemyDef.armor ?? null, skill.isRanged);
    damageRolled = finalDamage;
    enemy.currentHp = Math.max(0, enemy.currentHp - finalDamage);
    if (enemy.currentHp <= 0) enemy.isDown = true;
    const verb = skill.isRanged ? '开枪射击' : '出手攻击';
    narrate = finalDamage > 0
      ? `你${verb}${enemyDef.name}——${outcomeZh}！造成 ${finalDamage} 点伤害。`
      : `你击中了${enemyDef.name}，但伤害被它的护甲完全挡下。`;
  } else {
    const missZh = skill.isRanged ? '子弹打偏了' : '你的攻击落空';
    narrate = `${missZh}（${outcomeZh}）。`;
  }

  const action: CombatAction = {
    round,
    actorId: player.id,
    actorName: player.name,
    actionType: 'attack',
    skillUsed: skill.nameZh,
    roll: check.roll,
    target: skill.value,
    outcome: outcomeZh,
    narrate,
  };
  if (damageRolled > 0) action.damageRolled = damageRolled;
  return action;
}

function executeEnemyAttack(
  enemy: Combatant,
  enemyDef: EnemyDef,
  player: Character,
  round: number,
  rng: Rng,
  spawnCount: number,
): CombatAction {
  const skill = selectEnemySkill(enemyDef);
  const check = rollCheck({ target: skill.value }, rng);
  const outcomeZh = outcomeToZh(check.outcome);

  let damageReceived = 0;
  const newConditions: string[] = [];
  let narrate: string;

  if (check.succeeded) {
    let rawDamage: number;
    const damageSpec = skill.damage ?? '1D3';

    // snake_1f：伤害乘以蛇数
    if (enemyDef.spawn !== undefined && damageSpec.includes('×')) {
      rawDamage = rollDice('1D3', rng) * spawnCount;
    } else {
      rawDamage = rollDamage(damageSpec, enemyDef.db, rng);
    }

    const dmgResult = applyDamage(player, {
      amount: Math.max(0, rawDamage),
      source: `${enemyDef.name}·${skill.name}`,
      physical: true,
    });
    damageReceived = dmgResult.actualDamage;

    for (const c of dmgResult.triggeredConditions) {
      const zh = CONDITION_ZH[c];
      if (zh) newConditions.push(zh);
    }

    narrate = `${enemyDef.name}攻击你——${outcomeZh}！你受到 ${damageReceived} 点伤害。`;
    if (newConditions.includes('重伤')) narrate += ' 这一击造成重伤！';
    if (newConditions.includes('失去意识')) narrate += ' 你失去了意识……';
  } else {
    narrate = `${enemyDef.name}的攻击被你躲过（${outcomeZh}）。`;
  }

  const action: CombatAction = {
    round,
    actorId: enemy.id,
    actorName: enemy.name,
    actionType: 'attack',
    skillUsed: skill.name,
    roll: check.roll,
    target: skill.value,
    outcome: outcomeZh,
    narrate,
  };
  if (damageReceived > 0) action.damageReceived = damageReceived;
  if (newConditions.length > 0) action.newConditions = newConditions;
  return action;
}

// ─── 主循环 ───────────────────────────────────────────────────────

/**
 * 执行一场完整的 COC 7e 回合制战斗，返回最终结果。
 * ⚠️ 同步函数，直接修改 player.currentHp / currentSanity / conditions。
 */
export function runCombat(
  player: Character,
  enemyDef: EnemyDef,
  enemyId: string,
  rng: Rng,
  options?: CombatOptions,
): CombatOutcome {
  const maxRounds = options?.maxRounds ?? 10;
  const actionLog: CombatAction[] = [];

  // 敌人战斗单元
  const enemy: Combatant = {
    kind: 'enemy',
    id: enemyId,
    name: enemyDef.name,
    currentHp: enemyDef.hp ?? 999,
    maxHp: enemyDef.hp ?? 999,
    dex: enemyDef.attributes?.DEX ?? 50,
    enemyDef,
    isDown: false,
  };

  // spawn（如 snake_1f: 1D3 条蛇）
  let spawnCount = 1;
  if (enemyDef.spawn) {
    const spawnSpec = enemyDef.spawn.trim();
    spawnCount = Math.max(1, rollDice(spawnSpec, rng));
  }

  // SAN 检定（战斗开始时一次）
  let playerSanityLost = 0;
  if (enemyDef.sanLoss) {
    const parts = enemyDef.sanLoss.split('/');
    if (parts.length === 2 && parts[0] !== undefined && parts[1] !== undefined) {
      const lossOnSuccess = parseInt(parts[0], 10);
      const lossOnFailureRoll = parts[1];
      const sanResult = rollSanityCheck(
        { currentSanity: player.currentSanity, lossOnSuccess, lossOnFailureRoll, reason: `战斗:${enemyDef.name}` },
        rng,
      );
      applySanityLoss(player, sanResult, { rng });
      playerSanityLost = sanResult.actualLoss;
    }
  }

  type InternalStatus = 'ongoing' | 'player_won' | 'player_fled' | 'player_down' | 'timeout';
  let status: InternalStatus = 'ongoing';
  let currentRound = 0;

  for (let round = 1; round <= maxRounds; round++) {
    currentRound = round;

    // 先攻：玩家 DEX >= 敌人 DEX 则玩家先
    const playerFirst = player.attributes.DEX >= enemy.dex;
    const attackOrder: Array<'player' | 'enemy'> = playerFirst
      ? ['player', 'enemy']
      : ['enemy', 'player'];

    for (const attacker of attackOrder) {
      if (enemy.isDown || player.currentHp <= 0) break;

      if (attacker === 'player') {
        actionLog.push(executePlayerAttack(player, enemy, enemyDef, round, rng, options));
      } else {
        actionLog.push(executeEnemyAttack(enemy, enemyDef, player, round, rng, spawnCount));
      }
    }

    // 判胜负
    if (player.currentHp <= 0) { status = 'player_down'; break; }
    if (enemy.isDown) { status = 'player_won'; break; }

    // deity：第 1 轮后强制逃跑
    if (enemyDef.category === 'deity') { status = 'player_fled'; break; }

    // 固定轮数敌人（snake_1f 类型）
    if (enemyDef.rounds !== undefined && round >= enemyDef.rounds) {
      status = 'timeout';
      break;
    }
  }

  if (status === 'ongoing') status = 'timeout';

  const outcomeStatus = status === 'player_won' ? 'won'
    : status === 'player_fled' ? 'fled'
    : status === 'player_down' ? 'down'
    : 'timeout';

  return {
    status: outcomeStatus,
    roundsElapsed: currentRound,
    playerHpRemaining: player.currentHp,
    playerSanityLost,
    enemyDefeated: status === 'player_won',
    drops: status === 'player_won' ? (enemyDef.drops ?? []) : [],
    actionLog,
  };
}
