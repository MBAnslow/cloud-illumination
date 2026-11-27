import { Canvas } from "@react-three/fiber";
import { Grid, OrbitControls } from "@react-three/drei";
import { Link } from "react-router-dom";
import { Histogram } from "./components/Histogram";
import { StreamMatrix } from "./components/StreamMatrix";
import { DayCyclePanel } from "./components/DayCyclePanel";
import { LedViewModePanel } from "./components/LedViewModePanel";
import { LightningPanel } from "./components/LightningPanel";
import { ControllerMicPanel } from "./components/ControllerMicPanel";
import { ControllerMicRuntime } from "./wled/ControllerMicRuntime";
import { isNativeApp, WLED_AP_HOST } from "./wled/nativeStream";
import { TimeOfDayPanel } from "./components/TimeOfDayPanel";
import { CloudPanel } from "./components/CloudPanel";
import { PresetsPanel } from "./components/PresetsPanel";
import { SkyTimeline } from "./components/SkyTimeline";
import { Ellipsoid } from "./scene/Ellipsoid";
import { CloudTop } from "./scene/CloudTop";
import { HorizonGuide } from "./scene/HorizonGuide";
import { ArchBacking } from "./scene/ArchBacking";
import { Leds } from "./scene/Leds";
import { LightningBolts } from "./scene/LightningBolts";
import { LightningVolumeGuide } from "./scene/LightningVolume";
import { Lights } from "./scene/Lights";
import { SkyDome } from "./scene/SkyDome";
import { useSimStore } from "./state";
import { MobileApp, useMobileLayout } from "./mobile/MobileApp";

export default function App() {
  const mobile = useMobileLayout();
  return mobile ? <MobileApp /> : <DesktopApp />;
}

function DesktopApp() {
  const ui = useSimStore((s) => s.ui);
  const setUi = useSimStore((s) => s.setUi);
  return (
    <>
      <TopBar />
      <Footer
        showLightning={ui.showLightning}
        showControllerMic={ui.showControllerMic}
        showTimeOfDay={ui.showTimeOfDay}
        showCloud={ui.showCloud}
        showStream={ui.showStream}
        onToggleLightning={() => setUi({ showLightning: !ui.showLightning })}
        onToggleControllerMic={() =>
          setUi({ showControllerMic: !ui.showControllerMic })
        }
        onToggleTimeOfDay={() => setUi({ showTimeOfDay: !ui.showTimeOfDay })}
        onToggleCloud={() => setUi({ showCloud: !ui.showCloud })}
        onToggleStream={() => setUi({ showStream: !ui.showStream })}
      />
      <PresetsPanel />
      <DayCyclePanel />
      <SkyTimeline />
      <LedViewModePanel />
      <LightningPanel visible={ui.showLightning} />
      <ControllerMicPanel visible={ui.showControllerMic && !isNativeApp()} />
      <ControllerMicRuntime />
      <TimeOfDayPanel visible={ui.showTimeOfDay} />
      <CloudPanel visible={ui.showCloud} />
      <Histogram />
      <StreamMatrix visible={ui.showStream} />
      <Canvas
        camera={{ position: [4, 3, 5], fov: 50 }}
        gl={{ antialias: true }}
      >
        <color attach="background" args={["#0a0a0c"]} />
        <Grid
          args={[20, 20]}
          cellSize={0.5}
          sectionSize={2}
          cellColor="#222"
          sectionColor="#333"
          fadeDistance={30}
          fadeStrength={1.5}
          infiniteGrid
          position={[0, -1.5, 0]}
        />
        <axesHelper args={[1]} />

        <SkyDome />
        <Lights />
        <HorizonGuide />
        <Ellipsoid />
        <ArchBacking includeCloud />
        <Leds />
        <CloudTop />
        <LightningVolumeGuide />
        <LightningBolts />

        <OrbitControls makeDefault />
      </Canvas>
    </>
  );
}

/**
 * Fixed transport bar at the top of the simulator page. Exposes the
 * global sky-clock play/pause and an "auto-next" toggle that makes the
 * clock roll into the next day period at the boundary instead of
 * looping inside the current one.
 */
