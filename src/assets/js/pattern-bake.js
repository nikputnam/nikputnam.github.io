// Baking: turning a pattern file into the stack of distance fields ("volume") that
// pattern-view.js draws from.
//
// The pattern is drawn at SLICES evenly spaced blends between its two keyframes, and each
// drawing becomes a signed distance field sampled on the lattice grid, one byte a texel.
// That is slow enough on a phone (a few seconds) to be worth doing off the main thread, so
// this module runs in a page or in a worker alike and has helpers for both ends:
//
//   bakeInto(volume, pattern, zoom)      bake here, a slice at a time
//   postBake(job, pattern, zoom)         ...in a worker, posting each slice to the page
//   workerVolume(worker, message)        the page's end of that: a volume that fills as slices arrive
//   encodeVolume / decodeVolume          a finished volume as one gzipped file, for a pattern
//                                        that should be on screen before anything is baked
//
// A volume is { lattice, width, height, slices: [Uint8Array...], done, error, onchange, cancel() }.
// Its slices arrive in order; `onchange` is called after each change.

export const SLICES = 24;          // blend steps baked into the volume
export const SPREAD = 6;           // distances are stored clamped to ±SPREAD pattern units
const MAX_TEX = 512;               // texture edge limit

// ---------- geometry ----------

export const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

export function tracePath(ctx, segments, m) {
  ctx.moveTo(...apply(m, segments[0][0], segments[0][1]));
  for (const s of segments) {
    ctx.lineTo(...apply(m, s[0], s[1]));
    if (s.length === 8) ctx.bezierCurveTo(...apply(m, s[2], s[3]), ...apply(m, s[4], s[5]), ...apply(m, s[6], s[7]));
  }
  ctx.closePath();
}

// ---------- the pattern at blend t, as a signed distance field on the lattice grid ----------

export const canBakeInWorker = typeof OffscreenCanvas !== "undefined";

function scratchCanvas(width, height) {
  if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(width, height);
  const canvas = document.createElement("canvas");
  canvas.width = width; canvas.height = height;
  return canvas;
}

