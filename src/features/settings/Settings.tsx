import { useEffect, useRef, useState } from 'react';
import { version } from '../../../package.json';
import type { AppApi, DeviceInfo } from '../../application/index';
import { ExportPanel } from './Export';
import {
  categoryConflicts,
  type RestoreBackup,
  type CategoryResolutions,
  type RestorePlan,
} from '../../application/index';

type Message = { text: string; error: boolean } | null;

export function Settings({ api }: { api: AppApi }) {
  const { data, updateSettings } = api;
  const [device, setDevice] = useState<DeviceInfo | null>(null);
  const [newWord, setNewWord] = useState('');
  const [permMsg, setPermMsg] = useState<Message>(null);
  const [dataMsg, setDataMsg] = useState<Message>(null);
  const [exportMsg, setExportMsg] = useState<Message>(null);
  const [feedbackMsg, setFeedbackMsg] = useState<Message>(null);
  const [pendingRestore, setPendingRestore] = useState<RestoreBackup | null>(null);
  const [resolutions, setResolutions] = useState<CategoryResolutions>({});
  const [resumeId, setResumeId] = useState('');
  const [knownThrough, setKnownThrough] = useState('');
  const [discardConflicts, setDiscardConflicts] = useState<string[]>([]);
  const [resumePlan, setResumePlan] = useState<RestorePlan | null>(null);
  const [resumeHistoryMode, setResumeHistoryMode] = useState<'merge' | 'overwrite'>('merge');
  const conflicts = pendingRestore
    ? categoryConflicts(data.settings.categories, pendingRestore.categories)
    : [];
  const unresolved = conflicts.some((c) => !resolutions[c.id]);
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const perform = async (
    target: 'permission' | 'data' | 'export',
    action: () => Promise<string>,
  ) => {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    const show =
      target === 'permission' ? setPermMsg : target === 'data' ? setDataMsg : setExportMsg;
    if (target !== 'permission') {
      setExportMsg(null);
      setDataMsg(null);
    } else show(null);
    try {
      show({ text: await action(), error: false });
    } catch (e) {
      show({
        text:
          (target === 'export' ? '导出失败：' : '操作失败：') +
          (e instanceof Error ? e.message : String(e)),
        error: true,
      });
    } finally {
      locked.current = false;
      setBusy(false);
    }
  };

  const onRestoreFile = (file: File) =>
    void perform('data', async () => {
      setPendingRestore(null);
      setResumePlan(null);
      setResumeId('');
      setKnownThrough('');
      setDiscardConflicts([]);
      const backup = await api.readRestoreFile(file);
      setResolutions({});
      setPendingRestore(backup);
      if (backup.partial) return `读取到 ${backup.cycles.length} 个周期。局部导出只能合并恢复。`;
      return `读取到 ${backup.cycles.length} 个周期、${backup.categories.length} 个分类，请确认分类冲突并选择恢复方式`;
    });

  const applyRestore = (mode: 'overwrite' | 'merge') => {
    if (!pendingRestore || locked.current || unresolved) return;
    if (
      mode === 'overwrite' &&
      !window.confirm('用备份覆盖本机记录？请确认已保存当前记录的全量备份。')
    )
      return;
    void perform('data', async () => {
      const count = pendingRestore.cycles.length;
      if (resumeId) {
        const localConflict =
          resumeId !== ':none' &&
          ((api.live?.status !== 'idle' && Boolean(api.live?.cycleId)) ||
            api.data.cycles.some((c) => c.id === resumeId && c.lifecycle !== 'needs-review'));
        if (
          localConflict &&
          !window.confirm(
            '本机与备份周期可能重叠。确认选用整个备份周期、将冲突的本机事实保存在恢复检查点，不拼接不同设备的段？',
          )
        )
          return '已取消，保留本机记录';
        const plan = await api.previewRestore(
          pendingRestore,
          { historyMode: mode, currentMode: resumeId === ':none' ? 'no-resume' : 'resume-backup' },
          resolutions,
          resumeId === ':none'
            ? undefined
            : {
                cycleId: resumeId,
                confirmGapAwake: false,
                ...(knownThrough ? { knownThroughMs: new Date(knownThrough).getTime() } : {}),
                discardConflictingCycleIds: discardConflicts,
                ...(localConflict ? { localConflict: 'backup' as const } : {}),
              },
        );
        setResumePlan(plan);
        setResumeHistoryMode(mode);
        return '请核对预览，再确认接续。';
      }
      await api.restore(pendingRestore, mode, resolutions);
      setPendingRestore(null);
      return `已${mode === 'overwrite' ? '覆盖' : '合并'}恢复 ${count} 个周期及分类目录；本机通知与常用备注设置未改动，当前原生活动周期保留`;
    });
  };

  const onClear = () => {
    if (locked.current || !window.confirm('清空本机所有记录？建议先在「数据」做一次全量备份。'))
      return;
    void perform('data', async () => {
      await api.clearAll();
      setPendingRestore(null);
      return '已清空本机记录';
    });
  };

  const { isNativePlatform, getDeviceInfo } = api;
  useEffect(() => {
    if (!isNativePlatform) return;
    let cancelled = false;
    getDeviceInfo()
      .then((info) => {
        if (!cancelled) setDevice(info);
      })
      .catch((e) => {
        if (!cancelled) setPermMsg({ text: '设备信息读取失败：' + String(e), error: true });
      });
    return () => {
      cancelled = true;
    };
  }, [isNativePlatform, getDeviceInfo]);

  const toggleNotifications = (enabled: boolean) =>
    void perform('permission', async () => {
      // 原生成功后再更新开关，失败时不显示为已经生效。
      await api.setNotificationsEnabled(enabled);
      return enabled ? '常驻通知已开启' : '常驻通知已关闭，计时仍在 App 内正常进行';
    });

  const askPermission = () =>
    void perform('permission', async () => {
      const result = await api.requestNotificationPermission();
      return result.granted ? '通知权限已开启' : '通知权限还没开，请在系统设置里允许';
    });

  const openSettings = (app: boolean) =>
    void perform('permission', async () => {
      if (app) await api.openAppSettings();
      else await api.openNotificationSettings();
      return '已请求打开系统设置，返回后可重新检查通知权限';
    });

  const addWord = () => {
    const w = newWord.trim();
    if (busy || !w || data.settings.quickNotes.includes(w) || data.settings.quickNotes.length >= 8)
      return;
    void perform('data', async () => {
      await updateSettings({ quickNotes: [...data.settings.quickNotes, w] });
      setNewWord('');
      return '常用备注已添加';
    });
  };

  const toggleFeedback = (
    patch: { hapticsEnabled?: boolean; soundEnabled?: boolean },
    text: string,
  ) => {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setFeedbackMsg(null);
    updateSettings(patch)
      .then(() => setFeedbackMsg({ text, error: false }))
      .catch((e) =>
        setFeedbackMsg({
          text: '保存失败：' + (e instanceof Error ? e.message : String(e)),
          error: true,
        }),
      )
      .finally(() => {
        locked.current = false;
        setBusy(false);
      });
  };

  return (
    <div className="page" aria-busy={busy}>
      <div className="section">
        <div className="section-head">
          <span>通知栏计时</span>
        </div>
        <label className="switch-row">
          <span>显示常驻通知（参考剩余 + 实际清醒）</span>
          <input
            type="checkbox"
            checked={data.settings.notificationsEnabled}
            disabled={busy}
            onChange={(e) => toggleNotifications(e.target.checked)}
          />
        </label>
        <div className="buttons-grid">
          <button className="btn ghost" disabled={busy} onClick={askPermission}>
            申请通知权限
          </button>
          <button className="btn ghost" disabled={busy} onClick={() => openSettings(false)}>
            打开通知设置
          </button>
          <button className="btn ghost" disabled={busy} onClick={() => openSettings(true)}>
            打开应用设置
          </button>
        </div>
        <p className="hint">
          小米 / HyperOS
          还需要在系统里允许「自启动」「后台运行」「锁定后台」，否则锁屏久了可能被杀。长按通知展开计次按钮；补觉中显示「结束补觉」。通知计次后可回到
          App 补分类与备注。
        </p>
        {permMsg ? (
          <p
            className={permMsg.error ? 'error' : 'status'}
            role={permMsg.error ? 'alert' : 'status'}
          >
            {permMsg.text}
          </p>
        ) : null}
      </div>

      <div className="section">
        <div className="section-head">
          <span>常用备注（最多 8 个）</span>
        </div>
        <div className="chips">
          {data.settings.quickNotes.map((w) => (
            <button
              key={w}
              className="chip"
              disabled={busy}
              aria-label={`删除常用备注 ${w}`}
              onClick={() =>
                void perform('data', async () => {
                  await updateSettings({
                    quickNotes: data.settings.quickNotes.filter((x) => x !== w),
                  });
                  return '常用备注已删除';
                })
              }
            >
              {w} ×
            </button>
          ))}
        </div>
        <div className="inline-add">
          <input
            value={newWord}
            disabled={busy}
            aria-label="新的常用备注"
            placeholder="添加一个常用词，比如「写代码」"
            onChange={(e) => setNewWord(e.target.value)}
          />
          <button
            className="btn"
            disabled={
              busy ||
              !newWord.trim() ||
              data.settings.quickNotes.includes(newWord.trim()) ||
              data.settings.quickNotes.length >= 8
            }
            onClick={addWord}
          >
            添加
          </button>
        </div>
        <p className="tiny">常用备注只填文字，不会自动推断工作、日常或补觉类别。</p>
      </div>

      <div className="section">
        <div className="section-head">
          <span>操作反馈</span>
        </div>
        <label className="switch-row">
          <span>触感反馈（计次与刻度拨动）</span>
          <input
            type="checkbox"
            checked={data.settings.hapticsEnabled}
            disabled={busy}
            onChange={(e) => {
              const enabled = e.target.checked;
              toggleFeedback(
                { hapticsEnabled: enabled },
                enabled ? '触感反馈已开启' : '触感反馈已关闭',
              );
            }}
          />
        </label>
        <label className="switch-row">
          <span>音效（刻度、计次与合并）</span>
          <input
            type="checkbox"
            checked={data.settings.soundEnabled}
            disabled={busy}
            onChange={(e) => {
              const enabled = e.target.checked;
              toggleFeedback({ soundEnabled: enabled }, enabled ? '音效已开启' : '音效已关闭');
            }}
          />
        </label>
        <p className="tiny">关掉后只保留画面反馈；系统静音或省电模式下音效也可能被系统拦截。</p>
        {feedbackMsg ? (
          <p
            className={feedbackMsg.error ? 'error' : 'status'}
            role={feedbackMsg.error ? 'alert' : 'status'}
          >
            {feedbackMsg.text}
          </p>
        ) : null}
      </div>

      <ExportPanel
        api={api}
        busy={busy}
        message={exportMsg}
        onChange={() => setExportMsg(null)}
        onExport={(action) => void perform('export', action)}
      />

      <section className="section" aria-label="数据">
        <div className="section-head">
          <span>数据</span>
        </div>
        <p className="hint">
          所有记录只存在这台手机里（应用私有目录），保存时会保留备份。
          <strong>卸载前请先做一次全量备份</strong>，否则数据会跟着 App 一起删除。
        </p>
        <div className="buttons-grid">
          <button
            className="btn"
            disabled={busy}
            onClick={() => void perform('data', () => api.exportRecords('backup'))}
          >
            全量备份 JSON
          </button>
          <button
            className="btn ghost"
            disabled={busy}
            onClick={() => void perform('data', () => api.exportRecords('history'))}
          >
            仅导出历史（不可接续）
          </button>
          <button className="btn" disabled={busy} onClick={() => fileRef.current?.click()}>
            从备份恢复
          </button>
          <button className="btn ghost" disabled={busy} onClick={onClear}>
            清空本机记录
          </button>
        </div>
        <input
          ref={fileRef}
          type="file"
          accept=".json,application/json"
          disabled={busy}
          style={{ display: 'none' }}
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) onRestoreFile(file);
          }}
        />
        {pendingRestore ? (
          <div className="restore-preview">
            <p className="hint">
              备份：{pendingRestore.cycles.length} 个周期，{pendingRestore.categories.length}{' '}
              个分类。默认保留本机当前周期；历史开放记录不会自动接续。
              {pendingRestore.capturedAtMs
                ? ` 备份时刻：${new Date(pendingRestore.capturedAtMs).toLocaleString()}`
                : ' 备份时刻未知。'}
            </p>
            {conflicts.map((conflict) => (
              <label className="field" key={conflict.id}>
                <span>分类定义冲突：{conflict.id}</span>
                <select
                  aria-label={`分类冲突${conflict.id}`}
                  disabled={busy}
                  value={resolutions[conflict.id] ?? ''}
                  onChange={(e) => {
                    setResolutions({
                      ...resolutions,
                      [conflict.id]: e.target.value as 'local' | 'backup',
                    });
                    setResumePlan(null);
                  }}
                >
                  <option value="">请选择（会影响这个分类的全部历史显示）</option>
                  <option value="local">
                    本机：{conflict.local.name} / {conflict.local.archived ? '已停用' : '使用中'}
                  </option>
                  <option value="backup">
                    备份：{conflict.backup.name} / {conflict.backup.archived ? '已停用' : '使用中'}
                  </option>
                </select>
              </label>
            ))}
            {!pendingRestore.partial && isNativePlatform ? (
              <div className="field">
                {api.live?.cycleId && api.live.status !== 'idle' && (
                  <p className="hint">
                    本机：{api.live.cycleId} · 起床 {new Date(api.live.wakeAtMs).toLocaleString()} ·{' '}
                    {api.live.status === 'running' ? '计时中' : '计时暂停'} ·{' '}
                    {api.live.segments.length} 段
                  </p>
                )}
                <label>接续备份周期（需明确确认）</label>
                <select
                  aria-label="接续备份周期"
                  value={resumeId}
                  disabled={busy}
                  onChange={(e) => {
                    setResumeId(e.target.value);
                    setDiscardConflicts([]);
                    setKnownThrough('');
                    setResumePlan(null);
                  }}
                >
                  <option value="">保留本机当前周期（仅恢复历史）</option>
                  <option value=":none">不接续任何周期</option>
                  {pendingRestore.cycles
                    .filter((c) => c.closedAtMs === null && c.session)
                    .map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.id} · 起床 {new Date(c.wakeAtMs).toLocaleString()} ·{' '}
                        {c.session?.status === 'running' ? '备份时运行' : '备份时暂停'} ·{' '}
                        {c.session?.segments.length} 段
                      </option>
                    ))}
                </select>
                {resumeId &&
                  resumeId !== ':none' &&
                  (!pendingRestore.capturedAtMs ||
                    pendingRestore.capturedAtMs > api.now ||
                    pendingRestore.timerState?.clockAnomaly) && (
                    <label className="field">
                      已知记录截止（可选，留空按最后明确事实）
                      <input
                        type="datetime-local"
                        value={knownThrough}
                        onChange={(e) => {
                          setKnownThrough(e.target.value);
                          setResumePlan(null);
                        }}
                        disabled={busy}
                      />
                    </label>
                  )}
                {resumeId &&
                  resumeId !== ':none' &&
                  (() => {
                    const chosen = pendingRestore.cycles.find((c) => c.id === resumeId);
                    if (!chosen) return null;
                    const pool = [
                      ...data.cycles,
                      ...pendingRestore.cycles.filter(
                        (c) => !data.cycles.some((local) => local.id === c.id),
                      ),
                    ];
                    return pool
                      .filter(
                        (c) =>
                          c.id !== resumeId &&
                          c.id !== api.live?.cycleId &&
                          c.sleepAtMs < api.now &&
                          (c.closedAtMs ?? api.now) > chosen.sleepAtMs,
                      )
                      .map((c) => (
                        <label className="field" key={c.id}>
                          <span>
                            相交周期 {c.id} · {new Date(c.sleepAtMs).toLocaleString()} ·{' '}
                            {c.session?.segments.length ?? 0} 段
                          </span>
                          <span>
                            <input
                              type="checkbox"
                              checked={discardConflicts.includes(c.id)}
                              onChange={(e) => {
                                setDiscardConflicts(
                                  e.target.checked
                                    ? [...discardConflicts, c.id]
                                    : discardConflicts.filter((id) => id !== c.id),
                                );
                                setResumePlan(null);
                              }}
                            />{' '}
                            选择备份事实，原本机事实保留在检查点
                          </span>
                        </label>
                      ));
                  })()}
                {resumeId && (
                  <p className="hint">
                    备份与本机之间未记录的时间保留为待确认，不会计入清醒或睡眠。
                  </p>
                )}
              </div>
            ) : null}
            {resumePlan ? (
              <div className="field">
                <p role="status">
                  {resumeId === ':none'
                    ? '预览：保留已记录事实，不接续计时。'
                    : `预览：接续 ${resumePlan.nativeCandidate?.cycleId}，保留已记录段，空档待确认。`}
                  {resumePlan.nativeCandidate?.unknownIntervals?.map((u) => (
                    <span key={u.id}>
                      {' '}
                      {new Date(u.startAtMs).toLocaleString()} —{' '}
                      {u.endAtMs ? new Date(u.endAtMs).toLocaleString() : '现在'}。
                    </span>
                  ))}
                </p>
                <button
                  className="btn primary"
                  disabled={busy}
                  onClick={() =>
                    void perform('data', async () => {
                      await api.commitRestore(resumePlan);
                      setPendingRestore(null);
                      setResumePlan(null);
                      return resumeId === ':none'
                        ? '已恢复历史，未接续任何周期'
                        : resumePlan.nativeCandidate?.lifecycle === 'needs-review'
                          ? '已恢复备份周期，待确认后才能继续计时'
                          : '已恢复并接续备份周期';
                    })
                  }
                >
                  {resumeId === ':none'
                    ? '确认不接续'
                    : resumePlan.nativeCandidate?.lifecycle === 'needs-review'
                      ? '恢复为待确认周期'
                      : '保留空档未知并接续'}
                </button>
                {resumePlan.quickConfirmation && (
                  <button
                    className="btn"
                    disabled={busy || unresolved}
                    onClick={() =>
                      void perform('data', async () => {
                        if (!window.confirm('确认本次短空档一直清醒？')) return '已取消确认';
                        const plan = await api.previewRestore(
                          pendingRestore,
                          { historyMode: resumeHistoryMode, currentMode: 'resume-backup' },
                          resolutions,
                          {
                            cycleId: resumeId,
                            confirmGapAwake: true,
                            discardConflictingCycleIds: discardConflicts,
                            ...(api.live?.cycleId ||
                            api.data.cycles.some(
                              (c) => c.id === resumeId && c.lifecycle !== 'needs-review',
                            )
                              ? { localConflict: 'backup' as const }
                              : {}),
                          },
                        );
                        if (
                          plan.expectedRevision !== resumePlan.expectedRevision ||
                          JSON.stringify(plan.before) !== JSON.stringify(resumePlan.before)
                        )
                          throw new Error('预览已失效，请重新核对记录');
                        setResumePlan(plan);
                        if (!window.confirm('已重新核对短空档，确认保存此方案？'))
                          return '已取消确认';
                        await api.commitRestore(plan);
                        setPendingRestore(null);
                        setResumePlan(null);
                        return '已确认短空档并接续';
                      })
                    }
                  >
                    确认短空档为清醒并接续
                  </button>
                )}
              </div>
            ) : null}
            <div className="buttons-grid restore-actions">
              <button
                className="btn primary"
                disabled={
                  busy || unresolved || pendingRestore.partial || !pendingRestore.cycles.length
                }
                onClick={() => applyRestore('overwrite')}
              >
                覆盖恢复（{pendingRestore.cycles.length} 个周期）
              </button>
              <button
                className="btn"
                disabled={busy || unresolved}
                onClick={() => applyRestore('merge')}
              >
                合并恢复
              </button>
              <button
                className="btn ghost"
                disabled={busy}
                onClick={() => {
                  setPendingRestore(null);
                  setDataMsg({ text: '已取消，数据没有改动', error: false });
                }}
              >
                取消
              </button>
            </div>
          </div>
        ) : null}
        {dataMsg ? (
          <p
            className={dataMsg.error ? 'error' : 'status'}
            role={dataMsg.error ? 'alert' : 'status'}
          >
            {dataMsg.text}
          </p>
        ) : null}
      </section>
      {busy ? (
        <p className="hint" role="status">
          正在处理，请稍候…
        </p>
      ) : null}
      {api.error ? (
        <p className="error" role="alert">
          {api.error}
        </p>
      ) : null}

      <div className="section">
        <div className="section-head">
          <span>关于</span>
        </div>
        <p className="tiny">
          清醒时光单机版 v{device?.versionName ?? version} · 包名{' '}
          {device?.packageName ?? 'com.personal.waketime.offline'}
          {device
            ? ` · ${device.manufacturer} ${device.model} · Android ${device.androidRelease} (SDK ${device.sdkInt}) · WebView ${device.webViewVersion}`
            : ''}
        </p>
        <p className="tiny">
          参考截止 = 本周期主睡眠开始 + 24 小时，补觉不会顺延截止。总睡眠 = 主睡眠 +
          补觉；实际清醒不含补觉，包含暂停空档。清醒预算 = 24 小时减总睡眠，最少为
          0。倒计时只是参考，不强制作息。
        </p>
      </div>
    </div>
  );
}