function TopBar() {
  const sky = useSimStore((s) => s.sky);
  const setSky = useSimStore((s) => s.setSky);
  const dayCycle = useSimStore((s) => s.dayCycle);
  const setDayCycle = useSimStore((s) => s.setDayCycle);
  const advancePeriod = useSimStore((s) => s.advancePeriod);
  const previousPeriod = useSimStore((s) => s.previousPeriod);
  const wled = useSimStore((s) => s.wled);
  const setWled = useSimStore((s) => s.setWled);
  const active = dayCycle.periods.find((p) => p.id === dayCycle.activePeriodId);
  return (
    <div
      style={{
        position: "fixed",
        top: 0,
        left: 0,
        right: 0,
        zIndex: 20,
        display: "flex",
        alignItems: "center",
        gap: 8,
        padding: "8px 12px",
        background: "rgba(10, 12, 20, 0.85)",
        backdropFilter: "blur(8px)",
        borderBottom: "1px solid rgba(255,255,255,0.12)",
        fontFamily:
          "ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, sans-serif",
        color: "rgba(207,214,230,0.95)",
        fontSize: 12,
      }}
    >
      <button
        onClick={() => setSky({ autoPlay: !sky.autoPlay })}
        style={topPlayStyle(sky.autoPlay)}
        title={sky.autoPlay ? "Pause the day clock" : "Play the day clock"}
      >
        {sky.autoPlay ? "❚❚ Pause" : "▶ Play"}
      </button>
      <button
        onClick={() => setDayCycle({ autoNext: !dayCycle.autoNext })}
        style={topToggleStyle(dayCycle.autoNext)}
        title="When on, the clock advances into the next day period automatically at the boundary."
      >
        {dayCycle.autoNext ? "⏭ Auto-next: on" : "⏭ Auto-next: off"}
      </button>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 4,
          marginLeft: 4,
          padding: "2px 6px",
          borderRadius: 4,
          border: `1px solid ${active?.color ?? "rgba(255,255,255,0.2)"}55`,
          background: `${active?.color ?? "#888"}22`,
        }}
      >
        <button onClick={previousPeriod} style={topStepStyle} title="Previous period">
          ◀
        </button>
        <span
          style={{
            minWidth: 46,
            textAlign: "center",
            fontWeight: 600,
            color: active?.color ?? "inherit",
          }}
        >
          {active?.name ?? "—"}
        </span>
        <button onClick={advancePeriod} style={topStepStyle} title="Next period">
          ▶
        </button>
      </div>

      <div style={wledGroupStyle}>
        <span style={wledLabelStyle}>WLED</span>
        <button
          type="button"
          onClick={() => setWled({ enabled: !wled.enabled })}
          style={topToggleStyle(wled.enabled)}
          title="Enable or disable UDP stream to WLED"
        >
          {wled.enabled ? "Stream: on" : "Stream: off"}
        </button>
        <label style={wledFieldStyle} title="WLED host or IP">
          Host
          <input
            type="text"
            value={wled.host}
            onChange={(e) => setWled({ host: e.target.value })}
            style={wledInputStyle}
            spellCheck={false}
          />
        </label>
        {isNativeApp() && (
          <button
            type="button"
            onClick={() => setWled({ host: WLED_AP_HOST })}
            style={topToggleStyle(wled.host === WLED_AP_HOST)}
            title="Send to the controller's own access point (WLED-AP)"
          >
            Controller Wi‑Fi
          </button>
        )}
        <label style={wledFieldStyle} title="Stream frames per second">
          FPS
          <input
            type="number"
            min={1}
            max={60}
            step={1}
            value={wled.fps}
            onChange={(e) => {
              const n = Number(e.target.value);
              if (!Number.isFinite(n)) return;
              setWled({ fps: Math.min(60, Math.max(1, Math.round(n))) });
            }}
            style={wledFpsStyle}
          />
        </label>
      </div>
    </div>
  );
}

const topPlayStyle = (playing: boolean): React.CSSProperties => ({
  color: "rgba(207,214,230,0.95)",
  padding: "6px 12px",
  fontSize: 12,
  borderRadius: 6,
  border: `1px solid ${playing ? "rgba(70,225,110,0.45)" : "rgba(255,255,255,0.15)"}`,
  background: playing ? "rgba(70,225,110,0.22)" : "rgba(255,255,255,0.04)",
  cursor: "pointer",
});

const topToggleStyle = (active: boolean): React.CSSProperties => ({
  color: "rgba(207,214,230,0.95)",
  padding: "6px 12px",
  fontSize: 12,
  borderRadius: 6,
  border: `1px solid ${active ? "rgba(76, 110, 245, 0.5)" : "rgba(255,255,255,0.15)"}`,
  background: active ? "rgba(76, 110, 245, 0.28)" : "rgba(255,255,255,0.04)",
  cursor: "pointer",
});

