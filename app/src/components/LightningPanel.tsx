import { useCallback, useMemo, useRef, useState } from "react";
import {
  useSimStore,
  hourInRange,
  activeWindowProgress,
  periodsCrossingActiveWindow,
  cloneColorTracks,
  type LightningAnimParams,
  type LightningColorStop,
  type LightningColorTracks,
  type LightningKeyframe,
  type LightningParams,
  type LightningSpriteSample,
  type DayPeriod,
} from "../state";
import { useDraggable } from "./useDraggable";
import { RangeSlider } from "./RangeSlider";
import { ColorInput } from "./ColorInput";
import { putSampleBlob, deleteSampleBlob } from "../state/blobStorage";
import { invalidateSpriteImage } from "../lighting/spriteImageCache";
import {
  isRangePlotChannel,
  lightningVolumeBox,
  plotChannelMax,
  sampleLightningKeyframe,
  samplePlotChannel,
  samplePlotChannelRange,
  sharedLightningController,
  interpolateLightningColorStops,
  type LightningPlotChannel,
} from "../lighting/lightning";

/** Suffix for params that ride the flash keyframe envelope. */
const KF = "*";

type ColorChannel = "main" | "highlight1" | "highlight2";

const CHANNEL_LABELS: Record<ColorChannel, string> = {
  main: "Main",
  highlight1: "Highlight 1",
  highlight2: "Highlight 2",
};

function lightningChannelColor(stops: LightningColorStop[]): string {
  if (stops.length === 0) return "#cfe7ff";
  return [...stops].sort((a, b) => a.t - b.t)[0]!.color;
}

function withChannelColor(
  colors: LightningColorTracks,
  channel: ColorChannel,
  color: string,
): LightningColorTracks {
  const existing = colors[channel][0];
  return {
    ...colors,
    [channel]: [{ id: existing?.id ?? `${channel}-color`, t: 0, color }],
  };
}

const PIN_SIZE = 12;
const TRACK_HEIGHT = 18;

const LIGHTNING_TOOLTIPS: Record<string, string> = {
  Intensity: "Random peak brightness range used when each event is spawned.",
  "Cloud / min": "Average number of in-cloud lightning flashes spawned per real minute.",
  "Strike / min": "Average number of cloud-to-ground strikes spawned per real minute.",
  "Sprites / min": "Average number of uploaded sprite images projected per real minute.",
  "Sprite brightness": "LED brightness applied to projected sprite events.",
  "Audio-reactive brightness":
    "Modulates sprite brightness from the source audio waveform before the Sprite volume control.",
  "Sprite volume": "Playback volume of the sprite sound effect.",
  "Sprite duration": "Total lifetime of each sprite, including its strobe off-phases.",
  "Sprite strobe": "How many times per second an active sprite flashes.",
  "Strobe duty": "Fraction of each strobe cycle for which the sprite is visible.",
  "Light falloff":
    "Distance over which LEDs near a bolt receive its glow, scaled to the LED arches.",
  Lightning: "Core colour of the bolt channel.",
  Flash: "Colour of the return stroke and re-strikes.",
  "Channel width": "How far the bolt core lights neighbouring LEDs, in metres.",
  "Channel curve": "How sharply the core falls off. 1 is linear; higher stays bright then drops.",
  "Min cluster": "Drop lit groups smaller than this many neighbouring LEDs.",
  "Flash glow": "How strongly the return stroke lights LEDs beyond the channel.",
  "Flash reach": "How far the return-stroke halo extends, in metres.",
  "Re-strikes": "Extra return strokes after the leader finishes.",
  "Flash delay": "Hold after the leader before the return stroke.",
  "Flash decay": "How long the afterglow takes to fade, sampled per bolt.",
  Segments: "Number of line segments used to draw each jagged bolt.",
  Jitter: "Range of sideways randomness applied to the bolt path.",
  "Travel (m/s)": "Range of propagation speeds sampled per bolt; slower bolts remain visible longer.",
  "Sub-flashes": "Probability of spawning weaker branches from the main bolt.",
  Span: "Minimum and maximum distance covered by in-cloud bolt endpoints.",
  "Sim FPS": "Update rate for lightning LED contribution and strobing.",
  "Start hour": "Time-of-day hour when automatic lightning becomes active.",
  "End hour": "Time-of-day hour when automatic lightning stops; wrapping across midnight is supported.",
  Phase: "Position of this keyframe within the active lightning window.",
  "Bolt gain": "Playback gain for cloud-bolt and strike audio.",
  "BG gain": "Playback gain for the looping storm background.",
  "Pitch ±¢": "Maximum random pitch variation in cents for each bolt sound.",
  "Thunder delay": "Delay between the visual flash and its thunder sound.",
  Pan: "Stereo position of lightning audio from left to right.",
};

function lightningTooltip(label: string): string | undefined {
  return LIGHTNING_TOOLTIPS[label.replace(/\*$/, "")];
}

/**
 * Draggable lightning controls. Asterisked params are edited on the
 * selected keyframe and interpolate across the active window on the
 * sky timeline; the rest stay global.
 */
