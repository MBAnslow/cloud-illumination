import { Capacitor } from "@capacitor/core";
import { LedUdp } from "capacitor-led-udp";
import type { LightningSample } from "../state";
import { getSampleBlob } from "../state/blobStorage";
import { BUNDLED_BOLTS, BUNDLED_STRIKE, bundledUrl } from "./lightningLibrary";

/** One thunder voice, already shaped for distance and variety. */
export interface ThunderVoice {
  sample: LightningSample;
  /** 0…1 after sample gain, flash strength and distance. */
  gain: number;
  pan: number;
  /** Speed and pitch together, like a tape; 1 is as recorded. */
  rate: number;
  /** Lower for distant thunder. */
  lowpassHz: number;
}

export interface ThunderOutput {
  /** True once sound can start without another tap. */
  readonly ready: boolean;
  /** Call from a tap or key press; the browser needs one before any sound. */
  unlock(): void;
  canPlay(sample: LightningSample): boolean;
  preload(samples: LightningSample[]): void;
  play(voice: ThunderVoice): void;
  setBed(sample: LightningSample | null, gain: number): void;
}

const WARN_EVERY_MS = 2000;
let lastWarnAt = 0;
function warn(message: string, err?: unknown): void {
  const now = performance.now();
  if (now - lastWarnAt < WARN_EVERY_MS) return;
  lastWarnAt = now;
  console.warn(`[thunder] ${message}`, err ?? "");
}

function clamp(v: number, lo: number, hi: number): number {
  return Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : lo;
}

function nativePath(sample: LightningSample): string | null {
  const url = bundledUrl(sample);
  return url ? url.replace(/^\/+/, "") : null;
}

/**
 * iPhone: AVAudioEngine in the plugin. Volume, pan, speed and filtering
 * all apply there, and nothing waits for a tap.
 */
class NativeThunder implements ThunderOutput {
  readonly ready = true;
  private prepared = false;
  private bedPath: string | null = null;
  private bedGain = -1;

  unlock(): void {
    this.prepare();
  }

  canPlay(sample: LightningSample): boolean {
    return nativePath(sample) !== null;
  }

  preload(): void {
    this.prepare();
  }

  play(voice: ThunderVoice): void {
    const path = nativePath(voice.sample);
    if (!path) return;
    this.prepare();
    void LedUdp.playThunder({
      path,
      gain: clamp(voice.gain, 0, 1),
      pan: clamp(voice.pan, -1, 1),
      rate: clamp(voice.rate, 0.5, 2),
      lowpassHz: clamp(voice.lowpassHz, 200, 20_000),
    }).catch((err) => warn("could not play", err));
  }

  setBed(sample: LightningSample | null, gain: number): void {
    const path = sample ? nativePath(sample) : null;
    const level = path ? clamp(gain, 0, 1) : 0;
    if (path === this.bedPath && Math.abs(level - this.bedGain) < 0.01) return;
    this.bedPath = path;
    this.bedGain = level;
    void LedUdp.setThunderBed(path ? { path, gain: level } : { gain: 0 }).catch((err) =>
      warn("could not loop the rumble", err),
    );
  }

  private prepare(): void {
    if (this.prepared) return;
    this.prepared = true;
    const paths = [...BUNDLED_BOLTS, BUNDLED_STRIKE]
      .map(nativePath)
      .filter((path): path is string => path !== null);
    void LedUdp.prepareThunder({ paths }).catch((err) => {
      this.prepared = false;
      warn("engine did not start", err);
    });
  }
}

interface WebVoice {
  source: AudioBufferSourceNode;
  gain: GainNode;
  stopAt: number;
}

const WEB_VOICES = 8;

/** Desktop browsers: Web Audio, with a limiter so overlaps stay clean. */
class WebThunder implements ThunderOutput {
  private ctx: AudioContext | null = null;
  private out: AudioNode | null = null;
  private buffers = new Map<string, AudioBuffer>();
  private loading = new Map<string, Promise<AudioBuffer | null>>();
  private voices: WebVoice[] = [];
  private bed: HTMLAudioElement | null = null;
  private bedUrl: string | null = null;

  get ready(): boolean {
    return this.ctx?.state === "running";
  }

