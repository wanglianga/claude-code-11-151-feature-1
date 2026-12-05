import { useEffect, useMemo, useState } from 'react';
import { CodePage } from './pages/CodePage';
import { ExperimentPage } from './pages/ExperimentPage';
import { BatchPage } from './pages/BatchPage';
import { SoftPage } from './pages/SoftPage';
import { storage } from './lib/storage';
import type { CodeDef } from './lib/types';

type Tab = 'code' | 'experiment' | 'batch' | 'soft';

export function App(): JSX.Element {
  const [tab, setTab] = useState<Tab>('code');
  const [codes, setCodes] = useState<CodeDef[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    void storage.listCodes().then((list) => {
      setCodes(list.sort((a, b) => a.createdAt - b.createdAt));
      if (list.length > 0) setSelectedId(list[0].id);
      setLoaded(true);
    });
  }, []);

  const selected = useMemo(() => codes.find((c) => c.id === selectedId) ?? null, [codes, selectedId]);

  const refreshCodes = async (): Promise<void> => {
    const list = await storage.listCodes();
    setCodes(list.sort((a, b) => a.createdAt - b.createdAt));
  };

  return (
    <div className="app">
      <header className="top">
        <h1>二元线性码通信实验台</h1>
        <span className="sub">GF(2) · n≤32 · k≤16 · 矩阵编辑 / 逐位信道翻转 / 综合译码 / 软信息整数代价译码 / IndexedDB 持久化</span>
      </header>
      <nav className="tabs">
        <button className={tab === 'code' ? 'active' : ''} onClick={() => setTab('code')}>
          ① 码定义与发布
        </button>
        <button className={tab === 'experiment' ? 'active' : ''} onClick={() => setTab('experiment')}>
          ② 通信实验台
        </button>
        <button className={tab === 'batch' ? 'active' : ''} onClick={() => setTab('batch')}>
          ③ 批量实验
        </button>
        <button className={tab === 'soft' ? 'active' : ''} onClick={() => setTab('soft')}>
          ④ 软信息译码
        </button>
      </nav>

      {!loaded ? (
        <p className="muted">正在从 IndexedDB 载入已发布码定义…</p>
      ) : (
        <>
          {tab === 'code' && (
            <CodePage
              codes={codes}
              selected={selected}
              onSelect={setSelectedId}
              onChanged={refreshCodes}
              goExperiment={() => setTab('experiment')}
            />
          )}
          {tab === 'experiment' && (
            <ExperimentPage codes={codes} selected={selected} onSelect={setSelectedId} />
          )}
          {tab === 'batch' && <BatchPage codes={codes} selected={selected} onSelect={setSelectedId} />}
          {tab === 'soft' && (
            <SoftPage
              codes={codes}
              selected={selected}
              onSelect={setSelectedId}
              onChanged={refreshCodes}
            />
          )}
        </>
      )}
    </div>
  );
}
