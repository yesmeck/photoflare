/**
 * What a picture looks like, in 64 bits: copies that were resized, recompressed or lightly edited differ in few of them.
 * Always taken from the thumbnail, so the browser, the apps and the check of older photos agree.
 * `app/ext/photoflare-native/src/fingerprint.rs` is the same calculation; the two share a test vector.
 */

/** Fingerprints this many bits apart, or fewer, count as similar. The Worker's search depends on it: see `similar.ts`. */
export const SIMILAR_BITS = 7;

const GRID = 32;
const LOW = 8;
/** Below this spread of brightness (0–255) there is nothing to recognise: a blank page, a black frame. */
const FLAT = 2;

/** 16 hex digits, or `null` for a picture too plain to tell apart from others. `pixels` is opaque RGBA. */
export function fingerprint(pixels: ArrayLike<number>, width: number, height: number): string | null {
  const grid = shrink(pixels, width, height);
  const mean = grid.reduce((sum, v) => sum + v, 0) / grid.length;
  const spread = Math.sqrt(grid.reduce((sum, v) => sum + (v - mean) ** 2, 0) / grid.length);
  if (spread < FLAT) return null;

  // The slowest waves of a cosine transform: the picture's broad shapes, without its detail, noise or brightness.
  const waves: number[] = [];
  for (let v = 0; v < LOW; v++) {
    for (let u = 0; u < LOW; u++) {
      let sum = 0;
      for (let y = 0; y < GRID; y++) {
        for (let x = 0; x < GRID; x++) sum += grid[y * GRID + x]! * wave(x, u) * wave(y, v);
      }
      waves.push(sum);
    }
  }
  // The first is only the average brightness, so it takes no part in the median.
  const sorted = waves.slice(1).sort((a, b) => a - b);
  const median = sorted[sorted.length >> 1]!;
  let hex = "";
  for (let i = 0; i < waves.length; i += 4) {
    hex += waves.slice(i, i + 4).reduce((digit, w) => digit * 2 + (w > median ? 1 : 0), 0).toString(16);
  }
  return hex;
}

const WAVES = Array.from({ length: LOW * GRID }, (_, i) => Math.cos((((i % GRID) * 2 + 1) * Math.floor(i / GRID) * Math.PI) / (2 * GRID)));
const wave = (at: number, frequency: number) => WAVES[frequency * GRID + at]!;

/** Average brightness of each cell of a square grid laid over the picture. */
function shrink(pixels: ArrayLike<number>, width: number, height: number): number[] {
  const span = (cell: number, size: number) => {
    const from = Math.floor((cell * size) / GRID);
    return [from, Math.max(from + 1, Math.floor(((cell + 1) * size) / GRID))] as const;
  };
  const grid: number[] = [];
  for (let row = 0; row < GRID; row++) {
    const [top, bottom] = span(row, height);
    for (let column = 0; column < GRID; column++) {
      const [left, right] = span(column, width);
      let sum = 0;
      for (let y = top; y < bottom; y++) {
        for (let x = left; x < right; x++) {
          const i = (y * width + x) * 4;
          sum += pixels[i]! * 0.299 + pixels[i + 1]! * 0.587 + pixels[i + 2]! * 0.114;
        }
      }
      grid.push(sum / ((bottom - top) * (right - left)));
    }
  }
  return grid;
}
