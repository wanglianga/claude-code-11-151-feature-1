import { bit, toBits, vecMat, weight } from './gf2';
import { encode, recoverMessage, syndrome } from './code';
import type { CodeDef } from './types';

/**
 * 软信息（整数代价表）译码。
 *
 * 模型：接收帧对每个位置 j 给出两个非负整数代价 (c0_j, c1_j)：
 *   c0_j = 该位判为 0 所付代价；c1_j = 该位判为 1 所付代价；两者同为 0 即“擦除”。
 * 对一个候选码字 x，总分 = Σ_j c_{x_j, j}（x_j 为 x 的第 j 位）。
 * 目标：只在已发布线性码的码字空间内求最小总分，并找出达到最小分的全部码字。
 *
 * 纪律：
 * - 不使用基础半径 t（软信息取代“重量 ≤ t”的硬模型）；
 * - 代价是整数分值，直接相加比较，不把低代价误解释成“概率”相乘/相加；
 * - 基础信道真值、逐位翻转 flips 等在数据层面从不传入本模块任何入口；
 * - 数目必须是精确整数，任意显示上限不影响计数（截断只发生在 UI 展示层）。
 *
 * 两种求解结构（开发者可任选，均由本模块提供）：
 * - 逐消息枚举：遍历全部 2^k 条消息，逐字按整数代价表评分取最小；
 *   状态少（当前最优分、并列数、字典序最小码字），但评分次数是 2^k。
 * - 位置综合 DP：沿比特位置推进，state = 部分综合 H·x[0..j)，
 *   维护该状态的最小代价与计数，最终只取零综合。状态数为 2^(n-k)，
 *   为保证回溯，保留每一层的全部状态信息（层数 × 状态数）。
 * 两者给出相同的最小总分、精确并列数与字典序最小码字。
 */

/** 单侧的 0/1 代价；两者同为 0 表示该位擦除（两种取值等代价）。 */
export interface PositionCost {
  c0: number;
  c1: number;
}

/** 一帧软接收：n 个位置的整数代价。 */
export type SoftFrame = PositionCost[];

export const SOFT_MAX_K = 16;
export const SOFT_MAX_PARITY = 12;

/** 软信息资格检查结果（k≤16、n-k≤12、0<k<n）。 */
export interface SoftEligibility {
  eligible: boolean;
  reason?: string;
  n: number;
  k: number;
  /** 码空间维数（消息数 2^k）。 */
  spaceExponent: number;
  /** 校验状态数 2^(n-k)。 */
  stateExponent: number;
}

export function softEligibility(code: CodeDef): SoftEligibility {
  const { n, k } = code;
  const parity = n - k;
  const common = { n, k, spaceExponent: k, stateExponent: parity };
  if (!Number.isInteger(k) || !Number.isInteger(n) || k <= 0 || k >= n) {
    return { eligible: false, reason: `尺寸非法：要求 0 < k < n（当前 n=${n}, k=${k}）`, ...common };
  }
  if (k > SOFT_MAX_K) {
    return { eligible: false, reason: `k=${k} 超过软信息译码上限 ${SOFT_MAX_K}`, ...common };
  }
  if (parity > SOFT_MAX_PARITY) {
    return { eligible: false, reason: `n-k=${parity} 超过软信息译码上限 ${SOFT_MAX_PARITY}`, ...common };
  }
  if (n > 32) {
    return { eligible: false, reason: `n=${n} 超过位掩码上限 32`, ...common };
  }
  return { eligible: true, ...common };
}

/** 代价项合法性：必须是非负的安全整数。擦除 = (0,0)。 */
export function isValidCostValue(v: number): boolean {
  return Number.isSafeInteger(v) && v >= 0;
}

export interface SoftFrameIssue {
  level: 'error' | 'warning';
  message: string;
}

