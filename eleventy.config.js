import fs from "node:fs";
import path from "node:path";
import { eleventyImageTransformPlugin } from "@11ty/eleventy-img";

export default function (eleventyConfig) {
  // Anything with `draft: true` in its front matter shows up in `npm start`
  // but is left out of the real build that gets deployed.
  eleventyConfig.addPreprocessor("drafts", "*", (data) => {
    if (data.draft && process.env.ELEVENTY_RUN_MODE === "build") {
      return false;
    }
  });

  // Every <img> in the built pages is resized and converted automatically,
  // so full-size photos can be dropped straight into a project folder.
  eleventyConfig.addPlugin(eleventyImageTransformPlugin, {
    formats: ["webp", "auto"],
    widths: [600, 1200, 2000],
    htmlOptions: {
      imgAttributes: {
        loading: "lazy",
        decoding: "async",
        sizes: "(min-width: 60em) 56em, 100vw",
      },
    },
  });

  eleventyConfig.addPassthroughCopy("src/assets");

  // The background-pattern list (src/_data/patterns.js) is read from the patterns folder, so
  // a pattern deleted there has to leave the built site too. Eleventy neither rebuilds when a
  // file is deleted nor removes its copy, so: clear the copies before each build, and while
  // `npm start` is running, nudge a rebuild whenever the folder's contents change.
  eleventyConfig.on("eleventy.before", ({ dir }) => {
    fs.rmSync(path.join(dir.output, "assets/patterns"), { recursive: true, force: true });
  });
  if (process.env.ELEVENTY_RUN_MODE === "serve" && !globalThis.patternFolderWatcher) {
    let timer;
    globalThis.patternFolderWatcher = fs.watch("src/assets/patterns", () => {
      clearTimeout(timer);
      timer = setTimeout(() => fs.utimesSync("src/_data/patterns.js", new Date(), new Date()), 300);
    });
  }
  eleventyConfig.addPassthroughCopy("src/CNAME");
  // The in-browser PatternTrove (src/patterntrove/): its compiled engine, which comes from
  // the LayerGroups repository's Web/publish.sh, and the pattern it opens with.
  eleventyConfig.addPassthroughCopy("src/patterntrove/engine");
  eleventyConfig.addPassthroughCopy("src/patterntrove/start.volume");
  eleventyConfig.addPassthroughCopy("src/**/*.pdf");
  // Videos and their poster frames are copied as they are, next to the page,
  // except for draft projects in the real build.
  const media = [
    ...fs.globSync("src/work/*/*.mp4"),
    ...fs.globSync("src/work/*/*-poster.jpg"),
  ];
  for (const file of media) {
    const page = path.join(path.dirname(file), "index.md");
    const isDraft =
      fs.existsSync(page) && /^draft:\s*true\s*$/m.test(fs.readFileSync(page, "utf8"));
    if (isDraft && process.env.ELEVENTY_RUN_MODE === "build") continue;
    eleventyConfig.addPassthroughCopy(file);
  }

  // All projects: lowest `order` first, then newest first, then by title.
  eleventyConfig.addCollection("work", (collectionApi) =>
    collectionApi.getFilteredByGlob("src/work/*/index.md").sort((a, b) => {
      const orderA = a.data.order ?? Infinity;
      const orderB = b.data.order ?? Infinity;
      if (orderA !== orderB) return orderA - orderB;
      const yearA = parseInt(a.data.year, 10) || 0;
      const yearB = parseInt(b.data.year, 10) || 0;
      if (yearA !== yearB) return yearB - yearA;
      return String(a.data.title).localeCompare(String(b.data.title));
    }),
  );

  eleventyConfig.addFilter("inCategory", (projects, slug) =>
    projects.filter((project) => (project.data.categories || []).includes(slug)),
  );

  eleventyConfig.addShortcode("year", () => String(new Date().getFullYear()));

  return {
    dir: { input: "src", output: "_site" },
    markdownTemplateEngine: "njk",
    htmlTemplateEngine: "njk",
  };
}
