import { useEffect, useMemo, useRef, useState } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
import { Box3, PerspectiveCamera, Vector3 } from "three";
import type { OrbitControls as OrbitControlsImpl } from "three-stdlib";
import { useShallow } from "zustand/react/shallow";
import {
  periodContainsHour,
  useSimStore,
  type DayPeriod,
  type MobilePreviewMode,
} from "../state";
import { sharedLightningController } from "../lighting/lightning";
import { claimSkyClock, stepSkyClock } from "../state/SkyClockRuntime";
import { getFrame } from "../stream/frameBuffer";
import { getWledStatus } from "../stream/wledStatus";
import { isNativeApp, WLED_AP_HOST } from "../wled/nativeStream";
import { SkyDome } from "../scene/SkyDome";
import { Lights } from "../scene/Lights";
import { Ellipsoid } from "../scene/Ellipsoid";
import { ArchBacking } from "../scene/ArchBacking";
import { Leds } from "../scene/Leds";
import { CloudTop } from "../scene/CloudTop";
import { LightningBolts } from "../scene/LightningBolts";
import { Card, ColorRow, Segment, Slider, SwitchRow } from "./controls";
import { ColoursTab } from "./ColoursTab";
import { MicCard } from "./MicCard";
import { LedOutputView } from "./LedOutputView";
import { formatClock, jumpToHour } from "./time";
import "./mobile.css";

type Tab = "stream" | "colours" | "sky" | "storm";

const TABS: { id: Tab; label: string; icon: string }[] = [
  { id: "stream", label: "Stream", icon: "◉" },
  { id: "colours", label: "Colours", icon: "◐" },
  { id: "sky", label: "Sky", icon: "☀︎" },
  { id: "storm", label: "Storm", icon: "ϟ" },
];

const PREVIEW_MODES: { value: MobilePreviewMode; label: string }[] = [
  { value: "3d", label: "3D" },
  { value: "leds", label: "LEDs" },
  { value: "off", label: "Off" },
];

/** Touch layout for phones: live cloud preview above, tabbed controls below. */
export function MobileApp() {
  const [tab, setTab] = useState<Tab>("stream");
  const [expanded, setExpanded] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 });
  }, [tab]);
  const previewMode = useSimStore((s) => s.ui.mobilePreview);
  const setUi = useSimStore((s) => s.setUi);
  return (
    <div className="m-root">
      <Header onStatusTap={() => setTab("stream")} />
      <div className="m-body">
        <div className="m-preview">
          <Preview mode={previewMode} />
          <div className="m-preview-modes">
            {PREVIEW_MODES.map((m) => (
              <button
                key={m.value}
                type="button"
                aria-pressed={previewMode === m.value}
                onClick={() => setUi({ mobilePreview: m.value })}
              >
                {m.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="m-flash-fab"
            aria-label="Flash lightning"
            onClick={() => sharedLightningController.requestManualTrigger("cloud")}
          >
            ϟ
          </button>
        </div>
        <div className="m-sheet" data-expanded={expanded}>
          <button
            type="button"
            className="m-grabber"
            aria-label={expanded ? "Shrink the controls" : "Expand the controls"}
            onClick={() => setExpanded((v) => !v)}
          >
            <span />
          </button>
          <div className="m-sheet-scroll" ref={scrollRef}>
            {tab === "stream" && <StreamTab />}
            {tab === "colours" && <ColoursTab />}
            {tab === "sky" && <SkyTab />}
            {tab === "storm" && <StormTab />}
          </div>
          <nav className="m-tabs">
            {TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                className="m-tab"
                aria-selected={tab === t.id}
                onClick={() => setTab(t.id)}
              >
                <span className="m-tab-icon">{t.icon}</span>
                {t.label}
              </button>
            ))}
          </nav>
        </div>
      </div>
    </div>
  );
}

/** Preview frame rate when the stream asks for less (or is off). */
const PREVIEW_FPS = 30;
/** With the preview off and no stream, only the sky clock needs ticking. */
const IDLE_FPS = 10;
/** Longer gaps mean the app was suspended; lightning resumes without a backlog. */
const RESUME_GAP_MS = 500;

function loopFps(): number {
  const { wled, ui } = useSimStore.getState();
  const streamFps = wled.enabled ? Math.max(1, wled.fps) : 0;
  if (ui.mobilePreview === "off") return streamFps || IDLE_FPS;
  return Math.max(PREVIEW_FPS, streamFps);
}

/**
 * One paced loop for the phone: each tick advances the sky clock, then
 * shades, streams, and (optionally) draws the same frame. Runs at the
 * stream rate rather than the display's 60-120 Hz.
 */
function PacedFrames() {
  const advance = useThree((s) => s.advance);
  useEffect(() => {
    const release = claimSkyClock();
    let raf = 0;
    let due = 0;
    let lastTick = performance.now();
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      if (now + 2 < due) return;
      const period = 1000 / loopFps();
      due = due + period < now ? now + period : due + period;
      const gap = now - lastTick;
      lastTick = now;
      if (gap > RESUME_GAP_MS) sharedLightningController.pauseClock(performance.now());
      stepSkyClock(gap);
      advance(now / 1000);
    };
    raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      release();
    };
  }, [advance]);
  return null;
}

