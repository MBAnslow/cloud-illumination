/**
 * Keeps the live Zustand store mirrored to localStorage, and on first
 * paint tries to reload the last YAML config file the user opened/saved
 * (File System Access handle in IndexedDB).
 */

import defaultConfigYaml from "../../../cloud-led-config.yaml?raw";
import { applySnapshot, currentSnapshot, useSimStore } from "../state";
import { saveSnapshot } from "./persistence";
import { autosaveBoundFileIfPermitted, yamlToSnapshot } from "./fileIO";
import { scopedStorageKey, yamlBelongsToThisProject } from "../storageScope";
import { isNativeApp, WLED_AP_HOST } from "../wled/nativeStream";

const BUNDLED_CONFIG_KEY = scopedStorageKey("cloudIllumination.bundledConfig");

const AUTOSAVE_MS = 400;

let started = false;
let timer: ReturnType<typeof setTimeout> | null = null;

/** Call once from the app entrypoint. */
export function startPersistence(): void {
  if (started) return;
  started = true;

  const native = isNativeApp();

  useSimStore.subscribe((state, previous) => {
    const colorAuthoringChanged =
      state.sky.sunStops !== previous.sky.sunStops ||
      state.sky.moonStops !== previous.sky.moonStops ||
      state.sky.ambientStops !== previous.sky.ambientStops ||
      state.ambient !== previous.ambient ||
      state.strand.colorProfile !== previous.strand.colorProfile;
    // On the phone, dragging a colour stop would serialise the whole session
    // on every touch move; the debounce below and the hide flush cover it.
    if (colorAuthoringChanged && !native) {
      saveSnapshot(currentSnapshot());
    }
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      saveSnapshot(currentSnapshot());
      if (!native) void autosaveBoundFileIfPermitted();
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

  if (native) {
    applyBundledConfigOnce();
    return;
  }
  // This repo's cloud-led-config.yaml is the session. A browser save from
  // another checkout is never read.
  void loadThisRepoConfig();
}

function hashText(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16);
}

/**
 * The iOS app ships the repo YAML inside the build. It is applied when a
 * new build carries a different file, so edits made on the phone survive
 * relaunches until the next build.
 */
function applyBundledConfigOnce(): void {
  if (!yamlBelongsToThisProject(defaultConfigYaml)) return;
  const hash = hashText(defaultConfigYaml);
  let applied: string | null = null;
  try {
    applied = localStorage.getItem(BUNDLED_CONFIG_KEY);
  } catch {
    // Storage unavailable: apply the bundled file every launch.
  }
  if (applied === hash) return;
  applySnapshot(yamlToSnapshot(defaultConfigYaml));
  useSimStore.getState().setWled({ host: WLED_AP_HOST });
  saveSnapshot(currentSnapshot());
  try {
    localStorage.setItem(BUNDLED_CONFIG_KEY, hash);
  } catch {
    // Next launch re-applies the bundled file.
  }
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