export function LightningPanel({ visible = true }: { visible?: boolean }) {
  const lightning = useSimStore((s) => s.lightning);
  const meshScale = useSimStore((s) => s.mesh.scale);
  const falloffFit = useMemo(
    () => lightningVolumeBox(lightning.volume, meshScale).fit,
    [lightning.volume, meshScale],
  );
  const setLightning = useSimStore((s) => s.setLightning);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const { pos, handleProps } = useDraggable(panelRef);
  const dynStyle: React.CSSProperties = pos
    ? { top: pos.top, left: pos.left, bottom: "auto", right: "auto" }
    : {};

  if (!visible) return null;

  const upd = (patch: Partial<LightningParams>) => setLightning(patch);

  return (
    <div ref={panelRef} style={{ ...panelStyle, ...dynStyle }}>
      <div
        onPointerDown={handleProps.onPointerDown}
        style={{
          display: "flex",
          alignItems: "center",
          gap: 10,
          cursor: "move",
          flexShrink: 0,
        }}
      >
        <div style={titleStyle}>Lightning</div>
        <label style={inlineLabel}>
          <input
            type="checkbox"
            checked={lightning.enabled}
            onChange={(e) => upd({ enabled: e.target.checked })}
          />
          enabled
        </label>
      </div>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 6,
          padding: "6px 0",
          flexShrink: 0,
        }}
      >
        <span style={{ fontSize: 10, opacity: 0.7 }}>Debug</span>
        <button
          type="button"
          style={miniBtn}
          onClick={() => sharedLightningController.requestManualTrigger("cloud")}
        >
          Cloud flash
        </button>
        <button
          type="button"
          style={miniBtn}
          onClick={() => sharedLightningController.requestManualTrigger("strike")}
        >
          Ground strike
        </button>
      </div>
      <div style={panelScrollStyle}>
        <div style={{ marginBottom: 8 }}>
          <label style={{ ...inlineLabel, marginBottom: 6 }}>
            <input
              type="checkbox"
              checked={lightning.volume.visible}
              onChange={(e) =>
                upd({
                  volume: { ...lightning.volume, visible: e.target.checked },
                })
              }
            />
            Show volume
          </label>
          {(
            [
              ["Width", 0],
              ["Height", 1],
              ["Depth", 2],
            ] as const
          ).map(([label, axis]) => (
            <SliderRow
              key={label}
              label={label}
              min={0.02}
              max={2}
              step={0.001}
              value={lightning.volume.size[axis]}
              onChange={(v) => {
                const size = [...lightning.volume.size] as [
                  number,
                  number,
                  number,
                ];
                size[axis] = v;
                upd({ volume: { ...lightning.volume, size } });
              }}
              formatValue={(v) => `${Math.round(v * 1000)} mm`}
            />
          ))}
          {(
            [
              ["Center X", 0],
              ["Center Y", 1],
              ["Center Z", 2],
            ] as const
          ).map(([label, axis]) => (
            <SliderRow
              key={label}
              label={label}
              min={-1}
              max={1}
              step={0.001}
              value={lightning.volume.center[axis]}
              onChange={(v) => {
                const center = [...lightning.volume.center] as [
                  number,
                  number,
                  number,
                ];
                center[axis] = v;
                upd({ volume: { ...lightning.volume, center } });
              }}
              formatValue={(v) => `${Math.round(v * 1000)} mm`}
            />
          ))}
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: 8 }}>
          {(["main", "highlight1", "highlight2"] as ColorChannel[]).map((channel) => (
            <label
              key={channel}
              style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 11 }}
            >
              <span style={{ width: 78 }}>{CHANNEL_LABELS[channel]}</span>
              <ColorInput
                compact
                color={lightningChannelColor(lightning.colors[channel])}
                onChange={(color) =>
                  upd({
                    colors: withChannelColor(lightning.colors, channel, color),
                  })
                }
              />
            </label>
          ))}
        </div>
        <div style={{ display: "flex", gap: 16, paddingBottom: 8 }}>
          <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 10 }}>
            Lightning
            <ColorInput
              compact
              color={lightning.boltColor}
              onChange={(boltColor) => upd({ boltColor })}
            />
          </label>
          <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 10 }}>
            Flash
            <ColorInput
              compact
              color={lightning.secondaryColor}
              onChange={(secondaryColor) => upd({ secondaryColor })}
            />
          </label>
        </div>
        <div style={colStyle}>
            <RangeRow
              label="Intensity"
              min={0}
              max={3}
              step={0.01}
              low={lightning.intensityRange[0]}
              high={lightning.intensityRange[1]}
              onChange={(lo, hi) => upd({ intensityRange: [lo, hi] })}
              format={(lo, hi) => `${lo.toFixed(2)} – ${hi.toFixed(2)}`}
            />
            <SliderRow
              label="Cloud / min"
              value={lightning.strikesPerMinute}
              min={0}
              max={40}
              step={1}
              onChange={(v) => upd({ strikesPerMinute: v })}
              formatValue={(v) => `${v.toFixed(0)}/min`}
            />
            <SliderRow
              label="Strike / min"
              value={lightning.strikePerMinute}
              min={0}
              max={40}
              step={0.1}
              onChange={(v) =>
                upd({ strikePerMinute: Math.max(0, Math.min(40, v)) })
              }
              formatValue={(v) => `${v.toFixed(1)}/min`}
            />
            <SliderRow
              label="Light falloff"
              min={0}
              max={Math.max(0.001, 0.2 * falloffFit)}
              step={Math.max(0.0005, (0.2 * falloffFit) / 40)}
              value={lightning.falloffDistance * falloffFit}
              onChange={(v) =>
                upd({
                  falloffDistance: Math.max(
                    0,
                    Math.min(0.2, v / Math.max(1e-6, falloffFit)),
                  ),
                })
              }
              formatValue={(v) => `${v.toFixed(3)} m`}
            />
            <SliderRow
              label="Channel width"
              min={0}
              max={0.1}
              step={0.002}
              value={lightning.falloffDistance}
              onChange={(v) =>
                upd({ falloffDistance: Math.max(0, Math.min(0.1, v)) })
              }
              formatValue={(v) => `${v.toFixed(3)} m`}
            />
            <SliderRow
              label="Channel curve"
              min={0.25}
              max={8}
              step={0.05}
              value={lightning.falloffCurve}
              onChange={(v) =>
                upd({ falloffCurve: Math.max(0.25, Math.min(8, v)) })
              }
              formatValue={(v) =>
                Math.abs(v - 1) < 0.03 ? "linear" : `γ ${v.toFixed(2)}`
              }
            />
            <SliderRow
              label="Min cluster"
              min={1}
              max={12}
              step={1}
              value={lightning.minCluster}
              onChange={(v) =>
                upd({ minCluster: Math.max(1, Math.min(12, Math.round(v))) })
              }
              formatValue={(v) => (v <= 1 ? "off" : `${v.toFixed(0)} LEDs`)}
            />
            <SliderRow
              label="Flash glow"
              min={0}
              max={0.1}
              step={0.002}
              value={lightning.flashGlow}
              onChange={(v) => upd({ flashGlow: Math.max(0, Math.min(0.1, v)) })}
              formatValue={(v) => v.toFixed(3)}
            />
            <SliderRow
              label="Flash reach"
              min={0.005}
              max={0.1}
              step={0.002}
              value={lightning.flashReach}
              onChange={(v) =>
                upd({ flashReach: Math.max(0.005, Math.min(0.1, v)) })
              }
              formatValue={(v) => `${v.toFixed(3)} m`}
            />
            <SliderRow
              label="Re-strikes"
              min={0}
              max={5}
              step={1}
              value={lightning.restrikes}
              onChange={(v) => upd({ restrikes: Math.round(v) })}
              formatValue={(v) => `up to ${v.toFixed(0)}`}
            />
            <SliderRow
              label="Flash delay"
              min={0}
              max={1500}
              step={10}
              value={lightning.flashDelayMs}
              onChange={(v) =>
                upd({ flashDelayMs: Math.max(0, Math.min(1500, v)) })
              }
              formatValue={(v) => `${v.toFixed(0)} ms`}
            />
            <RangeRow
              label="Flash decay"
              min={20}
              max={250}
              step={10}
              low={lightning.afterglowRange[0]}
              high={lightning.afterglowRange[1]}
              onChange={(lo, hi) => upd({ afterglowRange: [lo, hi] })}
              format={(lo, hi) => `${Math.round(lo)} – ${Math.round(hi)} ms`}
            />
            <SliderRow
              label="Segments"
              value={lightning.boltSegments}
              min={4}
              max={24}
              step={1}
              onChange={(v) => upd({ boltSegments: Math.round(v) })}
              formatValue={(v) => v.toFixed(0)}
            />
            <RangeRow
              label="Jitter"
              min={0}
              max={1}
              step={0.01}
              low={lightning.boltJitterRange[0]}
              high={lightning.boltJitterRange[1]}
              onChange={(lo, hi) => upd({ boltJitterRange: [lo, hi] })}
              format={(lo, hi) => `${lo.toFixed(2)} – ${hi.toFixed(2)}`}
            />
            <RangeRow
              label="Travel (m/s)"
              min={0.1}
              max={1}
              step={0.01}
              low={lightning.travelSpeedRange[0]}
              high={lightning.travelSpeedRange[1]}
              onChange={(lo, hi) => upd({ travelSpeedRange: [lo, hi] })}
              format={(lo, hi) => `${lo.toFixed(2)} – ${hi.toFixed(2)}`}
            />
            <SliderRow
              label="Sub-flashes"
              value={lightning.subFlashes}
              min={0}
              max={1}
              step={0.01}
              onChange={(v) => upd({ subFlashes: Math.max(0, Math.min(1, v)) })}
              formatValue={(v) => v.toFixed(2)}
            />
            <RangeRow
              label="Span"
              min={0}
              max={1}
              step={0.01}
              low={Math.min(1, lightning.minSpanScale)}
              high={lightning.spanScale}
              onChange={(lo, hi) =>
                upd({
                  minSpanScale: Math.max(0, Math.min(lo, hi)),
                  spanScale: Math.max(lo, Math.min(1, hi)),
                })
              }
              format={(lo, hi) => `${lo.toFixed(2)} – ${hi.toFixed(2)}`}
            />
            <SliderRow
              label="Sim FPS"
              value={lightning.simFps}
              min={1}
              max={60}
              step={1}
              onChange={(v) => upd({ simFps: Math.round(v) })}
              formatValue={(v) => `${v.toFixed(0)} fps`}
            />
        </div>
      </div>
    </div>
  );
}

