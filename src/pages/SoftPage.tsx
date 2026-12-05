import { useEffect, useMemo, useState } from 'react';
import { toBits, weight } from '../lib/gf2';
import { decode } from '../lib/decode';
import {
  buildCodewordTable,
  erasedFrame,
  flipCostsOf,
  hardDecision,
  softDecode,
  softEligibility,
  softVerdictText,
  validateSoftFrame
} from '../lib/soft';
import { repetitionDraft, repetitionSoftSample } from '../lib/presets';
import { publishDraft, uid } from '../lib/code';
import { storage } from '../lib/storage';
import type { CodeDef, SoftFrameRecord } from '../lib/types';
import type { SoftEngine, SoftFrame } from '../lib/soft';
import { BitRow } from '../components/BitRow';

interface SoftPageProps {
  codes: CodeDef[];
  selected: CodeDef | null;
  onSelect: (id: string) => void;
  onChanged: () => Promise<void>;
}

const MAX_DISPLAY_ROWS = 512;

/** 把输入框字符串收敛为合法整数代价（非法则回退 0）。 */
function coerceCost(raw: string): number {
  const v = Number(raw);
  return Number.isFinite(v) && Number.isSafeInteger(v) && v >= 0 ? v : 0;
}

/** 按目标码宽度对齐帧：保留重叠前段，多余截断，新增补擦除。 */
function alignFrame(frame: SoftFrame, n: number): SoftFrame {
  return Array.from({ length: n }, (_, j) =>
    j < frame.length ? { c0: frame[j].c0, c1: frame[j].c1 } : { c0: 0, c1: 0 }
  );
}

function snapshotToCode(rec: SoftFrameRecord, baseName: string, createdAt: number): CodeDef {
  return {
    // 用带版本后缀的独立 id，避免与已发布的新版本同 id 造成下拉框归属混淆
    id: `${rec.codeId}#v${rec.codeVersion}`,
    name: `${baseName}@v${rec.codeVersion} 快照`,
    n: rec.snapshot.n,
    k: rec.snapshot.k,
    gRows: rec.snapshot.gRows,
    hRows: rec.snapshot.hRows,
    createdAt,
    version: rec.snapshot.version
  };
}

