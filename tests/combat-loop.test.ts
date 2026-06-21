// 战斗系统单元测试 —— 覆盖 spec §6 的 8 个场景
import { describe, it, expect } from 'vitest';
import { ScriptedRng, DefaultRng } from '../src/engine/rng.js';
import { runCombat, rollDamage, playerDbSpec } from '../src/engine/combat-loop.js';
import { resolveCombatEvent, loadEnemies } from '../src/engine/combat-resolver.js';
import { InMemoryNarrativeState } from '../src/engine/in-memory-narrative-state.js';
import { skillTotal } from '../src/types/character.js';
import type { Character } from '../src/types/character.js';
import type { EnemyDef } from '../src/types/combat.js';

// ─── 测试用角色工厂 ───────────────────────────────────────────────

function makeChar(overrides: Partial<Character> = {}): Character {
  const base: Character = {
    id: 'test-char',
    name: '林夕',
    occupation: '记者',
    age: 29,
    gender: '女',
    luck: 55,
    maxHp: 11, currentHp: 11,
    maxSanity: 60, currentSanity: 60,
    maxMp: 12, currentMp: 12,
    attributes: { STR: 50, DEX: 60, INT: 70, CON: 55, APP: 60, POW: 60, SIZ: 50, EDU: 75 },
    movement: 7,
    dodge: 30,
    brawl: 25,
    skills: new Map(),
    inventory: [],
    conditions: [],
  };
  return { ...base, ...overrides };
}

// ─── 测试用敌人定义（从 enemies.json 提取，避免 FS 依赖） ──────────

const STAFF: EnemyDef = {
  name: '所员',
  category: 'human',
  sanLoss: '1/1D8',
  attributes: { STR: 10, CON: 9, SIZ: 12, DEX: 8 },
  hp: 11,
  db: '0',
  skills: [{ name: '拳击', value: 60 }],
  armor: null,
};

const SNAKEMAN: EnemyDef = {
  name: '蛇人 (完全体 · 川上瑞己)',
  category: 'monster',
  sanLoss: '0/1D6',
  attributes: { STR: 10, CON: 10, SIZ: 10, POW: 13, DEX: 13 },
  hp: 10,
  db: '0',
  skills: [{ name: '咬击', value: 30, damage: '1D8 + 毒 POT10' }],
  armor: '鳞片 1 点',
  drops: ['EV 万能钥匙', '直升机钥匙', '系统监察室密码: hebi-teikoku'],
};

const YIG: EnemyDef = {
  name: '伊古',
  category: 'deity',
  sanLoss: '0/1D8',
  attributes: { STR: 31, CON: 120, SIZ: 20, INT: 20, DEX: 18 },
  hp: 70,
  db: '+2D6',
  skills: [
    { name: '抓握 (手或尾巴)', value: 90, damage: '2D6' },
    { name: '咬击', value: 95, damage: '1D8 + 毒' },
    { name: '吞食', value: null, damage: '2D6 + 每轮 1D6 窒息', trigger: '已被抓住则自动成功' },
  ],
  armor: '鳞片 6 点',
};

const SNAKE_1F: EnemyDef = {
  name: '蛇 (1 楼电梯)',
  category: 'monster',
  skills: [{ name: '咬击', value: 30, damage: '1D3 × 蛇数' }],
  spawn: '1D3',
  rounds: 2,
};

// ─── 测试 ─────────────────────────────────────────────────────────