function cloneAnim(v: LightningAnimParams): LightningAnimParams {
  return {
    intensityRange: [v.intensityRange[0], v.intensityRange[1]],
    strikesPerMinute: v.strikesPerMinute,
    strikePerMinute: v.strikePerMinute,
    spritesPerMinute: v.spritesPerMinute,
    spriteStrobeDutyRange: [
      v.spriteStrobeDutyRange[0],
      v.spriteStrobeDutyRange[1],
    ],
    subFlashes: v.subFlashes,
    spanScale: v.spanScale,
    minSpanScale: v.minSpanScale,
    boltGain: v.boltGain,
    spriteGain: v.spriteGain,
    backgroundGain: v.backgroundGain,
    thunderDelayMs: v.thunderDelayMs,
    pan: v.pan,
  };
}

function makeColorStopId(): string {
  return `lcs-${Math.random().toString(36).slice(2, 8)}`;
}

type ColourSel = { channel: ColorChannel; id: string };

function LightningColourEditor({
  colors,
  playheadU,
  onChangeColors,
}: {
  colors: LightningColorTracks;
  playheadU: number | null;
  onChangeColors: (colors: LightningColorTracks) => void;
}) {
  const [selected, setSelected] = useState<ColourSel | null>(null);

  const setColorChannel = useCallback(
    (
      channel: ColorChannel,
      updater: (stops: LightningColorStop[]) => LightningColorStop[],
    ) => {
      onChangeColors({
        ...cloneColorTracks(colors),
        [channel]: updater(colors[channel]),
      });
    },
    [colors, onChangeColors],
  );

  const selectedStop: LightningColorStop | null = selected
    ? (colors[selected.channel].find((s) => s.id === selected.id) ?? null)
    : null;

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 6,
        marginBottom: 6,
        paddingBottom: 6,
        borderBottom: "1px solid rgba(255,255,255,0.1)",
      }}
    >
      <div style={{ fontSize: 10, opacity: 0.7 }}>
        Default lightning colours · click track to add · drag pin · click pin
        to edit
      </div>
      {(["main", "highlight1", "highlight2"] as ColorChannel[]).map(
        (channel) => (
          <ColourChannelTrack
            key={channel}
            label={CHANNEL_LABELS[channel]}
            stops={colors[channel]}
            playheadU={playheadU}
            selectedId={
              selected?.channel === channel ? selected.id : null
            }
            onSelect={(id) => setSelected({ channel, id })}
            onMove={(id, t) =>
              setColorChannel(channel, (stops) =>
                stops.map((s) => (s.id === id ? { ...s, t } : s)),
              )
            }
            onAdd={(t) => {
              const color = interpolateLightningColorStops(
                colors[channel],
                t,
                "#cfe7ff",
              );
              const newStop: LightningColorStop = {
                id: makeColorStopId(),
                t,
                color,
              };
              setColorChannel(channel, (stops) => [...stops, newStop]);
              setSelected({ channel, id: newStop.id });
            }}
          />
        ),
      )}

      {selected && selectedStop && (
        <PaletteStopEditor
          title={`Default · ${CHANNEL_LABELS[selected.channel]} · ${(selectedStop.t * 100).toFixed(0)}%`}
          stop={selectedStop}
          onChange={(patch) => {
            setColorChannel(selected.channel, (stops) =>
              stops.map((s) =>
                s.id === selected.id ? { ...s, ...patch } : s,
              ),
            );
          }}
          onDelete={() => {
            setColorChannel(selected.channel, (stops) =>
              stops.filter((s) => s.id !== selected.id),
            );
            setSelected(null);
          }}
          onClose={() => setSelected(null)}
        />
      )}
    </div>
  );
}