/** Takes over drawing so the GPU idles unless the 3D view is showing. */
function PreviewRenderGate({ enabled }: { enabled: boolean }) {
  useFrame(({ gl, scene, camera }) => {
    if (enabled) gl.render(scene, camera);
  }, 1);
  return null;
}

/**
 * The canvas stays mounted in every mode: LED shading and streaming run
 * inside its frame loop.
 */
function Preview({ mode }: { mode: MobilePreviewMode }) {
  return (
    <>
      <Canvas
        frameloop="never"
        camera={{ position: [0.3, 0.16, 0.4], fov: 45, near: 0.01, far: 100 }}
        dpr={[1, 1.5]}
        gl={{ antialias: true, powerPreference: "low-power" }}
      >
        <PacedFrames />
        <PreviewRenderGate enabled={mode === "3d"} />
        <PreviewScene />
      </Canvas>
      {mode === "leds" ? <LedOutputView /> : null}
      {mode === "off" ? (
        <div className="m-preview-off">Preview off to save battery · LEDs keep streaming</div>
      ) : null}
    </>
  );
}

function PreviewScene() {
  return (
    <>
      <color attach="background" args={["#0a0a0c"]} />
      <SkyDome />
      <Lights hideCones />
      <Ellipsoid />
      <ArchBacking includeCloud />
      <Leds />
      <CloudTop />
      <LightningBolts />
      <OrbitControls makeDefault enablePan={false} />
      <CentreOnCloud />
    </>
  );
}

/** Bounding-sphere fit; under 1 because the sphere overstates the arches' outline. */
const FRAME_MARGIN = 0.9;

/**
 * Pins the orbit pivot to the middle of the mapped LEDs, so dragging only
 * turns the view around the cloud. Re-centres if the mapping or cloud
 * transform moves the LEDs, keeping the user's angle and zoom.
 */
