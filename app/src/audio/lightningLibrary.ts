import type { BoltIntensityTag, BoltLengthTag, LightningSample } from "../state";

export interface BundledLightningSample extends LightningSample {
  url: string;
}

function clip(
  id: string,
  file: string,
  durationSec: number,
  gain: number,
  intensityTags: BoltIntensityTag[],
  lengthTags: BoltLengthTag[],
): BundledLightningSample {
  return {
    id,
    name: file,
    url: `/audio/lightning/${file}.m4a`,
    durationSec,
    gain,
    intensityTags,
    lengthTags,
  };
}

/** Cloud-flash thunder from ens-gala, matched by intensity and length. */
export const BUNDLED_BOLTS: BundledLightningSample[] = [
  clip("ln-spqgz5tx", "medium_thunder", 5.605, 0.62, ["medium"], ["medium"]),
  clip("ln-9w7v779a", "long_thunder", 10.625, 0.31, ["high"], ["long"]),
  clip("ln-nhi9l4b0", "very_long_medium_thunder", 11, 0.32, ["medium"], ["long"]),
  clip("ln-o5x4mhc0", "short_low_thudner", 3.5, 0.48, ["low"], ["short"]),
  clip("ln-fx4uvmjo", "short_intense_thunder", 4, 0.6, ["high"], ["short"]),
  clip("ln-ghqe1zmi", "medium_strong_thunder", 7.279, 0.59, ["high"], ["medium"]),
  clip("ln-c3o9w36z", "medium_medium_thunder", 5.5, 0.43, ["medium"], ["medium"]),
  clip("ln-a2wulj90", "medium_low_thunder", 3.972, 0.43, ["low"], ["medium"]),
  clip("ln-8im9o4y2", "long_medium_thunder", 10.5, 0.45, ["medium"], ["long"]),
  clip("ln-1sdkh0g1", "long_low_thunder", 7.5, 0.39, ["low"], ["medium"]),
];

export const BUNDLED_STRIKE = clip("ln-78wphykc", "thunder_strike", 4.5, 0.29, [], []);

export const BUNDLED_BACKGROUND = clip(
  "ln-wet2geky",
  "thunder_background",
  308,
  1,
  [],
  [],
);

const BY_ID = new Map<string, BundledLightningSample>(
  [...BUNDLED_BOLTS, BUNDLED_STRIKE, BUNDLED_BACKGROUND].map((sample) => [
    sample.id,
    sample,
  ]),
);

export function bundledUrl(sample: LightningSample): string | null {
  return BY_ID.get(sample.id)?.url ?? null;
}