function ColourChannelTrack({
  label,
  stops,
  playheadU,
  selectedId,
  onSelect,
  onMove,
  onAdd,
}: {
  label: string;
  stops: LightningColorStop[];
  playheadU: number | null;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onMove: (id: string, t: number) => void;
  onAdd: (t: number) => void;
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef<{ id: string; wasDrag: boolean } | null>(null);

  const tFromClientX = useCallback((clientX: number) => {
    const el = trackRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    const x = Math.min(Math.max(0, clientX - rect.left), rect.width);
    return x / Math.max(1, rect.width);
  }, []);

  const gradient = useMemo(() => {
    const SAMPLES = 64;
    const parts: string[] = [];
    for (let i = 0; i <= SAMPLES; i++) {
      const u = i / SAMPLES;
      const c = interpolateLightningColorStops(stops, u, "#101828");
      const pct = ((i / SAMPLES) * 100).toFixed(2);
      parts.push(`${c} ${pct}%`);
    }
    return `linear-gradient(to right, ${parts.join(", ")})`;
  }, [stops]);

  const onPinPointerDown = useCallback(
    (e: React.PointerEvent, stop: LightningColorStop) => {
      e.stopPropagation();
      draggingRef.current = { id: stop.id, wasDrag: false };
      try {
        (e.target as Element).setPointerCapture?.(e.pointerId);
      } catch {
        /* ignore */
      }
    },
    [],
  );

  const onPinPointerMove = useCallback(
    (e: React.PointerEvent) => {
      const drag = draggingRef.current;
      if (!drag) return;
      drag.wasDrag = true;
      onMove(drag.id, tFromClientX(e.clientX));
    },
    [onMove, tFromClientX],
  );

  const onPinPointerUp = useCallback(
    (e: React.PointerEvent, stop: LightningColorStop) => {
      const drag = draggingRef.current;
      draggingRef.current = null;
      try {
        (e.target as Element).releasePointerCapture?.(e.pointerId);
      } catch {
        /* ignore */
      }
      if (!drag?.wasDrag) onSelect(stop.id);
    },
    [onSelect],
  );

  const onTrackClick = useCallback(
    (e: React.MouseEvent) => {
      if (draggingRef.current) return;
      if (e.target !== e.currentTarget) return;
      onAdd(tFromClientX(e.clientX));
    },
    [onAdd, tFromClientX],
  );

  return (
    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
      <span
        style={{
          width: 36,
          fontSize: 10,
          opacity: 0.7,
          textAlign: "right",
          flexShrink: 0,
        }}
      >
        {label}
      </span>
      <div
        ref={trackRef}
        onClick={onTrackClick}
        onPointerMove={onPinPointerMove}
        style={{
          position: "relative",
          flex: 1,
          height: TRACK_HEIGHT,
          background: gradient,
          borderRadius: 6,
          boxShadow: "0 0 0 1px rgba(255,255,255,0.06) inset",
          cursor: "copy",
        }}
      >
        {playheadU != null && (
          <div
            style={{
              position: "absolute",
              left: `${playheadU * 100}%`,
              top: -2,
              bottom: -2,
              width: 2,
              background: "rgba(255,220,90,0.95)",
              boxShadow: "0 0 5px rgba(255,220,90,0.45)",
              pointerEvents: "none",
            }}
          />
        )}
        {stops.map((stop) => {
          const leftPct = Math.max(0, Math.min(1, stop.t)) * 100;
          const isSelected = selectedId === stop.id;
          return (
            <div
              key={stop.id}
              onPointerDown={(e) => onPinPointerDown(e, stop)}
              onPointerUp={(e) => onPinPointerUp(e, stop)}
              style={{
                position: "absolute",
                left: `calc(${leftPct}% - ${PIN_SIZE / 2}px)`,
                top: (TRACK_HEIGHT - PIN_SIZE) / 2,
                width: PIN_SIZE,
                height: PIN_SIZE,
                borderRadius: PIN_SIZE,
                background: stop.color,
                border: `2px solid ${isSelected ? "#ffffff" : "rgba(255,255,255,0.55)"}`,
                boxShadow: `0 0 0 ${isSelected ? 3 : 1}px ${
                  isSelected ? "rgba(255,220,90,0.55)" : "rgba(0,0,0,0.5)"
                }`,
                boxSizing: "border-box",
                cursor: "grab",
                touchAction: "none",
                zIndex: isSelected ? 2 : 1,
              }}
              title={`${label} · ${(stop.t * 100).toFixed(0)}%`}
            />
          );
        })}
      </div>
    </div>
  );
}

function PaletteStopEditor({
  title,
  stop,
  onChange,
  onDelete,
  onClose,
}: {
  title: string;
  stop: LightningColorStop;
  onChange: (patch: Partial<LightningColorStop>) => void;
  onDelete: () => void;
  onClose: () => void;
}) {
  return (
    <div
      style={{
        marginTop: 4,
        padding: 8,
        borderRadius: 8,
        background: "rgba(255,255,255,0.05)",
        border: "1px solid rgba(255,255,255,0.08)",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
          fontSize: 11,
          marginBottom: 8,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <span
            style={{
              width: 12,
              height: 12,
              borderRadius: 12,
              background: stop.color,
              border: "1px solid rgba(255,255,255,0.35)",
            }}
          />
          <strong>{title}</strong>
        </div>
        <div style={{ display: "flex", gap: 6 }}>
          <button
            type="button"
            onClick={onDelete}
            style={{
              background: "rgba(255,90,90,0.14)",
              color: "inherit",
              border: "1px solid rgba(255,90,90,0.35)",
              borderRadius: 6,
              padding: "2px 8px",
              cursor: "pointer",
              fontSize: 11,
            }}
          >
            Delete
          </button>
          <button
            type="button"
            onClick={onClose}
            style={{
              background: "rgba(255,255,255,0.06)",
              color: "inherit",
              border: "1px solid rgba(255,255,255,0.15)",
              borderRadius: 6,
              padding: "2px 8px",
              cursor: "pointer",
              fontSize: 11,
            }}
          >
            Close
          </button>
        </div>
      </div>
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "auto 1fr auto auto",
          columnGap: 12,
          rowGap: 8,
          alignItems: "center",
          fontSize: 11,
        }}
      >
        <label style={{ opacity: 0.75 }}>pos</label>
        <input
          type="range"
          min={0}
          max={1}
          step={0.001}
          value={stop.t}
          onChange={(e) =>
            onChange({ t: Math.max(0, Math.min(1, parseFloat(e.target.value))) })
          }
          style={{ width: "100%" }}
        />
        <label style={{ opacity: 0.75 }}>color</label>
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <input
            type="color"
            value={stop.color}
            onChange={(e) => onChange({ color: e.target.value })}
            style={{
              width: 28,
              height: 22,
              background: "transparent",
              border: "1px solid rgba(255,255,255,0.15)",
              borderRadius: 4,
              padding: 0,
              cursor: "pointer",
            }}
          />
          <input
            type="text"
            value={stop.color}
            onChange={(e) => {
              const v = e.target.value.trim();
              if (/^#[0-9a-fA-F]{6}$/.test(v)) onChange({ color: v });
            }}
            style={{
              background: "rgba(0,0,0,0.35)",
              color: "inherit",
              border: "1px solid rgba(255,255,255,0.15)",
              borderRadius: 4,
              padding: "1px 4px",
              width: 72,
              fontSize: 11,
              fontFamily: "ui-monospace, monospace",
            }}
          />
        </div>
      </div>
    </div>
  );
}

function makeKfId(): string {
  return `kf-${Math.random().toString(36).slice(2, 8)}`;
}

function KeyframeEditor({
  keyframes,
  selectedId,
  plotChannel,
  plotLabel,
  playheadU,
  activeStartHour,
  activeEndHour,
  periods,
  onSelect,
  onChange,
}: {
  keyframes: LightningKeyframe[];
  selectedId: string | null;
  plotChannel: LightningPlotChannel;
  plotLabel: string;
  /** Current sky progress through the active window, or null if outside. */
  playheadU: number | null;
  activeStartHour: number;
  activeEndHour: number;
  periods: DayPeriod[];
  onSelect: (id: string) => void;
  onChange: (next: LightningKeyframe[]) => void;
}) {
  const sorted = useMemo(
    () => [...keyframes].sort((a, b) => a.t - b.t),
    [keyframes],
  );
  const selected =
    sorted.find((k) => k.id === selectedId) ?? sorted[0] ?? null;

  const periodSpans = useMemo(
    () =>
      periodsCrossingActiveWindow(periods, activeStartHour, activeEndHour),
    [periods, activeStartHour, activeEndHour],
  );

  const W = 520;
  const H = 64;
  const PAD = 4;
  const plotInnerW = W - PAD * 2;
  const ymax = Math.max(1e-6, plotChannelMax(plotChannel));
  const rangeChannel = isRangePlotChannel(plotChannel);
  const paths = useMemo(() => {
    const samples = 48;
    const midPts: string[] = [];
    const loPts: string[] = [];
    const hiPts: string[] = [];
    for (let i = 0; i <= samples; i++) {
      const u = i / samples;
      const x = PAD + u * plotInnerW;
      if (rangeChannel) {
        const pair = samplePlotChannelRange(sorted, u, plotChannel);
        const lo = pair?.lo ?? 0;
        const hi = pair?.hi ?? 0;
        loPts.push(
          `${x.toFixed(1)},${(PAD + (1 - Math.min(ymax, lo) / ymax) * (H - PAD * 2)).toFixed(1)}`,
        );
        hiPts.push(
          `${x.toFixed(1)},${(PAD + (1 - Math.min(ymax, hi) / ymax) * (H - PAD * 2)).toFixed(1)}`,
        );
      } else {
        const v = samplePlotChannel(sorted, u, plotChannel);
        midPts.push(
          `${x.toFixed(1)},${(PAD + (1 - Math.min(ymax, v) / ymax) * (H - PAD * 2)).toFixed(1)}`,
        );
      }
    }
    return {
      mid: midPts.length ? `M${midPts.join(" L")}` : "",
      lo: loPts.length ? `M${loPts.join(" L")}` : "",
      hi: hiPts.length ? `M${hiPts.join(" L")}` : "",
    };
  }, [sorted, plotChannel, ymax, rangeChannel, plotInnerW]);

  const addKey = () => {
    const base = selected?.values ?? sampleLightningKeyframe(sorted, 0.5);
    const t = selected ? Math.min(1, selected.t + 0.1) : 0.5;
    const id = makeKfId();
    onChange([...keyframes, { id, t, values: cloneAnim(base) }]);
    onSelect(id);
  };

  const removeKey = () => {
    if (keyframes.length <= 2 || !selected) return;
    const next = keyframes.filter((k) => k.id !== selected.id);
    onChange(next);
    onSelect(next[0]?.id ?? null);
  };

  const setSelectedT = (t: number) => {
    if (!selected) return;
    onChange(
      keyframes.map((k) =>
        k.id === selected.id ? { ...k, t: Math.max(0, Math.min(1, t)) } : k,
      ),
    );
  };

  const onPreviewClick = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - rect.left) / rect.width;
    const t = Math.max(0, Math.min(1, x));
    const values = cloneAnim(sampleLightningKeyframe(sorted, t));
    const id = makeKfId();
    onChange([...keyframes, { id, t, values }]);
    onSelect(id);
  };

  return (
    <div>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          marginBottom: 4,
        }}
      >
        <div style={{ fontSize: 10, opacity: 0.7 }}>
          Storm keyframes · plotting {plotLabel}
          {playheadU != null
            ? ` · now ${(playheadU * 100).toFixed(0)}%`
            : " · outside window"}
        </div>
        <div style={{ display: "flex", gap: 4 }}>
          <button type="button" style={miniBtn} onClick={addKey}>
            + key
          </button>
          <button
            type="button"
            style={miniBtn}
            onClick={removeKey}
            disabled={keyframes.length <= 2}
          >
            − key
          </button>
        </div>
      </div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        width="100%"
        height={H}
        style={{
          display: "block",
          cursor: "crosshair",
          background: "rgba(0,0,0,0.2)",
          borderRadius: 4,
        }}
        onClick={onPreviewClick}
      >
        {periodSpans.map((span, i) => {
          const x = PAD + span.u0 * plotInnerW;
          const w = Math.max(0.5, (span.u1 - span.u0) * plotInnerW);
          const label =
            w >= 28 ? span.name : w >= 14 ? span.name.slice(0, 1) : "";
          return (
            <g key={`${span.periodId}-${i}-${span.u0.toFixed(3)}`}>
              <rect
                x={x}
                y={0}
                width={w}
                height={H}
                fill={span.color}
                opacity={0.22}
              />
              <line
                x1={x}
                x2={x}
                y1={0}
                y2={H}
                stroke={span.color}
                strokeOpacity={0.55}
                strokeWidth={1}
              />
              {label && (
                <text
                  x={x + 3}
                  y={10}
                  fill="rgba(255,255,255,0.88)"
                  fontSize={7}
                  fontFamily="ui-sans-serif, system-ui, sans-serif"
                  style={{ pointerEvents: "none" }}
                >
                  {label}
                </text>
              )}
            </g>
          );
        })}
        {rangeChannel ? (
          <>
            <path
              d={paths.hi}
              fill="none"
              stroke="rgba(255,180,120,0.95)"
              strokeWidth={1.5}
            />
            <path
              d={paths.lo}
              fill="none"
              stroke="rgba(120,200,255,0.95)"
              strokeWidth={1.5}
            />
          </>
        ) : (
          <path
            d={paths.mid}
            fill="none"
            stroke="rgba(180,210,255,0.95)"
            strokeWidth={1.5}
          />
        )}
        {playheadU != null && (
          <line
            x1={PAD + playheadU * plotInnerW}
            x2={PAD + playheadU * plotInnerW}
            y1={2}
            y2={H - 2}
            stroke="rgba(250,204,21,0.95)"
            strokeWidth={1.5}
            strokeDasharray="3 2"
          />
        )}
        {sorted.map((k) => {
          const x = PAD + k.t * plotInnerW;
          const sel = selected?.id === k.id;
          if (rangeChannel) {
            const pair = samplePlotChannelRange([k], k.t, plotChannel);
            const lo = pair?.lo ?? 0;
            const hi = pair?.hi ?? 0;
            const yLo = PAD + (1 - Math.min(ymax, lo) / ymax) * (H - PAD * 2);
            const yHi = PAD + (1 - Math.min(ymax, hi) / ymax) * (H - PAD * 2);
            return (
              <g key={k.id}>
                <line
                  x1={x}
                  x2={x}
                  y1={yHi}
                  y2={yLo}
                  stroke={
                    sel ? "rgba(255,220,140,0.9)" : "rgba(200,220,255,0.45)"
                  }
                  strokeWidth={sel ? 2 : 1}
                />
                <circle
                  cx={x}
                  cy={yHi}
                  r={sel ? 3.5 : 2.5}
                  fill={sel ? "rgba(255,180,120,1)" : "rgba(255,180,120,0.85)"}
                  stroke="rgba(0,0,0,0.5)"
                  strokeWidth={1}
                />
                <circle
                  cx={x}
                  cy={yLo}
                  r={sel ? 3.5 : 2.5}
                  fill={sel ? "rgba(120,200,255,1)" : "rgba(120,200,255,0.85)"}
                  stroke="rgba(0,0,0,0.5)"
                  strokeWidth={1}
                />
              </g>
            );
          }
          const v = samplePlotChannel([k], k.t, plotChannel);
          const y = PAD + (1 - Math.min(ymax, v) / ymax) * (H - PAD * 2);
          return (
            <circle
              key={k.id}
              cx={x}
              cy={y}
              r={sel ? 4 : 3}
              fill={sel ? "rgba(255,220,140,1)" : "rgba(200,220,255,0.9)"}
              stroke="rgba(0,0,0,0.5)"
              strokeWidth={1}
            />
          );
        })}
      </svg>
      {periodSpans.length > 0 && (
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: 6,
            marginTop: 4,
            fontSize: 9,
            opacity: 0.85,
          }}
        >
          {periodSpans.map((span, i) => (
            <span
              key={`leg-${span.periodId}-${i}-${span.u0.toFixed(3)}`}
              style={{ display: "inline-flex", alignItems: "center", gap: 3 }}
            >
              <span
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: 2,
                  background: span.color,
                  display: "inline-block",
                }}
              />
              {span.name}
            </span>
          ))}
        </div>
      )}
      {rangeChannel && (
        <div
          style={{
            display: "flex",
            gap: 10,
            fontSize: 9,
            opacity: 0.7,
            marginTop: 2,
          }}
        >
          <span style={{ color: "rgba(255,180,120,0.95)" }}>upper</span>
          <span style={{ color: "rgba(120,200,255,0.95)" }}>lower</span>
        </div>
      )}
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: 4,
          marginTop: 4,
          marginBottom: 4,
        }}
      >
        {sorted.map((k, i) => (
          <button
            key={k.id}
            type="button"
            onClick={() => onSelect(k.id)}
            style={{
              ...miniBtn,
              background:
                selected?.id === k.id
                  ? "rgba(250,204,21,0.25)"
                  : miniBtn.background,
              fontVariantNumeric: "tabular-nums",
            }}
          >
            {i + 1}: {(k.t * 100).toFixed(0)}%
          </button>
        ))}
      </div>
      {selected && (
        <SliderRow
          label="Phase"
          value={selected.t}
          min={0}
          max={1}
          step={0.01}
          onChange={setSelectedT}
          formatValue={(v) => `${(v * 100).toFixed(0)}%`}
        />
      )}
    </div>
  );
}

