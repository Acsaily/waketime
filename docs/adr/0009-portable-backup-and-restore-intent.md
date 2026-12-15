# ADR 0009：可移植备份与显式恢复意图

- 状态：已采纳，尚未实施（用户 Q11–16、Q44–47 及补充约束）
- 日期：2026-12-09
- 来源：[六轮决策](../outcomes/2026-12-09-cycle-recovery-domain-research.md)、[规格 §5](../superpowers/specs/2026-12-09-cycle-recovery-and-migration-design.md)

## 背景

现全量 JSON 仅取 TS 镜像，恢复保护本机原生周期，不能恢复目标设备的计时态。PR2 已有 exportScope/exportRange 及 partial 拦截；直接另建文件分类或把所有 scope 当 partial 会破坏新版完整备份。原始原生状态含设备专属时钟，不适合迁移。

## 决定

- 保留历史 merge/overwrite 和默认保护本机，新增显式保留/不接续/接续备份意图及冲突预览。
- 演进现有 `exportScope`/`exportRange`/`RestoreBackup.partial`，完整包需有合法业务快照与捕获时刻，局部或降级历史只合并；旧版兼容但不假称完整迁移。
- 全量捕获进入应用队列，原生一次只读取最新不可变业务快照，在隔离对象构建备份；捕获失败禁止静默生成完整包。
- 设备间空档默认待确认，≤5min 且运行、无异常、未越界可显式快捷确认，否则完整确认。旧单调钟不搬运。
- 原生变更的恢复使用 ADR 0010 协议，保留检查点；不按同 ID 静默合并活动段。

## 后果与范围

application restore/recordCodec/exportFormat/periodExport/createApplication/ports、原生 DTO/桥、Settings。保留统一导出与数据区入口、分类冲突、空覆盖保护和本机非分类偏好。完整业务备份仍不包含物理截图文件、密钥或本地恢复元信息。

## 验证（实施后）

重命名局部文件仍 partial；旧无标记文件兼容；新版 full 不误判，伪 full、冲突标记、捕获失败拒绝；最新通知计次捕获后文件读回；0/300000/300001ms、异常和未来时刻策略；恢复对比、同 ID 冲突、目标时钟、往返及 MuMu 验收。

## 回滚

保留旧备份读路径与所有新旧原始备份，不将新版局部包作为覆盖文件。若迁移已开始，先按 0010 恢复一致态；已迁移数据按 0007 保全后方可回退，不清数据、不直接降级写入。