function CentreOnCloud() {
  const controls = useThree((s) => s.controls) as unknown as OrbitControlsImpl | null;
  const camera = useThree((s) => s.camera) as PerspectiveCamera;
  const size = useThree((s) => s.size);
  const framedVersion = useRef(-1);

  useFrame(() => {
    if (!controls) return;
    const frame = getFrame();
    if (!frame.positions || frame.positionVersion === framedVersion.current) return;
    const box = new Box3();
    const p = new Vector3();
    for (let i = 0; i < frame.positionCount; i++) {
      if (frame.positionValidity && !frame.positionValidity[i]) continue;
      box.expandByPoint(p.fromArray(frame.positions, i * 3));
    }
    if (box.isEmpty()) return;
    const firstFrame = framedVersion.current === -1;
    framedVersion.current = frame.positionVersion;

    const centre = box.getCenter(new Vector3());
    const radius = Math.max(1e-3, box.getSize(new Vector3()).length() / 2);
    const offset = camera.position.clone().sub(controls.target);
    if (firstFrame) {
      const vFov = (camera.fov * Math.PI) / 180;
      const hFov = 2 * Math.atan(Math.tan(vFov / 2) * (size.width / Math.max(1, size.height)));
      offset.setLength((radius / Math.sin(Math.min(vFov, hFov) / 2)) * FRAME_MARGIN);
    }
    controls.target.copy(centre);
    camera.position.copy(centre).add(offset);
    controls.minDistance = radius * 1.2;
    controls.maxDistance = radius * 15;
    controls.update();
  });
  return null;
}

/** Polls the stream status twice a second; it changes outside React. */
function useStreamStatus() {
  const [snap, setSnap] = useState(() => ({ ...getWledStatus(), fps: 0 }));
  useEffect(() => {
    let lastSent = getWledStatus().framesSent;
    let lastAt = performance.now();
    const id = setInterval(() => {
      const status = getWledStatus();
      const now = performance.now();
      const fps = ((status.framesSent - lastSent) * 1000) / Math.max(1, now - lastAt);
      lastSent = status.framesSent;
      lastAt = now;
      setSnap({ ...status, fps });
    }, 500);
    return () => clearInterval(id);
  }, []);
  return snap;
}

function Header({ onStatusTap }: { onStatusTap: () => void }) {
  const enabled = useSimStore((s) => s.wled.enabled);
  const minute = useSimStore((s) => Math.floor(s.sky.timeHours * 60));
  const periods = useSimStore((s) => s.dayCycle.periods);
  const period = periods.find((p) => periodContainsHour(p, minute / 60));
  const status = useStreamStatus();
  const live = enabled && status.connected && status.fps > 0;
  const dot = !enabled ? "#6b7280" : live ? "#34c759" : "#f5b942";
  const label = !enabled ? "Not streaming" : live ? `Live · ${Math.round(status.fps)} fps` : "Connecting…";
  return (
    <header className="m-header">
      <button type="button" className="m-status" onClick={onStatusTap}>
        <span className="m-dot" style={{ background: dot }} />
        {label}
      </button>
      <span className="m-clock">
        {period ? (
          <>
            <span className="m-dot" style={{ background: period.color }} />
            <span style={{ color: period.color }}>{period.name}</span>
          </>
        ) : null}
        <span>{formatClock(minute / 60)}</span>
      </span>
    </header>
  );
}