function SpriteSamplesColumn({
  lightning,
  upd,
}: {
  lightning: LightningParams;
  upd: (patch: Partial<LightningParams>) => void;
}) {
  const spriteInputRef = useRef<HTMLInputElement | null>(null);
  const samples = lightning.spriteSamples ?? [];

  const onSpriteFiles = async (files: FileList | null) => {
    if (!files) return;
    const added: LightningSpriteSample[] = [];
    for (const f of Array.from(files)) {
      const sample = await ingestSpriteFile(f);
      if (sample) added.push(sample);
    }
    if (added.length > 0) {
      upd({ spriteSamples: [...samples, ...added] });
    }
    if (spriteInputRef.current) spriteInputRef.current.value = "";
  };

  const removeSprite = (id: string) => {
    invalidateSpriteImage(id);
    void deleteSampleBlob(id);
    upd({ spriteSamples: samples.filter((s) => s.id !== id) });
  };

  return (
    <div
      style={{
        ...boltColStyle,
        borderLeft: "none",
        paddingLeft: 0,
        height: "auto",
        minHeight: 0,
        flex: 1,
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 6,
          flexShrink: 0,
        }}
      >
        <span style={{ fontSize: 10, opacity: 0.7, flex: 1 }}>
          Sprites ({samples.length})
        </span>
        <button
          type="button"
          style={miniBtn}
          onClick={() => spriteInputRef.current?.click()}
        >
          + upload
        </button>
        <input
          ref={spriteInputRef}
          type="file"
          accept="image/*"
          multiple
          style={{ display: "none" }}
          onChange={(e) => onSpriteFiles(e.target.files)}
        />
      </div>
      <div style={{ fontSize: 9, opacity: 0.5, marginBottom: 2 }}>
        Each trigger picks a random image and projects it ±X/Y/Z through the
        cloud with a short strobe.
      </div>
      <ul style={boltListStyle}>
        {samples.length === 0 ? (
          <li
            style={{
              padding: "8px 6px",
              fontSize: 10,
              opacity: 0.45,
            }}
          >
            No images yet
          </li>
        ) : (
          samples.map((s) => (
            <li
              key={s.id}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 4,
                padding: "2px 5px",
                fontSize: 10,
                borderBottom: "1px solid rgba(255,255,255,0.05)",
                minHeight: 22,
              }}
            >
              <span
                style={{
                  flex: 1,
                  minWidth: 0,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
                title={s.name}
              >
                {s.name}
              </span>
              {typeof s.width === "number" && typeof s.height === "number" && (
                <span
                  style={{
                    opacity: 0.45,
                    fontVariantNumeric: "tabular-nums",
                    fontSize: 9,
                    minWidth: 48,
                    textAlign: "right",
                  }}
                >
                  {s.width}×{s.height}
                </span>
              )}
              <button
                type="button"
                style={{ ...miniBtn, padding: "0 4px", lineHeight: 1.2 }}
                onClick={() => removeSprite(s.id)}
                title="Remove"
              >
                ×
              </button>
            </li>
          ))
        )}
      </ul>
    </div>
  );
}

