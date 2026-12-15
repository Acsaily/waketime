// 原生侧（Java）返回的数据形状
import type { CategoryId } from '../modules/classification/index';
import type {
  Segment,
  Cycle,
  ReviewBoundary,
  UnconfirmedInterval,
} from '../modules/time-tracking/index';

/** 原生桥沿用领域分类与活动段的序列化字段。 */
export type SegmentCategory = CategoryId;
export type TimerSegment = Segment;

export interface LiveState {
  cycleId: string;
  sleepAtMs: number;
  wakeAtMs: number;
  targetAtMs: number;
  status: 'idle' | 'running' | 'ended';
  sessionId: string;
  sessionStartedAtMs: number;
  notificationsEnabled: boolean;
  clockAnomaly: boolean;
  /** Native sampled effective wall timeline, not a portable clock anchor. */
  effectiveAtMs?: number;
  observedAtMs?: number;
  segments: TimerSegment[];
  lifecycle?: Cycle['lifecycle'];
  reviewBoundary?: ReviewBoundary;
  unknownIntervals?: UnconfirmedInterval[];
  revision?: number;
  maintenanceOperationId?: string;
  completedOperationId?: string;
}

export interface DeviceInfo {
  packageName?: string;
  versionName?: string;
  sdkInt: number;
  androidRelease: string;
  model: string;
  manufacturer: string;
  webViewVersion: string;
  notificationsGranted: boolean;
}

import type { SplitInput } from '../modules/time-tracking/index';
import type { AppData, LoadResult } from './recordCodec';

export interface TimerPort {
  readonly isNativePlatform: boolean;
  getState(): Promise<LiveState>;
  startCycle(options: {
    cycleId: string;
    sleepAtMs: number;
    wakeAtMs: number;
    expectedRevision?: number;
  }): Promise<LiveState>;
  lap(options: { note?: string }): Promise<LiveState>;
  restartSession(): Promise<LiveState>;
  setNote(options: { segmentId: string; note: string }): Promise<LiveState>;
  setSegmentDetails(options: {
    expectedRevision?: number;
    segmentId: string;
    note: string;
    category: SegmentCategory;
  }): Promise<LiveState>;
  mergeSegments(options: {
    expectedRevision?: number;
    firstId: string;
    secondId: string;
    category: SegmentCategory;
  }): Promise<LiveState>;
  splitSegment(options: SplitInput & { cycleId: string; segmentId: string }): Promise<LiveState>;
  startNap(): Promise<LiveState>;
  endNap(): Promise<LiveState>;
  endSession(): Promise<LiveState>;
  closeCycle(): Promise<LiveState>;
  confirmAwake?(options: {
    startAtMs: number;
    endAtMs: number;
    expectedRevision: number;
  }): Promise<LiveState>;
  replaceStateIfUnchanged?(options: {
    expectedRevision: number;
    candidate: LiveState;
    operationId: string;
  }): Promise<LiveState>;
  finishMaintenance?(options: { operationId: string }): Promise<LiveState>;
  captureBackupState?(): Promise<{ state: LiveState; capturedAtMs: number }>;
}

export interface DevicePort {
  setNotificationsEnabled(options: { enabled: boolean }): Promise<LiveState>;
  requestNotificationPermission(): Promise<void>;
  checkNotificationPermission(): Promise<{ granted: boolean }>;
  openNotificationSettings(): Promise<void>;
  openAppSettings(): Promise<void>;
  getDeviceInfo(): Promise<DeviceInfo>;
}

export interface PdfBlock {
  kind: 'title' | 'h2' | 'row' | 'para';
  text?: string;
  right?: string;
}

export interface RecoveryOperation {
  operationId: string;
  expectedRevision: number;
  before: AppData;
  candidate: AppData;
  nativeCandidate: LiveState;
  /** Ordinary rollover retains the before-state only while the operation is pending. */
  checkpoint?: 'journal-only';
  phase: 'prepared' | 'history-verified';
}

export interface RecordStorePort {
  load(): Promise<LoadResult>;
  save(data: AppData): Promise<void>;
  prepareRecovery?(operation: RecoveryOperation): Promise<void>;
  loadRecovery?(): Promise<RecoveryOperation | null>;
  completeRecovery?(operationId: string): Promise<void>;
  saveCheckpoint?(operationId: string, before: AppData): Promise<void>;
}

export interface ClockPort {
  now(): number;
  delay(ms: number): Promise<void>;
}

// Structural inputs keep browser File/Blob out of the application boundary.
export interface ScreenshotInput {
  readonly type: string;
  arrayBuffer(): Promise<ArrayBuffer>;
}
export interface RestoreFileInput {
  readonly name?: string;
  text(): Promise<string>;
}
export interface FilePort {
  saveScreenshot(file: ScreenshotInput, cycleId: string): Promise<string>;
  screenshotUrl(path: string): Promise<string | null>;
  shareTextFile(filename: string, text: string): Promise<void>;
  exportPdf(options: {
    filename: string;
    blocks: PdfBlock[];
    share?: boolean;
  }): Promise<{ path: string; size: number }>;
}
export type FeedbackKind = 'tick' | 'detent' | 'lap' | 'merge' | 'split';
export interface FeedbackPrefs {
  hapticsEnabled: boolean;
  soundEnabled: boolean;
}
export interface FeedbackPort {
  play(prefs: FeedbackPrefs, kind: FeedbackKind): void;
}
export interface ApplicationDeps {
  store: RecordStorePort;
  timer: TimerPort;
  device: DevicePort;
  clock: ClockPort;
  files: FilePort;
  feedback: FeedbackPort;
}
