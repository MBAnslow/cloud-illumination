import { useEffect } from "react";
import { useSimStore } from "../state";
import { sharedLightningController } from "../lighting/lightning";
import {
  configureControllerMic,
  onControllerMicEvent,
  setControllerMicPort,
  startControllerMicClient,
} from "./controllerMicClient";

/** Keeps the controller-mic gate in step with the store and flashes lightning. */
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
    return onControllerMicEvent((event) => {
      const current = useSimStore.getState().controllerMic;
      const flash =
        (event.type === "start" && current.flashOnSound) ||
        (event.type === "beat" && current.flashOnBeat);
      if (flash) sharedLightningController.requestManualTrigger("cloud");
    });
  }, []);
  return null;
}
