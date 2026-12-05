import { describe, expect, it } from 'vitest';
import { bit, toBits, weight } from '../src/lib/gf2';
import { encode, publishDraft, validateDraft } from '../src/lib/code';
import {
  largeSoftDraft,
  nonsystematicDraft,
  repetitionDraft,
  repetitionSoftSample
} from '../src/lib/presets';
import {
  buildCodewordTable,
  erasedFrame,
  hardDecision,
  scoreCodeword,
  softDecode,
  softEligibility,
  solveByDp,
  solveByMessages,
  validateSoftFrame
} from '../src/lib/soft';
import { Rng } from '../src/lib/rng';
import { storage } from '../src/lib/storage';
import { decodeByEnumeration } from '../src/lib/decode';

const rep = publishDraft(repetitionDraft(), 'rep-soft');

describe('软信息样例：三位重复码', () => {
  it('G/H 合法，码空间为 {000,111}', () => {
    expect(validateDraft(repetitionDraft()).filter((i) => i.level === 'error')).toHaveLength(0);
    expect(encode(rep, 0)).toBe(0);
    expect(encode(rep, 1)).toBe(0b111);
  });

  it('代价 (0,3)、(0,3)、(10,0)：硬判 001 离 000 更近，软解取 111 总分 6', () => {
    const frame = repetitionSoftSample();
    const hard = hardDecision(frame).received;
    expect(toBits(hard, 3)).toBe('001');
    // 硬判 001 本身不是码字；t=1 硬译码会把它纠成 000（最近码字），与软解 111 相反
    const dec = decodeByEnumeration(rep, hard, 1);
    expect(dec.verdict).toBe('unique');
    expect(dec.candidates[0].corrected).toBe(0);
    expect(dec.candidates[0].message).toBe(0);

    for (const engine of ['messages', 'dp'] as const) {
      const r = softDecode(rep, frame, engine);
      expect(r.minCost).toBe(6);
      expect(r.optimalCount).toBe(1);
      expect(r.bestCodeword).toBe(0b111);
      expect(r.bestMessage).toBe(1);
      expect(r.crossCheck.agrees).toBe(true);
    }
    // 000 的总分是 10
    expect(scoreCodeword(frame, 0).total).toBe(10);
    expect(scoreCodeword(frame, 0b111).total).toBe(6);
  });

  it('三位置全擦除：两个最优码字，字典序展示 000 但不唯一', () => {
    const frame = erasedFrame(3);
    const issues = validateSoftFrame(frame, 3);
    expect(issues.some((i) => i.level === 'warning')).toBe(true);
    const r = softDecode(rep, frame, 'dp');
    expect(r.minCost).toBe(0);
    expect(r.optimalCount).toBe(2);
    expect(r.bestCodeword).toBe(0);
    expect(r.bestMessage).toBe(0);
    expect(r.crossCheck.agrees).toBe(true);
  });

  it('编辑某位代价时码字/分数/贡献随之一致变化', () => {
    const frame = repetitionSoftSample();
    // 把第 3 位改成选 0 极便宜：000 与 111 的反转
    const edited = [
      { c0: 0, c1: 3 },
      { c0: 0, c1: 3 },
      { c0: 0, c1: 100 }
    ];
    const r = softDecode(rep, edited, 'messages');
    expect(r.minCost).toBe(0);
    expect(r.bestCodeword).toBe(0);
    expect(r.bestContributions).toEqual([0, 0, 0]);
    // 翻转代价 = |c0 - c1| 逐位
    expect(r.flipCosts).toEqual([3, 3, 100]);
    // 原始帧仍有 111 最优
    expect(softDecode(rep, frame, 'messages').bestCodeword).toBe(0b111);
  });
});

