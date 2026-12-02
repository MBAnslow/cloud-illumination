import { useEffect, useRef } from "react";
import { linearChannelToSrgbByte } from "../lighting/ledColor";
import { dual32x8Cell } from "../mapping/ledLayout";
import { getFrame } from "../stream/frameBuffer";

const COLS = 32;
const ROWS = 8;
/** Canvas pixels per LED; the last row and column of each cell stay dark as a gap. */
const CELL = 5;
const PANEL_GAP_ROWS = 1;
const WIDTH = COLS * CELL;
const HEIGHT = (ROWS * 2 + PANEL_GAP_ROWS) * CELL;

/** The stream bytes laid out as the two 32×8 panels, redrawn only when a new frame lands. */
export function LedOutputView() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const ctx = canvasRef.current?.getContext("2d");
    if (!ctx) return;
    const image = ctx.createImageData(WIDTH, HEIGHT);
    const px = image.data;
    for (let i = 3; i < px.length; i += 4) px[i] = 255;
    const toSrgb = new Uint8Array(256);
    for (let v = 0; v < 256; v++) toSrgb[v] = linearChannelToSrgbByte(v / 255);

    let raf = 0;
    let lastVersion = -1;
    const draw = () => {
      raf = requestAnimationFrame(draw);
      const frame = getFrame();
      if (frame.version === lastVersion || !frame.buffer) return;
      lastVersion = frame.version;
      const bytes = frame.buffer;
      const n = Math.min(frame.count, COLS * ROWS * 2);
      for (let i = 0; i < n; i++) {
        const cell = dual32x8Cell(i);
        if (!cell) continue;
        const r = toSrgb[bytes[i * 3]];
        const g = toSrgb[bytes[i * 3 + 1]];
        const b = toSrgb[bytes[i * 3 + 2]];
        const x0 = cell.col * CELL;
        const y0 = (cell.panel * (ROWS + PANEL_GAP_ROWS) + cell.row) * CELL;
        for (let y = 0; y < CELL - 1; y++) {
          let o = ((y0 + y) * WIDTH + x0) * 4;
          for (let x = 0; x < CELL - 1; x++, o += 4) {
            px[o] = r;
            px[o + 1] = g;
            px[o + 2] = b;
          }
        }
      }
      ctx.putImageData(image, 0, 0);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, []);

  return (
    <div className="m-leds">
      <canvas ref={canvasRef} width={WIDTH} height={HEIGHT} className="m-leds-canvas" />
      <div className="m-leds-caption">What the controller receives</div>
    </div>
  );
}