function StreamTab() {
  const wled = useSimStore((s) => s.wled);
  const setWled = useSimStore((s) => s.setWled);
  const status = useStreamStatus();
  const native = isNativeApp();
  const [hostText, setHostText] = useState(wled.host);
  useEffect(() => setHostText(wled.host), [wled.host]);

  const statusText = !wled.enabled
    ? "Not streaming"
    : status.connected
      ? status.fps > 0
        ? `Streaming · ${Math.round(status.fps)} fps`
        : "Connected, waiting for frames"
      : "Connecting…";

  return (
    <>
      <Card>
        <button
          type="button"
          className={`m-btn m-btn-big ${wled.enabled ? "m-btn-on" : "m-btn-primary"}`}
          onClick={() => setWled({ enabled: !wled.enabled })}
        >
          {wled.enabled ? "Stop streaming" : "Start streaming"}
        </button>
        <div className="m-hint">{statusText}</div>
        {wled.enabled && status.lastError ? (
          <div className="m-error">{status.lastError}</div>
        ) : null}
      </Card>

      {native && !(wled.enabled && status.connected) ? (
        <Card title="Before you start">
          <ol className="m-steps">
            <li>
              Open Settings → Wi‑Fi and join the controller's network (usually
              WLED-AP, password wled1234).
            </li>
            <li>Come back here and tap Start streaming.</li>
            <li>
              Keep this app in front while you walk. The screen stays on; locking
              the phone pauses the cloud.
            </li>
          </ol>
        </Card>
      ) : null}

      <MicCard />

      <Card title="Controller">
        <div className="m-row">
          <input
            className="m-input"
            type="text"
            inputMode="url"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            value={hostText}
            onChange={(e) => setHostText(e.target.value)}
            onBlur={() => setWled({ host: hostText.trim() })}
            onKeyDown={(e) => {
              if (e.key === "Enter") (e.target as HTMLInputElement).blur();
            }}
            aria-label="Controller address"
          />
        </div>
        {native ? (
          <button
            type="button"
            className={`m-btn ${wled.host === WLED_AP_HOST ? "m-btn-on" : ""}`}
            onClick={() => setWled({ host: WLED_AP_HOST })}
          >
            Use the controller's Wi‑Fi ({WLED_AP_HOST})
          </button>
        ) : null}
      </Card>

      <Card title="Output">
        <Slider
          label="Cloud brightness"
          value={wled.brightness ?? 1}
          min={0}
          max={1}
          step={0.01}
          format={(v) => `${Math.round(v * 100)}%`}
          onChange={(brightness) => setWled({ brightness })}
        />
        <div className="m-slider-head">
          <span>Frame rate</span>
        </div>
        <Segment
          options={[15, 20, 26, 30, 40].map((v) => ({ value: v, label: String(v) }))}
          value={wled.fps}
          onChange={(fps) => setWled({ fps })}
        />
        <div className="m-hint">
          The 3D / LEDs / Off switch on the preview saves battery when it isn't
          showing 3D. The cloud keeps streaming in every mode.
        </div>
      </Card>
    </>
  );
}

const DAY_LENGTHS = [
  { value: 60, label: "1 min" },
  { value: 120, label: "2" },
  { value: 300, label: "5" },
  { value: 600, label: "10" },
  { value: 900, label: "15" },
];

function periodGradient(periods: DayPeriod[]): string {
  if (periods.length === 0) return "rgba(255,255,255,0.16)";
  const stops: string[] = [];
  const steps = 96;
  for (let i = 0; i < steps; i++) {
    const hour = (i / steps) * 24;
    const p = periods.find((period) => periodContainsHour(period, hour));
    const color = p?.color ?? "#444";
    stops.push(`${color} ${((i / steps) * 100).toFixed(2)}%`, `${color} ${(((i + 1) / steps) * 100).toFixed(2)}%`);
  }
  return `linear-gradient(90deg, ${stops.join(", ")})`;
}