/** 检查一帧软代价表：长度与码字宽度一致、每个分量为合法整数。 */
export function validateSoftFrame(frame: SoftFrame, n: number): SoftFrameIssue[] {
  const issues: SoftFrameIssue[] = [];
  if (frame.length !== n) {
    issues.push({ level: 'error', message: `代价表长度 ${frame.length} 与码字长度 n=${n} 不一致` });
    return issues;
  }
  const bad = frame.some((p) => !isValidCostValue(p.c0) || !isValidCostValue(p.c1));
  if (bad) {
    issues.push({ level: 'error', message: '代价必须是非负的安全整数（0 表示该位取该值不付代价）' });
    return issues;
  }
  // 任一码字的总分是每位取一侧代价之和；最大可能总分必须仍在安全整数范围内，
  // 否则加法会丢精度，违反“整数分值不丢精度”的约束。
  let worstTotal = 0;
  for (const p of frame) worstTotal += Math.max(p.c0, p.c1);
  if (!Number.isSafeInteger(worstTotal)) {
    issues.push({
      level: 'error',
      message: `逐位代价之和上界 ${worstTotal} 超出安全整数范围，加法可能丢精度；请降低单值量级`
    });
    return issues;
  }
  if (frame.every((p) => p.c0 === 0 && p.c1 === 0)) {
    issues.push({
      level: 'warning',
      message: '整帧全部位置都为擦除（0,0）：没有区分信息，码空间中每个码字总分都是 0，全部码字并列最优'
    });
  }
  return issues;
}

/** 全 0 代价帧（所有位置擦除）。 */
export function erasedFrame(n: number): SoftFrame {
  return Array.from({ length: n }, () => ({ c0: 0, c1: 0 }));
}

/** 硬判决：每位置取代价较小的一侧；两侧同分/擦除记“两可”（null）。仅对照展示。 */
export type HardBit = 0 | 1 | null;

export function hardDecision(frame: SoftFrame): { bits: HardBit[]; received: number } {
  let received = 0;
  const bits: HardBit[] = frame.map((p, j) => {
    if (p.c0 === p.c1) return null;
    const v: 0 | 1 = p.c1 < p.c0 ? 1 : 0;
    if (v === 1) received |= 1 << j;
    return v;
  });
  return { bits, received: received >>> 0 };
}

/** 评估一个码字在当前帧上的总分与逐位贡献。 */
export interface CodewordScore {
  codeword: number;
  total: number;
  contributions: number[];
}

export function scoreCodeword(frame: SoftFrame, codeword: number): CodewordScore {
  const contributions: number[] = new Array(frame.length);
  let total = 0;
  for (let j = 0; j < frame.length; j++) {
    const c = bit(codeword, j) === 1 ? frame[j].c1 : frame[j].c0;
    contributions[j] = c;
    total += c;
  }
  return { codeword: codeword >>> 0, total, contributions };
}

/** 逐位“改判代价”：|c0-c1|，即从当前判定翻到另一侧需多付的代价。 */
export function flipCostsOf(frame: SoftFrame): number[] {
  return frame.map((p) => Math.abs(p.c0 - p.c1));
}

