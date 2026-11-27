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

export interface LedUdpPlugin {
  /** Opens (or reuses) a UDP flow to the controller over Wi-Fi. `restart` always builds a new flow. */
  open(options: { host: string; port: number; restart?: boolean }): Promise<void>;
  /** Sends base64-encoded datagrams in one batch. Resolves `sent: false` until the flow is ready. */
  send(options: { packets: string[] }): Promise<{ sent: boolean }>;
  close(): Promise<void>;
  /** Keeps the screen on while streaming, so iOS does not suspend the app. */
  setKeepAwake(options: { enabled: boolean }): Promise<void>;
  addListener(
    eventName: "state",
    listener: (event: LedUdpStateEvent) => void,
  ): Promise<PluginListenerHandle>;
}

export declare const LedUdp: LedUdpPlugin;