function SkyTab() {
  const sky = useSimStore(
    useShallow((s) => ({
      enabled: s.sky.enabled,
      autoPlay: s.sky.autoPlay,
      cycleSeconds: s.sky.cycleSeconds,
      visualizationAmount: s.sky.visualizationAmount,
      sunScale: s.sky.sunScale,
      moonScale: s.sky.moonScale,
      ambientScale: s.sky.ambientScale,
      rimEnabled: s.sky.rimEnabled,
      rimScale: s.sky.rimScale,
      rimWidth: s.sky.rimWidth,
    })),
  );
  const setSky = useSimStore((s) => s.setSky);
  const dayCycle = useSimStore((s) => s.dayCycle);
  const setDayCycle = useSimStore((s) => s.setDayCycle);
  const setActivePeriod = useSimStore((s) => s.setActivePeriod);
  const gradient = useMemo(() => periodGradient(dayCycle.periods), [dayCycle.periods]);

  return (
    <>
      <Card>
        <TimeScrubber gradient={gradient} onScrub={jumpToHour} />
        <div className="m-btn-row">
          <button
            type="button"
            className={`m-btn ${sky.autoPlay ? "m-btn-on" : "m-btn-primary"}`}
            onClick={() => setSky({ autoPlay: !sky.autoPlay })}
          >
            {sky.autoPlay ? "❚❚  Pause" : "▶  Play"}
          </button>
        </div>
        <PeriodChips periods={dayCycle.periods} onPick={setActivePeriod} />
        <SwitchRow
          label="Roll into the next period"
          checked={dayCycle.autoNext}
          onChange={(autoNext) => setDayCycle({ autoNext })}
        />
        <div className="m-slider-head">
          <span>Full day lasts</span>
        </div>
        <Segment
          options={DAY_LENGTHS}
          value={nearest(DAY_LENGTHS.map((d) => d.value), sky.cycleSeconds)}
          onChange={(cycleSeconds) => setSky({ cycleSeconds })}
        />
      </Card>

      <Card title="Light">
        <div className="m-hint">How strong each light is. Their colours are in the Colours tab.</div>
        <SwitchRow
          label="Time of day"
          checked={sky.enabled}
          onChange={(enabled) => setSky({ enabled })}
        />
        <Slider
          label="Amount"
          value={sky.visualizationAmount ?? 1}
          min={0}
          max={1}
          step={0.01}
          format={(v) => `${Math.round(v * 100)}%`}
          onChange={(visualizationAmount) => setSky({ visualizationAmount })}
        />
        <Slider label="Sun" value={sky.sunScale} min={0} max={3} step={0.01} onChange={(sunScale) => setSky({ sunScale })} />
        <Slider label="Moon" value={sky.moonScale} min={0} max={3} step={0.01} onChange={(moonScale) => setSky({ moonScale })} />
        <Slider label="Sky fill" value={sky.ambientScale} min={0} max={3} step={0.01} onChange={(ambientScale) => setSky({ ambientScale })} />
      </Card>

      <Card title="Rim">
        <SwitchRow
          label="Rim light"
          checked={!!sky.rimEnabled}
          onChange={(rimEnabled) => setSky({ rimEnabled })}
        />
        <Slider label="Strength" value={sky.rimScale ?? 1} min={0} max={2} step={0.01} onChange={(rimScale) => setSky({ rimScale })} />
        <Slider label="Width" value={sky.rimWidth ?? 0.4} min={0} max={1} step={0.01} onChange={(rimWidth) => setSky({ rimWidth })} />
      </Card>
    </>
  );
}

function PeriodChips({
  periods,
  onPick,
}: {
  periods: DayPeriod[];
  onPick: (id: string) => void;
}) {
  const minute = useSimStore((s) => Math.floor(s.sky.timeHours * 60));
  const current = periods.find((p) => periodContainsHour(p, minute / 60));
  return (
    <div className="m-chips">
      {periods.map((p) => (
        <button
          key={p.id}
          type="button"
          className="m-chip"
          style={
            p.id === current?.id
              ? { borderColor: p.color, background: `${p.color}33`, color: p.color }
              : undefined
          }
          onClick={() => onPick(p.id)}
        >
          {p.name}
        </button>
      ))}
    </div>
  );
}

function nearest(values: number[], target: number): number {
  return values.reduce((best, v) => (Math.abs(v - target) < Math.abs(best - target) ? v : best), values[0]);
}

/** Re-renders at most once per sky minute, not every animation frame. */
function TimeScrubber({ gradient, onScrub }: { gradient: string; onScrub: (hour: number) => void }) {
  const minute = useSimStore((s) => Math.floor(s.sky.timeHours * 60));
  const hour = minute / 60;
  return (
    <Slider
      label="Time"
      value={hour}
      min={0}
      max={23.99}
      step={0.05}
      format={formatClock}
      track={gradient}
      onChange={onScrub}
    />
  );
}

