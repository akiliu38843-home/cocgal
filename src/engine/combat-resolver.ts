// 适配层：mandatoryEvent { kind: 'combat' } → 执行战斗 → 写 flag
//
// ⚠️ 全同步。enemyDef 由调用方通过 loadEnemies() 取好后传入。

import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { applyDamage } from './damage.js';
import { rollDice } from './dice.js';
import { runCombat } from './combat-loop.js';
import type { Character } from '../types/character.js';
import type { MandatoryEvent } from '../types/scenario.js';
import type { NarrativeState } from '../types/narrative.js';
import type { Rng } from './rng.js';
import type { EnemyDef, CombatOutcome } from '../types/combat.js';

// ─── drops → flag 映射表 ──────────────────────────────────────────

const DROP_FLAG_MAP: Record<string, string> = {
  '卡钥匙': 'hasCardKey',
  '教团教义书 (战胜首个所员时)': 'hasDoctrine',
  'EV 万能钥匙': 'hasEvKey',
  '直升机钥匙': 'hasHelicopterKey',
  '系统监察室密码: hebi-teikoku': 'hasControlRoomPassword',
};

// ─── 文件加载 ─────────────────────────────────────────────────────

const __dirname = dirname(fileURLToPath(import.meta.url));

/**
 * 从 .test-scenarios/<scenarioId>/enemies.json 同步加载敌人表。
 * 返回的是 parsed.enemies 子对象，不是整个文件。
 */
export function loadEnemies(scenarioId: string): Record<string, EnemyDef> {
  const filePath = resolve(__dirname, `../../.test-scenarios/${scenarioId}/enemies.json`);
  const raw = readFileSync(filePath, 'utf-8');
  const parsed = JSON.parse(raw) as { enemies: Record<string, EnemyDef> };
  return parsed.enemies;
}

// ─── 战斗事件处理 ─────────────────────────────────────────────────

/**
 * 处理一个 mandatoryEvent { kind: 'combat' }，执行战斗，写 flag，返回结果。
 *
 * 写入 state 的 flag：
 *   combat_<enemyId>_status  → 'won' | 'fled' | 'down' | 'timeout'
 *   combat_<enemyId>_done    → true
 *   playerHp                 → player.currentHp（战后同步）
 *   playerSanity             → player.currentSanity（战后同步）
 *   胜利且有 drops 时：按 DROP_FLAG_MAP 设对应 flag
 */
export function resolveCombatEvent(
  event: Extract<MandatoryEvent, { kind: 'combat' }>,
  enemyId: string,
  enemyDef: EnemyDef,
  player: Character,
  state: NarrativeState,
  rng: Rng,
): CombatOutcome {
  const opts: import('../types/combat.js').CombatOptions = {};
  if (event.skill) opts.playerSkillOverride = event.skill;
  const outcome = runCombat(player, enemyDef, enemyId, rng, opts);

  // 写基础 flag
  state.setFlag(`combat_${enemyId}_status`, outcome.status);
  state.setFlag(`combat_${enemyId}_done`, true);
  state.setFlag('playerHp', player.currentHp);
  state.setFlag('playerSanity', player.currentSanity);

  // drops flag
  if (outcome.status === 'won') {
    for (const drop of outcome.drops) {
      const flagKey = DROP_FLAG_MAP[drop];
      if (flagKey) state.setFlag(flagKey, true);
    }
  }

  // 失败时额外伤害（damageOnFailure）
  if (outcome.status !== 'won' && event.damageOnFailure) {
    const extra = rollDice(event.damageOnFailure, rng);
    applyDamage(player, { amount: extra, source: '战败追加伤害', physical: true });
    state.setFlag('playerHp', player.currentHp);
  }

  return outcome;
}
