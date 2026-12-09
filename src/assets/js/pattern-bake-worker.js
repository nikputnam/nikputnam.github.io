// Bakes a pattern off the main thread. Post { id, pattern, zoom }; the replies are described
// in pattern-bake.js. A new request abandons the one in progress.
import { postBake } from "./pattern-bake.js";

let latest = 0;

onmessage = async ({ data: { id, pattern, zoom } }) => {
  latest = id;
  try {
    await postBake({ id, current: () => latest === id }, pattern, zoom);
  } catch (error) {
    postMessage({ id, type: "error", error: String(error?.message ?? error) });
  }
};
