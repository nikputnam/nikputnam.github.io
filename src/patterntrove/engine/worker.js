// Generates patterns off the main thread with the Swift engine (lgwasm.wasm).
// Posts { ready: true } once loaded.  Post { id, request }; the reply is
// { id, pattern, ms } or { id, error }.
// If a run hangs or traps, terminate the worker and start another.
import { loadGenerator } from "./lgwasm.js";

const ready = loadGenerator(new URL("lgwasm.wasm", import.meta.url));
ready.then(() => postMessage({ ready: true }), () => {});   // a failed load is reported per request

onmessage = async ({ data: { id, request } }) => {
  try {
    const generator = await ready;
    const start = performance.now();
    const pattern = generator.generate(request);
    postMessage({ id, pattern, ms: performance.now() - start });
  } catch (error) {
    postMessage({ id, error: String(error?.message ?? error) });
  }
};
