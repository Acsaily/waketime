import { useState } from 'react';

export function RecoveryReviewBanner({
  recoveredFrom,
  cycleCount,
  onViewHistory,
  onConfirm,
}: {
  recoveredFrom: string;
  cycleCount: number;
  onViewHistory: () => void;
  onConfirm: () => void | Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await onConfirm();
    } catch (e) {
      setError(e instanceof Error ? e.message : '无法保存核对结果');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="recovery-banner">
      <b>恢复记录待核对 · {cycleCount} 个周期</b>
      <p>
        恢复来源：{recoveredFrom}
        。同步已暂停，请查看历史记录，核对周期、活动段和备注是否齐全；必要时先从全量备份补齐。确认后才允许更新接收端镜像。
      </p>
      <button className="btn ghost" disabled={busy} onClick={onViewHistory}>
        查看恢复记录
      </button>
      <button className="btn" disabled={busy} onClick={() => void confirm()}>
        已核对记录，允许同步
      </button>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
