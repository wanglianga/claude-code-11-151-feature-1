/**
 * 软信息译码基准：合法的 (24,16) 线性码 + 连续 500 帧整数代价表。
 * 运行：npm run bench:soft
 *
 * 记录两种求解结构的实际工作量：
 *  - 逐消息枚举：每帧遍历 2^k 条消息逐字按整数代价评分；
 *    统计“字评分次数”(2^k)、“位评分次数”(2^k × n)、准备/开始等待与总耗时。
 *  - 位置综合 DP：沿 n 个位置推进，state = 部分综合 H·x[0..j)；
 *    统计综合转移次数、各层回溯驻留的状态数、回溯步数、开始等待与总耗时。
 * 并逐帧比较两者给出的最小总分、精确并列数与字典序最小码字。
 * 另抽样子集用“全码字直接求和”独立核对，防止并行计数与回溯出现偏差。
 *
 * 码由满秩 H = [A | I8] 经零空间构造满秩 G（并非随手拼凑不相容 H），
 * 发布检查会再次验证 rank(G)=16、rank(H)=8、G·Hᵀ=0。
 */
import { publishDraft } from '../src/lib/code';
import { validateDraft } from '../src/lib/code';
import { largeSoftDraft } from '../src/lib/presets';
import {
  buildCodewordTable,
  solveByDp,
  solveByMessages,
  softEligibility
} from '../src/lib/soft';
import { Rng } from '../src/lib/rng';
import type { SoftFrame } from '../src/lib/soft';

const FRAMES = 500;
const SEED = 20261205;
const MAX_COST = 9;
const VERIFY_FRAMES = 40;

function fmt(n: number): string {
  return n.toLocaleString('en-US');
}

function main(): void {
  const draft = largeSoftDraft();
  const errors = validateDraft(draft).filter((i) => i.level === 'error');
  if (errors.length > 0) throw new Error('草稿校验失败：' + errors.map((e) => e.message).join('; '));
  const code = publishDraft(draft, 'bench-soft-(24,16)');
  const el = softEligibility(code);
  if (!el.eligible) throw new Error('码不满足软信息条件：' + el.reason);

  console.log('=== 软信息译码基准（整数代价）===');
  console.log(`码 (n=${code.n}, k=${code.k}) v${code.version}：rank(G)=16、rank(H)=8、G·Hᵀ=0 均由发布检查确认`);
  console.log(`码空间 2^k = ${fmt(1 << code.k)}；综合状态 2^(n-k) = ${fmt(1 << (code.n - code.k))}`);
  console.log(`连续 ${FRAMES} 帧，单位代价 0..${MAX_COST}，种子 ${SEED}；不使用半径 t`);

  const rng = new Rng(SEED);
  const frames: SoftFrame[] = Array.from({ length: FRAMES }, () =>
    Array.from({ length: code.n }, () => ({
      c0: rng.int(MAX_COST + 1),
      c1: rng.int(MAX_COST + 1)
    }))
  );

  let tieFrames = 0;
  let mismatch = 0;
  const dpTotals = { transitions: 0, retained: 0, backtrack: 0, startWait: 0, ms: 0, bitScorings: 0 };
  const msgTotals = { wordScorings: 0, bitScorings: 0, ms: 0 };

  for (const frame of frames) {
    const t0 = performance.now();
    const dp = solveByDp(code, frame);
    dpTotals.ms += performance.now() - t0;
    const t1 = performance.now();
    const msgs = solveByMessages(code, frame);
    msgTotals.ms += performance.now() - t1;

    dpTotals.transitions += dp.dp?.transitions ?? 0;
    dpTotals.retained += dp.dp?.layerStatesRetained ?? 0;
    dpTotals.backtrack += dp.dp?.backtrackSteps ?? 0;
    dpTotals.startWait += dp.dp?.startWaitMs ?? 0;
    dpTotals.bitScorings += dp.scoreEvaluations; // 每次转移评 1 位
    msgTotals.wordScorings += msgs.scoreEvaluations; // 每字一次
    msgTotals.bitScorings += msgs.scoreEvaluations * code.n; // 每字 n 位

    if (msgs.minCost !== dp.minCost || msgs.optimalCount !== dp.optimalCount || msgs.bestCodeword !== dp.bestCodeword) {
      mismatch++;
    }
    if (dp.optimalCount > 1) tieFrames++;

    // 抽样子集：全码字“直接求和”独立核对（2^k 次逐字评估）
    if (frames.indexOf(frame) < VERIFY_FRAMES) {
      const table = buildCodewordTable(code, frame, 1 << code.k);
      if (table.minCost !== dp.minCost || table.optimalCount !== dp.optimalCount || table.bestCodeword !== dp.bestCodeword) {
        throw new Error(`独立直接求和与 DP 不一致：frame ${frames.indexOf(frame)}`);
      }
    }
  }

  console.log('\n--- 逐消息枚举引擎（少量当前字状态，评分随 2^k 增长）---');
  console.log(`  字评分次数总数    : ${fmt(msgTotals.wordScorings)}（${FRAMES} 帧 × ${fmt(1 << code.k)} = ${fmt(FRAMES * (1 << code.k))}）`);
  console.log(`  位评分次数总数    : ${fmt(msgTotals.bitScorings)}（每字 ${code.n} 位 × 2^k）`);
  console.log(`  总耗时            : ${msgTotals.ms.toFixed(2)} ms（${(msgTotals.ms / FRAMES).toFixed(4)} ms/帧）`);

  console.log('\n--- 位置综合 DP 引擎（合并综合状态，保留各层回溯信息）---');
  console.log(`  综合转移总数      : ${fmt(dpTotals.transitions)}（${(dpTotals.transitions / FRAMES).toFixed(1)}/帧）`);
  console.log(`  位评分次数总数    : ${fmt(dpTotals.bitScorings)}（每次转移评 1 位）`);
  console.log(`  各层回溯驻留合计  : ${fmt(dpTotals.retained)} 个状态实例（${(dpTotals.retained / FRAMES).toFixed(1)}/帧）`);
  console.log(`  回溯步数合计      : ${fmt(dpTotals.backtrack)}（每帧 n=${code.n} 步）`);
  console.log(`  开始等待合计      : ${dpTotals.startWait.toFixed(3)} ms（首层空表准备）`);
  console.log(`  总耗时            : ${dpTotals.ms.toFixed(2)} ms（${(dpTotals.ms / FRAMES).toFixed(4)} ms/帧）`);

  console.log('\n--- 一致性 ---');
  console.log(`  两引擎最小分/并列数/字典序码字不一致帧数 : ${mismatch}`);
  console.log(`  出现并列最优的帧数 : ${tieFrames}（用于验证精确并列计数）`);
  console.log(`  独立直接求和核对   : 前 ${VERIFY_FRAMES} 帧全部一致`);
  if (mismatch !== 0) throw new Error('两引擎结果不一致');
  console.log('\n=== 基准结束 ===');
}

main();
