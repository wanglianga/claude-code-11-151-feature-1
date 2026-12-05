import { bit } from './gf2';
import { emptyDraft, gridFromRows, nullspaceBasis, rowsFromGrid } from './code';
import type { MatrixDraft } from './types';

/**
 * 内置 7 位汉明例（题给约定）：
 * - n=7, k=4，H 的 7 列依次为 1..7 的三位二进制，低位在第一行；
 * - 消息放在第 3、5、6、7 号位（下标 2、4、5、6），
 *   第 1、2、4 号位（下标 0、1、3）由校验式解出；
 * - 码字位序按“号位 1..7”排列，故不假定前 k 位是消息。
 */
export function hamming74Draft(): MatrixDraft {
  const n = 7;
  const k = 4;
  const d = emptyDraft(n, k);
  // H：第 j 列（j=0..6）为数值 j+1 的 3 位二进制，低位放第一行。
  for (let j = 0; j < n; j++) {
    const value = j + 1;
    for (let i = 0; i < 3; i++) d.h[i][j] = bit(value, i);
  }
  // 消息位（号位）3,5,6,7 -> 下标 2,4,5,6；校验位号位 1,2,4 -> 下标 0,1,3。
  const messagePositions = [2, 4, 5, 6];
  const parityPositions = [0, 1, 3];
  // 对每条消息基底，构造该位为 1、其余消息位为 0 的消息，
  // 在满足 H·cᵀ=0 的约束下解出三个校验位。
  messagePositions.forEach((mp) => {
    const c = new Array<number>(n).fill(0);
    c[mp] = 1;
    // 综合方程（按 H 行）：每行在消息位上的已知贡献必须由校验位抵消；
    // 校验位下标 0,1,3 对应 H 列 1、2、4，恰为各自行上唯一的校验列。
    for (let row = 0; row < 3; row++) {
      let known = 0;
      for (const p of messagePositions) known ^= d.h[row][p] & c[p];
      c[parityPositions[row]] = known;
    }
    d.g[messagePositions.indexOf(mp)] = c;
  });
  return d;
}

/** 由 H 经零空间直接生成满秩 G 的草稿（G 行序即零空间基底顺序）。 */
function draftFromH(h: number[][], n: number, k: number): MatrixDraft {
  const basis = nullspaceBasis(rowsFromGrid(h), n);
  if (basis.length !== k) throw new Error('零空间维数与 k 不符');
  return { n, k, g: gridFromRows(basis, n), h: h.map((r) => [...r]) };
}

/**
 * 歧义例：含重复 H 列但 H 仍满行秩的 (7,4) 码。
 * 列集合（低位第一行的列值）为 1,2,4,6,5,3,3 —— 末两列同为 3，
 * 但列中包含 1/2/4 三个基向量，故行秩仍为 3，可正常发布。
 * 翻倒数两个位置之一会得到相同综合，t=1 时即出现同重量歧义候选。
 */
export function ambiguousDraft(): MatrixDraft {
  const n = 7;
  const k = 4;
  const colValues = [1, 2, 4, 6, 5, 3, 3];
  const h: number[][] = Array.from({ length: 3 }, () => new Array<number>(n).fill(0));
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < 3; i++) h[i][j] = bit(colValues[j], i);
  }
  return draftFromH(h, n, k);
}

/**
 * 非系统 G 小例 (n=6,k=3)：先任取满秩 H，再由零空间取 G，
 * G 的任意 k 列都不保证构成单位阵，强调“不能假定前 k 位即消息”。
 */
export function nonsystematicDraft(): MatrixDraft {
  const n = 6;
  const k = 3;
  const h = [
    [1, 1, 0, 1, 0, 0],
    [1, 0, 1, 0, 1, 0],
    [0, 1, 1, 0, 0, 1]
  ];
  return draftFromH(h, n, k);
}