export function makeBaker(pattern, zoom = 1) {
  const [e1, e2] = pattern.lattice;
  const len1 = Math.hypot(...e1), len2 = Math.hypot(...e2);
  // enough texels that the field is not magnified much at 2x pixel density
  const density = Math.min(2.5 * Math.max(1, zoom), MAX_TEX / Math.max(len1, len2));
  const width = Math.round(len1 * density), height = Math.round(len2 * density);
  const px = density * 1.2;   // bake canvas pixels per pattern unit

  // The pattern is first drawn in ordinary (Euclidean) space over the period's bounding box,
  // so distances are true distances, and then resampled onto the skewed lattice grid.
  const xs = [0, e1[0], e2[0], e1[0] + e2[0]], ys = [0, e1[1], e2[1], e1[1] + e2[1]];
  const margin = SPREAD + 2 / px;
  const x0 = Math.min(...xs) - margin, y0 = Math.min(...ys) - margin;
  const x1 = Math.max(...xs) + margin, y1 = Math.max(...ys) + margin;
  const cw = Math.ceil((x1 - x0) * px), ch = Math.ceil((y1 - y0) * px);
  const ctx = scratchCanvas(cw, ch).getContext("2d", { willReadFrequently: true });

  // Every copy of every tile that can reach the bake area.
  const placements = [];
  for (const tile of pattern.tiles) {
    const set = pattern.sets[tile.set];
    const points = [];
    for (const path of [...set.a, ...set.b]) for (const s of path) for (let i = 0; i < s.length; i += 2) points.push(apply(tile.m, s[i], s[i + 1]));
    const bx0 = Math.min(...points.map((p) => p[0])), bx1 = Math.max(...points.map((p) => p[0]));
    const by0 = Math.min(...points.map((p) => p[1])), by1 = Math.max(...points.map((p) => p[1]));
    for (let i = -4; i <= 4; i++) for (let j = -4; j <= 4; j++) {
      const dx = i * e1[0] + j * e2[0], dy = i * e1[1] + j * e2[1];
      if (bx1 + dx < x0 || bx0 + dx > x1 || by1 + dy < y0 || by0 + dy > y1) continue;
      const m = tile.m.slice(); m[4] += dx; m[5] += dy;
      placements.push({ set, m });
    }
  }

  const n = cw * ch, longest = Math.max(cw, ch);
  const outer = new Float64Array(n), inner = new Float64Array(n), field = new Float32Array(n);
  const f = new Float64Array(longest), v = new Uint16Array(longest), z = new Float64Array(longest + 1);

  function slice(t) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, cw, ch);
    ctx.setTransform(px, 0, 0, px, -x0 * px, -y0 * px);
    ctx.fillStyle = ctx.strokeStyle = "#000";
    ctx.lineWidth = 0.7 / px;   // closes the anti-aliasing seams where neighbouring tiles abut
    for (const { set, m } of placements) {
      for (let p = 0; p < set.a.length; p++) {
        const a = set.a[p], b = set.b[p];
        const segments = a.map((s, k) => s.map((value, i) => value + (b[k][i] - value) * t));
        ctx.beginPath();
        tracePath(ctx, segments, m);
        ctx.fill();     // one fill per path: the pattern is the union of its paths
        ctx.stroke();
      }
    }
    // Distance transform seeded from the anti-aliased edge, for sub-pixel accuracy.
    const alpha = ctx.getImageData(0, 0, cw, ch).data;
    for (let i = 0; i < n; i++) {
      const a = alpha[i * 4 + 3] / 255;
      outer[i] = a === 1 ? 0 : a === 0 ? 1e20 : Math.max(0, 0.5 - a) ** 2;
      inner[i] = a === 1 ? 1e20 : a === 0 ? 0 : Math.max(0, a - 0.5) ** 2;
    }
    distanceTransform(outer, cw, ch, f, v, z);
    distanceTransform(inner, cw, ch, f, v, z);
    for (let i = 0; i < n; i++) field[i] = (Math.sqrt(outer[i]) - Math.sqrt(inner[i])) / px;   // negative inside

    const out = new Uint8Array(width * height);
    for (let row = 0; row < height; row++) for (let col = 0; col < width; col++) {
      const a = (col + 0.5) / width, b = (row + 0.5) / height;
      const fx = (a * e1[0] + b * e2[0] - x0) * px - 0.5, fy = (a * e1[1] + b * e2[1] - y0) * px - 0.5;
      const ix = Math.floor(fx), iy = Math.floor(fy), tx = fx - ix, ty = fy - iy, k = iy * cw + ix;
      const d = (field[k] * (1 - tx) + field[k + 1] * tx) * (1 - ty) + (field[k + cw] * (1 - tx) + field[k + cw + 1] * tx) * ty;
      out[row * width + col] = Math.round(255 * Math.min(1, Math.max(0, 0.5 + d / (2 * SPREAD))));
    }
    return out;
  }

  return { width, height, slice };
}

// Squared Euclidean distance transform (Felzenszwalb & Huttenlocher), in place.
function distanceTransform(grid, w, h, f, v, z) {
  for (let x = 0; x < w; x++) transform1d(grid, x, w, h, f, v, z);
  for (let y = 0; y < h; y++) transform1d(grid, y * w, 1, w, f, v, z);
}
function transform1d(grid, offset, stride, n, f, v, z) {
  v[0] = 0; z[0] = -1e20; z[1] = 1e20; f[0] = grid[offset];
  for (let q = 1, k = 0, s = 0; q < n; q++) {
    f[q] = grid[offset + q * stride];
    const q2 = q * q;
    do { const r = v[k]; s = (f[q] - f[r] + q2 - r * r) / (q - r) / 2; } while (s <= z[k] && --k > -1);
    k++; v[k] = q; z[k] = s; z[k + 1] = 1e20;
  }
  for (let q = 0, k = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    const r = v[k], d = q - r;
    grid[offset + q * stride] = f[r] + d * d;
  }
}

// ---------- volumes ----------

export function createVolume(fields = {}) {
  return {
    lattice: null, width: 0, height: 0, slices: [],
    pattern: null,        // the pattern it was baked from, when known
    done: false, error: null, cancelled: false,
    onchange: null,
    cancel() { this.cancelled = true; },
    changed() { if (!this.cancelled) this.onchange?.(this); },
    ...fields,
  };
}

const pause = () => new Promise((resolve) => setTimeout(resolve));   // lets other work in

