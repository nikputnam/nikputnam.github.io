// A wallpaper-group pattern drawn behind the page, which morphs around the pointer the way
// PatternTrove's long-press view does.
//
// The pattern file (made by LayerGroups' `webpattern` tool) holds one period of tiles and two
// keyframes of the curves. At load, the pattern is drawn at SLICES evenly spaced blends between
// the keyframes and each drawing is turned into a signed distance field; the stack goes to the
// GPU as a 3D texture that repeats across the plane. The fragment shader then works out, for
// every pixel, how far along the blend it is (from its distance to the pointer) and looks the
// shape up in the stack.
//
// The canvas is not fixed to the screen: it is taller than the screen and lies in the page, so
// the browser scrolls it with the content, in step, without waiting for this script. The script
// only shifts it (and redraws) when the visible part of the page nears its top or bottom edge.
//
// Markup:  <div class="pattern-bg-clip"><canvas class="pattern-bg" data-patterns="NAME NAME ..."></canvas></div>
// Each page load picks one of the names at random and loads /assets/patterns/NAME.json.
// Adding ?pattern=NAME to any page's address shows that one instead.
// Options, all as data- attributes on the canvas:
//   data-scale    CSS pixels per pattern unit (default 1)
//   data-radius   reach of the effect in CSS pixels (default 200)
//   data-ambient  "touch" (default): a slow wandering bloom on devices that cannot hover;
//                 "always"; or "never"
// Colours come from CSS: the canvas's `color` is the pattern, its `background-color` the ground.

export const PATTERN_DIR = "/assets/patterns/";
const SLICES = 24;          // blend steps baked into the volume
const SPREAD = 6;           // distances are stored clamped to ±SPREAD pattern units
const MAX_TEX = 512;        // texture edge limit
const BASE_WEIGHT = 0.1;    // PatternTrove's constant weight on the resting keyframe
const HOLD_MS = 3000;       // how long the bloom stays after the mouse stops
const RELEASE_MS = 1200;    // ...and after a finger lifts
const AMBIENT_AFTER_MS = 6000;
const AMBIENT_STRENGTH = 0.7;

const canvas = document.querySelector("canvas.pattern-bg");
if (canvas) start(canvas).catch((error) => console.warn("pattern background:", error));