describe('runCombat', () => {

  // 1. 玩家胜利（vs 所员，roll=1 必中，敌方 roll=80 必失）
  // 序列: [30 SAN检定, 1 hit, 3 dmg, 80 enemy_miss] × 4轮 (第4轮enemy不用roll)
  it('1: 玩家胜利 — status=won, enemyDefeated=true', () => {
    // SAN pass(30) + R1[1,3,80] + R2[1,3,80] + R3[1,3,80] + R4[1,3]
    const rng = new ScriptedRng([30, 1, 3, 80, 1, 3, 80, 1, 3, 80, 1, 3]);
    const player = makeChar(); // DEX=60 > staff DEX=8 → 先攻
    const out = runCombat(player, STAFF, 'staff', rng);

    expect(out.status).toBe('won');
    expect(out.enemyDefeated).toBe(true);
    expect(out.playerHpRemaining).toBe(11); // 从未受伤
    expect(out.playerSanityLost).toBe(1);   // SAN pass → loss=1
  });

  // 2. 玩家失败（roll=99 必失，敌方 roll=1 必中）
  // SAN fail(99) + 1D8(5) + R1[99,1,3] + R2[99,1,3] + R3[99,1,3] + R4[99,1,3]
  it('2: 玩家失败 — status=down, HP=0', () => {
    const rng = new ScriptedRng([99, 5, 99, 1, 3, 99, 1, 3, 99, 1, 3, 99, 1, 3]);
    const player = makeChar(); // DEX=60 先攻，但每次 miss
    const out = runCombat(player, STAFF, 'staff', rng);

    expect(out.status).toBe('down');
    expect(out.enemyDefeated).toBe(false);
    expect(out.playerHpRemaining).toBe(0);
    expect(out.playerSanityLost).toBe(5); // SAN fail → 1D8=5
  });

  // 3. 重伤触发（蛇人先攻，单次 1D8=8 >= ceil(11/2)=6）
  // player.DEX=12 < snakeman.DEX=13 → 蛇人先攻
  // SAN pass(1, loss=0) + R1[snakeman:1,8; player:1,3] + R2[snakeman:1,4; player不用攻了]
  it('3: 重伤触发 — player.conditions 含 major_wound', () => {
    const rng = new ScriptedRng([1, 1, 8, 1, 3, 1, 4]);
    const player = makeChar({ attributes: { STR: 50, DEX: 12, INT: 70, CON: 55, APP: 60, POW: 60, SIZ: 50, EDU: 75 } });
    runCombat(player, SNAKEMAN, 'snakeman', rng);

    const hasMajorWound = player.conditions.some(c => c.type === 'major_wound');
    expect(hasMajorWound).toBe(true);
  });

  // 4. deity 强制逃跑（yig，category=deity，第 1 轮结束后 fled）
  // 用高 HP 的玩家避免被一轮打死
  // SAN pass(1) + R1[player:1,3; yig:1,1]
  it('4: deity 强制逃跑 — status=fled', () => {
    const rng = new ScriptedRng([1, 1, 3, 1, 1]);
    const player = makeChar({ currentHp: 20, maxHp: 20 });
    const out = runCombat(player, YIG, 'yig', rng);

    expect(out.status).toBe('fled');
    expect(out.enemyDefeated).toBe(false);
  });

  // 5. 固定轮数（snake_1f rounds=2，撑过则 timeout）
  // spawn 1D3=2条 + R1[player:1,3; snake:1,2] + R2[player:1,3; snake:1,2]
  it('5: 固定轮数（snake_1f）— status=timeout, 撑过 2 轮', () => {
    const rng = new ScriptedRng([2, 1, 3, 1, 2, 1, 3, 1, 2]);
    const player = makeChar(); // DEX=60 先攻
    const out = runCombat(player, SNAKE_1F, 'snake_1f', rng);

    expect(out.status).toBe('timeout');
    expect(out.roundsElapsed).toBe(2);
    expect(out.playerHpRemaining).toBe(3); // 11 - 4 - 4 = 3
  });

  // 6. 装甲减伤（蛇人鳞片 1 点，roll 3 → 扣 2）
  // 验证 actionLog 里玩家的首次攻击 damageRolled=2
  it('6: 装甲减伤 — 玩家打蛇人，1D3=3 减甲 1 → damageRolled=2', () => {
    // SAN pass(1) + 5轮: R[1,3,99] × 4 + R[1,3]
    const rng = new ScriptedRng([1, 1, 3, 99, 1, 3, 99, 1, 3, 99, 1, 3, 99, 1, 3]);
    const player = makeChar({ brawl: 60 });
    const out = runCombat(player, SNAKEMAN, 'snakeman', rng);

    expect(out.status).toBe('won');
    // 第一个玩家行动是 actionLog[0]（player DEX=60 > snakeman DEX=13 → 先攻）
    const firstPlayerAction = out.actionLog.find(a => a.actorId === 'test-char');
    expect(firstPlayerAction?.damageRolled).toBe(2); // 3 - 1 = 2
  });

  // 7. SAN 损耗（所员 sanLoss="1/1D8"，SAN 检定失败 → 扣 5）
  it('7: SAN 损耗 — playerSanityLost > 0', () => {
    // SAN fail(99) + 1D8(5) + 4轮速胜（brawl=60）
    const rng = new ScriptedRng([99, 5, 1, 3, 80, 1, 3, 80, 1, 3, 80, 1, 3]);
    const player = makeChar({ brawl: 60 });
    const out = runCombat(player, STAFF, 'staff', rng);

    expect(out.playerSanityLost).toBe(5);
    expect(player.currentSanity).toBe(55); // 60 - 5
  });

  // 8. drops flag 写入（打赢蛇人 → hasEvKey=true 等）
  it('8: drops flag 写入 — 胜利后叙事 state 含正确 flag', () => {
    const rng = new ScriptedRng([1, 1, 3, 99, 1, 3, 99, 1, 3, 99, 1, 3, 99, 1, 3]);
    const player = makeChar({ brawl: 60 });
    const state = new InMemoryNarrativeState({ startSceneId: 'test' });
    const event = { kind: 'combat' as const, skill: 'brawl', narrate: '蛇人出现！' };

    const out = resolveCombatEvent(event, 'snakeman', SNAKEMAN, player, state, rng);

    expect(out.status).toBe('won');
    expect(state.getFlag('hasEvKey')).toBe(true);
    expect(state.getFlag('hasHelicopterKey')).toBe(true);
    expect(state.getFlag('hasControlRoomPassword')).toBe(true);
    expect(state.getFlag('combat_snakeman_status')).toBe('won');
    expect(state.getFlag('combat_snakeman_done')).toBe(true);
    expect(state.getFlag('playerHp')).toBe(player.currentHp);
  });

});

