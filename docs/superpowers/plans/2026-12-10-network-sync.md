# Personal receiver and network variant Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver Q1–Q18's single-writer personal record mirror and independently installable network build.

**Architecture:** Shared schema4 business projection and export; transactional HTTPS receiver, browser management, Android native TLS/secure persistence with an application-owned scheduling seam. No receiver writes to mobile business records.

**Tech Stack:** existing React/TS/Capacitor/Java; Node 22.22.2+ SQLite, Express, tsx, HTTPS; HTML/JS same-origin UI.

**Spec:** [2026-12-10-network-sync-design.md](../specs/2026-12-10-network-sync-design.md) (authoritative exact wire interfaces).

## Global Constraints

- PR5 overlay only, no merge/release; no private business, source-specific endpoints, credentials or records. No actual device or production actions; MuMu separate permission each batch.
- Keep offline default, identity and no INTERNET; separate network preview; dist/web assets, dist/apks archives never overwritten.
- One owner per write range, no shared build output between owners; coordinator executes aggregate checks.
- Persisted business facts only, no remote writes to mobile history, schema4 standard history JSON (not full native backup).

## Review Focus

- Lost response after SQLite commit: retry same requestId returns same receipt and no additional history (receiver and client).
- Transfer or revoke while request in flight: old writer loses authority; current/history not silently overwritten (receiver).
- New notification lap while first transfer is outstanding: captured latest facts appear next revision; paused/failed sync keeps local records (client/application).
- Snapshot creation after failed local load/recovery/native capture: no upload or implicit empty mirror (application).
- Default offline build and TLS certificate mismatch: no networking permission or UI offline; genuine valid CA/SAN required online (build/client).

## Task 1 — projection and application seam (integration owner)

Files: `src/application/syncProjection.ts`, `src/application/index.ts`, `src/application/createApplication.ts`, `tests/application/syncProjection.test.ts` and relevant application test; spec defines shared exports. Tests assert no settings/screenshot/device data, stable comparison despite `updatedAtMs`, full schema4 history download read by existing restore parser, unknown fields survive, invalid shape rejected; queue refuses unsafe reads and includes current native record after successful save. Run targeted Vitest tests. Implement projection/validation and serialize via shared domain export. Integrate `readSyncSnapshot()` behind application boundary.

## Task 2 — receiver (owner A)

Files: `receiver/` excluding `receiver/public/`; its own dependencies/lock, tests, direct CLI, Dockerfile/compose and README. Consume task 1 exports and exact spec routes. First tests assert full commit, cycle additions/edit/delete, directory-only update, empty/no-op, duplicate and stale revision, withheld ack, history limit 5→2, writer migration/revoke, independently authorized dataset, session and transfer restrictions. Implement SQLite transactional repository and HTTPS Express application; link shared export at runtime, no business algorithm copy. Run receiver test command, report local TLS exercise; UI served from `receiver/public/` after integration. No external deploy.

## Task 3 — management UI (owner B)

Files `receiver/public/` only (including UI test if appropriate). Consume spec `/admin/*` routes. Show login, datasets (create, writer/last success/count), one-time pair/transfer code with expiry, history retention, current record list, previous version list and download, explicit confirmation before revoke/delete/transfer, errors/session expiry. Use textContent for untrusted text. Test against synthetic responses first; integrate and exercise actual browser against Task 2, no persisted private data. Provide direct evidence from own UI checks, coordinator performs actual integrated checks.

## Task 4 — phone coordinator and variant (owner C)

Files `src/sync/`, `src/app/`, `src/features/settings/`, relevant tests, native sync plugin and `MainActivity.java`, native manifest/build/Capacitor/Vite/visual-compare configs (not application files). Consume `application.readSyncSnapshot()` and projection types/helpers from task 1; exact wire contract in spec. Tests: initial full; delta changes/deletes/categories, repeated no-op, durable pending across failure/restart and new edits, transfer confirmation, pause/resume/revoke, no per-clock network, errors. Implement HTTPS trust and secure persistence native bridge, no cleartext/TLS bypass, settings status and actions; offline defaults remain. Follow dist/web and preview package names. Build-config checks only in worker; aggregate APKs by coordinator.

## Task 5 — integrated acceptance (integration owner)

- [ ] Test actual HTTPS direct receiver with synthetic local data, first/full and incremental, retry, transfer, revoke, history JSON round trip and UI.
- [ ] Independent review of actual candidate against Q1–Q18 and data boundaries, fix confirmed issues.
- [ ] Run aggregate strict once, receiver tests; build both preview packages and check manifest, identity, asset isolation, signature type; archive without overwrite.
- [ ] Ask supervisor before MuMu E2E batch. If permitted, use isolated specified device and synthetic records only. Test LAN HTTPS and offline/retry, re-read receiver JSON. No unauthorized remote environment; explicitly record unavailable public HTTPS/device coverage.
- [ ] Update status/outcome, README/AGENTS public archive instructions, verify changes, commit/push branch, draft PR base feat/cycle-recovery; do not merge/release. Report APK paths and actual evidence/gaps.