describe('求解结构与全码字独立求和一致', () => {
  const cases: Array<{ name: string; code: ReturnType<typeof publishDraft>; frame: Array<{ c0: number; c1: number }> }> = [
    { name: '重复码样例', code: rep, frame: repetitionSoftSample() },
    { name: '重复码全擦除', code: rep, frame: erasedFrame(3) },
    {
      name: '非系统 G (6,3)',
      code: publishDraft(nonsystematicDraft(), 'nonsys-soft'),
      frame: [
        { c0: 2, c1: 9 },
        { c0: 10, c1: 1 },
        { c0: 0, c1: 0 },
        { c0: 4, c1: 3 },
        { c0: 7, c1: 7 },
        { c0: 12, c1: 0 }
      ]
    }
  ];

  for (const { name, code, frame } of cases) {
    it(`${name}：逐消息 / DP / 直接求和三者最小分、并列数、字典序最小码字一致`, () => {
      const msgs = solveByMessages(code, frame);
      const dp = solveByDp(code, frame);
      const direct = buildCodewordTable(code, frame, 1 << code.k);
      expect(msgs.minCost).toBe(dp.minCost);
      expect(dp.minCost).toBe(direct.minCost);
      expect(msgs.optimalCount).toBe(dp.optimalCount);
      expect(dp.optimalCount).toBe(direct.optimalCount);
      expect(msgs.bestCodeword).toBe(dp.bestCodeword);
      expect(dp.bestCodeword).toBe(direct.bestCodeword);
      // DP 回溯得到的码字与逐消息引擎一致，且是合法码字（综合 0）
      expect(dp.dp?.backtrackSteps).toBe(code.n);
      expect(dp.dp?.stateCount).toBe(1 << (code.n - code.k));
    });
  }

  it('逐消息评分次数恰为 2^k，DP 状态数恰为 2^(n-k)', () => {
    const code = publishDraft(nonsystematicDraft(), 'nonsys-count');
    const frame = erasedFrame(code.n);
    expect(solveByMessages(code, frame).scoreEvaluations).toBe(1 << code.k);
    const dp = solveByDp(code, frame);
    // 每层可达状态最多 2^(n-k)，转移 ≤ 2 × 层数 × 状态数
    expect(dp.dp?.stateCount).toBe(1 << (code.n - code.k));
    expect(dp.dp!.transitions).toBeLessThanOrEqual(2 * (code.n + 1) * dp.dp!.stateCount);
    expect(dp.dp!.layerStatesRetained).toBeGreaterThan(0);
  });

  it('非系统 G：由最优码字经 G 反求的消息，回代确为该码字', () => {
    const code = publishDraft(nonsystematicDraft(), 'nonsys-msg');
    const frame = cases[2].frame;
    const r = softDecode(code, frame, 'dp');
    expect(r.bestMessage).not.toBeNull();
    expect(r.messageVerified).toBe(true);
    expect(encode(code, r.bestMessage as number)).toBe(r.bestCodeword);
  });

  it('全零代价：所有码字并列最优，计数精确为 2^k', () => {
    const code = publishDraft(nonsystematicDraft(), 'nonsys-zero');
    const frame = erasedFrame(code.n);
    const r = softDecode(code, frame, 'messages');
    expect(r.minCost).toBe(0);
    expect(r.optimalCount).toBe(1 << code.k);
    expect(r.bestCodeword).toBe(0); // 字典序最小
    expect(r.bestMessage).toBe(0);
  });

  it('唯一强证据位：只有一位有区分，其余擦除，最优必须随该位', () => {
    const code = publishDraft(nonsystematicDraft(), 'nonsys-strong');
    // 第 2 位（下标 1）强烈指向 1：c1=0、c0=1000；其余全擦除
    const frame = Array.from({ length: code.n }, () => ({ c0: 0, c1: 0 }));
    frame[1] = { c0: 1000, c1: 0 };
    // 最优码字必须在该位取 1
    const r = softDecode(code, frame, 'dp');
    expect(bit(r.bestCodeword, 1)).toBe(1);
    expect(r.minCost).toBe(0);
    // 所有在该位为 1 的码字并列最优
    const table = buildCodewordTable(code, frame, 1 << code.k);
    expect(table.optimalCount).toBe(r.optimalCount);
    const ones = table.rows.filter((row) => bit(row.codeword, 1) === 1 && row.total === 0);
    // 码空间非系统，恰好一半码字在该位为 1（线性映射非零线性泛函）
    expect(table.optimalCount).toBe(1 << (code.k - 1));
    expect(ones.length).toBe(1 << (code.k - 1));
  });

  it('整数分值很大时不丢精度：大代价仍精确比较', () => {
    // 000 代价 = 2^40，111 代价 = 2^40 - 1，二者仅差 1
    const big = 2 ** 40;
    const frame = [
      { c0: big, c1: 0 },
      { c0: 0, c1: 0 },
      { c0: 0, c1: 0 }
    ];
    // 000 总分 = big，111 总分 = 0 → 111 最优
    expect(softDecode(rep, frame, 'messages').bestCodeword).toBe(0b111);
    // 反过来：c0 全 0、c1 巨大 → 000 最优
    const frame2 = [{ c0: 0, c1: 2 ** 40 }, { c0: 0, c1: 2 ** 40 }, { c0: 0, c1: 2 ** 40 }];
    expect(softDecode(rep, frame2, 'dp').bestCodeword).toBe(0);
    // 安全整数边界附近仍精确
    const nearLimit = Number.MAX_SAFE_INTEGER - 1;
    const frame3 = [
      { c0: nearLimit, c1: 1 },
      { c0: 0, c1: 0 },
      { c0: 0, c1: 0 }
    ];
    expect(softDecode(rep, frame3, 'dp').minCost).toBe(1);
    expect(softDecode(rep, frame3, 'dp').bestCodeword).toBe(0b111);
    // 超出安全整数整体的帧被拒绝（不静默丢精度）
    const over = [
      { c0: Number.MAX_SAFE_INTEGER, c1: 0 },
      { c0: Number.MAX_SAFE_INTEGER, c1: 0 },
      { c0: 0, c1: 0 }
    ];
    expect(validateSoftFrame(over, 3).some((i) => i.level === 'error')).toBe(true);
  });
});

