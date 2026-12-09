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

// ---------- options ----------
// Choices made in the options menu are remembered between visits.
const options = { colours: false };
try { Object.assign(options, JSON.parse(localStorage.getItem("patterntrove-options") || "{}")); } catch {}
const menu = form.querySelector(".options");
form.colours.checked = options.colours === true;
form.colours.addEventListener("change", () => {
  options.colours = form.colours.checked;
  try { localStorage.setItem("patterntrove-options", JSON.stringify(options)); } catch {}
  paint();
});
// The menu closes on a click or tap elsewhere, and on Escape.
addEventListener("pointerdown", (event) => { if (!menu.contains(event.target)) menu.open = false; });
addEventListener("keydown", (event) => { if (event.key === "Escape") menu.open = false; });

// Every pattern gets a pair of colours the way the iOS app picks them: two independent
// uniformly random RGB colours, one for the figure and one for the ground.  Whether they
// are used is the "Random colours" option; otherwise the page's own two colours are.
const randomColour = () => `rgb(${[0, 0, 0].map(() => Math.floor(Math.random() * 256)).join(" ")})`;
const withColours = (volume) => Object.assign(volume, { colours: { figure: randomColour(), ground: randomColour() } });
function paint() {
  const colours = options.colours ? current?.colours : null;
  canvas.style.color = colours?.figure ?? "";
  canvas.style.backgroundColor = colours?.ground ?? "";
}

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
  next = withColours(workerVolume(baker, { pattern, zoom: 1 }));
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
  paint();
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
// Any setting of the generator's: start the next pattern again.  (Options are not its settings.)
form.addEventListener("change", (event) => {
  if (!view || menu.contains(event.target)) return;
  settingsTouched = true;
  prepare();
});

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
  if (start && !current) { current = withColours(start); view.show(start); paint(); report(); }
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
