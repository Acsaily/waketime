import { useState, useSyncExternalStore } from 'react';
import { parsePairCode, type PairCode, type SyncCoordinator } from '../../sync/index';

export function SyncPanel({
  sync,
  recoveryReviewRequired = false,
}: {
  sync: SyncCoordinator;
  recoveryReviewRequired?: boolean;
}) {
  const status = useSyncExternalStore(sync.subscribe, sync.getSnapshot);
  const [code, setCode] = useState('');
  const [preview, setPreview] = useState<PairCode | null>(null);
  const [deviceName, setDeviceName] = useState('我的手机');
  const [message, setMessage] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const busy = status.busy || working || !status.ready;
  const perform = async (action: () => Promise<void>) => {
    if (working) return;
    setWorking(true);
    setMessage(null);
    try {
      await action();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : '同步操作失败');
    } finally {
      setWorking(false);
    }
  };
  return (
    <section className="section" aria-label="联网同步" aria-busy={busy}>
      <div className="section-head">
        <span>联网同步</span>
      </div>
      {recoveryReviewRequired && (
        <p className="hint" role="status">
          恢复记录待核对，暂不上传
        </p>
      )}
      {!status.ready ? (
        <p className="hint">正在读取配对状态…</p>
      ) : status.dataset ? (
        <>
          <p>
            <strong>{status.dataset.name}</strong>
          </p>
          <p className="hint sync-address">{status.dataset.url}</p>
          <p role="status">
            {status.unpairing
              ? '等待解除配对'
              : status.blocked
                ? '授权或版本冲突，需重新配对'
                : status.paused
                  ? '已暂停'
                  : status.busy
                    ? '正在同步…'
                    : status.pending
                      ? '有待传记录'
                      : '已同步'}
            {status.pending && status.paused ? ' · 有待传记录' : ''}
          </p>
          <p className="tiny">
            最近成功：
            {status.lastSuccessAt === null
              ? '尚未同步'
              : new Date(status.lastSuccessAt).toLocaleString()}{' '}
            · 版本 {status.revision}
          </p>
          <div className="buttons-grid">
            {!status.unpairing && !status.blocked && (
              <button
                className="btn"
                disabled={busy}
                onClick={() => void perform(status.paused ? sync.resume : sync.pause)}
              >
                {status.paused ? '恢复同步' : '暂停同步'}
              </button>
            )}
            <button
              className="btn primary"
              disabled={
                busy ||
                (!status.unpairing && (recoveryReviewRequired || status.blocked || status.paused))
              }
              onClick={() => {
                if (
                  status.emptyConfirmationRequired &&
                  !window.confirm(
                    '本机目前没有周期记录。确认将接收端当前镜像中的所有周期删除？历史版本仍按接收端保留策略保存。',
                  )
                )
                  return;
                void perform(() => sync.syncNow(status.emptyConfirmationRequired));
              }}
            >
              {status.unpairing
                ? '重试解除'
                : status.emptyConfirmationRequired
                  ? '确认同步全部删除'
                  : '立即同步'}
            </button>
            {!status.unpairing && (
              <button
                className="btn ghost"
                disabled={busy}
                onClick={() => {
                  if (
                    window.confirm(
                      '解除此手机的同步授权？本机记录和接收端镜像、历史都保留。断网时会等待连接恢复，并停止上传。',
                    )
                  )
                    void perform(sync.unpair);
                }}
              >
                解除配对
              </button>
            )}
          </div>
        </>
      ) : (
        <>
          <p className="hint">
            将记录单向同步到你自己的 HTTPS 接收端。需要在接收端管理页面生成一次性配对码。
          </p>
          {!preview ? (
            <>
              <label className="field">
                配对码
                <textarea
                  value={code}
                  disabled={busy || recoveryReviewRequired}
                  onChange={(e) => setCode(e.target.value)}
                  rows={3}
                  autoComplete="off"
                  spellCheck={false}
                />
              </label>
              <button
                className="btn"
                disabled={busy || recoveryReviewRequired || !code.trim()}
                onClick={() => {
                  try {
                    setPreview(parsePairCode(code));
                    setCode('');
                    setMessage(null);
                  } catch (e) {
                    setMessage(e instanceof Error ? e.message : '配对码无效');
                  }
                }}
              >
                核对配对信息
              </button>
            </>
          ) : (
            <div className="field">
              <strong>{preview.datasetName}</strong>
              <span className="sync-address">{preview.url}</span>
              <span className="tiny">
                数据集 ID：{preview.datasetId} ·{' '}
                {preview.certificatePem
                  ? '使用配对码提供的私有 CA，请确保配对码来自可信渠道'
                  : '使用系统信任的 HTTPS 证书'}
              </span>
              <p className="hint">
                上传范围：睡眠、周期、活动段、分类、备注、待确认记录和睡眠评分。不传原始截图、本机设置或原生运行状态。
              </p>
              {preview.mode === 'transfer' && (
                <p role="alert" className="error">
                  写权迁移：确认前请先完成本机恢复和接续并核对记录。配对将撤销旧手机写权，首次全量同步会替换此数据集的整个当前镜像，不合并旧记录。
                </p>
              )}
              <label className="field">
                设备名称
                <input
                  value={deviceName}
                  maxLength={100}
                  disabled={busy}
                  onChange={(e) => setDeviceName(e.target.value)}
                />
              </label>
              <div className="buttons-grid">
                <button
                  className="btn primary"
                  disabled={busy || recoveryReviewRequired || !deviceName.trim()}
                  onClick={() =>
                    void perform(async () => {
                      await sync.pair(preview, deviceName, true);
                      setPreview(null);
                      await sync.syncNow();
                    })
                  }
                >
                  {preview.mode === 'transfer' ? '确认迁移并替换镜像' : '确认配对并同步'}
                </button>
                <button
                  className="btn ghost"
                  disabled={busy}
                  onClick={() => {
                    setPreview(null);
                    setMessage(null);
                  }}
                >
                  取消
                </button>
              </div>
            </div>
          )}
        </>
      )}
      {(message || status.error) && (
        <p className="error" role="alert">
          {message || status.error}
        </p>
      )}
      <p className="tiny">同步不改变本机记录，不代替全量备份；断网或暂停时仍可正常记时。</p>
    </section>
  );
}
