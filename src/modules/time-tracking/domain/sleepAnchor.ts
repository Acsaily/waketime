import { formatDate } from './time';

export interface SleepAnchor {
  enabled: boolean;
  targetTime: string;
  remindBeforeMinutes: number;
  tonight?: { night: string; targetTime: string };
}

export const DEFAULT_SLEEP_ANCHOR: SleepAnchor = {
  enabled: true,
  targetTime: '23:30',
  remindBeforeMinutes: 30,
};

function validClock(value: unknown): value is string {
  return typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}

export function parseSleepAnchor(input: Partial<SleepAnchor> | null): SleepAnchor {
  const minutes = input?.remindBeforeMinutes;
  const tonight = input?.tonight;
  return {
    enabled: typeof input?.enabled === 'boolean' ? input.enabled : DEFAULT_SLEEP_ANCHOR.enabled,
    targetTime: validClock(input?.targetTime) ? input.targetTime : DEFAULT_SLEEP_ANCHOR.targetTime,
    ...(tonight && typeof tonight.night === 'string' && validClock(tonight.targetTime)
      ? { tonight: { night: tonight.night, targetTime: tonight.targetTime } }
      : {}),
    remindBeforeMinutes:
      typeof minutes === 'number' && Number.isInteger(minutes) && minutes >= 0 && minutes < 1440
        ? minutes
        : DEFAULT_SLEEP_ANCHOR.remindBeforeMinutes,
  };
}

export function sleepAnchorState(nowMs: number, anchor = DEFAULT_SLEEP_ANCHOR, wakeAtMs?: number) {
  const target = new Date(wakeAtMs ?? nowMs);
  if (wakeAtMs === undefined && target.getHours() < 6) target.setDate(target.getDate() - 1);
  const night = wakeAtMs === undefined ? formatDate(target.getTime()) : String(wakeAtMs);
  const targetTime =
    anchor.tonight?.night === night ? anchor.tonight.targetTime : anchor.targetTime;
  const [hour, minute] = targetTime.split(':').map(Number);
  target.setHours(hour, minute, 0, 0);
  if (wakeAtMs === undefined ? hour < 6 : target.getTime() <= wakeAtMs)
    target.setDate(target.getDate() + 1);
  const delta = target.getTime() - nowMs;
  const phase = !anchor.enabled
    ? 'off'
    : delta < 0
      ? 'late'
      : delta <= anchor.remindBeforeMinutes * 60000
        ? 'soon'
        : 'before';
  const minutes = delta < 0 ? Math.floor(-delta / 60000) : Math.ceil(delta / 60000);
  return { phase, minutes, targetAtMs: target.getTime(), targetTime, night };
}
