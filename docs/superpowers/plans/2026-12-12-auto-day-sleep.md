# 自然日与记录睡眠 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkbox syntax for tracking.

**Goal:** 今日按本地日期推进，记录真实睡眠仍然一键完成。

**Architecture:** `summarizeCycleWindow` 裁剪归属，`buildCalendarDayTotals` 按本地日期投影，History/Export 沿用起床日聚合。`App` 只挂载一个 `SleepEntry`，活动周期交由 `beginNextCycle` 在应用队列内安全接续。

**Tech Stack:** TypeScript/React、Vitest、Playwright、Android JUnit。

**Spec:** [自然日与记录睡眠](../specs/2026-12-12-auto-day-sleep-design.md)

- [x] 先锁定同一条跨日活动、午夜前台/重开、手填不清空和空闲不自启；保留已有睡眠一键回归。
- [x] 实现 `buildCalendarDayTotals`，供 Today 和 Stats 使用；保留周期视角并标明分类口径。
- [x] 合并表单入口、稳定打开默认值，并保留 native CAS + 恢复检查点及异常核对。
- [x] 核对定向回归与窄屏渲染，运行一次集成门，单独归档预览 APK，更新草稿 PR #5。
