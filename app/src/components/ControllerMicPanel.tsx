import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  getControllerMic,
  subscribeControllerMic,
  type ControllerMicEvent,
  type ControllerMicMonitor,
} from "../wled/controllerMicClient";
import { useSimStore } from "../state";
import { useDraggable } from "./useDraggable";

function useMic(): ControllerMicMonitor {
  return useSyncExternalStore(subscribeControllerMic, getControllerMic, getControllerMic);
}

/** Live view of the microphone built into the GLEDOPTO controller. */
export function ControllerMicPanel({ visible = true }: { visible?: boolean }) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const { pos, handleProps } = useDraggable(panelRef, { minTop: 48 });
  const mic = useSimStore((s) => s.controllerMic);
  const setMic = useSimStore((s) => s.setControllerMic);
  const live = useMic();
  const [portText, setPortText] = useState(String(mic.port));

  useEffect(() => {
    setPortText(String(mic.port));
  }, [mic.port]);

  if (!visible) return null;
  const dynStyle: React.CSSProperties = pos
    ? { top: pos.top, left: pos.left, right: "auto" }
    : {};

  return (
    <div ref={panelRef} style={{ ...panelStyle, ...dynStyle }}>
      <div
        style={{ display: "flex", alignItems: "center", gap: 8, cursor: "move" }}
        onPointerDown={handleProps.onPointerDown}
      >
        <div style={titleStyle}>Controller mic</div>
        <span style={lampStyle(live)}>{lampLabel(live, mic.armed)}</span>
      </div>
      <div style={hintStyle}>
        The microphone inside the GLEDOPTO. AudioReactive sync mode must be
        Send, on the same network as this computer.
      </div>
      <Meter level={live.sampleSmth} threshold={mic.threshold} open={live.open} />
      <Bars fft={live.fft} />
      <div style={metaStyle}>
        <span>Raw {Math.round(live.sampleRaw)}</span>
        <span>{live.samplePeak ? "Beat" : "No beat"}</span>
        <span>{live.majorPeakHz > 0 ? `${Math.round(live.majorPeakHz)} Hz` : "— Hz"}</span>
      </div>
      {live.relayError ? <div style={errorStyle}>{live.relayError}</div> : null}
      {!live.connected ? (
        <div style={errorStyle}>Relay is not connected.</div>
      ) : null}
      <div style={{ display: "flex", gap: 8, marginTop: 8, alignItems: "end" }}>
        <button type="button" onClick={() => setMic({ armed: !mic.armed })} style={armStyle(mic.armed)}>
          {mic.armed ? "Triggers armed" : "Arm triggers"}
        </button>
        <label style={fieldStyle}>
          Port
          <input
            value={portText}
            onChange={(e) => setPortText(e.target.value)}
            onBlur={() => {
              const port = Number(portText);
              if (Number.isFinite(port)) setMic({ port });
              else setPortText(String(mic.port));
            }}
            style={portStyle}
          />
        </label>
      </div>
      <label style={checkStyle}>
        <input
          type="checkbox"
          checked={mic.flashOnClap}
          onChange={(e) => setMic({ flashOnClap: e.target.checked })}
        />
        Claps flash lightning
      </label>
      <Slider label="Clap loudness" min={5} max={255} step={1} value={mic.clapLevel} onChange={(clapLevel) => setMic({ clapLevel })} />
      <div style={hintStyle}>
        A clap is a sharp sound that dies away at once. Talking and music stay
        loud for longer and do not count.
      </div>
      <Slider label="Threshold" min={1} max={255} step={1} value={mic.threshold} onChange={(threshold) => setMic({ threshold })} />
      <Slider label="Close margin" min={0} max={80} step={1} value={mic.hysteresis} onChange={(hysteresis) => setMic({ hysteresis })} />
      <Slider label="Start after" min={0} max={400} step={10} value={mic.openHoldMs} suffix=" ms" onChange={(openHoldMs) => setMic({ openHoldMs })} />
      <Slider label="Stop after" min={40} max={1500} step={10} value={mic.closeHoldMs} suffix=" ms" onChange={(closeHoldMs) => setMic({ closeHoldMs })} />
      <Slider label="Beat gap" min={40} max={600} step={10} value={mic.beatCooldownMs} suffix=" ms" onChange={(beatCooldownMs) => setMic({ beatCooldownMs })} />
      <label style={checkStyle}>
        <input
          type="checkbox"
          checked={mic.flashOnSound}
          onChange={(e) => setMic({ flashOnSound: e.target.checked })}
        />
        Sound start flashes lightning
      </label>
      <label style={checkStyle}>
        <input
          type="checkbox"
          checked={mic.flashOnBeat}
          onChange={(e) => setMic({ flashOnBeat: e.target.checked })}
        />
        Each beat flashes lightning
      </label>
      <Log events={live.recentEvents} armed={mic.armed} />
    </div>
  );
}

function lampLabel(live: ControllerMicMonitor, armed: boolean): string {
  if (!live.connected) return "No relay";
  if (live.ageMs > 500) return "Waiting";
  if (!armed) return "Live";
  return live.open ? "Sound" : "Quiet";
}

