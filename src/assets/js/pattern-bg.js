// A wallpaper-group pattern drawn behind the page, which morphs around the pointer the way
// PatternTrove's long-press view does.
//
// The pattern file (made by LayerGroups' `webpattern` tool) holds one period of tiles and two
// keyframes of the curves. At load it is baked into a stack of distance fields (pattern-bake.js,
// in a worker where the browser allows) which pattern-view.js draws and animates.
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


import { apply, tracePath, bakeInto, canBakeInWorker, createVolume, workerVolume } from "./pattern-bake.js";
import { createPatternView } from "./pattern-view.js";

export { apply, tracePath };   // the gallery page draws previews with these
export const PATTERN_DIR = "/assets/patterns/";

const canvas = document.querySelector("canvas.pattern-bg");
if (canvas) start(canvas).catch((error) => console.warn("pattern background:", error));

async function start(canvas) {
  const view = createPatternView(canvas);
  if (!view) return;

  const names = (canvas.dataset.patterns || "").split(/\s+/).filter(Boolean);
  const asked = new URLSearchParams(location.search).get("pattern");
  const name = names.includes(asked) ? asked : names[Math.floor(Math.random() * names.length)];
  // data-src names one pattern file outright.
  const url = canvas.dataset.src || (name && `${PATTERN_DIR}${name}.json`);
  if (!url) return;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  const pattern = await response.json();
  const zoom = parseFloat(canvas.dataset.scale) || 1;

  // Bake in a worker where that is possible, so the page stays smooth meanwhile; otherwise
  // (or if the worker fails) bake here, a slice at a time.
  const bakeHere = () => { const volume = createVolume(); view.show(volume); bakeInto(volume, pattern, zoom); };
  if (!canBakeInWorker) return bakeHere();
  let worker;
  try {
    worker = new Worker(new URL("pattern-bake-worker.js", import.meta.url), { type: "module" });
  } catch {
    return bakeHere();
  }
  const volume = workerVolume(worker, { pattern, zoom });
  const giveUp = () => { volume.cancel(); worker.terminate(); bakeHere(); };
  worker.addEventListener("error", giveUp, { once: true });
  view.show(volume);
  canvas.addEventListener("pattern-baked", () => worker.terminate(), { once: true });
  // view.show replaced the volume's change handler; a failed bake still has to fall back.
  const drawSlice = volume.onchange;
  volume.onchange = (v) => (v.error ? giveUp() : drawSlice(v));
}
