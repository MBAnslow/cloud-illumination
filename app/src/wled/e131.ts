/**
 * E1.31 (sACN) framing for the phone app. Byte layout matches
 * relay/src/index.ts so the controller sees the same packets from either path.
 */

export const E131_PORT = 5568;
const E131_UNIVERSE_START = 1;
/** 170 RGB LEDs fill 510 channels and keep a pixel inside one universe. */
const LEDS_PER_UNIVERSE = 170;

const CID = asciiBytes("cloud-illum-001", 16);
const SOURCE = asciiBytes("cloud-illumination", 64);
const ACN_ID = asciiBytes("ASC-E1.17", 12);

function asciiBytes(text: string, size: number): Uint8Array {
  const out = new Uint8Array(size);
  for (let i = 0; i < text.length && i < size; i++) out[i] = text.charCodeAt(i) & 0x7f;
  return out;
}

function encodeUniverse(universe: number, slots: Uint8Array, seq: number): Uint8Array {
  const valueCount = slots.length + 1;
  const dmpLength = 10 + valueCount;
  const frameLength = 2 + 75 + dmpLength;
  const rootLength = 2 + 4 + 16 + frameLength;
  const out = new Uint8Array(16 + rootLength);
  const view = new DataView(out.buffer);

  view.setUint16(0, 0x0010);
  view.setUint16(2, 0);
  out.set(ACN_ID, 4);

  let o = 16;
  view.setUint16(o, rootLength);
  view.setUint32(o + 2, 0x00000004);
  out.set(CID, o + 6);

  o += 22;
  view.setUint16(o, frameLength);
  view.setUint32(o + 2, 0x00000002);
  out.set(SOURCE, o + 6);
  out[o + 70] = 100;
  view.setUint16(o + 71, 0);
  out[o + 73] = seq;
  out[o + 74] = 0;
  view.setUint16(o + 75, universe);

  o += 77;
  view.setUint16(o, dmpLength);
  out[o + 2] = 0x02;
  out[o + 3] = 0xa1;
  view.setUint16(o + 4, 0);
  view.setUint16(o + 6, 1);
  view.setUint16(o + 8, valueCount);
  out[o + 10] = 0;
  out.set(slots, o + 11);
  return out;
}

/** Split an RGB frame into one E1.31 datagram per universe. */
export function encodeE131Frame(rgb: Uint8Array, seq: number): Uint8Array[] {
  const ledCount = Math.floor(rgb.length / 3);
  const universes = Math.max(1, Math.ceil(ledCount / LEDS_PER_UNIVERSE));
  const packets: Uint8Array[] = [];
  for (let u = 0; u < universes; u++) {
    const start = u * LEDS_PER_UNIVERSE * 3;
    const slots = rgb.subarray(start, Math.min(rgb.length, start + LEDS_PER_UNIVERSE * 3));
    packets.push(encodeUniverse(E131_UNIVERSE_START + u, slots, seq));
  }
  return packets;
}
