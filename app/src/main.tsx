import { lazy, Suspense } from "react";
import ReactDOM from "react-dom/client";
import { HashRouter, Navigate, Route, Routes } from "react-router-dom";
import App from "./App";
import { startPersistence } from "./state/persistRuntime";
import { SkyClockRuntime } from "./state/SkyClockRuntime";
import { LightningAudioRuntime } from "./audio/LightningAudioRuntime";
import { ControllerMicRuntime } from "./wled/ControllerMicRuntime";
import { isNativeApp } from "./wled/nativeStream";

const MappingApp = lazy(() =>
  import("./mapping/MappingApp").then((m) => ({ default: m.MappingApp })),
);

startPersistence();

ReactDOM.createRoot(document.getElementById("root")!).render(
  <HashRouter>
    <SkyClockRuntime />
    <ControllerMicRuntime />
    <LightningAudioRuntime />
    <Routes>
      <Route path="/" element={<App />} />
      <Route
        path="/mapping"
        element={
          // LED mapping is a desktop job; the phone app only plays the cloud.
          isNativeApp() ? (
            <Navigate to="/" replace />
          ) : (
            <Suspense fallback={null}>
              <MappingApp />
            </Suspense>
          )
        }
      />
    </Routes>
  </HashRouter>,
);
