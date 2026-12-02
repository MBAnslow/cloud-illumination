import type { PluginListenerHandle } from "@capacitor/core";

export type LedUdpState =
  | "setup"
  | "preparing"
  | "ready"
  | "waiting"
  | "failed"
  | "closed"
  | "sendError"
  | "unknown";

export interface LedUdpStateEvent {
  state: LedUdpState;
  error?: string;
}

export interface LedUdpAudioEvent {
  kind: "status" | "sample";
  listening?: boolean;
  error?: string;
  sampleRaw?: number;
  sampleSmth?: number;
  samplePeak?: boolean;
  fft?: number[];
  majorPeakHz?: number;
}

export interface LedUdpPlugin {
  /** Opens (or reuses) a UDP flow to the controller over Wi-Fi. `restart` always builds a new flow. */
  open(options: { host: string; port: number; restart?: boolean }): Promise<void>;
  /** Sends base64-encoded datagrams in one batch. Resolves `sent: false` until the flow is ready. */
  send(options: { packets: string[] }): Promise<{ sent: boolean }>;
  close(): Promise<void>;
  /** Keeps the screen on while streaming, so iOS does not suspend the app. */
  setKeepAwake(options: { enabled: boolean }): Promise<void>;
  /** Starts the native thunder engine and decodes clips (paths under the web assets, e.g. `audio/lightning/x.m4a`). */
  prepareThunder(options: { paths: string[] }): Promise<void>;
  /** One thunder clip. `rate` changes speed and pitch together; `lowpassHz` muffles distant thunder. */
  playThunder(options: {
    path: string;
    gain: number;
    pan: number;
    rate: number;
    lowpassHz: number;
  }): Promise<void>;
  /** Loops the storm rumble. Omit `path` or pass gain 0 to fade it out. */
  setThunderBed(options: { path?: string; gain: number }): Promise<void>;
  /** Joins the controller's AudioReactive multicast group (239.0.0.1) on Wi-Fi. */
  listenAudio(options: { port: number }): Promise<void>;
  stopAudio(): Promise<void>;
  addListener(
    eventName: "state",
    listener: (event: LedUdpStateEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: "audio",
    listener: (event: LedUdpAudioEvent) => void,
  ): Promise<PluginListenerHandle>;
}

export declare const LedUdp: LedUdpPlugin;
