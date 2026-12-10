# nikputnam.com

Personal site, built with [Eleventy](https://www.11ty.dev/) and deployed to GitHub Pages.

## Working on the site

```sh
npm install      # once
npm start        # preview at http://localhost:8081, reloads as you edit
npm run build    # build the site into _site/ exactly as it will be published
```

Pushing to `main` publishes the site (see `.github/workflows/deploy.yml`).

## Where things live

| What | File |
| --- | --- |
| Name, tagline, email, links | `src/_data/site.json` |
| Statement, bio, selected exhibitions | `src/about.md` |
| Work categories | `src/_data/categories.json` |
| Projects | `src/work/<project-name>/index.md` |
| Styles | `src/assets/css/style.css` |
| Page templates | `src/_includes/` |
| Background pattern | `src/assets/js/pattern-bg.js`, `src/assets/patterns/` |
| PatternTrove in the browser | `src/patterntrove/`, `src/assets/js/patterntrove.js` (see below) |

## Adding a project

1. Make a folder in `src/work/`. Its name becomes the address:
   `src/work/tea-bowls/` is published at `nikputnam.com/work/tea-bowls/`.
2. Put the photos in that folder at full size. They are resized automatically.
3. Add an `index.md` in the folder:

```md
---
title: "Tea bowls"
year: 2026
categories: [functional]        # any of: functional, sculpture, software, machines
materials: "Stoneware, ash glaze"
dimensions: "8 × 12 × 12 cm"
cover: bowls-01.jpg             # square-cropped thumbnail on the work page
coverAlt: "Three tea bowls on a shelf"
images:
  - src: bowls-01.jpg
    alt: "Three tea bowls on a shelf"
    caption: "Optional caption"
  - src: bowls-02.jpg
    alt: "Detail of the glaze surface"
links:                          # optional
  - label: Source code
    url: https://github.com/…
order: 1                        # optional; lower numbers come first
draft: true                     # optional; see below
---

A paragraph or two about the project.
```

Only `title`, `year` and `categories` are needed; leave out anything that doesn't apply.

`coverPosition: "50% 100%"` (optional) shifts which part of the cover photo the square
thumbnail shows: the two numbers are left-to-right and top-to-bottom.

For a longer project, replace `images` with `sections` to group photos under headings.
`columns` puts a group's photos side by side on wide screens:

```yaml
sections:
  - heading: "Mechanism"
    text: "Optional sentence introducing the group."
    columns: 2
    images:
      - src: mechanism-01.jpg
        alt: "Close-up of the joint"
        caption: "Optional caption"
```

A video goes in the same lists as photos. Convert it to `.mp4` first, save one frame
as a `-poster.jpg` file to show before it plays, and put both in the project folder:

```yaml
images:
  - video: clip.mp4
    poster: clip-poster.jpg
    alt: "What the video shows"
    caption: "Optional caption"
```

For a large set of small images (pattern samples, test tiles), use `tiles: true` in place
of `columns` to show them as a dense mosaic.

Projects are listed by their `order` number, lowest first. The existing ones are numbered in tens (10, 20, 30…) so a project can be moved or slotted in between without renumbering the rest. A project with no `order` goes after all the numbered ones, newest first.

## Drafts

A project with `draft: true` appears in `npm start` but is left out of the published site.
The four `example-*` projects are drafts; delete them once real projects are in.

## The background pattern

Every page has a pattern behind it that morphs around the pointer, the way PatternTrove's
long-press view does. It is drawn by `src/assets/js/pattern-bg.js` on the
`<canvas class="pattern-bg">` in `src/_includes/layouts/base.njk`. The canvas is two screens
tall and scrolls with the page like any other element, so it keeps step with the text on phones;
the script moves it along as you scroll.

- **Colours**: `--pattern` (the shapes) and `--paper` (the ground) in `style.css`.
- **Which patterns**: each page load picks one at random from the files in
  `src/assets/patterns/`. Delete a file to drop it from the rotation. To add one, save a
  pattern from PatternTrove, then in the LayerGroups package run
  `swift run webpattern saved.json -o NAME.json` and put the result in that folder.
- **Looking through them**: while running `npm start`, `/patterns/` shows every pattern in
  the rotation with its name (the page is a draft, so it is not published). Click patterns there
  to mark them, and it writes the `rm` command that removes them. Adding
  `?pattern=NAME` to any page's address shows that pattern there.
- **Options** on the canvas: `data-scale` (CSS pixels per pattern unit, default 1),
  `data-radius` (reach of the effect in CSS pixels, default 200), and `data-ambient`
  (`touch`, the default: a slow wandering bloom on devices that cannot hover; `always`; `never`).

With a mouse the bloom follows the cursor and fades when it rests. On a touch screen it sits
under the finger, also while scrolling, and fades after the finger lifts. Visitors who ask for
reduced motion get the still pattern, and browsers without WebGL 2 get the plain background.

## PatternTrove in the browser

`nikputnam.com/patterntrove/` generates patterns in the visitor's browser.

- The page is `src/patterntrove/index.njk` and its script `src/assets/js/patterntrove.js`.
  Change them and push, like any other page.
- `src/patterntrove/engine/` is the pattern generator, compiled from the LayerGroups
  repository. Don't edit it here. To update it, run `Web/publish.sh` in LayerGroups, which
  rebuilds it and copies it in; then commit and push this repository.
  `engine/version.json` records the LayerGroups commit it was built from.
  How the engine is built and what it accepts is described in `Web/README.md` there.
- `src/patterntrove/start.volume` is the pattern the page opens with. To change it, open
  `/patterntrove/?save`, find a pattern you like, press "Download as start.volume" and
  put the file there.
- `/patterntrove/?debug` shows what the generator and bakers are doing.
