import { App as CapApp } from '@capacitor/app';
import { createApplication, type ApplicationDeps } from '../application/index';
import { createPlatformRecordStore } from '../infrastructure/platformStore';
import { timerPort, devicePort } from '../infrastructure/wakeTimer';
import { filePort } from '../infrastructure/files';
import { feedbackPort } from '../infrastructure/feedback';

export const recordStore = createPlatformRecordStore();
const clock: ApplicationDeps['clock'] = {
  now: Date.now,
  delay: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};
export const application = createApplication({
  store: recordStore,
  timer: timerPort,
  device: devicePort,
  files: filePort,
  feedback: feedbackPort,
  clock,
});

export function subscribeLiveChanges(listener: () => void): () => void {
  if (!timerPort.isNativePlatform) return () => {};
  // Opening the shade need not background the activity. The event only invalidates
  // the mirror; refreshLive reads the authoritative state inside the edit queue.
  window.addEventListener('wakeTimerNotificationChanged', listener);
  let attached = true;
  const sub = CapApp.addListener('appStateChange', ({ isActive }) => {
    if (attached && isActive) listener();
  });
  return () => {
    attached = false;
    window.removeEventListener('wakeTimerNotificationChanged', listener);
    void sub.then((handle) => handle.remove());
  };
}