const topStepStyle: React.CSSProperties = {
  background: "rgba(255,255,255,0.08)",
  color: "rgba(207,214,230,0.95)",
  border: "1px solid rgba(255,255,255,0.15)",
  borderRadius: 3,
  padding: "1px 6px",
  fontSize: 10,
  cursor: "pointer",
  lineHeight: 1.2,
};

const wledGroupStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 6,
  marginLeft: "auto",
  paddingLeft: 8,
  borderLeft: "1px solid rgba(255,255,255,0.12)",
};

const wledLabelStyle: React.CSSProperties = {
  fontSize: 10,
  fontWeight: 600,
  letterSpacing: 0.4,
  opacity: 0.7,
  textTransform: "uppercase",
};

const wledFieldStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 4,
  fontSize: 10,
  opacity: 0.9,
};

const wledInputStyle: React.CSSProperties = {
  width: 120,
  background: "rgba(0,0,0,0.35)",
  color: "inherit",
  border: "1px solid rgba(255,255,255,0.18)",
  borderRadius: 4,
  padding: "4px 6px",
  fontSize: 11,
  fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
};

const wledFpsStyle: React.CSSProperties = {
  width: 44,
  background: "rgba(0,0,0,0.35)",
  color: "inherit",
  border: "1px solid rgba(255,255,255,0.18)",
  borderRadius: 4,
  padding: "4px 6px",
  fontSize: 11,
};

const footerLinkStyle: React.CSSProperties = {
  color: "rgba(207,214,230,0.95)",
  textDecoration: "none",
  padding: "6px 12px",
  fontSize: 12,
  borderRadius: 6,
  border: "1px solid rgba(255,255,255,0.15)",
  background: "rgba(255,255,255,0.04)",
};

const footerToggleStyle = (active: boolean): React.CSSProperties => ({
  color: "rgba(207,214,230,0.95)",
  padding: "6px 12px",
  fontSize: 12,
  borderRadius: 6,
  border: "1px solid rgba(255,255,255,0.15)",
  background: active ? "rgba(76, 110, 245, 0.35)" : "rgba(255,255,255,0.04)",
  cursor: "pointer",
});

function Footer({
  showLightning,
  showControllerMic,
  showTimeOfDay,
  showCloud,
  showStream,
  onToggleLightning,
  onToggleControllerMic,
  onToggleTimeOfDay,
  onToggleCloud,
  onToggleStream,
}: {
  showLightning: boolean;
  showControllerMic: boolean;
  showTimeOfDay: boolean;
  showCloud: boolean;
  showStream: boolean;
  onToggleLightning: () => void;
  onToggleControllerMic: () => void;
  onToggleTimeOfDay: () => void;
  onToggleCloud: () => void;
  onToggleStream: () => void;
}) {
  return (
    <div
      style={{
        position: "fixed",
        left: 0,
        right: 0,
        bottom: 0,
        zIndex: 20,
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 8,
        padding: "8px 12px",
        background: "rgba(10, 12, 20, 0.85)",
        backdropFilter: "blur(8px)",
        borderTop: "1px solid rgba(255,255,255,0.12)",
        fontFamily:
          "ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, sans-serif",
      }}
    >
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <button
          onClick={onToggleCloud}
          style={footerToggleStyle(showCloud)}
          title="Toggle Cloud panel"
        >
          {showCloud ? "▾" : "▸"} Cloud
        </button>
        <button
          onClick={onToggleTimeOfDay}
          style={footerToggleStyle(showTimeOfDay)}
          title="Toggle Time of day visualization panel"
        >
          {showTimeOfDay ? "▾" : "▸"} Time of day
        </button>
        <button
          onClick={onToggleLightning}
          style={footerToggleStyle(showLightning)}
          title="Toggle Lightning panel"
        >
          {showLightning ? "▾" : "▸"} Lightning
        </button>
        {!isNativeApp() && (
          <button
            onClick={onToggleControllerMic}
            style={footerToggleStyle(showControllerMic)}
            title="Toggle the GLEDOPTO microphone panel"
          >
            {showControllerMic ? "▾" : "▸"} Controller mic
          </button>
        )}
        <button
          onClick={onToggleStream}
          style={footerToggleStyle(showStream)}
          title="Toggle Stream RGB matrix panel"
        >
          {showStream ? "▾" : "▸"} Stream RGB
        </button>
      </div>
      <div style={{ display: "flex", gap: 8 }}>
        <Link to="/mapping" style={footerLinkStyle}>
          LED mapping →
        </Link>
      </div>
    </div>
  );
}
