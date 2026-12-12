# Next-day rollover Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkbox syntax for tracking.

**Goal:** The original sleep form saves a real next-day sleep in one click even if the preceding stopwatch kept running.

**Architecture:** Keep ordinary native start for a clean boundary. When needed, cut at the entered sleep boundaries using the existing reconstruction slicing rules and commit the adjusted history and new native state with the PR5 revision/maintenance protocol. Review only independent facts that cannot safely coexist with the entered sleep.

**Tech Stack:** React, TypeScript, Capacitor timer CAS, Vitest, Playwright, Android JUnit.

**Spec:** Issue #11 corrected execution brief; reuse ADR 0010. No schema change, physical device operation, or release. Preserve the existing local archive/build changes.

## Tasks

后续范围和交付记录见[自然日与记录睡眠](./2026-12-12-auto-day-sleep.md)。

- [x] Reproduce the screenshot-shaped manual/derived cases and preserve the ordinary running-tail success case at the browser boundary.
- [x] Add rollover-specific segment attribution and use `commitRecovery` within the application queue; preserve checkpoint, metrics, pauses/unknowns and the new open tail, and reject stale confirmation or an existing main sleep.
- [x] Wire the original form to the application command, using a local review only for independent facts. Show full dates for both modes.
- [x] Exercise clean, frozen, cancelled, conflicting and concurrent saves; inspect a narrow-screen render; run the local acceptance gate, archive the debug APK under a new name, and push only the focused change to the draft branch.
