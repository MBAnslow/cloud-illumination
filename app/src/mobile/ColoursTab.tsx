import { useEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import {
  useSimStore,
  type DayPeriod,
  type SkyChannel,
  type SkyChannelStop,
  type SkyParams,
} from "../state";
import { interpolateChannel } from "../lighting/skyCycle";
import { CUSTOM_SWATCH_ID, SKY_SWATCHES, type SkySwatch } from "../lighting/swatches";
import { Card, ColorRow, Slider, SwitchRow } from "./controls";
import { formatClock, jumpToHour, snapHour, wrap24 } from "./time";

interface ChannelInfo {
  id: SkyChannel;
  label: string;
  key: keyof Pick<SkyParams, "sunStops" | "moonStops" | "ambientStops" | "rimStops">;
  fallback: string;
}

const CHANNELS: ChannelInfo[] = [
  { id: "sun", label: "Sun", key: "sunStops", fallback: "#05070d" },
  { id: "moon", label: "Moon", key: "moonStops", fallback: "#b7c8ff" },
  { id: "ambient", label: "Sky fill", key: "ambientStops", fallback: "#0c1734" },
  { id: "rim", label: "Rim", key: "rimStops", fallback: "#101828" },
];

/** Matches the desktop timeline: rim takes the swatch's sky colour. */
function swatchColorFor(channel: SkyChannel, swatch: SkySwatch): string {
  return channel === "sun"
    ? swatch.sunColor
    : channel === "moon"
      ? swatch.moonColor
      : swatch.ambientColor;
}

function makeStopId(channel: SkyChannel): string {
  return `${channel}-${Math.random().toString(36).slice(2, 8)}-${Date.now().toString(36)}`;
}

function circularDistance(a: number, b: number): number {
  const d = Math.abs(wrap24(a) - wrap24(b));
  return Math.min(d, 24 - d);
}

function setStops(info: ChannelInfo, update: (stops: SkyChannelStop[]) => SkyChannelStop[]) {
  const state = useSimStore.getState();
  state.setSky({ [info.key]: update(state.sky[info.key]) } as Partial<SkyParams>);
}

function patchStop(info: ChannelInfo, id: string, patch: Partial<SkyChannelStop>) {
  setStops(info, (stops) =>
    stops.map((s) => {
      if (s.id !== id) return s;
      const next = { ...s, ...patch };
      // Saved YAML cannot hold undefined; a cleared brightness drops the key.
      if ("intensity" in patch && patch.intensity === undefined) delete next.intensity;
      return next;
    }),
  );
}

function stripGradient(stops: SkyChannelStop[], fallback: string): string {
  const samples = 72;
  const parts: string[] = [];
  for (let i = 0; i <= samples; i++) {
    const hour = (i / samples) * 24;
    parts.push(`${interpolateChannel(stops, hour, fallback)} ${((i / samples) * 100).toFixed(2)}%`);
  }
  return `linear-gradient(90deg, ${parts.join(", ")})`;
}

function hourFromClientX(el: HTMLElement | null, clientX: number): number {
  if (!el) return 0;
  const rect = el.getBoundingClientRect();
  const x = Math.min(Math.max(0, clientX - rect.left), rect.width);
  return (x / Math.max(1, rect.width)) * 24;
}

interface Selection {
  channel: SkyChannel;
  id: string;
}

/** Every time-of-day colour on one screen, with big targets for editing them. */
export function ColoursTab() {
  const stopsBy = useSimStore(
    useShallow((s) => ({
      sun: s.sky.sunStops,
      moon: s.sky.moonStops,
      ambient: s.sky.ambientStops,
      rim: s.sky.rimStops,
    })),
  );
  const minute = useSimStore((s) => Math.floor(s.sky.timeHours * 60));
  const hour = minute / 60;
  const periods = useSimStore((s) => s.dayCycle.periods);
  const [selected, setSelected] = useState<Selection | null>(null);
  const editorRef = useRef<HTMLDivElement>(null);

  const selectedInfo = selected ? CHANNELS.find((c) => c.id === selected.channel) : undefined;
  const selectedStop =
    selected && selectedInfo
      ? stopsBy[selected.channel].find((s) => s.id === selected.id)
      : undefined;

  useEffect(() => {
    if (selected && !selectedStop) setSelected(null);
  }, [selected, selectedStop]);

  useEffect(() => {
    if (selected) editorRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [selected?.channel, selected?.id]);

  const select = (channel: SkyChannel, id: string) =>
    setSelected((cur) => (cur?.channel === channel && cur.id === id ? null : { channel, id }));

  const selectNearest = (info: ChannelInfo, at: number) => {
    const stops = stopsBy[info.id];
    if (stops.length === 0) return;
    const nearest = stops.reduce((best, s) =>
      circularDistance(s.timeHours, at) < circularDistance(best.timeHours, at) ? s : best,
    );
    setSelected({ channel: info.id, id: nearest.id });
  };

  const sortedSelected = selectedInfo
    ? [...stopsBy[selectedInfo.id]].sort((a, b) => a.timeHours - b.timeHours)
    : [];
  const selectedIndex = selectedStop ? sortedSelected.indexOf(selectedStop) : -1;
  const step = (dir: 1 | -1) => {
    if (!selectedInfo || sortedSelected.length === 0) return;
    const next =
      sortedSelected[(selectedIndex + dir + sortedSelected.length) % sortedSelected.length];
    setSelected({ channel: selectedInfo.id, id: next.id });
  };

  const addAtNow = (info: ChannelInfo) => {
    const at = snapHour(hour);
    const stops = stopsBy[info.id];
    const existing = stops.find((s) => circularDistance(s.timeHours, at) < 1 / 24);
    if (existing) {
      setSelected({ channel: info.id, id: existing.id });
      return;
    }
    const stop: SkyChannelStop = {
      id: makeStopId(info.id),
      timeHours: at,
      swatchId: CUSTOM_SWATCH_ID,
      color: interpolateChannel(stops, at, info.fallback),
    };
    setStops(info, (list) => [...list, stop]);
    setSelected({ channel: info.id, id: stop.id });
  };

  return (
    <>
      <Card title={`Right now · ${formatClock(hour)}`}>
        <div className="m-now-grid">
          {CHANNELS.map((info) => {
            const color = interpolateChannel(stopsBy[info.id], hour, info.fallback);
            return (
              <button
                key={info.id}
                type="button"
                className="m-now"
                onClick={() => selectNearest(info, hour)}
              >
                <span className="m-now-swatch" style={{ background: color }} />
                <span className="m-now-label">{info.label}</span>
                <span className="m-now-hex">{color}</span>
              </button>
            );
          })}
        </div>
        <div className="m-hint">Tap a colour to edit the nearest stop.</div>
      </Card>

      <Card title="Across the day">
        <DayAxis periods={periods} hour={hour} />
        {CHANNELS.map((info) => (
          <ChannelStrip
            key={info.id}
            info={info}
            stops={stopsBy[info.id]}
            hour={hour}
            selectedId={selected?.channel === info.id ? selected.id : null}
            onSelect={(id) => select(info.id, id)}
            onPickNear={(at) => selectNearest(info, at)}
            onAdd={() => addAtNow(info)}
          />
        ))}
        <div className="m-hint">
          Tap a strip to edit the nearest colour, or drag a dot to move it. Tap the
          day bar to move the clock.
        </div>
      </Card>

      {selected && selectedInfo && selectedStop ? (
        <div ref={editorRef}>
          <StopEditor
            info={selectedInfo}
            stop={selectedStop}
            position={`${selectedIndex + 1} of ${sortedSelected.length}`}
            onStep={step}
            canDelete={stopsBy[selectedInfo.id].length > 1}
            onChange={(patch) => patchStop(selectedInfo, selectedStop.id, patch)}
            onDelete={() => {
              setStops(selectedInfo, (list) => list.filter((s) => s.id !== selectedStop.id));
              setSelected(null);
            }}
            onClose={() => setSelected(null)}
          />
        </div>
      ) : null}
    </>
  );
}

function periodSegments(p: DayPeriod): { start: number; end: number }[] {
  return p.endHour >= p.startHour
    ? [{ start: p.startHour, end: p.endHour }]
    : [
        { start: p.startHour, end: 24 },
        { start: 0, end: p.endHour },
      ];
}

function DayAxis({ periods, hour }: { periods: DayPeriod[]; hour: number }) {
  const ref = useRef<HTMLDivElement>(null);
  return (
    <div className="m-axis">
      <div
        ref={ref}
        className="m-axis-band"
        onClick={(e) => jumpToHour(hourFromClientX(ref.current, e.clientX))}
      >
        {periods.flatMap((p) =>
          periodSegments(p).map((seg, i) => (
            <span
              key={`${p.id}-${i}`}
              className="m-axis-period"
              style={{
                left: `${(seg.start / 24) * 100}%`,
                width: `${((seg.end - seg.start) / 24) * 100}%`,
                background: `${p.color}40`,
                color: p.color,
              }}
            >
              {seg.end - seg.start >= 3 ? p.name : ""}
            </span>
          )),
        )}
        <span className="m-playhead" style={{ left: `${(hour / 24) * 100}%` }} />
      </div>
      <div className="m-axis-hours">
        {[0, 6, 12, 18, 24].map((h) => (
          <span key={h} style={{ left: `${(h / 24) * 100}%` }}>
            {String(h).padStart(2, "0")}
          </span>
        ))}
      </div>
    </div>
  );
}

function ChannelStrip({
  info,
  stops,
  hour,
  selectedId,
  onSelect,
  onPickNear,
  onAdd,
}: {
  info: ChannelInfo;
  stops: SkyChannelStop[];
  hour: number;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onPickNear: (hour: number) => void;
  onAdd: () => void;
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ id: string; startX: number; moved: boolean } | null>(null);
  const gradient = useMemo(() => stripGradient(stops, info.fallback), [stops, info.fallback]);

  return (
    <div className="m-strip">
      <div className="m-strip-head">
        <span>{info.label}</span>
        <button type="button" className="m-mini-btn" onClick={onAdd}>
          + Add at {formatClock(snapHour(hour))}
        </button>
      </div>
      <div
        ref={trackRef}
        className="m-strip-track"
        onClick={(e) => {
          if ((e.target as HTMLElement).closest(".m-pin")) return;
          onPickNear(hourFromClientX(trackRef.current, e.clientX));
        }}
      >
        <span className="m-strip-gradient" style={{ background: gradient }} />
        <span className="m-playhead" style={{ left: `${(hour / 24) * 100}%` }} />
        {stops.map((stop) => (
          <button
            key={stop.id}
            type="button"
            className="m-pin"
            aria-pressed={stop.id === selectedId}
            aria-label={`${info.label} stop at ${formatClock(stop.timeHours)}`}
            style={{ left: `${(wrap24(stop.timeHours) / 24) * 100}%`, background: stop.color }}
            onPointerDown={(e) => {
              dragRef.current = { id: stop.id, startX: e.clientX, moved: false };
              try {
                e.currentTarget.setPointerCapture(e.pointerId);
              } catch {
                // Synthetic pointers cannot be captured; dragging still follows the ref.
              }
            }}
            onPointerMove={(e) => {
              const drag = dragRef.current;
              if (!drag || drag.id !== stop.id) return;
              if (!drag.moved && Math.abs(e.clientX - drag.startX) < 6) return;
              drag.moved = true;
              const next = snapHour(hourFromClientX(trackRef.current, e.clientX));
              if (next !== stop.timeHours) patchStop(info, stop.id, { timeHours: next });
            }}
            onPointerUp={() => {
              const drag = dragRef.current;
              dragRef.current = null;
              if (drag && (!drag.moved || stop.id !== selectedId)) onSelect(stop.id);
            }}
            onPointerCancel={() => {
              dragRef.current = null;
            }}
          />
        ))}
      </div>
    </div>
  );
}

function StopEditor({
  info,
  stop,
  position,
  onStep,
  canDelete,
  onChange,
  onDelete,
  onClose,
}: {
  info: ChannelInfo;
  stop: SkyChannelStop;
  position: string;
  onStep: (dir: 1 | -1) => void;
  canDelete: boolean;
  onChange: (patch: Partial<SkyChannelStop>) => void;
  onDelete: () => void;
  onClose: () => void;
}) {
  const swatch = SKY_SWATCHES.find((s) => s.id === stop.swatchId);
  const hasBrightness = typeof stop.intensity === "number";
  return (
    <Card>
      <div className="m-editor-head">
        <span className="m-editor-swatch" style={{ background: stop.color }} />
        <div className="m-editor-text">
          <div className="m-editor-title">
            {info.label} at {formatClock(stop.timeHours)}
          </div>
          <div className="m-hint">
            {swatch?.label ?? "Custom"} · {stop.color}
          </div>
        </div>
        <button type="button" className="m-icon-btn" aria-label="Close editor" onClick={onClose}>
          ✕
        </button>
      </div>

      <div className="m-stepper">
        <button type="button" className="m-mini-btn" onClick={() => onStep(-1)}>
          ‹ Earlier
        </button>
        <span className="m-hint">
          {info.label} stop {position}
        </span>
        <button type="button" className="m-mini-btn" onClick={() => onStep(1)}>
          Later ›
        </button>
      </div>

      <Slider
        label="Time"
        value={stop.timeHours}
        min={0}
        max={23 + 55 / 60}
        step={1 / 12}
        format={formatClock}
        onChange={(timeHours) => onChange({ timeHours: snapHour(timeHours) })}
      />

      <div className="m-swatches">
        {SKY_SWATCHES.map((s) => {
          const color = swatchColorFor(info.id, s);
          return (
            <button
              key={s.id}
              type="button"
              className="m-swatch"
              aria-pressed={stop.swatchId === s.id}
              onClick={() => onChange({ swatchId: s.id, color })}
            >
              <span className="m-swatch-chip" style={{ background: color }} />
              <span className="m-swatch-label">{s.label}</span>
            </button>
          );
        })}
      </div>

      <ColorRow
        label="Custom colour"
        value={stop.color}
        onChange={(color) => onChange({ color, swatchId: CUSTOM_SWATCH_ID })}
      />

      <SwitchRow
        label="Set brightness here"
        checked={hasBrightness}
        onChange={(on) => onChange({ intensity: on ? 1 : undefined })}
      />
      {hasBrightness ? (
        <Slider
          label="Brightness"
          value={stop.intensity ?? 1}
          min={0}
          max={2}
          step={0.01}
          format={(v) => `${Math.round(v * 100)}%`}
          onChange={(intensity) => onChange({ intensity })}
        />
      ) : (
        <div className="m-hint">Off: brightness follows how high the sun and moon are.</div>
      )}

      <div className="m-btn-row">
        <button type="button" className="m-btn" onClick={() => jumpToHour(stop.timeHours)}>
          Go to {formatClock(stop.timeHours)}
        </button>
        <button
          type="button"
          className="m-btn m-btn-danger"
          disabled={!canDelete}
          onClick={onDelete}
        >
          Delete
        </button>
      </div>
    </Card>
  );
}
