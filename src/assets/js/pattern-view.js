// Draws a baked pattern volume (see pattern-bake.js) on a canvas and makes it morph around the
// pointer the way PatternTrove's long-press view does.
//
// The volume is a stack of signed distance fields, one for each of SLICES blends between the
// pattern's two keyframes, held on the GPU as a 3D texture that repeats across the plane. The
// fragment shader works out, for every pixel, how far along the blend it is (from its distance
// to the pointer) and looks the shape up in the stack. A volume can be shown while it is still
// being baked: the bloom reaches as deep as the slices that have arrived.
//
// The canvas is not fixed to the screen: it may be taller than the screen and lie in the page,
// so the browser scrolls it with the content, in step, without waiting for this script. The
// script only shifts it (and redraws) when the visible part of the page nears its top or
// bottom edge.
//
//   const view = createPatternView(canvas);    // null without WebGL 2
//   view.show(volume);                         // replaces whatever is showing, once it has a slice
//
// Options, all as data- attributes on the canvas:
//   data-scale    CSS pixels per pattern unit (default 1)
//   data-radius   reach of the effect in CSS pixels (default 200)
//   data-ambient  "touch" (default): a slow wandering bloom on devices that cannot hover;
//                 "always"; or "never"
// Colours come from CSS: the canvas's `color` is the pattern, its `background-color` the ground.
// The canvas gets the class "is-ready" once there is something to see, and a "pattern-baked"
// event each time a shown volume has all its slices.

import { SLICES, SPREAD } from "./pattern-bake.js";

const BASE_WEIGHT = 0.1;    // PatternTrove's constant weight on the resting keyframe
const HOLD_MS = 3000;       // how long the bloom stays after the mouse stops
const RELEASE_MS = 1200;    // ...and after a finger lifts
const AMBIENT_AFTER_MS = 6000;
const AMBIENT_STRENGTH = 0.7;

export function createPatternView(canvas) {
  const gl = canvas.getContext("webgl2", { antialias: false, alpha: false, powerPreference: "low-power" });
  if (!gl) return null;   // the page keeps its plain background

  const zoom = parseFloat(canvas.dataset.scale) || 1;
  const radius = (parseFloat(canvas.dataset.radius) || 200) / zoom;
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const cannotHover = matchMedia("(hover: none)");
  const ambientSetting = canvas.dataset.ambient || "touch";
  const ambientOn = () =>
    !reducedMotion.matches && (ambientSetting === "always" || (ambientSetting === "touch" && cannotHover.matches));

  // ---- which volume is on screen ----
  let renderer = makeRenderer(gl);
  let shown = null;       // the volume being drawn
  let pending = null;     // one asked for that has no slice yet; `shown` stays up meanwhile
  let baked = 0;          // slices of `shown` on the GPU; the bloom can only blend as far as these reach
  let serial = 0;         // counts volumes shown, so a swap forces a redraw
  let shownAt = 0, announced = false;

  function sync() {
    if (pending && pending.width && pending.slices.length) {
      if (shown && shown !== pending) shown.onchange = null;
      shown = pending; pending = null;
      baked = 0; serial++; announced = false;
      renderer.setVolume(shown);
    }
    if (shown && !gl.isContextLost()) {
      while (baked < shown.slices.length && shown.slices[baked]) renderer.upload(baked, shown.slices[baked++]);
      if (baked > 0) canvas.classList.add("is-ready");
      if (baked === SLICES && !announced) {
        announced = true;
        canvas.dispatchEvent(new CustomEvent("pattern-baked", { detail: { ms: performance.now() - shownAt, volume: shown } }));
      }
    }
    requestFrame();   // a bloom already on screen deepens as slices arrive
  }

  function show(volume) {
    if (pending && pending !== shown) pending.onchange = null;
    pending = volume;
    shownAt = performance.now();
    volume.onchange = sync;
    sync();
  }

  canvas.addEventListener("webglcontextlost", (event) => event.preventDefault());
  canvas.addEventListener("webglcontextrestored", () => {
    renderer = makeRenderer(gl);
    drawn = "";
    if (shown && !pending) { pending = shown; shown = null; }
    sync();
  });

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
    if (reducedMotion.matches || baked < 2) {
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
    const state = [w, h, top, serial, baked > 0, style.color, style.backgroundColor, spot.strength,
      ...(spot.strength > 0 ? [spot.x, spot.y, baked] : [])].join();
    if (baked > 0 && !gl.isContextLost() && state !== drawn) {
      drawn = state;
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
      renderer.draw({
        width: w, height: h, pixelsPerUnit: dpr * zoom,
        origin: [0, top / zoom],
        touch: [spot.x / zoom, spot.y / zoom], radius, strength: spot.strength,
        maxBlend: Math.max(0, baked - 1) / (SLICES - 1),
        fg: parseColor(style.color), bg: parseColor(style.backgroundColor),
      });
    }

    const settling = spot.strength !== want || (want > 0 && anchor && anchor.space === "client");
    const waiting = want > 0 || (ambientOn() && baked >= 2);   // a fade-out or the ambient start is due
    if (settling || waiting) {
      if (document.hidden) lastTime = 0; else requestFrame();
    } else {
      lastTime = 0;
    }
  }
  document.addEventListener("visibilitychange", () => { if (!document.hidden) requestFrame(); });

  return {
    show,
    /** The volume on screen (null until the first has a slice). */
    get volume() { return shown; },
  };
}