function lampStyle(live: ControllerMicMonitor): React.CSSProperties {
  const fresh = live.ageMs < 500;
  const color = !fresh
    ? "rgba(148,163,184,0.8)"
    : live.open
      ? "rgba(74,222,128,0.95)"
      : "rgba(250,204,21,0.9)";
  return {
    fontSize: 10,
    border: `1px solid ${color}`,
    color,
    borderRadius: 99,
    padding: "1px 6px",
  };
}

function Meter({ level, threshold, open }: { level: number; threshold: number; open: boolean }) {
  const fill = Math.max(0, Math.min(1, level / 255));
  const mark = Math.max(0, Math.min(1, threshold / 255));
  return (
    <div style={{ marginTop: 8 }}>
      <div style={{ position: "relative", height: 10, background: "rgba(255,255,255,0.08)", borderRadius: 4, overflow: "hidden" }}>
        <div style={{ position: "absolute", inset: 0, width: `${fill * 100}%`, background: open ? "rgba(74,222,128,0.8)" : "rgba(96,165,250,0.7)" }} />
        <div style={{ position: "absolute", left: `${mark * 100}%`, top: 0, bottom: 0, width: 2, background: "rgba(250,204,21,0.95)" }} />
      </div>
      <div style={hintStyle}>Level {Math.round(level)} / 255</div>
    </div>
  );
}

function Bars({ fft }: { fft: number[] }) {
  return (
    <div style={{ display: "flex", gap: 2, alignItems: "end", height: 36, marginTop: 6 }}>
      {fft.map((value, i) => (
        <div
          key={i}
          style={{
            flex: 1,
            height: `${Math.max(4, Math.min(100, (value / 255) * 100))}%`,
            background: "rgba(147,197,253,0.75)",
          }}
        />
      ))}
    </div>
  );
}

function Log({ events, armed }: { events: ControllerMicEvent[]; armed: boolean }) {
  return (
    <div style={{ marginTop: 8 }}>
      <div style={{ fontSize: 11 }}>Events</div>
      {!armed ? (
        <div style={hintStyle}>Arm triggers to record claps, sound start, sound stop, and beats.</div>
      ) : events.length === 0 ? (
        <div style={hintStyle}>Nothing yet. Sound starts when the level holds above the threshold.</div>
      ) : (
        events.map((event, index) => (
          <div key={`${event.atMs}-${event.type}-${index}`} style={{ display: "flex", gap: 8, fontSize: 11 }}>
            <span>{event.type === "clap" ? "Clap" : event.type === "start" ? "Sound started" : event.type === "stop" ? "Sound stopped" : "Beat"}</span>
            <span style={{ opacity: 0.7 }}>{Math.round(event.level)}</span>
          </div>
        ))
      )}
    </div>
  );
}

function Slider({
  label,
  min,
  max,
  step,
  value,
  suffix = "",
  onChange,
}: {
  label: string;
  min: number;
  max: number;
  step: number;
  value: number;
  suffix?: string;
  onChange: (value: number) => void;
}) {
  return (
    <label style={{ display: "grid", gridTemplateColumns: "88px 1fr 48px", gap: 6, alignItems: "center", fontSize: 11, marginTop: 4 }}>
      {label}
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />
      <span>{Math.round(value)}{suffix}</span>
    </label>
  );
}

const panelStyle: React.CSSProperties = {
  position: "absolute",
  top: 56,
  right: 12,
  width: 320,
  maxHeight: "calc(100vh - 120px)",
  overflow: "auto",
  zIndex: 20,
  padding: 12,
  borderRadius: 10,
  background: "rgba(12,14,22,0.92)",
  color: "#e8e8ee",
  border: "1px solid rgba(255,255,255,0.12)",
};
const titleStyle: React.CSSProperties = { fontSize: 13, fontWeight: 600 };
const hintStyle: React.CSSProperties = { fontSize: 10, opacity: 0.65, marginTop: 4 };
const metaStyle: React.CSSProperties = { display: "flex", gap: 10, fontSize: 10, marginTop: 4, opacity: 0.8 };
const errorStyle: React.CSSProperties = { fontSize: 11, color: "#fca5a5", marginTop: 6 };
const fieldStyle: React.CSSProperties = { display: "flex", flexDirection: "column", gap: 2, fontSize: 10 };
const portStyle: React.CSSProperties = { width: 72, background: "transparent", color: "inherit", border: "1px solid rgba(255,255,255,0.2)", borderRadius: 4, padding: "2px 4px" };
const checkStyle: React.CSSProperties = { display: "flex", gap: 6, alignItems: "center", fontSize: 11, marginTop: 6 };

function armStyle(armed: boolean): React.CSSProperties {
  return {
    fontSize: 11,
    padding: "4px 8px",
    borderRadius: 6,
    border: "1px solid rgba(255,255,255,0.2)",
    background: armed ? "rgba(74,222,128,0.25)" : "transparent",
    color: "inherit",
    cursor: "pointer",
  };
}