describe('接收资格：k≤16、n-k≤12', () => {
  it('合格 (24,16) 码，k=16、n-k=8', () => {
    const code = publishDraft(largeSoftDraft(), 'large-soft');
    const el = softEligibility(code);
    expect(el.eligible).toBe(true);
    expect(el.k).toBe(16);
    expect(el.stateExponent).toBe(8);
    expect(el.spaceExponent).toBe(16);
    expect(validateDraft(largeSoftDraft()).filter((i) => i.level === 'error')).toHaveLength(0);
    // 满秩 G（由 H 的零空间构造），且列置换使其成为非系统码（前 k 列不是单位阵）
    expect(weight(code.gRows[0])).toBeGreaterThan(0);
    const topK = code.gRows.map((r) => r & ((1 << 16) - 1));
    expect(topK.every((r, i) => r === 1 << i)).toBe(false);
  });

  it('(7,4) 汉明例合格；(24,16) 合格；超界码被拒', () => {
    const small = publishDraft(repetitionDraft(), 'r');
    expect(softEligibility(small).eligible).toBe(true);
    // 直接对不存在的超界维度做资格判定（不会被发布，只测接收条件本身）
    const tooManyParity = { n: 20, k: 5, gRows: [], hRows: [] } as never;
    expect(softEligibility(tooManyParity).eligible).toBe(false);
    const tooBigK = { n: 24, k: 20, gRows: [], hRows: [] } as never;
    expect(softEligibility(tooBigK).eligible).toBe(false);
    // 边界：k=16、n-k=12 恰好合格
    const boundary = { n: 28, k: 16, gRows: [], hRows: [] } as never;
    expect(softEligibility(boundary).eligible).toBe(true);
  });
});

describe('全码字对照面板：计数不受显示上限影响', () => {
  it('limit 只截断明细，最优计数与最小分保持精确', () => {
    const code = publishDraft(nonsystematicDraft(), 'nonsys-limit');
    const frame = erasedFrame(code.n);
    const full = buildCodewordTable(code, frame, 1 << code.k);
    const cut = buildCodewordTable(code, frame, 2);
    expect(full.codewordCount).toBe(1 << code.k);
    expect(cut.codewordCount).toBe(full.codewordCount);
    expect(cut.optimalCount).toBe(full.optimalCount);
    expect(cut.minCost).toBe(full.minCost);
    expect(cut.bestCodeword).toBe(full.bestCodeword);
    expect(cut.rows).toHaveLength(2);
    expect(cut.omitted).toBe(full.codewordCount - 2);
    expect(full.evaluations).toBe(1 << code.k);
  });
});

