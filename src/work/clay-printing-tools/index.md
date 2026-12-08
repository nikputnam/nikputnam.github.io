---
title: "Software utils for 3D printing"
order: 110
categories: [software]
cover: cover.jpg
coverAlt: "A clay vessel being 3D printed: a wavy-textured cylinder with six flared, petal-like branches rising from its rim, and the printer nozzle laying clay on one of them."
images:
  - src: cover.jpg
    alt: "A clay vessel being 3D printed on a plaster slab: a cylinder built from fine wavy coils, with six flared, petal-like branches rising from its rim. The printer's white nozzle is laying clay on one of the branches."
---

Small utilities written to solve specific problems that come up when 3D printing in clay.

### lutum-rewind

Rescues a print after the clay feed runs dry. When that happens the printer keeps moving but nothing comes out, and a layer or two is lost. The tool restarts the print from the point where the clay actually stopped, for LUTUM printers and others running the same control firmware. [Run it in your browser](https://nikputnam.com/lutum-rewind/) · [Source code](https://github.com/nikputnam/lutum-rewind)

### travel_slicer_web

A browser tool that reworks the printing instructions produced by PrusaSlicer so that a form with several branches is printed as continuous spirals, one branch at a time. It is based on [TRAvel Slicer](https://github.com/Hand-and-Machine/TRAvel_Slicer) by Jaime Gould, Camila Friedman-Gerlicz and Leah Buechley ([paper, 2024](https://doi.org/10.1145/3654777.3676349)) of the [Hand and Machine Lab](https://handandmachine.org/). [Run it in your browser](https://nikputnam.com/travel_slicer_web/) · [Source code](https://github.com/nikputnam/travel_slicer_web)

### weave-postprocessor

Produces woven toolpaths of constant thickness for clay printing. It is a re-implementation of [WeaveSlicer](https://github.com/Hand-and-Machine/WeaveSlicer-Grasshopper) by Camila Friedman-Gerlicz, Deanna Gelosi, Fiona Bell and Leah Buechley ([paper, 2024](https://doi.org/10.1145/3613904.3642622)), also from the Hand and Machine Lab, that works on the instructions produced by PrusaSlicer and does not need Rhino. It runs as a web app or as a PrusaSlicer script. [Run it in your browser](https://nikputnam.com/weave-postprocessor/) · [Source code](https://github.com/nikputnam/weave-postprocessor)
