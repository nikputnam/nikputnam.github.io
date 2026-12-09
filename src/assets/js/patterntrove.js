// PatternTrove's generator in the browser (the page at /patterntrove/).
//
// One worker runs the Swift engine (compiled to WebAssembly, in /patterntrove/engine/), which
// makes a pattern in a few milliseconds; two more bake patterns into the volumes the view
// draws, which is the slow part.  The page stays one pattern ahead: "New pattern" swaps in
// the one being prepared and starts on the next.  With two bakers the next pattern starts
// baking at once, beside the one on screen, so there is something to swap to within a slice
// or so of the last swap.  Changing a setting throws the prepared pattern away and starts again.
//
// The engine takes a moment to load, so start-up doesn't wait for it: the first thing on
// screen is a volume baked ahead of time (start.volume), and until the engine answers, the
// patterns that follow are ready-made ones (engine/stock.json) that only need baking.
//
// ?debug shows what the workers are doing and adds the persistence and curves settings; ?save adds a button that downloads the pattern on
// screen as a new start.volume.
import { workerVolume, decodeVolume, encodeVolume, canDecodeVolumes, SLICES } from "./pattern-bake.js";
import { createPatternView } from "./pattern-view.js";

const groups = "p1 p2 pm pg cm pmm pmg pgg cmm p4 p4m p4g p3 p3m1 p31m p6 p6m".split(" ");
const params = new URLSearchParams(location.search);
const debug = params.has("debug");
const form = document.getElementById("controls"), status = document.getElementById("status");
const canvas = document.querySelector("canvas.pattern-bg");
const engineFile = (name) => new URL(`engine/${name}`, document.baseURI);
for (const control of form.querySelectorAll(".debug-only")) control.hidden = !debug;   // persistence, curves
form.symmetry.append(...groups.map((g) => new Option(g, g)));
const view = createPatternView(canvas);
if (!view) status.textContent = "This browser has no WebGL 2, which the pattern view needs.";

let engine = null;        // the generator worker
let bakers = [];          // two baking workers: one for the pattern on screen, one for the next
let current = null;       // the volume on screen
let next = null;          // the one being baked ahead, or ready
let asking = 0;           // id of the generation in flight (0: none)
let swapWanted = false;   // "New pattern" was pressed before `next` had anything to show
let asked = null;         // ...and what it was asked for
let engineReady = false;
let stock = [];           // ready-made { request, pattern } pairs for use before the engine is up
let settingsTouched = false;
let failures = 0, watchdog = 0, lastAsk = 0;

const newBaker = () => new Worker(new URL("pattern-bake-worker.js", import.meta.url), { type: "module" });
function startEngine() {
  engine?.terminate();
  engine = new Worker(engineFile("worker.js"), { type: "module" });
  engineReady = false;
  engine.addEventListener("message", ({ data }) => {
    if (!data.ready) return generated(data);
    engineReady = true;
    if (asking) armWatchdog();      // only now is the engine on the clock
  });
  engine.addEventListener("error", (event) => retry(`engine failed: ${event.message || "could not load"}`));
}

function request() {
  const symmetry = form.symmetry.value || groups[Math.floor(Math.random() * groups.length)];
  return { symmetry, persistence: Number(form.persistence.value) || 40, ncurves: Number(form.ncurves.value) || 3 };
}

// Starts on the next pattern, abandoning any in preparation.
function prepare() {
  next?.cancel();
  next = null;
  asking = 0;
  clearTimeout(watchdog);
  // Before the engine is up, and unless something particular has been asked for, a
  // ready-made pattern will do: it can start baking this instant.
  if (!engineReady && !settingsTouched && stock.length) {
    const ready = stock.splice(Math.floor(Math.random() * stock.length), 1)[0];
    return bakeNext(ready.pattern, ready.request, 0);
  }
  asking = ++lastAsk;
  asked = request();
  engine.postMessage({ id: asking, request: asked });
  if (engineReady) armWatchdog();
  report();
}

function armWatchdog() {
  const waitingFor = asking;
  clearTimeout(watchdog);
  watchdog = setTimeout(() => { if (asking === waitingFor) retry("the engine got stuck"); }, 20000);
}

function generated({ id, pattern, error }) {
  if (id !== asking) return;      // an answer to a question since withdrawn
  asking = 0;
  clearTimeout(watchdog);
  if (error) return retry(error);
  bakeNext(pattern, asked);
}

function bakeNext(pattern, request) {
  // Whichever baker is not busy with the pattern on screen; giving it a job ends its last.
  const baker = bakers.find((b) => !(current && !current.done && current.baker === b));
  next = workerVolume(baker, { pattern, zoom: 1 });
  Object.assign(next, { pattern, baker, request, onchange: nextChanged });
  report();
}

function nextChanged(volume) {
  if (volume !== next) return;
  if (volume.error) return retry(volume.error.message);
  failures = 0;
  if (swapWanted && volume.slices.length) swap();
  report();
}

function retry(why) {
  console.warn("pattern generator:", why);
  asking = 0;
  if (++failures > 3) {
    next = null;
    status.textContent = debug ? `Gave up: ${why}` : "The pattern generator stopped working. Reloading the page may help.";
    return;
  }
  startEngine();     // a trap leaves the engine unusable; a fresh one is cheap
  prepare();
}

function swap() {
  swapWanted = false;
  current = next;
  next = null;
  view.show(current);      // takes over the volume's change notifications
  form.next.classList.remove("is-waiting");
  prepare();
}

canvas.addEventListener("pattern-baked", report);

function report() {
  if (failures > 3) return;
  const parts = [];
  if (current?.request) parts.push(current.request.symmetry);
  if (debug) {
    if (current && !current.done) parts.push(`baking ${current.slices.length}/${SLICES}`);
    if (asking) parts.push("next: generating…");
    else if (next) parts.push(next.done ? "next ready" : `next: baking ${next.slices.length}/${SLICES}`);
  }
  status.textContent = parts.join(" · ");
  form.save.disabled = !current?.done;
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  if (!view) return;
  if (next?.slices.length) swap();
  else { swapWanted = true; form.next.classList.add("is-waiting"); if (!next && !asking) prepare(); }
});
form.addEventListener("change", () => { if (view) { settingsTouched = true; prepare(); } });   // any setting: start the next one again

if (view) {
  startEngine();
  bakers = [newBaker(), newBaker()];
  // The baked start-up pattern, if there is one and the browser can unpack it.
  const starting = canDecodeVolumes
    ? fetch(new URL("start.volume", document.baseURI)).then(decodeVolume).catch(() => null)
    : null;
  stock = await fetch(engineFile("stock.json")).then((r) => (r.ok ? r.json() : [])).catch(() => []);
  prepare();
  const start = await starting;
  if (start && !current) { current = start; view.show(start); report(); }
  else if (!current && !swapWanted) { swapWanted = true; if (next?.slices.length) swap(); }
}

// ?save: the pattern on screen, baked, as a file to put at src/patterntrove/start.volume.
if (params.has("save")) {
  form.save.hidden = false;
  form.save.addEventListener("click", async () => {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(await encodeVolume(current));
    link.download = "start.volume";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10000);
  });
}