async function start(canvas) {
  const gl = canvas.getContext("webgl2", { antialias: false, alpha: false, powerPreference: "low-power" });
  if (!gl) return;   // the page keeps its plain background

  const names = (canvas.dataset.patterns || "").split(/\s+/).filter(Boolean);
  const asked = new URLSearchParams(location.search).get("pattern");
  const name = names.includes(asked) ? asked : names[Math.floor(Math.random() * names.length)];
  if (!name) return;
  const url = `${PATTERN_DIR}${name}.json`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  const pattern = await response.json();

  const zoom = parseFloat(canvas.dataset.scale) || 1;
  const radius = (parseFloat(canvas.dataset.radius) || 200) / zoom;
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const cannotHover = matchMedia("(hover: none)");
  const ambientSetting = canvas.dataset.ambient || "touch";
  const ambientOn = () =>
    !reducedMotion.matches && (ambientSetting === "always" || (ambientSetting === "touch" && cannotHover.matches));

  const baker = makeBaker(pattern, zoom);
  let renderer = makeRenderer(gl, pattern, baker);
  let baked = 0;          // slices uploaded so far; the effect waits for all of them
  let bakeRun = 0;

  async function bakeAll() {
    const run = ++bakeRun;
    baked = 0;
    for (let slice = 0; slice < SLICES; slice++) {
      renderer.upload(slice, baker.slice(slice / (SLICES - 1)));
      if (run !== bakeRun) return;
      baked = slice + 1;
      if (slice === 0) { canvas.classList.add("is-ready"); requestFrame(); }
      await new Promise((resolve) => setTimeout(resolve));   // keep the page responsive
      if (run !== bakeRun) return;
    }
    requestFrame();
  }

  canvas.addEventListener("webglcontextlost", (event) => { event.preventDefault(); bakeRun++; });
  canvas.addEventListener("webglcontextrestored", () => { renderer = makeRenderer(gl, pattern, baker); drawn = ""; bakeAll(); });

  // ---- the bloom: one point, in page coordinates, with a strength between 0 and 1 ----
  const spot = { x: 0, y: 0, strength: 0 };
  let anchor = null;        // { x, y, space: "client" | "page" }: where the bloom is heading
  let activeUntil = -Infinity;
  let lastInput = performance.now();
  let touching = false;

  const toPage = (a) => (a.space === "client" ? [a.x + scrollX, a.y + scrollY] : [a.x, a.y]);
  function pointAt(x, y, holdMs) {
    anchor = { x, y, space: "client" };
    if (spot.strength < 0.05) [spot.x, spot.y] = toPage(anchor);   // appear under the pointer, don't slide in
    lastInput = performance.now();
    activeUntil = lastInput + holdMs;
    requestFrame();
  }

  // Mouse and pen: the bloom follows the cursor and fades once it has been still for a while.
  addEventListener("pointermove", (event) => {
    if (event.pointerType !== "touch" && !reducedMotion.matches) pointAt(event.clientX, event.clientY, HOLD_MS);
  });
  document.documentElement.addEventListener("pointerleave", (event) => {
    if (event.pointerType !== "touch") { activeUntil = -Infinity; requestFrame(); }
  });

  // Touch: the bloom sits under the finger, including while it scrolls the page (these passive
  // listeners keep firing during a scroll, where pointer events are cancelled), then stays
  // on the spot of the pattern where the finger lifted and fades.
  const onTouch = (event) => {
    if (reducedMotion.matches || !event.touches.length) return;
    touching = true;
    pointAt(event.touches[0].clientX, event.touches[0].clientY, Infinity);
  };
  const onRelease = (event) => {
    if (event.touches.length || !touching) return;
    touching = false;
    if (anchor) { const [x, y] = toPage(anchor); anchor = { x, y, space: "page" }; }
    lastInput = performance.now();
    activeUntil = lastInput + RELEASE_MS;
    requestFrame();
  };
  addEventListener("touchstart", onTouch, { passive: true });
  addEventListener("touchmove", onTouch, { passive: true });
  addEventListener("touchend", onRelease, { passive: true });
  addEventListener("touchcancel", onRelease, { passive: true });

  addEventListener("scroll", requestFrame, { passive: true });
  new ResizeObserver(requestFrame).observe(canvas);
  new ResizeObserver(requestFrame).observe(canvas.parentElement);
  reducedMotion.addEventListener("change", requestFrame);

  // ---- frames: drawn only while something is changing ----
  let frameQueued = false, lastTime = 0;
  let top = 0;            // where the canvas sits in the page, in CSS pixels from the top
  let placed = false, drawn = "";
  function requestFrame() {
    if (!frameQueued) { frameQueued = true; requestAnimationFrame(frame); }
  }

  function frame(now) {
    frameQueued = false;
    const dt = Math.min(now - (lastTime || now), 100);
    lastTime = now;

    let want = 0, follow = 90;    // follow: easing time constant in ms
    const ambient = ambientOn() && !touching && now - lastInput > AMBIENT_AFTER_MS;
    if (reducedMotion.matches || baked < SLICES) {
      want = 0;
    } else if (now < activeUntil) {
      want = 1;
    } else if (ambient) {
      // a slow Lissajous wander around the viewport
      const t = now / 1000;
      anchor = {
        x: innerWidth * (0.5 + 0.38 * Math.sin(t * 0.21)),
        y: innerHeight * (0.5 + 0.34 * Math.sin(t * 0.13 + 1.3)),
        space: "client",
      };
      if (spot.strength < 0.02) [spot.x, spot.y] = toPage(anchor);
      want = AMBIENT_STRENGTH;
      follow = 600;
    }

    if (anchor) {
      const [tx, ty] = toPage(anchor), k = 1 - Math.exp(-dt / follow);
      spot.x += (tx - spot.x) * k;
      spot.y += (ty - spot.y) * k;
    }
    spot.strength += (want - spot.strength) * (1 - Math.exp(-dt / (want > spot.strength ? 220 : 450)));
    if (want === 0 && spot.strength < 0.002) spot.strength = 0;

    // Keep the canvas around the visible part of the page. It is only moved once the view has
    // come near its top or bottom edge, and the move and the redraw land in the same frame.
    // (At the ends of the page the canvas cannot be centred on the view, so the test has to be
    // about the edges themselves: measuring the distance from the centred position instead
    // would leave the canvas short of the page's top or bottom.)
    const spare = canvas.clientHeight - innerHeight;
    const room = Math.max(0, canvas.parentElement.clientHeight - canvas.clientHeight);
    const centred = Math.round(Math.min(room, Math.max(0, scrollY - spare / 2)));
    const above = scrollY - top;                     // canvas left over above the view
    const below = top + spare - scrollY;             // ...and below it
    if (!placed || (above < spare / 4 && top > centred) || (below < spare / 4 && top < centred)) {
      placed = true;
      top = centred;
      canvas.style.transform = `translateY(${top}px)`;
    }

    const dpr = Math.min(devicePixelRatio || 1, 2);
    const w = Math.round(canvas.clientWidth * dpr), h = Math.round(canvas.clientHeight * dpr);
    const style = getComputedStyle(canvas);
    const state = [w, h, top, baked > 0, style.color, style.backgroundColor, spot.strength,
      ...(spot.strength > 0 ? [spot.x, spot.y] : [])].join();
    if (baked > 0 && !gl.isContextLost() && state !== drawn) {
      drawn = state;
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
      renderer.draw({
        width: w, height: h, pixelsPerUnit: dpr * zoom,
        origin: [0, top / zoom],
        touch: [spot.x / zoom, spot.y / zoom], radius, strength: spot.strength,
        fg: parseColor(style.color), bg: parseColor(style.backgroundColor),
      });
    }

    const settling = spot.strength !== want || (want > 0 && anchor && anchor.space === "client");
    const waiting = want > 0 || (ambientOn() && baked === SLICES);   // a fade-out or the ambient start is due
    if (settling || waiting) {
      if (document.hidden) lastTime = 0; else requestFrame();
    } else {
      lastTime = 0;
    }
  }
  document.addEventListener("visibilitychange", () => { if (!document.hidden) requestFrame(); });

  bakeAll();
}

