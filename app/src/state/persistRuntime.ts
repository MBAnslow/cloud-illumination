/**
 * Keeps the live Zustand store mirrored to localStorage, and on first
 * paint tries to reload the last YAML config file the user opened/saved
 * (File System Access handle in IndexedDB).
 */

import defaultConfigYaml from "../../../cloud-led-config.yaml?raw";
import { applySnapshot, currentSnapshot, useSimStore } from "../state";
import { saveSnapshot } from "./persistence";
import { autosaveBoundFileIfPermitted, yamlToSnapshot } from "./fileIO";
import { yamlBelongsToThisProject } from "../storageScope";

const AUTOSAVE_MS = 400;

let started = false;
let timer: ReturnType<typeof setTimeout> | null = null;

/** Call once from the app entrypoint. */
export function startPersistence(): void {
  if (started) return;
  started = true;

  useSimStore.subscribe((state, previous) => {
    const colorAuthoringChanged =
      state.sky.sunStops !== previous.sky.sunStops ||
      state.sky.moonStops !== previous.sky.moonStops ||
      state.sky.ambientStops !== previous.sky.ambientStops ||
      state.ambient !== previous.ambient ||
      state.strand.colorProfile !== previous.strand.colorProfile;
    if (colorAuthoringChanged) {
      saveSnapshot(currentSnapshot());
    }
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      saveSnapshot(currentSnapshot());
      void autosaveBoundFileIfPermitted();
    }, AUTOSAVE_MS);
  });

  // Flush the latest state before the page is hidden or unloaded. This
  // closes the debounce window when refreshing, closing, or backgrounding.
  const flush = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    saveSnapshot(currentSnapshot());
  };
  window.addEventListener("pagehide", flush);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flush();
  });

  // This repo's cloud-led-config.yaml is the session. A browser save from
  // another checkout is never read.
  void loadThisRepoConfig();
}

async function loadThisRepoConfig(): Promise<void> {
  let text = defaultConfigYaml;
  try {
    const res = await fetch("/__cloud-illumination-config");
    if (res.ok) text = await res.text();
  } catch {
    // A static build has no dev-server route; the bundled file is this repo's copy.
  }
  if (!yamlBelongsToThisProject(text)) return;
  applySnapshot(yamlToSnapshot(text));
  saveSnapshot(currentSnapshot());
}