function parseColor(css) {
  const n = (css.match(/[\d.]+/g) || [0, 0, 0]).map(Number);
  return [n[0] / 255, n[1] / 255, n[2] / 255];
}

// ---------- drawing ----------

function makeRenderer(gl) {
  const vertex = `#version 300 es
    in vec2 corner;
    void main() { gl_Position = vec4(corner, 0.0, 1.0); }`;
  const fragment = `#version 300 es
    precision highp float;
    precision highp sampler3D;
    uniform sampler3D uField;
    uniform vec2 uSize, uOrigin, uTouch;
    uniform float uPixelsPerUnit, uRadius, uStrength, uMaxBlend;
    uniform mat2 uToLattice;
    uniform vec3 uBg, uFg;
    out vec4 color;
    void main() {
      // this pixel in pattern units, y down, scrolled with the page
      vec2 p = vec2(gl_FragCoord.x, uSize.y - gl_FragCoord.y) / uPixelsPerUnit + uOrigin;
      // PatternTrove's touch falloff and weight normalisation
      float x = min(distance(p, uTouch) / uRadius, 1.0);
      float s = uStrength * (1.0 - 3.0 * x * x + 2.0 * x * x * x);
      // ...held to the part of the volume that has been baked so far
      float blend = min(s / (${BASE_WEIGHT.toFixed(3)} + s), uMaxBlend);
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

  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  let texture = null, width = 0, height = 0;

  return {
    /** Makes room for a volume's slices, dropping the previous volume's. */
    setVolume(volume) {
      if (texture) gl.deleteTexture(texture);
      texture = gl.createTexture();
      ({ width, height } = volume);
      gl.bindTexture(gl.TEXTURE_3D, texture);
      gl.texStorage3D(gl.TEXTURE_3D, 1, gl.R8, width, height, SLICES);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
      const [e1, e2] = volume.lattice, det = e1[0] * e2[1] - e2[0] * e1[1];
      gl.uniformMatrix2fv(uniform("uToLattice"), false, [e2[1] / det, -e1[1] / det, -e2[0] / det, e1[0] / det]);
    },
    upload(slice, bytes) {
      gl.texSubImage3D(gl.TEXTURE_3D, 0, 0, 0, slice, width, height, 1, gl.RED, gl.UNSIGNED_BYTE, bytes);
    },
    draw(s) {
      gl.viewport(0, 0, s.width, s.height);
      gl.uniform2f(uniform("uSize"), s.width, s.height);
      gl.uniform2f(uniform("uOrigin"), s.origin[0], s.origin[1]);
      gl.uniform2f(uniform("uTouch"), s.touch[0], s.touch[1]);
      gl.uniform1f(uniform("uPixelsPerUnit"), s.pixelsPerUnit);
      gl.uniform1f(uniform("uRadius"), s.radius);
      gl.uniform1f(uniform("uStrength"), s.strength);
      gl.uniform1f(uniform("uMaxBlend"), s.maxBlend);
      gl.uniform3fv(uniform("uBg"), s.bg);
      gl.uniform3fv(uniform("uFg"), s.fg);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
  };
}
