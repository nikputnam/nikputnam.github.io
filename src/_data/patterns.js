import fs from "node:fs";

// The background patterns in rotation: every file in src/assets/patterns/, by name.
// Add or delete files there to change the list.
export default function () {
  return fs
    .readdirSync("src/assets/patterns")
    .filter((file) => file.endsWith(".json"))
    .map((file) => file.slice(0, -".json".length))
    .sort();
}