function parseColor(css) {
  const n = (css.match(/[\d.]+/g) || [0, 0, 0]).map(Number);
  return [n[0] / 255, n[1] / 255, n[2] / 255];
}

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

// ---------- baking: the pattern at blend t, as a signed distance field on the lattice grid ----------

function makeBaker(pattern, zoom) {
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
  const scratch = document.createElement("canvas");
  scratch.width = cw; scratch.height = ch;
  const ctx = scratch.getContext("2d", { willReadFrequently: true });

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

// ---------- drawing ----------

function makeRenderer(gl, pattern, baker) {
  const vertex = `#version 300 es
    in vec2 corner;
    void main() { gl_Position = vec4(corner, 0.0, 1.0); }`;
  const fragment = `#version 300 es
    precision highp float;
    precision highp sampler3D;
    uniform sampler3D uField;
    uniform vec2 uSize, uOrigin, uTouch;
    uniform float uPixelsPerUnit, uRadius, uStrength;
    uniform mat2 uToLattice;
    uniform vec3 uBg, uFg;
    out vec4 color;
    void main() {
      // this pixel in pattern units, y down, scrolled with the page
      vec2 p = vec2(gl_FragCoord.x, uSize.y - gl_FragCoord.y) / uPixelsPerUnit + uOrigin;
      // PatternTrove's touch falloff and weight normalisation
      float x = min(distance(p, uTouch) / uRadius, 1.0);
      float s = uStrength * (1.0 - 3.0 * x * x + 2.0 * x * x * x);
      float blend = s / (${BASE_WEIGHT.toFixed(3)} + s);
      float w = (blend * ${(SLICES - 1).toFixed(1)} + 0.5) / ${SLICES.toFixed(1)};
      float d = (texture(uField, vec3(uToLattice * p, w)).r - 0.5) * ${(2 * SPREAD).toFixed(1)};
      color = vec4(mix(uBg, uFg, clamp(0.5 - d * uPixelsPerUnit, 0.0, 1.0)), 1.0);
    }`;
  const compile = (type, source) => {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
    return shader;
  };
  const program = gl.createProgram();
  gl.attachShader(program, compile(gl.VERTEX_SHADER, vertex));
  gl.attachShader(program, compile(gl.FRAGMENT_SHADER, fragment));
  gl.bindAttribLocation(program, 0, "corner");
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
  gl.useProgram(program);
  const uniform = (name) => gl.getUniformLocation(program, name);

  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

  gl.bindTexture(gl.TEXTURE_3D, gl.createTexture());
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texStorage3D(gl.TEXTURE_3D, 1, gl.R8, baker.width, baker.height, SLICES);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);

  const [e1, e2] = pattern.lattice, det = e1[0] * e2[1] - e2[0] * e1[1];
  gl.uniformMatrix2fv(uniform("uToLattice"), false, [e2[1] / det, -e1[1] / det, -e2[0] / det, e1[0] / det]);

  return {
    upload(slice, bytes) {
      gl.texSubImage3D(gl.TEXTURE_3D, 0, 0, 0, slice, baker.width, baker.height, 1, gl.RED, gl.UNSIGNED_BYTE, bytes);
    },
    draw(s) {
      gl.viewport(0, 0, s.width, s.height);
      gl.uniform2f(uniform("uSize"), s.width, s.height);
      gl.uniform2f(uniform("uOrigin"), s.origin[0], s.origin[1]);
      gl.uniform2f(uniform("uTouch"), s.touch[0], s.touch[1]);
      gl.uniform1f(uniform("uPixelsPerUnit"), s.pixelsPerUnit);
      gl.uniform1f(uniform("uRadius"), s.radius);
      gl.uniform1f(uniform("uStrength"), s.strength);
      gl.uniform3fv(uniform("uBg"), s.bg);
      gl.uniform3fv(uniform("uFg"), s.fg);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
  };
}
