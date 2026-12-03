import { useEffect } from "react";
import { useSimStore } from "../state";
import { sharedLightningController } from "../lighting/lightning";
import {
  configureControllerMic,
  onControllerMicEvent,
  setControllerMicPort,
  startControllerMicClient,
} from "./controllerMicClient";

const MIC_FLASH_GAP_MS = 600;

/**
 * Keeps the controller-mic gate in step with the store and flashes lightning.
 * On the phone the samples come from the controller's own Wi-Fi; on the
 * desktop they come through the relay.
 */
export function ControllerMicRuntime(): null {
  const mic = useSimStore((s) => s.controllerMic);
  useEffect(() => {
    startControllerMicClient();
  }, []);
  useEffect(() => {
    configureControllerMic(mic);
  }, [mic]);
  useEffect(() => {
    setControllerMicPort(mic.port);
  }, [mic.port]);
  useEffect(() => {
    let lastFlashAt = -Infinity;
    return onControllerMicEvent((event) => {
      const current = useSimStore.getState().controllerMic;
      const flash =
        (event.type === "start" && current.flashOnSound) ||
        (event.type === "beat" && current.flashOnBeat) ||
        (event.type === "clap" && current.flashOnClap);
      if (!flash) return;
      // Beats can arrive eight times a second; a storm should not.
      const now = performance.now();
      if (now - lastFlashAt < MIC_FLASH_GAP_MS) return;
      lastFlashAt = now;
      sharedLightningController.requestManualTrigger("cloud", "mic");
    });
  }, []);
  return null;
}
