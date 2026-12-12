import { useState } from 'react';
import { useApp } from './useApp';
import { Today } from '../features/today/Today';
import { History } from '../features/history/History';
import { Stats } from '../features/statistics/Stats';
import { Settings } from '../features/settings/Settings';
import { SleepEntry } from '../features/today/SleepEntry';

type Tab = 'today' | 'history' | 'stats' | 'settings';

const TABS: Array<{ key: Tab; label: string; icon: string }> = [
  { key: 'today', label: '今日', icon: '◷' },
  { key: 'history', label: '历史', icon: '▤' },
  { key: 'stats', label: '统计', icon: '◔' },
  { key: 'settings', label: '设置', icon: '⚙' },
];

export default function App() {
  const [tab, setTab] = useState<Tab>('today');
  const [recoveryDismissed, setRecoveryDismissed] = useState(false);
  const api = useApp();

  const activeCycle = api.live !== null && api.live.status !== 'idle' && api.live.cycleId !== '';

  return (
    <div className="app-shell">
      <header className="app-header">
        <div>
          <h1>清醒时光</h1>
          <p className="subtitle">
            {new Date(api.now).toLocaleDateString('zh-CN', {
              month: 'long',
              day: 'numeric',
              weekday: 'long',
            })}
            {activeCycle ? ' · 当前周期进行中' : ''}
          </p>
        </div>
        <SleepEntry api={api} />
      </header>

      <main className="app-main">
        {api.recoveredFrom && !recoveryDismissed ? (
          <div className="recovery-banner">
            <b>
              已从 {api.recoveredFrom} 恢复 {api.data.cycles.length} 天记录
            </b>
            <p>
              主数据文件上次没写完（可能是在保存时被系统杀掉），已自动改用备份。当前计时和今天的记录不受影响，可以继续记；建议现在到「设置
              → 导出与备份」做一次全量备份。
            </p>
            <button className="btn ghost" onClick={() => setRecoveryDismissed(true)}>
              知道了
            </button>
          </div>
        ) : null}
        {!api.ready ? (
          <p className="hint">正在读取本地记录…</p>
        ) : tab === 'today' ? (
          <Today api={api} />
        ) : tab === 'history' ? (
          <History api={api} />
        ) : tab === 'stats' ? (
          <Stats api={api} />
        ) : (
          <Settings api={api} />
        )}
      </main>

      <nav className="tabbar">
        {TABS.map((t) => (
          <button
            key={t.key}
            className={`tab ${tab === t.key ? 'active' : ''}`}
            onClick={() => setTab(t.key)}
          >
            <span className="tab-icon">{t.icon}</span>
            <span>{t.label}</span>
          </button>
        ))}
      </nav>
    </div>
  );
}
