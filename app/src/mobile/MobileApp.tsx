import { useEffect, useMemo, useState } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
import { useShallow } from "zustand/react/shallow";
import { periodContainsHour, useSimStore, type DayPeriod } from "../state";
import { sharedLightningController } from "../lighting/lightning";
import { claimSkyClock, stepSkyClock } from "../state/SkyClockRuntime";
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
import "./mobile.css";

type Tab = "stream" | "sky" | "storm";

const TABS: { id: Tab; label: string; icon: string }[] = [
  { id: "stream", label: "Stream", icon: "◉" },
  { id: "sky", label: "Sky", icon: "☀︎" },
  { id: "storm", label: "Storm", icon: "ϟ" },
];

/** Touch layout for phones: live cloud preview above, tabbed controls below. */
export function MobileApp() {
  const [tab, setTab] = useState<Tab>("stream");
  return (
    <div className="m-root">
      <Header />
      <div className="m-body">
        <div className="m-preview">
          <Preview />
          <button
            type="button"
            className="m-flash-fab"
            aria-label="Flash lightning"
            onClick={() => sharedLightningController.requestManualTrigger("cloud")}
          >
            ϟ
          </button>
        </div>
        <div className="m-sheet">
          <div className="m-sheet-scroll">
            {tab === "stream" && <StreamTab />}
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
  if (ui.mobilePreview === false) return streamFps || IDLE_FPS;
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

/** Takes over drawing so the GPU idles while the preview is off. */
function PreviewRenderGate({ enabled }: { enabled: boolean }) {
  useFrame(({ gl, scene, camera }) => {
    if (enabled) gl.render(scene, camera);
  }, 1);
  return null;
}

function Preview() {
  const showPreview = useSimStore((s) => s.ui.mobilePreview !== false);
  return (
    <>
      <Canvas
        frameloop="never"
        camera={{ position: [0.3, 0.16, 0.4], fov: 45, near: 0.01, far: 100 }}
        dpr={[1, 1.5]}
        gl={{ antialias: true, powerPreference: "low-power" }}
      >
        <PacedFrames />
        <PreviewRenderGate enabled={showPreview} />
        <PreviewScene />
      </Canvas>
      {showPreview ? null : (
        <div className="m-preview-off">Preview off · LEDs keep streaming</div>
      )}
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
      <OrbitControls
        makeDefault
        target={[0, -0.02, 0]}
        enablePan={false}
        minDistance={0.15}
        maxDistance={4}
      />
    </>
  );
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

function formatClock(hours: number): string {
  const total = Math.floor((((hours % 24) + 24) % 24) * 60);
  const h = Math.floor(total / 60);
  const m = total % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

function Header() {
  const enabled = useSimStore((s) => s.wled.enabled);
  const minute = useSimStore((s) => Math.floor(s.sky.timeHours * 60));
  const periods = useSimStore((s) => s.dayCycle.periods);
  const period = periods.find((p) => periodContainsHour(p, minute / 60));
  const status = useStreamStatus();
  const dot = !enabled ? "#6b7280" : status.connected && status.fps > 0 ? "#34c759" : "#f5b942";
  return (
    <header className="m-header">
      <span className="m-dot" style={{ background: dot }} />
      <span className="m-title">Cloud</span>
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
  const showPreview = useSimStore((s) => s.ui.mobilePreview !== false);
  const setUi = useSimStore((s) => s.setUi);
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
        <div className="m-hint">
          Join the controller's Wi‑Fi (usually WLED-AP) in iOS Settings, then start
          streaming.
        </div>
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
        <SwitchRow
          label="Live preview"
          checked={showPreview}
          onChange={(mobilePreview) => setUi({ mobilePreview })}
        />
        <div className="m-hint">
          Turning the preview off saves battery. Keep the app open: iOS pauses
          streaming when the phone locks or another app is in front.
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
        <TimeScrubber
          gradient={gradient}
          onScrub={(hour) => {
            const containing = dayCycle.periods.find((p) => periodContainsHour(p, hour));
            setSky({ timeHours: hour });
            if (containing && containing.id !== dayCycle.activePeriodId) {
              setDayCycle({ activePeriodId: containing.id });
            }
          }}
        />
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