  unlock(): void {
    if (!this.ctx) {
      const Ctx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new Ctx();
      const limiter = this.ctx.createDynamicsCompressor();
      limiter.threshold.value = -6;
      limiter.knee.value = 4;
      limiter.ratio.value = 16;
      limiter.attack.value = 0.003;
      limiter.release.value = 0.25;
      limiter.connect(this.ctx.destination);
      this.out = limiter;
    }
    if (this.ctx.state !== "running") void this.ctx.resume();
    if (this.bed && this.bedUrl && this.bed.paused) {
      void this.bed.play().catch(() => undefined);
    }
  }

  canPlay(): boolean {
    return true;
  }

  preload(samples: LightningSample[]): void {
    for (const sample of samples) void this.bufferFor(sample);
  }

  play(voice: ThunderVoice): void {
    const level = clamp(voice.gain, 0, 1);
    if (level <= 0 || !this.ctx) return;
    const ready = this.buffers.get(voice.sample.id);
    if (ready) {
      this.start(ready, voice, level);
      return;
    }
    const askedAt = performance.now();
    void this.bufferFor(voice.sample).then((buf) => {
      if (buf && performance.now() - askedAt < 1500) this.start(buf, voice, level);
    });
  }

  setBed(sample: LightningSample | null, gain: number): void {
    const url = sample ? bundledUrl(sample) : null;
    if (!url) {
      if (this.bed && !this.bed.paused) this.bed.pause();
      this.bedUrl = null;
      return;
    }
    if (!this.bed) {
      this.bed = document.createElement("audio");
      this.bed.loop = true;
      this.bed.preload = "auto";
    }
    const level = clamp(gain, 0, 1);
    if (Math.abs(this.bed.volume - level) > 0.01) this.bed.volume = level;
    if (this.bedUrl !== url) {
      this.bedUrl = url;
      this.bed.src = url;
    }
    if (this.bed.paused && this.ready) void this.bed.play().catch(() => undefined);
  }

  private start(buffer: AudioBuffer, voice: ThunderVoice, level: number): void {
    const ctx = this.ctx;
    const out = this.out;
    if (!ctx || !out || ctx.state !== "running") return;
    const now = ctx.currentTime;
    this.voices = this.voices.filter((v) => {
      if (v.stopAt > now) return true;
      v.source.disconnect();
      v.gain.disconnect();
      return false;
    });
    if (this.voices.length >= WEB_VOICES) {
      const oldest = this.voices.shift();
      if (oldest) {
        oldest.gain.gain.setTargetAtTime(0, now, 0.03);
        try {
          oldest.source.stop(now + 0.15);
        } catch {
          // Already stopped.
        }
      }
    }
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = clamp(voice.rate, 0.5, 2);
    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = clamp(voice.lowpassHz, 200, 20_000);
    filter.Q.value = 0.5;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(level, now + 0.01);
    const panner = ctx.createStereoPanner();
    panner.pan.value = clamp(voice.pan, -1, 1);
    source.connect(filter);
    filter.connect(gain);
    gain.connect(panner);
    panner.connect(out);
    source.start(now + 0.003);
    this.voices.push({
      source,
      gain,
      stopAt: now + buffer.duration / source.playbackRate.value + 0.05,
    });
  }

  private bufferFor(sample: LightningSample): Promise<AudioBuffer | null> {
    const cached = this.buffers.get(sample.id);
    if (cached) return Promise.resolve(cached);
    const pending = this.loading.get(sample.id);
    if (pending) return pending;
    const job = this.decode(sample);
    this.loading.set(sample.id, job);
    return job.finally(() => {
      if (this.loading.get(sample.id) === job) this.loading.delete(sample.id);
    });
  }

  private async decode(sample: LightningSample): Promise<AudioBuffer | null> {
    const ctx = this.ctx;
    if (!ctx) return null;
    try {
      const url = bundledUrl(sample);
      let bytes: ArrayBuffer;
      if (url) {
        const res = await fetch(url);
        if (!res.ok) return null;
        bytes = await res.arrayBuffer();
      } else {
        const blob = await getSampleBlob(sample.id);
        if (!blob) return null;
        bytes = await blob.arrayBuffer();
      }
      const audio = await ctx.decodeAudioData(bytes.slice(0));
      this.buffers.set(sample.id, audio);
      return audio;
    } catch (err) {
      warn(`could not decode ${sample.name}`, err);
      return null;
    }
  }
}

let output: ThunderOutput | null = null;

export function getThunderOutput(): ThunderOutput {
  if (!output) output = Capacitor.isNativePlatform() ? new NativeThunder() : new WebThunder();
  return output;
}