// ─── 伤害记法解析（钉死 runCombat 路径覆盖不到的复杂记法） ─────────

describe('rollDamage 记法解析', () => {

  // zombie 大棍棒 "1D8+1+DB"：DB 单独骰 + 基础 "1D8+1"
  // 顺序：先 rollDb('+1D4') 消耗 1D4，再 rollDice('1D8+1') 消耗 1D8
  it('"1D8+1+DB" 拆成 (1D8+1) + DB，两段分别骰', () => {
    const rng = new ScriptedRng([3, 6]); // 1D4=3；1D8=6 → 6+1+3 = 10
    expect(rollDamage('1D8+1+DB', '+1D4', rng)).toBe(10);
  });

  // snakeman 咬击 "1D8 + 毒 POT10"：只取 1D8，毒效跳过
  it('"1D8 + 毒 POT10" 只骰 1D8，忽略中文尾缀', () => {
    const rng = new ScriptedRng([6]);
    expect(rollDamage('1D8 + 毒 POT10', '0', rng)).toBe(6);
  });

  // firearms "1D10" 即使传了 dbSpec 也不加 DB（无 +DB 字面量）
  it('"1D10" 不含 +DB 字面量 → 不加 DB', () => {
    const rng = new ScriptedRng([8]);
    expect(rollDamage('1D10', '+1D6', rng)).toBe(8);
  });

  // DB="0" 时不消耗 rng（提前 return）—— 序列只需 1D3 一个值
  it('DB="0" 时不消耗骰子', () => {
    const rng = new ScriptedRng([2]);
    expect(rollDamage('1D3+DB', '0', rng)).toBe(2);
    expect(rng.isExhausted()).toBe(true);
  });

});

describe('playerDbSpec（STR+SIZ 派生）', () => {
  const mk = (str: number, siz: number): Character =>
    makeChar({ attributes: { STR: str, DEX: 50, INT: 50, CON: 50, APP: 50, POW: 50, SIZ: siz, EDU: 50 } });

  it('体型分档正确', () => {
    expect(playerDbSpec(mk(30, 30))).toBe('-2');   // 60
    expect(playerDbSpec(mk(40, 40))).toBe('-1');   // 80
    expect(playerDbSpec(mk(50, 50))).toBe('0');    // 100
    expect(playerDbSpec(mk(70, 70))).toBe('+1D4'); // 140
    expect(playerDbSpec(mk(85, 85))).toBe('+1D6'); // 170
    expect(playerDbSpec(mk(120, 120))).toBe('+2D6'); // 240
  });
});

// ─── 集成测试：真实 enemies.json（桥接 fixture 与真实数据） ────────

describe('loadEnemies + 真实数据集成', () => {

  it('loadEnemies 能读到 csc-kohaku 的全部敌人', () => {
    const enemies = loadEnemies('csc-kohaku');
    expect(Object.keys(enemies).sort()).toEqual(
      ['ito_atsushi', 'snake_1f', 'snakeman', 'staff', 'yig', 'zombie'],
    );
    // 真实数据的字段形态符合 EnemyDef（snake_1f 无 hp、yig 有 null value 技能）
    expect(enemies.snake_1f!.hp).toBeUndefined();
    expect(enemies.yig!.skills.some(s => s.value === null)).toBe(true);
  });

  // 对每个"可战斗"敌人（排除 ally）用真随机跑一场，确认数据能被 runCombat
  // 消化、不抛异常、返回合法 status —— 覆盖 fixture 没碰的 zombie（1D8+1+DB / 减半装甲）。
  it('每个非 ally 敌人都能跑完一场战斗不崩', () => {
    const enemies = loadEnemies('csc-kohaku');
    const rng = new DefaultRng();
    const validStatus = ['won', 'fled', 'down', 'timeout'];

    for (const [id, def] of Object.entries(enemies)) {
      if (def.category === 'ally') continue;
      const player: Character = {
        id: 'p', name: '测试者', occupation: '记者', age: 30, luck: 50,
        maxHp: 12, currentHp: 12, maxSanity: 55, currentSanity: 55, maxMp: 11, currentMp: 11,
        attributes: { STR: 55, DEX: 55, INT: 60, CON: 55, APP: 55, POW: 55, SIZ: 55, EDU: 60 },
        movement: 8, dodge: 27, brawl: 50,
        skills: new Map(), inventory: [], conditions: [],
      };
      const out = runCombat(player, def, id, rng);
      expect(validStatus, `敌人 ${id} 返回了非法 status`).toContain(out.status);
    }
  });

});
