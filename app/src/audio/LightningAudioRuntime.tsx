import { useEffect } from "react";
import { useSimStore, type LightningParams, type LightningSample } from "../state";
import { sharedLightningController } from "../lighting/lightning";
import {
  BUNDLED_BACKGROUND,
  BUNDLED_BOLTS,
  BUNDLED_STRIKE,
} from "./lightningLibrary";
import { getThunderOutput, type ThunderOutput } from "./lightningPlayback";
import { shapeThunder, ThunderPacer } from "./thunderShaping";

function boltsOf(p: LightningParams, out: ThunderOutput): LightningSample[] {
  const own = p.boltSamples.filter((sample) => out.canPlay(sample));
  return own.length > 0 ? own : BUNDLED_BOLTS;
}

function strikeOf(p: LightningParams, out: ThunderOutput): LightningSample {
  return p.strikeSample && out.canPlay(p.strikeSample) ? p.strikeSample : BUNDLED_STRIKE;
}

function backgroundOf(p: LightningParams, out: ThunderOutput): LightningSample {
  return p.backgroundSample && out.canPlay(p.backgroundSample)
    ? p.backgroundSample
    : BUNDLED_BACKGROUND;
}

/** A thunder this late (the app was in the background) is dropped. */
const MAX_LATE_MS = 1000;

/**
 * Plays thunder with each flash. On the phone the native engine plays at
 * once; a desktop browser waits for the first tap. Manual flashes always
 * sound; the storm timer and the controller mic are paced.
 */
export function LightningAudioRuntime(): null {
  useEffect(() => {
    const out = getThunderOutput();
    const pacer = new ThunderPacer();
    let raf = 0;
    let lastMaxBorn = -Infinity;
    let started = false;
    const pending = new Set<ReturnType<typeof setTimeout>>();

    const begin = () => {
      if (started) return;
      started = true;
      // Strikes already on screen stay silent. One born with this tap,
      // after the button's click, is still ahead of this watermark.
      for (const strike of sharedLightningController.getStrikes()) {
        if (strike.bornMs > lastMaxBorn) lastMaxBorn = strike.bornMs;
      }
      const p = useSimStore.getState().lightning;
      out.preload([...boltsOf(p, out), strikeOf(p, out)]);
    };

    const onGesture = () => {
      out.unlock();
      begin();
    };
    window.addEventListener("pointerdown", onGesture, { capture: true });
    window.addEventListener("keydown", onGesture, { capture: true });
    if (out.ready) begin();

    const tick = () => {
      raf = requestAnimationFrame(tick);
      if (!started) return;
      const p = useSimStore.getState().lightning;
      const hear = p.soundEnabled !== false;
      out.setBed(hear && p.enabled ? backgroundOf(p, out) : null, p.backgroundGain);
      const strikes = sharedLightningController.getStrikes();
      let newMax = lastMaxBorn;
      for (const strike of strikes) {
        if (strike.bornMs <= lastMaxBorn) continue;
        if (strike.bornMs > newMax) newMax = strike.bornMs;
        if (!hear) continue;
        const now = performance.now();
        if (!pacer.allow(strike.source, strike.kind, now)) continue;
        const voices = shapeThunder({
          strike,
          bolts: boltsOf(p, out),
          crack: strikeOf(p, out),
          baseDelayMs: Number.isFinite(strike.thunderDelayMs)
            ? strike.thunderDelayMs
            : p.thunderDelayMs,
          pitchJitterCents: Number.isFinite(p.boltPitchJitterCents) ? p.boltPitchJitterCents : 0,
        });
        if (voices.length === 0) continue;
        pacer.started(strike.source, now, voices);
        for (const { delayMs, voice } of voices) {
          const dueAt = now + delayMs;
          const timer = setTimeout(() => {
            pending.delete(timer);
            if (performance.now() - dueAt > MAX_LATE_MS) return;
            if (useSimStore.getState().lightning.soundEnabled === false) return;
            out.play(voice);
          }, Math.max(0, delayMs));
          pending.add(timer);
        }
      }
      lastMaxBorn = newMax;
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      for (const timer of pending) clearTimeout(timer);
      pending.clear();
      window.removeEventListener("pointerdown", onGesture, { capture: true });
      window.removeEventListener("keydown", onGesture, { capture: true });
      out.setBed(null, 0);
    };
  }, []);
  return null;
}
