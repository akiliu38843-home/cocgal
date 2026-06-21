import { describe, it, expect } from 'vitest';
import { SeededRng, ScriptedRng, DefaultRng } from '../src/engine/rng.js';

describe('SeededRng', () => {
  it('同一种子产出完全一致的序列（可复现）', () => {
    const a = new SeededRng(20260620);
    const b = new SeededRng(20260620);
    const seqA = Array.from({ length: 20 }, () => a.rollInt(1, 100));
    const seqB = Array.from({ length: 20 }, () => b.rollInt(1, 100));
    expect(seqA).toEqual(seqB);
  });

  it('不同种子产出不同序列', () => {
    const a = new SeededRng(1);
    const b = new SeededRng(2);
    const seqA = Array.from({ length: 20 }, () => a.rollInt(1, 100));
    const seqB = Array.from({ length: 20 }, () => b.rollInt(1, 100));
    expect(seqA).not.toEqual(seqB);
  });

  it('next() 落在 [0,1)', () => {
    const r = new SeededRng(42);
    for (let i = 0; i < 1000; i++) {
      const v = r.next();
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });

  it('rollInt 落在 [min,max] 闭区间', () => {
    const r = new SeededRng(7);
    for (let i = 0; i < 1000; i++) {
      const v = r.rollInt(1, 6);
      expect(v).toBeGreaterThanOrEqual(1);
      expect(v).toBeLessThanOrEqual(6);
    }
  });

  it('种子 0 不退化（用兜底常数）', () => {
    const r = new SeededRng(0);
    const seq = Array.from({ length: 5 }, () => r.rollInt(1, 100));
    // 不应全是同一个值
    expect(new Set(seq).size).toBeGreaterThan(1);
  });
});

describe('回归: ScriptedRng / DefaultRng 仍可用', () => {
  it('ScriptedRng 按序返回', () => {
    const r = new ScriptedRng([50, 30, 90]);
    expect(r.rollInt(1, 100)).toBe(50);
    expect(r.rollInt(1, 100)).toBe(30);
    expect(r.rollInt(1, 100)).toBe(90);
  });
  it('DefaultRng rollInt 在范围内', () => {
    const r = new DefaultRng();
    const v = r.rollInt(1, 6);
    expect(v).toBeGreaterThanOrEqual(1);
    expect(v).toBeLessThanOrEqual(6);
  });
});