/** Bakes `pattern` on this thread, a slice at a time. Stops if the volume is cancelled. */
export async function bakeInto(volume, pattern, zoom = 1) {
  try {
    const baker = makeBaker(pattern, zoom);
    Object.assign(volume, { pattern, lattice: pattern.lattice, width: baker.width, height: baker.height });
    for (let i = 0; i < SLICES && !volume.cancelled; i++) {
      volume.slices.push(baker.slice(i / (SLICES - 1)));
      volume.done = i === SLICES - 1;
      volume.changed();
      await pause();
    }
  } catch (error) {
    volume.error = error;
    volume.changed();
  }
  return volume;
}

// ---- worker side ----

/**
 * In a worker: bakes `pattern` and posts { id, type: "size" | "slice" } messages.
 * `job` is { id, current() }: baking stops as soon as current() is false, so the worker's
 * message handler can abandon a bake by starting another.
 */
export async function postBake(job, pattern, zoom = 1) {
  const baker = makeBaker(pattern, zoom);
  postMessage({ id: job.id, type: "size", lattice: pattern.lattice, width: baker.width, height: baker.height });
  for (let i = 0; i < SLICES; i++) {
    await pause();    // a newer request, if any, is handled here
    if (!job.current()) return;
    const bytes = baker.slice(i / (SLICES - 1));
    postMessage({ id: job.id, type: "slice", index: i, bytes }, [bytes.buffer]);
  }
}

// ---- page side ----

let lastJob = 0;

/**
 * Posts `message` (plus a fresh id) to a baking worker and returns the volume its replies
 * fill. A "pattern" reply, from a worker that also makes the pattern, sets volume.pattern.
 * Cancelling the volume only stops listening; a worker abandons a bake when sent another.
 */
export function workerVolume(worker, message) {
  const id = ++lastJob;
  const volume = createVolume({
    cancel() { this.cancelled = true; worker.removeEventListener("message", listen); },
  });
  function listen({ data }) {
    if (data.id !== id) return;
    if (data.type === "pattern") Object.assign(volume, { pattern: data.pattern, generatedIn: data.ms });
    else if (data.type === "size") Object.assign(volume, { lattice: data.lattice, width: data.width, height: data.height });
    else if (data.type === "slice") { volume.slices[data.index] = data.bytes; volume.done = data.index === SLICES - 1; }
    else if (data.type === "error") volume.error = new Error(data.error);
    if (volume.done || volume.error) worker.removeEventListener("message", listen);
    volume.changed();
  }
  worker.addEventListener("message", listen);
  worker.postMessage({ ...message, id });
  return volume;
}

// ---------- a finished volume as a file ----------
// gzip of: 4-byte little-endian header length, the header as JSON, then the slices end to end.

export const canDecodeVolumes = typeof DecompressionStream !== "undefined";

export async function encodeVolume(volume) {
  if (!volume.done) throw new Error("the volume is still baking");
  const header = new TextEncoder().encode(JSON.stringify({
    version: 1, slices: SLICES, spread: SPREAD,
    lattice: volume.lattice, width: volume.width, height: volume.height, pattern: volume.pattern,
  }));
  const length = new Uint8Array(4);
  new DataView(length.buffer).setUint32(0, header.length, true);
  const stream = new Blob([length, header, ...volume.slices]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Response(stream).blob();
}

/** Reads a volume file from a fetch Response. */
export async function decodeVolume(response) {
  if (!response.ok) throw new Error(`${response.url}: ${response.status}`);
  const stream = response.body.pipeThrough(new DecompressionStream("gzip"));
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  const headerLength = new DataView(bytes.buffer).getUint32(0, true);
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(4, 4 + headerLength)));
  const size = header.width * header.height;
  if (header.version !== 1 || header.slices !== SLICES || header.spread !== SPREAD
      || bytes.length !== 4 + headerLength + size * SLICES) {
    throw new Error("not a volume this version can draw");
  }
  const slices = [];
  for (let i = 0; i < SLICES; i++) slices.push(bytes.subarray(4 + headerLength + i * size, 4 + headerLength + (i + 1) * size));
  return createVolume({
    lattice: header.lattice, width: header.width, height: header.height, pattern: header.pattern,
    slices, done: true,
  });
}
