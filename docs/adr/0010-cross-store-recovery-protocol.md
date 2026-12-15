# ADR 0010：原生比较提交、维护门禁与双存储恢复

- 状态：已采纳，尚未实施（用户 Q24、Q48–52 及两条最终护栏）
- 日期：2026-12-09
- 来源：[六轮决策](../outcomes/2026-12-09-cycle-recovery-domain-research.md)、[规格 §6](../superpowers/specs/2026-12-09-cycle-recovery-and-migration-design.md)

## 背景

TS 队列无法锁住原生通知动作；TS 先读 revision 再写有竞争窗口。原生 SharedPreferences 与 RecordStore 无共同原子事务。现有 PrefsStore 忽略 commit 返回值，主文件回读仅校验可解析性。新增重建/迁移时，单纯重试或回滚可能覆盖有效事实。

## 决定

- 重建预览绑定受影响历史及原生业务 revision，队列内重新校验；原生 synchronized `replaceStateIfUnchanged` 原子比较并持久化候选状态、operationId 与维护门禁。
- 只在现有两处存储内保存检查点、必要前后状态和阶段标识：不是第三独立业务状态 store。先严格持久化 TS prepare，再原生比较提交，再可靠历史保存与核验，最后按操作 ID 清门禁和完成日志。
- 原生门禁跨进程/idle 保留；TimerService 立即拒绝普通计次，旧通知同样受限。恢复优先于普通初始化和镜像写入；不确定提交结果须读实际持久 marker。
- 原生提交失败明确报告；历史、检查点及日志回读验证预期业务内容。不可判定时保护文件及原生状态、只读人工恢复；不得盲回滚、重复覆盖后续写入或吞失败。

## 后果与范围

application 操作队列/ports、infrastructure RecordStore、TimerRepository/TimerEnv/TimerState/TimerService/bridge。延续 ADR 0002/0003 的两个存储权威；只增强新协议及必要依赖，不引入通用事务框架。门禁期间不能普通写入，用户可能需要恢复处理；不保证底层不存在的 fsync/原子 rename。

## 验证（实施后）

陈旧预览、校验后通知新增计次、重复操作 ID、commit false、合法陈旧回读；每一阶段的写前/写后错误、WebView 崩溃、重启、清门禁后新增计次、日志损坏；确认未覆盖新增记录、门禁即时阻断以及幂等完成。计划批次 3 建协议，批次 4 复用，批次 5 设备验收。

## 回滚

尚未执行操作可回退实现；已有 operationId/门禁时先确认真实阶段并完成恢复，禁止删除日志或直接清门禁绕过协议。保存当前及旧检查点，无法判定时人工恢复。schema 4 回退遵 ADR 0007；不直接覆盖用户数据。
