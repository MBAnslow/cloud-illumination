import { periodContainsHour, useSimStore } from "../state";

export function wrap24(hour: number): number {
  return ((hour % 24) + 24) % 24;
}

export function formatClock(hours: number): string {
  const total = Math.floor(wrap24(hours) * 60);
  const h = Math.floor(total / 60);
  const m = total % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

/** Five-minute steps, which is as fine as a finger can place a stop. */
export function snapHour(hour: number): number {
  const snapped = Math.round(wrap24(hour) * 12) / 12;
  return snapped >= 24 ? 0 : snapped;
}

/**
 * Moves the clock and makes the period that contains it active, so
 * playback keeps looping where the user jumped to.
 */
export function jumpToHour(hour: number): void {
  const state = useSimStore.getState();
  const h = wrap24(hour);
  state.setSky({ timeHours: h });
  const containing = state.dayCycle.periods.find((p) => periodContainsHour(p, h));
  if (containing && containing.id !== state.dayCycle.activePeriodId) {
    state.setDayCycle({ activePeriodId: containing.id });
  }
}