function StormTab() {
  const lightning = useSimStore(
    useShallow((s) => ({
      enabled: s.lightning.enabled,
      soundEnabled: s.lightning.soundEnabled !== false,
      strikesPerMinute: s.lightning.strikesPerMinute,
      strikePerMinute: s.lightning.strikePerMinute,
      intensityRange: s.lightning.intensityRange,
      restrikes: s.lightning.restrikes,
      flashDelayMs: s.lightning.flashDelayMs,
      boltColor: s.lightning.boltColor,
      secondaryColor: s.lightning.secondaryColor,
    })),
  );
  const setLightning = useSimStore((s) => s.setLightning);
  const [low, high] = lightning.intensityRange;

  return (
    <>
      <Card>
        <SwitchRow
          label="Automatic lightning"
          checked={lightning.enabled}
          onChange={(enabled) => setLightning({ enabled })}
        />
        <SwitchRow
          label="Thunder"
          checked={lightning.soundEnabled}
          onChange={(soundEnabled) => setLightning({ soundEnabled })}
        />
        <div className="m-btn-row">
          <button
            type="button"
            className="m-btn m-btn-big"
            onClick={() => sharedLightningController.requestManualTrigger("cloud")}
          >
            ϟ Flash
          </button>
          <button
            type="button"
            className="m-btn m-btn-big"
            onClick={() => sharedLightningController.requestManualTrigger("strike")}
          >
            ↯ Strike
          </button>
        </div>
        <Slider
          label="Flashes per minute"
          value={lightning.strikesPerMinute}
          min={0}
          max={40}
          step={1}
          format={(v) => v.toFixed(0)}
          onChange={(strikesPerMinute) => setLightning({ strikesPerMinute })}
        />
        <Slider
          label="Ground strikes per minute"
          value={lightning.strikePerMinute}
          min={0}
          max={40}
          step={0.5}
          format={(v) => v.toFixed(1)}
          onChange={(strikePerMinute) => setLightning({ strikePerMinute })}
        />
      </Card>

      <Card title="Flash">
        <Slider
          label="Dimmest"
          value={low}
          min={0}
          max={3}
          step={0.01}
          onChange={(v) => setLightning({ intensityRange: [Math.min(v, high), high] })}
        />
        <Slider
          label="Brightest"
          value={high}
          min={0}
          max={3}
          step={0.01}
          onChange={(v) => setLightning({ intensityRange: [low, Math.max(v, low)] })}
        />
        <Slider
          label="Re-strikes"
          value={lightning.restrikes}
          min={0}
          max={5}
          step={1}
          format={(v) => `up to ${v.toFixed(0)}`}
          onChange={(v) => setLightning({ restrikes: Math.round(v) })}
        />
        <Slider
          label="Flash delay"
          value={lightning.flashDelayMs}
          min={0}
          max={1500}
          step={10}
          format={(v) => `${v.toFixed(0)} ms`}
          onChange={(flashDelayMs) => setLightning({ flashDelayMs })}
        />
      </Card>

      <Card title="Colour">
        <ColorRow
          label="Bolt"
          value={lightning.boltColor}
          onChange={(boltColor) => setLightning({ boltColor })}
        />
        <ColorRow
          label="Flash"
          value={lightning.secondaryColor}
          onChange={(secondaryColor) => setLightning({ secondaryColor })}
        />
      </Card>
    </>
  );
}

const MOBILE_QUERY = "(max-width: 760px), (orientation: landscape) and (max-height: 540px)";

/** The iOS app always uses the touch layout; browsers switch on narrow screens. */
export function useMobileLayout(): boolean {
  const native = isNativeApp();
  const [matches, setMatches] = useState(
    () => native || window.matchMedia(MOBILE_QUERY).matches,
  );
  useEffect(() => {
    if (native) return;
    const mq = window.matchMedia(MOBILE_QUERY);
    const update = () => setMatches(mq.matches);
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, [native]);
  return matches;
}