async function ingestSpriteFile(
  file: File,
): Promise<LightningSpriteSample | null> {
  try {
    if (!file.type.startsWith("image/")) {
      console.warn("[lightning] sprite rejected (not an image)", file.name);
      return null;
    }
    const id = `ls-${Math.random().toString(36).slice(2, 10)}`;
    const arr = await file.arrayBuffer();
    const blob = new Blob([arr], { type: file.type || "image/*" });
    await putSampleBlob(id, blob);
    let width: number | undefined;
    let height: number | undefined;
    try {
      const bitmap = await createImageBitmap(blob);
      width = bitmap.width;
      height = bitmap.height;
      bitmap.close();
    } catch {
      // Dimensions optional.
    }
    return {
      id,
      name: file.name,
      ...(width !== undefined ? { width } : {}),
      ...(height !== undefined ? { height } : {}),
    };
  } catch (err) {
    console.warn("[lightning] sprite ingest failed", err);
    return null;
  }
}

function labelClickStyle(active: boolean): React.CSSProperties {
  return {
    cursor: "pointer",
    textDecoration: active ? "underline" : "none",
    color: active ? "rgba(250,204,21,0.95)" : "inherit",
  };
}

function RangeRow({
  label,
  labelActive,
  onLabelClick,
  min,
  max,
  step,
  low,
  high,
  onChange,
  format,
}: {
  label: string;
  labelActive?: boolean;
  onLabelClick?: () => void;
  min: number;
  max: number;
  step: number;
  low: number;
  high: number;
  onChange: (low: number, high: number) => void;
  format?: (low: number, high: number) => string;
}) {
  const tooltip = lightningTooltip(label);
  return (
    <div
      title={tooltip}
      style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11 }}
    >
      <span
        style={{
          width: 92,
          opacity: 0.85,
          ...labelClickStyle(Boolean(labelActive)),
        }}
        onClick={onLabelClick}
        title={
          onLabelClick
            ? `${tooltip ? `${tooltip} ` : ""}Click to show this parameter on the keyframe plot.`
            : tooltip
        }
      >
        {label}
      </span>
      <RangeSlider
        min={min}
        max={max}
        step={step}
        value={[low, high]}
        onChange={([lo, hi]) => onChange(lo, hi)}
      />
      <span
        style={{
          width: 90,
          textAlign: "right",
          fontVariantNumeric: "tabular-nums",
        }}
      >
        {format ? format(low, high) : `${low.toFixed(2)}–${high.toFixed(2)}`}
      </span>
    </div>
  );
}