export function SoftPage({ codes, selected, onSelect, onChanged }: SoftPageProps): JSX.Element {
  const [engine, setEngine] = useState<SoftEngine>('dp');
  const initialCode = selected ?? codes[0] ?? null;
  const [activeCode, setActiveCode] = useState<CodeDef | null>(initialCode);
  // 初始帧：若默认码正是三位重复码则用样例，否则全擦除以便用户逐位填写
  const [frame, setFrame] = useState<SoftFrame>(() =>
    initialCode && initialCode.n === 3 && initialCode.k === 1
      ? repetitionSoftSample()
      : erasedFrame(initialCode?.n ?? 3)
  );
  const [frameCodeId, setFrameCodeId] = useState<string | null>(
    initialCode && initialCode.n === 3 && initialCode.k === 1 ? initialCode.id : null
  );
  const [notice, setNotice] = useState<string | null>(null);
  const [records, setRecords] = useState<SoftFrameRecord[]>([]);
  const [hardT, setHardT] = useState(1);
  const [selectedPosition, setSelectedPosition] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);

  // 当前码变化时刷新软帧列表
  useEffect(() => {
    if (!activeCode) {
      setRecords([]);
      return;
    }
    let cancelled = false;
    void storage.listSoftFrames(activeCode.id).then((list) => {
      if (!cancelled) setRecords(list);
    });
    return () => {
      cancelled = true;
    };
  }, [activeCode]);

  const code = activeCode;

  // 已发布码中可直接复用的三位重复码
  const repetitionCode = useMemo(
    () => codes.find((c) => c.n === 3 && c.k === 1 && c.gRows.length === 1 && c.gRows[0] === 0b111) ?? null,
    [codes]
  );

  // 帧随当前码宽度对齐：仅在“帧来源码/长度”不匹配时重算
  const effectiveFrame = useMemo<SoftFrame>(() => {
    if (!code) return frame;
    if (frameCodeId === code.id && frame.length === code.n) return frame;
    return alignFrame(frame, code.n);
  }, [code, frame, frameCodeId]);

  const eligibility = useMemo(() => (code ? softEligibility(code) : null), [code]);

  const issues = useMemo(
    () => (code ? validateSoftFrame(effectiveFrame, code.n) : []),
    [code, effectiveFrame]
  );
  const errors = issues.filter((i) => i.level === 'error');

  const hard = useMemo(() => hardDecision(effectiveFrame), [effectiveFrame]);

  const soft = useMemo(() => {
    if (!code || !eligibility?.eligible || errors.length > 0) return null;
    try {
      return softDecode(code, effectiveFrame, engine);
    } catch {
      return null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code, effectiveFrame, engine, eligibility?.eligible, errors.length]);

  const hardRef = useMemo(() => {
    if (!code || !soft) return null;
    try {
      return decode(code, hard.received, hardT, 'enumerate');
    } catch {
      return null;
    }
  }, [code, soft, hard.received, hardT]);

  const table = useMemo(() => {
    if (!code || !eligibility?.eligible || errors.length > 0) return null;
    try {
      return buildCodewordTable(code, effectiveFrame, MAX_DISPLAY_ROWS);
    } catch {
      return null;
    }
  }, [code, effectiveFrame, eligibility?.eligible, errors.length]);

  const changeCode = (next: CodeDef | null): void => {
    setActiveCode(next);
    setSelectedPosition(null);
    if (!next) return;
    setFrame((prev) => alignFrame(prev, next.n));
    if (frameCodeId !== null) setFrameCodeId(next.id);
  };

  const adoptFrame = (next: SoftFrame, codeId: string | null): void => {
    setFrame(next.map((p) => ({ ...p })));
    setFrameCodeId(codeId);
    setSelectedPosition(null);
  };

  const setCost = (j: number, side: 'c0' | 'c1', raw: string): void => {
    if (!code) return;
    const v = coerceCost(raw);
    const next = alignFrame(effectiveFrame, code.n).map((p, i) =>
      i === j ? (side === 'c0' ? { c0: v, c1: p.c1 } : { c0: p.c0, c1: v }) : p
    );
    adoptFrame(next, code.id);
  };

  const publishRepetition = async (): Promise<void> => {
    setBusy(true);
    try {
      const next = publishDraft(repetitionDraft(), '三位重复码（软样例）');
      await storage.putCode(next);
      await onChanged();
      onSelect(next.id);
      setActiveCode(next);
      setSelectedPosition(null);
      setFrame(repetitionSoftSample().map((p) => ({ ...p })));
      setFrameCodeId(next.id);
      setNotice('已发布三位重复码 (3,1)。点击“载入三位样例”即可看到软解取 111。');
    } finally {
      setBusy(false);
    }
  };

  const loadSample = (): void => {
    if (!code) return;
    if (code.n !== 3 || code.k !== 1) {
      setNotice('三位样例只适用于 (3,1) 重复码；请先发布并选用三位重复码。');
      return;
    }
    adoptFrame(repetitionSoftSample(), code.id);
    setNotice('已载入三位样例 (0,3)、(0,3)、(10,0)：硬判 001 更靠近 000，但软解应取 111，总分 6 而非 000 的 10。');
  };

  const eraseAll = (): void => {
    if (!code) return;
    adoptFrame(erasedFrame(code.n), code.id);
    setNotice('已把全部位置改为擦除 (0,0)：所有码字同分，界面将展示字典序最小者，但必须声明并非唯一。');
  };

  const saveFrame = async (): Promise<void> => {
    if (!code || !soft) return;
    const rec: SoftFrameRecord = {
      id: uid('soft'),
      codeId: code.id,
      codeVersion: code.version,
      snapshot: {
        n: code.n,
        k: code.k,
        gRows: code.gRows,
        hRows: code.hRows,
        version: code.version
      },
      costs: effectiveFrame.map((p) => ({ c0: p.c0, c1: p.c1 })),
      createdAt: Date.now(),
      label: `最小分 ${soft.minCost} / 并列 ${soft.optimalCount}`
    };
    await storage.putSoftFrame(rec);
    setRecords(await storage.listSoftFrames(code.id));
    setNotice('已保存软接收帧（与当前矩阵和发布版本关联）。');
  };

  const loadRecord = (rec: SoftFrameRecord): void => {
    if (!code) return;
    const current = codes.find((c) => c.id === rec.codeId && c.version === rec.codeVersion);
    if (current) {
      setActiveCode(current);
      setSelectedPosition(null);
      adoptFrame(rec.costs, current.id);
      setNotice('');
    } else {
      const snap = snapshotToCode(rec, code.name, code.createdAt);
      setActiveCode(snap);
      setSelectedPosition(null);
      adoptFrame(rec.costs, snap.id);
      setNotice(
        `该记录基于 v${rec.codeVersion}，当前发布列表不含这一版；本次以记录内的码定义快照独立软求解，` +
          `不修改任何已发布矩阵，也不改写硬译码历史。`
      );
    }
  };

  // 无码可求解：提供一键发布三位重复码（样式最小且完整）
  if (!code) {
    return (
      <div className="panel">
        <h2>软信息译码</h2>
        <p className="muted">还没有已发布码定义。可先在“① 码定义与发布”发布一个码，或直接发布下面的三位重复码。</p>
        <button className="small primary" disabled={busy} onClick={() => void publishRepetition()}>
          发布三位重复码（软样例）
        </button>
      </div>
    );
  }

  const isSnapshotCode = !codes.some((c) => c.id === code.id && c.version === code.version);
  const bestLex = soft ? toBits(soft.bestCodeword, code.n) : '';
  const flipCosts = flipCostsOf(effectiveFrame);

  // 下拉选项：已发布码之外，若当前查看的是快照码，追加一个同 key 的快照项
  const options: Array<{ id: string; label: string }> = codes.map((c) => ({
    id: c.id,
    label: `${c.name} (${c.n},${c.k}) v${c.version}`
  }));
  if (isSnapshotCode) options.push({ id: code.id, label: `${code.name}（快照）` });
  // 若当前 code.id 不在 options（例如快照 id 已被上面补充则无妨），保证 selected 值有效
  const selectValue = options.some((o) => o.id === code.id) ? code.id : options[0].id;

  return (
    <div>
      <div className="panel">
        <h2>
          软信息译码：{code.name} ({code.n},{code.k}) <span className="tag">v{code.version}</span>
          {isSnapshotCode && <span className="tag warn" style={{ marginLeft: 8 }}>快照码（未在当前发布列表）</span>}
        </h2>
        <div className="row">
          <label>
            码
            <select
              value={selectValue}
              onChange={(e) => {
                const next = codes.find((c) => c.id === e.target.value) ?? null;
                changeCode(next);
                if (next) onSelect(next.id);
              }}
              style={{ marginLeft: 6 }}
            >
              {options.map((o) => (
                <option key={o.id} value={o.id}>{o.label}</option>
              ))}
            </select>
          </label>
          <label>
            求解结构
            <select
              value={engine}
              onChange={(e) => setEngine(e.target.value as SoftEngine)}
              style={{ marginLeft: 6 }}
            >
              <option value="dp">沿比特位置维护部分综合的最小代价与计数（保留各层回溯）</option>
              <option value="messages">遍历全部 2^k 条消息逐字评分（少量当前字状态）</option>
            </select>
          </label>
          {!repetitionCode ? (
            <button className="small" disabled={busy} onClick={() => void publishRepetition()}>
              发布三位重复码（软样例）
            </button>
          ) : (
            <button className="small" onClick={() => { changeCode(repetitionCode); onSelect(repetitionCode.id); }}>
              选用三位重复码
            </button>
          )}
          <button className="small" onClick={loadSample} disabled={!eligibility?.eligible}>
            载入三位样例
          </button>
          <button className="small" onClick={eraseAll}>
            全部擦除
          </button>
        </div>
        <p className="muted" style={{ marginTop: 8 }}>
          接收 k≤16 且 n-k≤12 的已发布码：码空间 2<sup>{code.k}</sup>、综合状态 2<sup>{code.n - code.k}</sup>。
          不使用基础半径 t，代价是整数分值直接相加，不把低代价误当概率。
          {!eligibility?.eligible && <span className="tag err" style={{ marginLeft: 8 }}>{eligibility?.reason}</span>}
        </p>
      </div>

      {!eligibility?.eligible ? (
        <div className="panel">
          <span className="tag err">该码不满足软信息译码条件</span> {eligibility?.reason}
          <p className="muted">请到“① 码定义与发布”选用满足 k≤16、n-k≤12 的码，再回到本页。</p>
        </div>
      ) : (
        <>
          <div className="panel">
            <h2>逐位代价（非负整数；两侧同为 0 表示擦除）</h2>
            <p className="muted" style={{ fontSize: 12 }}>
              每个位置填“判为 0 的代价”和“判为 1 的代价”：分值越低越可信。候选码字在每位只取一侧的代价相加，
              总分最小者为最优。下方“最优码字”行可点击某位，看到翻转该高置信位要多付多少分。
            </p>
            <div className="scroll">
              <table className="data soft-cost-table">
                <thead>
                  <tr>
                    <th className="left">位号</th>
                    {Array.from({ length: code.n }, (_, j) => (<th key={j}>{j + 1}</th>))}
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td className="left">c₀（选 0）</td>
                    {effectiveFrame.map((p, j) => (
                      <td key={j}>
                        <input
                          type="number"
                          min={0}
                          step={1}
                          className="cost-input"
                          aria-label={`第 ${j + 1} 位选 0 的代价`}
                          value={p.c0}
                          onChange={(e) => setCost(j, 'c0', e.target.value)}
                        />
                      </td>
                    ))}
                  </tr>
                  <tr>
                    <td className="left">c₁（选 1）</td>
                    {effectiveFrame.map((p, j) => (
                      <td key={j}>
                        <input
                          type="number"
                          min={0}
                          step={1}
                          className="cost-input"
                          aria-label={`第 ${j + 1} 位选 1 的代价`}
                          value={p.c1}
                          onChange={(e) => setCost(j, 'c1', e.target.value)}
                        />
                      </td>
                    ))}
                  </tr>
                  <tr>
                    <td className="left">硬判</td>
                    {hard.bits.map((b, j) => (
                      <td key={j} className={b === null ? 'warn' : ''}>{b === null ? '?' : b}</td>
                    ))}
                  </tr>
                </tbody>
              </table>
            </div>
            {issues.length > 0 && (
              <ul className="issues">
                {issues.map((it, i) => (
                  <li key={i} className={it.level}>
                    <span className={`tag ${it.level === 'error' ? 'err' : 'warn'}`}>
                      {it.level === 'error' ? '错误' : '警告'}
                    </span>{' '}
                    {it.message}
                  </li>
                ))}
              </ul>
            )}
            {notice && <p className="tag ok" style={{ marginTop: 8 }}>{notice}</p>}
          </div>

          {soft && (
            <div className="panel zone-decoder">
              <div className="zone-title">
                🧮 软译码器侧 <span className="tag info">输入只有代价表与码定义 G、H；真值不进入</span>
              </div>
              <div style={{ margin: '8px 0' }}>
                <span className={`verdict ${soft.optimalCount === 1 ? 'unique' : 'ambiguous'}`}>
                  {softVerdictText(soft.optimalCount)}
                </span>
              </div>
              <dl className="kv">
                <dt>最小总分</dt>
                <dd><span className="mono">{soft.minCost.toLocaleString()}</span>（整数分值直接相加）</dd>
                <dt>达到该分的合法码字数</dt>
                <dd>
                  <span className="mono">{soft.optimalCount.toLocaleString()}</span>
                  {soft.optimalCount === 1 ? '（唯一）' : '（并列，非唯一）'}
                </dd>
                <dt>字典序最小码字</dt>
                <dd>
                  <span className="mono">{bestLex}</span>
                  {soft.optimalCount > 1 && <span className="tag warn" style={{ marginLeft: 8 }}>仅展示，并非唯一</span>}
                </dd>
                <dt>由 G 反求消息</dt>
                <dd>
                  {soft.bestMessage === null ? (
                    <span className="tag err">无解（最优码字不在码空间，不应发生）</span>
                  ) : (
                    <>
                      <span className="mono">m = {toBits(soft.bestMessage, code.k)}</span>（整数 {soft.bestMessage}），回代{' '}
                      {soft.messageVerified ? <span className="tag ok">✓ m·G 成立</span> : <span className="tag err">✗ 不成立</span>}；
                      综合 {soft.syndromeOfBest === 0 ? <span className="tag ok">= 0</span> : <span className="tag err">= {soft.syndromeOfBest}</span>}
                    </>
                  )}
                </dd>
                <dt>交叉核对（另一引擎）</dt>
                <dd>
                  {soft.crossCheck.engine === 'dp' ? 'DP' : '逐消息'}：最小分 {soft.crossCheck.minCost}、并列 {soft.crossCheck.optimalCount}、
                  字典序最小 <span className="mono">{toBits(soft.crossCheck.bestCodeword, code.n)}</span>{' '}
                  {soft.crossCheck.agrees ? <span className="tag ok">✓ 一致</span> : <span className="tag err">✗ 不一致</span>}
                </dd>
                {soft.dp && (
                  <><dt>DP 状态 / 层驻留 / 回溯</dt>
                  <dd className="mono" style={{ fontSize: 12 }}>
                    状态数 {soft.dp.stateCount.toLocaleString()} · 各层驻留合计 {soft.dp.layerStatesRetained.toLocaleString()} ·
                    层 {soft.dp.layers} · 转移 {soft.dp.transitions.toLocaleString()} · 回溯 {soft.dp.backtrackSteps} 步 ·
                    开始等待 {soft.dp.startWaitMs.toFixed(3)} ms
                  </dd></>
                )}
                <dt>{soft.engine === 'messages' ? '逐消息评分次数' : 'DP 转移次数'}</dt>
                <dd className="mono">{soft.scoreEvaluations.toLocaleString()}</dd>
              </dl>

              <h3>最优码字逐位贡献（点行中的位查看翻转代价）</h3>
              <BitRow
                value={soft.bestCodeword}
                n={code.n}
                label="最优 c"
                onFlip={(j) => setSelectedPosition(selectedPosition === j ? null : j)}
                highlights={selectedPosition === null ? undefined : new Set([selectedPosition])}
              />
              <div className="scroll">
                <table className="data">
                  <thead>
                    <tr>
                      <th className="left">位号</th>
                      {Array.from({ length: code.n }, (_, j) => (<th key={j}>{j + 1}</th>))}
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td className="left">取位</td>
                      {Array.from({ length: code.n }, (_, j) => (<td key={j} className="mono">{bestLex[j]}</td>))}
                    </tr>
                    <tr>
                      <td className="left">贡献</td>
                      {soft.bestContributions.map((c, j) => (<td key={j} className="mono">{c}</td>))}
                    </tr>
                    <tr>
                      <td className="left">翻转多付</td>
                      {flipCosts.map((c, j) => (
                        <td
                          key={j}
                          className="mono"
                          style={selectedPosition === j ? { background: 'rgba(91,157,255,0.18)', fontWeight: 700 } : undefined}
                        >
                          {c}
                        </td>
                      ))}
                    </tr>
                  </tbody>
                </table>
              </div>
              {selectedPosition !== null && (
                <p className="muted" style={{ marginTop: 8 }}>
                  第 {selectedPosition + 1} 号位：最优取 <span className="mono">{bestLex[selectedPosition]}</span>，现付
                  <span className="mono"> {soft.bestContributions[selectedPosition]}</span> 分；翻到另一侧需多付
                  <span className="mono"> {flipCosts[selectedPosition]}</span> 分（另一侧原本代价
                  <span className="mono"> {Math.max(effectiveFrame[selectedPosition].c0, effectiveFrame[selectedPosition].c1)}</span>）。
                </p>
              )}
              <p className="muted" style={{ fontSize: 12 }}>
                总分 = 逐位贡献之和 = <span className="mono">{soft.bestContributions.reduce((a, b) => a + b, 0)}</span>；
                较低代价只表示更可信，不作概率相加。
              </p>

              <div className="row" style={{ marginTop: 12 }}>
                <button className="small primary" onClick={() => void saveFrame()}>
                  保存软接收帧到 IndexedDB（关联当前矩阵/版本）
                </button>
              </div>

              {hardRef && (
                <div className="panel zone-channel" style={{ marginTop: 14 }}>
                  <div className="zone-title">🔁 与硬译码对照（同一代价表的硬判 + 半径 t；仅比较）</div>
                  <p className="muted">
                    硬判接收字 <span className="mono">{toBits(hard.received, code.n)}</span>，半径 t=
                    <select value={hardT} onChange={(e) => setHardT(Number(e.target.value))} style={{ margin: '0 6px' }}>
                      {[0, 1, 2, 3].map((v) => (<option key={v} value={v}>{v}</option>))}
                    </select>
                    → 判定 <span className="mono">{hardRef.verdict}</span>
                    {hardRef.candidates.length > 0 && <>
                      ，候选掩码 <span className="mono">{hardRef.candidates.map((c) => toBits(c.mask, code.n)).join('、')}</span>
                    </>}。软解给出 <span className="mono">{bestLex}</span>（总分 {soft.minCost}）。
                    两者可能不同，因为软解保留“0 或 1 都可能”的证据，而不是先硬切再纠错；真值与翻位即便有也不进入软求解。
                  </p>
                </div>
              )}
            </div>
          )}

          {table && (
            <div className="panel">
              <h2>小码全码字对照（独立直接求和）</h2>
              <p className="muted" style={{ fontSize: 12 }}>
                逐条码字按整数代价直接相加（不复用 DP 状态合并或字典序挑选）：总码字
                <span className="mono"> {table.codewordCount.toLocaleString()}</span>，独立最小分
                <span className="mono"> {table.minCost.toLocaleString()}</span>，并列
                <span className="mono"> {table.optimalCount.toLocaleString()}</span>。与求解器{' '}
                {soft && table.minCost === soft.minCost && table.optimalCount === soft.optimalCount && table.bestCodeword === soft.bestCodeword ? (
                  <span className="tag ok">✓ 完全一致</span>
                ) : (
                  <span className="tag err">✗ 不一致</span>
                )}；明细最多展示 {MAX_DISPLAY_ROWS} 条（本次省略 {table.omitted} 条），计数不受展示上限影响。
              </p>
              <div className="scroll">
                <table className="data">
                  <thead>
                    <tr>
                      <th className="left">消息 m</th>
                      <th className="left">码字 c=mG</th>
                      <th>总分</th>
                      <th className="left">逐位贡献</th>
                      <th>最优</th>
                    </tr>
                  </thead>
                  <tbody>
                    {table.rows.map((row) => (
                      <tr key={row.message} className={row.total === table.minCost ? 'best' : ''}>
                        <td className="left mono">{toBits(row.message, code.k)}（{row.message}）</td>
                        <td className="left mono">{toBits(row.codeword, code.n)}</td>
                        <td className="mono">{row.total.toLocaleString()}</td>
                        <td className="left mono" style={{ fontSize: 11 }}>{row.contributions.join('+')}</td>
                        <td>{row.total === table.minCost ? <span className="tag ok">最优</span> : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="muted" style={{ marginTop: 6, fontSize: 11 }}>
                最优码字 Hamming 重量（仅展示）{weight(table.bestCodeword)}。
              </p>
            </div>
          )}
        </>
      )}

      <div className="panel">
        <h2>已保存的软接收帧（IndexedDB）</h2>
        {records.length === 0 ? (
          <p className="muted">暂无。编辑上方代价后点击“保存软接收帧”，即可与当前矩阵/版本关联保存。</p>
        ) : (
          <div className="scroll">
            <table className="data">
              <thead>
                <tr>
                  <th className="left">时间</th>
                  <th>版本</th>
                  <th className="left">代价摘要</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {records.map((rec) => (
                  <tr key={rec.id}>
                    <td className="left">{new Date(rec.createdAt).toLocaleTimeString()}</td>
                    <td>v{rec.codeVersion}</td>
                    <td className="left mono" style={{ fontSize: 11 }}>
                      {rec.costs.slice(0, 8).map((p) => `(${p.c0},${p.c1})`).join(' ')}{rec.costs.length > 8 ? ' …' : ''}
                    </td>
                    <td>
                      <button className="small" onClick={() => loadRecord(rec)}>载入</button>
                      <button
                        className="small danger"
                        style={{ marginLeft: 6 }}
                        onClick={async () => {
                          await storage.deleteSoftFrame(rec.id);
                          setRecords(await storage.listSoftFrames(code.id));
                        }}
                      >
                        删除
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="muted" style={{ marginTop: 8, fontSize: 11 }}>
          软帧存于独立仓库，与硬译码信道记录互不影响：矩阵草稿试验或软帧载入都不会改写既有硬译码历史。
        </p>
      </div>
    </div>
  );
}
