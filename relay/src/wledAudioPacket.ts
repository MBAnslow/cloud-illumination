/**
 * WLED AudioReactive UDP sound-sync packets.
 * GLEDOPTO controllers multicast these to 239.0.0.1:11988 when sync mode is Send.
 */

export interface WledAudioPacket {
  version: 1 | 2;
  sampleRaw: number;
  sampleSmth: number;
  samplePeak: boolean;
  fft: number[];
  magnitude: number;
  majorPeakHz: number;
}

const HEADER_V2 = "00002";
const HEADER_V1 = "00001";

function headerIs(buf: Buffer, tag: string): boolean {
  return buf.length >= 6 && buf.toString("latin1", 0, 5) === tag && buf[5] === 0;
}

function finite(value: number, fallback = 0): number {
  return Number.isFinite(value) ? value : fallback;
}

function parseV2(buf: Buffer): WledAudioPacket | null {
  if (buf.length < 44 || !headerIs(buf, HEADER_V2)) return null;
  const fft: number[] = [];
  for (let i = 0; i < 16; i++) fft.push(buf[18 + i] ?? 0);
  return {
    version: 2,
    sampleRaw: finite(buf.readFloatLE(8)),
    sampleSmth: finite(buf.readFloatLE(12)),
    samplePeak: (buf[16] ?? 0) > 0,
    fft,
    magnitude: finite(buf.readFloatLE(36)),
    majorPeakHz: finite(buf.readFloatLE(40)),
  };
}

function parseV1(buf: Buffer): WledAudioPacket | null {
  if (buf.length < 88 || !headerIs(buf, HEADER_V1)) return null;
  const fft: number[] = [];
  for (let i = 0; i < 16; i++) fft.push(buf[53 + i] ?? 0);
  return {
    version: 1,
    sampleRaw: finite(buf.readInt32LE(44)),
    sampleSmth: finite(buf.readInt32LE(40)),
    samplePeak: (buf[52] ?? 0) > 0,
    fft,
    magnitude: finite(buf.readDoubleLE(72)),
    majorPeakHz: finite(buf.readDoubleLE(80)),
  };
}

export function parseWledAudioPacket(buf: Buffer): WledAudioPacket | null {
  if (headerIs(buf, HEADER_V2)) return parseV2(buf);
  if (headerIs(buf, HEADER_V1)) return parseV1(buf);
  return null;
}