/** 码字序：按位串字典序（位下标 0 为最高位）比较；数值小者在前。 */
function compareLex(a: number, b: number, n: number): number {
  const sa = toBits(a, n);
  const sb = toBits(b, n);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

/**
 * 同长度前缀的字典序比较（位下标 0 为最高位）。
 * 注意：不能直接用 `p < q` 比较掩码数值——数值大小以最高下标为最高位，
 * 与“下标 0 在前”的字典序恰好相反，会选出错误的最优码字。
 */
function comparePrefixEqualLength(a: number, b: number, len: number): number {
  for (let j = 0; j < len; j++) {
    const ba = (a >>> j) & 1;
    const bb = (b >>> j) & 1;
    if (ba !== bb) return ba - bb;
  }
  return 0;
}

export interface SoftDpStats {
  /** 状态数 2^(n-k)。 */
  stateCount: number;
  /** 各层（0..n）实际存留的状态数之和（回溯所需驻留）。 */
  layerStatesRetained: number;
  /** 层数（n+1）。 */
  layers: number;
  /** 实际考察的状态 × 分支转移数。 */
  transitions: number;
  /** 回溯时从最后一层到第一层重建码字所用的步数。 */
  backtrackSteps: number;
  /** 开始求解前为首层准备（表初始化）的等待时间，毫秒。 */
  startWaitMs: number;
}

/** 两种求解引擎的候选结果（不含消息反求）。 */
export interface SoftCoreResult {
  engine: 'messages' | 'dp';
  /** 最小总分。 */
  minCost: number;
  /** 达到最小总分的合法码字数（精确整数）。 */
  optimalCount: number;
  /** 并列最优码字中字典序最小者（按位串下标 0 在前比较）。 */
  bestCodeword: number;
  /** 逐位贡献（按 bestCodeword 的位取值）。 */
  bestContributions: number[];
  /** 逐位改判代价 |c0-c1|。 */
  flipCosts: number[];
  /** 评分/转移计数。 */
  scoreEvaluations: number;
  /** DP 专用统计。 */
  dp?: SoftDpStats;
}

/**
 * 逐消息枚举引擎：遍历全部 2^k 条消息，c = m·G，逐字按整数代价表评分。
 * 状态少（当前最小分、并列数、字典序最小码字、其逐位贡献与翻位代价），
 * 但评分次数固定为 2^k。
 */
export function solveByMessages(code: CodeDef, frame: SoftFrame): SoftCoreResult {
  const { k, n } = code;
  const total = 1 << k;
  let minCost = Infinity;
  let optimalCount = 0;
  let bestCodeword = 0;
  let scoreEvaluations = 0;
  for (let m = 0; m < total; m++) {
    const cw = encode(code, m);
    let cost = 0;
    for (let j = 0; j < n; j++) cost += bit(cw, j) === 1 ? frame[j].c1 : frame[j].c0;
    scoreEvaluations++;
    if (cost < minCost) {
      minCost = cost;
      optimalCount = 1;
      bestCodeword = cw;
    } else if (cost === minCost) {
      optimalCount++;
      if (compareLex(cw, bestCodeword, n) < 0) bestCodeword = cw;
    }
  }
  const best = scoreCodeword(frame, bestCodeword);
  return {
    engine: 'messages',
    minCost: minCost === Infinity ? 0 : minCost,
    optimalCount,
    bestCodeword,
    bestContributions: best.contributions,
    flipCosts: flipCostsOf(frame),
    scoreEvaluations
  };
}

interface DpLayer {
  cost: number[]; // 每个状态的最小累计代价（Infinity = 不可达）
  count: number[]; // 达到该最小代价的前缀个数（精确）
  prefix: number[]; // 达到该最小代价的字典序最小前缀（位掩码，位 j 取第 j 位）
}

function newLayer(stateCount: number): DpLayer {
  return {
    cost: new Array<number>(stateCount).fill(Infinity),
    count: new Array<number>(stateCount).fill(0),
    prefix: new Array<number>(stateCount).fill(0)
  };
}

/**
 * 位置综合 DP 引擎。
 *
 * 状态 = 部分综合 H·x[0..j)ᵀ，取值 0..2^(n-k)-1。
 * 逐位推进：x_j = 0 分支代价 +c0_j、状态不变；x_j = 1 分支代价 +c1_j、
 * 状态 ⊕ H 的第 j 列。每个状态只保留“最小累计代价、达到该代价的前缀计数、
 * 该代价下的字典序最小前缀”，并保存全部 n+1 层以支持回溯。
 * 最终只取第 n 层的零综合：最小总分、精确计数、字典序最小码字。
 *
 * 正确性：代价逐位可加且非负，后续代价只依赖综合状态、不依赖前缀内容，
 * 故“到达某状态的最小代价”是该状态可用的最优子问题；不计入更贵前缀
 * 不会错过全局最优（更贵前缀在任何同状态延伸下都更贵）。计数按前缀一一对应累加。
 */
export function solveByDp(code: CodeDef, frame: SoftFrame): SoftCoreResult {
  const { n } = code;
  const parity = n - code.k;
  const stateCount = 1 << parity;
  const setupStart = perfNow();

  const hColOffset = new Int32Array(n); // H 第 j 列对应的综合增量
  for (let j = 0; j < n; j++) {
    let v = 0;
    for (let i = 0; i < parity; i++) if (bit(code.hRows[i], j) === 1) v |= 1 << i;
    hColOffset[j] = v;
  }

  const layers: DpLayer[] = new Array(n + 1);
  layers[0] = newLayer(stateCount);
  layers[0].cost[0] = 0;
  layers[0].count[0] = 1;
  let layerStatesRetained = 1;
  let transitions = 0;
  const startWaitMs = perfNow() - setupStart; // 首层空表就绪前的准备等待

  for (let j = 0; j < n; j++) {
    const prev = layers[j];
    const next = newLayer(stateCount);
    const off = hColOffset[j];
    const c0 = frame[j].c0;
    const c1 = frame[j].c1;
    const bitMask = 1 << j;
    for (let s = 0; s < stateCount; s++) {
      const base = prev.cost[s];
      if (base === Infinity) continue;
      transitions += 2; // 该状态的两个分支（取 0 / 取 1）
      const cnt = prev.count[s];
      const pfx = prev.prefix[s];

      // x_j = 0
      const cost0 = base + c0;
      if (cost0 < next.cost[s]) {
        next.cost[s] = cost0;
        next.count[s] = cnt;
        next.prefix[s] = pfx;
      } else if (cost0 === next.cost[s]) {
        next.count[s] += cnt;
        if (comparePrefixEqualLength(pfx, next.prefix[s], j + 1) < 0) next.prefix[s] = pfx;
      }

      // x_j = 1
      const s1 = s ^ off;
      const cost1 = base + c1;
      const pfx1 = pfx | bitMask;
      if (cost1 < next.cost[s1]) {
        next.cost[s1] = cost1;
        next.count[s1] = cnt;
        next.prefix[s1] = pfx1;
      } else if (cost1 === next.cost[s1]) {
        next.count[s1] += cnt;
        if (comparePrefixEqualLength(pfx1, next.prefix[s1], j + 1) < 0) next.prefix[s1] = pfx1;
      }
    }
    let retained = 0;
    for (let s = 0; s < stateCount; s++) if (next.cost[s] !== Infinity) retained++;
    layerStatesRetained += retained;
    layers[j + 1] = next;
  }

  const last = layers[n];
  const minCost = last.cost[0];
  const optimalCount = last.count[0];

  // 回溯：从第 n 层零综合状态起，逐层读出该位取值（来自该层保存的最小前缀），
  // 并把状态退回前一层；每层一步，共 n 步。因每层都持有最小前缀，回溯结果
  // 与 last.prefix[0] 一致，这里以逐层回溯作为“读回最优码字”的显式过程。
  let stateAtLayer = 0;
  let rebuilt = 0;
  let backtrackSteps = 0;
  for (let j = n - 1; j >= 0; j--) {
    const prefixHere = layers[j + 1].prefix[stateAtLayer];
    const chosenBit = bit(prefixHere, j);
    if (chosenBit === 1) rebuilt |= 1 << j;
    stateAtLayer ^= chosenBit === 1 ? hColOffset[j] : 0;
    backtrackSteps++;
  }
  rebuilt = rebuilt >>> 0;

  const best = scoreCodeword(frame, rebuilt);
  return {
    engine: 'dp',
    minCost: minCost === Infinity ? 0 : minCost,
    optimalCount,
    bestCodeword: rebuilt,
    bestContributions: best.contributions,
    flipCosts: flipCostsOf(frame),
    scoreEvaluations: transitions,
    dp: {
      stateCount,
      layerStatesRetained,
      layers: n + 1,
      transitions,
      backtrackSteps,
      startWaitMs
    }
  };
}

function perfNow(): number {
  return typeof performance !== 'undefined' ? performance.now() : 0;
}

/** 完整的软译码结果：核心求解 + 由 G 反求消息 + 合法性旁证。 */
export interface SoftDecodeResult extends SoftCoreResult {
  /** 由字典序最小最优码字经 G 反求的消息；失败为 null。 */
  bestMessage: number | null;
  /** 回代：m·G 是否恰等于该最优码字。 */
  messageVerified: boolean;
  /** 该最优码字的综合（理论上为 0，作为合法性旁证）。 */
  syndromeOfBest: number;
  /** 另一引擎的交叉核对结果。 */
  crossCheck: {
    engine: 'messages' | 'dp';
    minCost: number;
    optimalCount: number;
    bestCodeword: number;
    agrees: boolean;
  };
}

export type SoftEngine = 'messages' | 'dp';

/** 统一入口：求解并反求消息。frame 不得含任何信道真值（由调用方保证）。 */
export function softDecode(code: CodeDef, frame: SoftFrame, engine: SoftEngine): SoftDecodeResult {
  const el = softEligibility(code);
  if (!el.eligible) throw new Error(`码不满足软信息译码条件：${el.reason}`);
  const errors = validateSoftFrame(frame, code.n).filter((i) => i.level === 'error');
  if (errors.length > 0) throw new Error(`软接收帧非法：${errors.map((i) => i.message).join('；')}`);

  const core = engine === 'dp' ? solveByDp(code, frame) : solveByMessages(code, frame);
  const other = engine === 'dp' ? solveByMessages(code, frame) : solveByDp(code, frame);
  const agrees =
    other.minCost === core.minCost &&
    other.optimalCount === core.optimalCount &&
    other.bestCodeword === core.bestCodeword;
  const bestMessage = core.optimalCount > 0 ? recoverMessage(code, core.bestCodeword) : null;
  const messageVerified = bestMessage !== null && encode(code, bestMessage) === core.bestCodeword;
  return {
    ...core,
    bestMessage,
    messageVerified,
    syndromeOfBest: syndrome(code, core.bestCodeword),
    crossCheck: {
      engine: other.engine,
      minCost: other.minCost,
      optimalCount: other.optimalCount,
      bestCodeword: other.bestCodeword,
      agrees
    }
  };
}

/** 全码字对照：逐字“直接求和”独立评分，不借用 DP 状态合并或逐消息的字典序挑选。 */
export interface CodewordTableRow {
  message: number;
  codeword: number;
  total: number;
  contributions: number[];
}

export interface CodewordTable {
  /** 码空间码字总数 2^k（精确）。 */
  codewordCount: number;
  /** 独立直接求和得到的最小总分。 */
  minCost: number;
  /** 达到最小总分的码字数（精确）。 */
  optimalCount: number;
  /** 字典序最小最优码字。 */
  bestCodeword: number;
  /** 逐消息明细（最多 limit 条，limit 不影响以上计数）。 */
  rows: CodewordTableRow[];
  /** 明细熄灭的条数（= 总数 - rows.length）。 */
  omitted: number;
  /** 实际执行的逐字评分次数（= 2^k）。 */
  evaluations: number;
}

export function buildCodewordTable(code: CodeDef, frame: SoftFrame, limit = 512): CodewordTable {
  const el = softEligibility(code);
  if (!el.eligible) throw new Error(`码不满足软信息译码条件：${el.reason}`);
  if (frame.length !== code.n) throw new Error('软接收帧长度与码字长度不一致');
  const { k, n } = code;
  const total = 1 << k;
  let minCost = Infinity;
  let optimalCount = 0;
  let bestCodeword = 0;
  const rows: CodewordTableRow[] = [];
  let evaluations = 0;
  for (let m = 0; m < total; m++) {
    const cw = encode(code, m);
    const contributions: number[] = new Array(n);
    let totalCost = 0;
    // 直接逐位按整数代价求和（独立路径，不复用 DP 或逐消息引擎）
    for (let j = 0; j < n; j++) {
      const c = ((cw >>> j) & 1) === 1 ? frame[j].c1 : frame[j].c0;
      contributions[j] = c;
      totalCost += c;
    }
    evaluations++;
    if (totalCost < minCost) {
      minCost = totalCost;
      optimalCount = 1;
      bestCodeword = cw;
    } else if (totalCost === minCost) {
      optimalCount++;
      if (compareLex(cw, bestCodeword, n) < 0) bestCodeword = cw;
    }
    if (rows.length < limit) rows.push({ message: m, codeword: cw, total: totalCost, contributions });
  }
  return {
    codewordCount: total,
    minCost: minCost === Infinity ? 0 : minCost,
    optimalCount,
    bestCodeword,
    rows,
    omitted: total - rows.length,
    evaluations
  };
}

/** 软页的裁定措辞：并列 = 多个码字同分，展示字典序最小者但必须声明并非唯一。 */
export function softVerdictText(optimalCount: number): string {
  if (optimalCount === 0) return '无码字（码空间为空，不应发生）';
  if (optimalCount === 1) return '唯一最优码字：在该整数代价模型下给出推荐（不是“真相保证”）';
  return `并列最优：共有 ${optimalCount} 个码字总分同为最小，按字典序展示其中最小者（并非唯一）`;
}

/** 由消息求码字的显式包装，便于界面在“m ↔ c”两向对照。 */
export function encodeMessage(code: CodeDef, m: number): number {
  return vecMat(m, code.gRows, code.n);
}

/** 码字汉明重量（仅展示/校验，不参与求解）。 */
export function weightOf(v: number): number {
  return weight(v);
}
