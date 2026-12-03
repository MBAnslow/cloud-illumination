import { useSyncExternalStore } from "react";
import { useSimStore } from "../state";
import {
  getControllerMic,
  subscribeControllerMic,
  type ControllerMicEvent,
} from "../wled/controllerMicClient";
import { Card, Slider, SwitchRow } from "./controls";

function useMic() {
  return useSyncExternalStore(subscribeControllerMic, getControllerMic, getControllerMic);
}

function eventLabel(event: ControllerMicEvent): string {
  if (event.type === "clap") return "Clap";
  if (event.type === "beat") return "Beat";
  if (event.type === "start") return "Sound";
  return "Quiet";
}

/** Level and trigger switches for the microphone built into the controller. */
export function MicCard() {
  const mic = useSimStore((s) => s.controllerMic);
  const setMic = useSimStore((s) => s.setControllerMic);
  const live = useMic();
  const fresh = live.ageMs < 500;
  const level = Math.max(0, Math.min(100, (live.sampleSmth / 255) * 100));
  const status = live.relayError
    ? live.relayError
    : !live.connected
      ? "Waiting for the controller's microphone"
      : !fresh
        ? "Connected, no sound packets yet"
        : mic.armed
          ? live.open
            ? "Sound"
            : "Quiet"
          : "Hearing the controller";

  return (
    <Card title="Controller mic">
      <div className="m-meter" aria-hidden="true">
        <span style={{ width: `${fresh ? level : 0}%` }} />
      </div>
      <div className={live.relayError ? "m-error" : "m-hint"}>{status}</div>
      {live.recentEvents.length > 0 ? (
        <div className="m-events">
          {live.recentEvents.slice(0, 4).map((event, index) => (
            <span key={`${event.atMs}-${index}`}>
              {eventLabel(event)} {Math.round(event.level)}
            </span>
          ))}
        </div>
      ) : null}
      <SwitchRow
        label="Trigger from the mic"
        checked={mic.armed}
        onChange={(armed) => setMic({ armed })}
      />
      <SwitchRow
        label="Claps flash"
        checked={mic.flashOnClap}
        onChange={(flashOnClap) => setMic({ flashOnClap })}
      />
      <Slider
        label="Clap loudness"
        value={mic.clapLevel}
        min={5}
        max={255}
        step={1}
        format={(v) => v.toFixed(0)}
        onChange={(clapLevel) => setMic({ clapLevel })}
      />
      <Slider
        label="Sound threshold"
        value={mic.threshold}
        min={1}
        max={255}
        step={1}
        format={(v) => v.toFixed(0)}
        onChange={(threshold) => setMic({ threshold })}
      />
      <SwitchRow
        label="Sound start flashes"
        checked={mic.flashOnSound}
        onChange={(flashOnSound) => setMic({ flashOnSound })}
      />
      <SwitchRow
        label="Each beat flashes"
        checked={mic.flashOnBeat}
        onChange={(flashOnBeat) => setMic({ flashOnBeat })}
      />
      <div className="m-hint">
        A clap is a sharp sound that dies away at once; talking and music
        stay loud for longer and do not count. Lower Clap loudness if
        claps are missed.
      </div>
      <div className="m-hint">
        On the controller, set AudioReactive sync mode to Send. It has to be on
        this same Wi-Fi.
      </div>
    </Card>
  );
}