function SliderRow({
  label,
  labelActive,
  onLabelClick,
  value,
  min,
  max,
  step,
  onChange,
  formatValue,
}: {
  label: string;
  labelActive?: boolean;
  onLabelClick?: () => void;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (v: number) => void;
  formatValue?: (v: number) => string;
}) {
  const tooltip = lightningTooltip(label);
  return (
    <div
      title={tooltip}
      style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11 }}
    >
      <span
        style={{
          width: 92,
          opacity: 0.85,
          ...labelClickStyle(Boolean(labelActive)),
        }}
        onClick={onLabelClick}
        title={
          onLabelClick
            ? `${tooltip ? `${tooltip} ` : ""}Click to show this parameter on the keyframe plot.`
            : tooltip
        }
      >
        {label}
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        style={{ flex: 1 }}
      />
      <span
        style={{
          width: 46,
          textAlign: "right",
          fontVariantNumeric: "tabular-nums",
        }}
      >
        {formatValue ? formatValue(value) : value.toFixed(2)}
      </span>
    </div>
  );
}

const panelStyle: React.CSSProperties = {
  position: "fixed",
  bottom: 60,
  right: 12,
  zIndex: 15,
  width: 380,
  background: "rgba(10, 12, 20, 0.82)",
  backdropFilter: "blur(8px)",
  color: "rgba(207,214,230,0.95)",
  padding: "8px 12px",
  borderRadius: 8,
  border: "1px solid rgba(255,255,255,0.12)",
  fontFamily:
    "ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, sans-serif",
  // Cap to space above the bottom anchor so growth never pushes the header
  // off-screen; body scrolls inside instead.
  maxHeight: "calc(100vh - 72px)",
  display: "flex",
  flexDirection: "column",
  overflow: "hidden",
};