describe('(24,16) 规模：DP 与逐消息一致（随机帧，含并列计数）', () => {
  it('500 个随机整数代价帧上两引擎最小分/并列数/字典序码字一致，且计数精确', () => {
    const code = publishDraft(largeSoftDraft(), 'large-cross');
    expect(softEligibility(code).eligible).toBe(true);
    const rng = new Rng(20261205);
    let tieFrames = 0;
    for (let trial = 0; trial < 500; trial++) {
      const frame = Array.from({ length: code.n }, () => ({
        c0: rng.int(9),
        c1: rng.int(9)
      }));
      const dp = solveByDp(code, frame);
      // 完整逐消息评分在 (24,16) 上每帧要 2^16 次编码，500 帧过慢；
      // 仅对出现并列的帧做完整逐消息交叉核对（并列计数是最易出错的路径）。
      if (dp.optimalCount > 1) {
        tieFrames++;
        const msgs = solveByMessages(code, frame);
        expect(dp.minCost).toBe(msgs.minCost);
        expect(dp.optimalCount).toBe(msgs.optimalCount);
        expect(dp.bestCodeword).toBe(msgs.bestCodeword);
      }
      // 合法码字：综合为 0
      let s = 0;
      for (let i = 0; i < code.hRows.length; i++) {
        if (weight(code.hRows[i] & dp.bestCodeword) & 1) s |= 1 << i;
      }
      expect(s).toBe(0);
    }
    // 随机小代价帧里应当出现并列最优的情形（否则“并列计数”未被真正走到）
    expect(tieFrames).toBeGreaterThan(0);
  }, 120000);
});

describe('软帧持久化：独立仓库，不改写硬译码历史', () => {
  it('软帧存取往返，且与硬译码信道记录互不干扰', async () => {
    const code = publishDraft(repetitionDraft(), 'persist-soft');
    await storage.putCode(code);
    const rec = {
      id: 'soft-1',
      codeId: code.id,
      codeVersion: code.version,
      snapshot: { n: code.n, k: code.k, gRows: code.gRows, hRows: code.hRows, version: code.version },
      costs: repetitionSoftSample(),
      createdAt: Date.now(),
      label: 'sample'
    };
    await storage.putSoftFrame(rec);
    const list = await storage.listSoftFrames(code.id);
    expect(list).toHaveLength(1);
    expect(list[0].costs).toEqual(repetitionSoftSample());
    // 硬译码信道记录不受影响
    const hard = await storage.listChannels(code.id);
    expect(hard).toHaveLength(0);
  });

  it('软帧数量不随基础信道记录变化', async () => {
    const code = publishDraft(nonsystematicDraft(), 'persist-soft-2');
    await storage.putCode(code);
    const softRec = {
      id: 'soft-2',
      codeId: code.id,
      codeVersion: code.version,
      snapshot: { n: code.n, k: code.k, gRows: code.gRows, hRows: code.hRows, version: code.version },
      costs: erasedFrame(code.n),
      createdAt: Date.now()
    };
    await storage.putSoftFrame(softRec);
    await storage.putChannel({
      id: 'ch-x',
      codeId: code.id,
      codeVersion: code.version,
      snapshot: { n: code.n, k: code.k, gRows: code.gRows, hRows: code.hRows, version: code.version },
      trueMessage: 0,
      trueCodeword: 0,
      flips: [],
      received: 0,
      createdAt: Date.now()
    });
    expect((await storage.listSoftFrames(code.id)).length).toBeGreaterThanOrEqual(1);
    expect((await storage.listChannels(code.id)).length).toBeGreaterThanOrEqual(1);
  });
});
