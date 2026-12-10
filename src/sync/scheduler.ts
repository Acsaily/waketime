// Fast retries then one attempt per minute while work remains pending and foregrounded.
const RETRY_DELAYS = [2_000, 5_000, 15_000, 30_000];
export function createSyncScheduler(run: () => Promise<boolean>) {
  let active = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let changedDuringRun = false;
  let retry = 0;
  const clear = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
  const schedule = (delay: number) => {
    clear();
    if (!active) return;
    if (running) {
      changedDuringRun = true;
      return;
    }
    timer = setTimeout(() => {
      void tick();
    }, delay);
  };
  const tick = async () => {
    timer = undefined;
    if (!active) return;
    running = true;
    changedDuringRun = false;
    let success = false;
    try {
      success = await run();
    } catch {
      success = false;
    } finally {
      running = false;
      if (changedDuringRun) schedule(750);
      else if (!success) schedule(retry < RETRY_DELAYS.length ? RETRY_DELAYS[retry++] : 60_000);
    }
  };
  const changed = () => {
    retry = 0;
    schedule(750);
  };
  return {
    changed,
    foreground(value: boolean) {
      active = value;
      if (value) changed();
      else clear();
    },
    dispose() {
      active = false;
      clear();
    },
  };
}