const panelScrollStyle: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 4,
  marginTop: 6,
  flex: 1,
  minHeight: 0,
  overflowY: "auto",
  overscrollBehavior: "contain",
};

const threeColStyle: React.CSSProperties = {
  display: "grid",
  gridTemplateColumns: "1fr 1fr 1.15fr",
  gap: 12,
  alignItems: "stretch",
};

const colStyle: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 4,
  minWidth: 0,
};

const boltColStyle: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 4,
  minWidth: 0,
  // Don't let clip list drive row height — match sibling columns and scroll.
  height: 0,
  minHeight: "100%",
  overflow: "hidden",
  borderLeft: "1px solid rgba(255,255,255,0.08)",
  paddingLeft: 10,
};

const boltListStyle: React.CSSProperties = {
  listStyle: "none",
  padding: 0,
  margin: 0,
  flex: 1,
  minHeight: 0,
  overflowY: "auto",
  overscrollBehavior: "contain",
  overflowAnchor: "none",
  border: "1px solid rgba(255,255,255,0.08)",
  borderRadius: 4,
};

const titleStyle: React.CSSProperties = {
  fontSize: 12,
  fontWeight: 600,
  letterSpacing: 0.3,
};

const inlineLabel: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 4,
  fontSize: 11,
  opacity: 0.9,
};

const miniBtn: React.CSSProperties = {
  fontSize: 10,
  padding: "2px 6px",
  borderRadius: 4,
  border: "1px solid rgba(255,255,255,0.15)",
  background: "rgba(255,255,255,0.06)",
  color: "inherit",
  cursor: "pointer",
};
