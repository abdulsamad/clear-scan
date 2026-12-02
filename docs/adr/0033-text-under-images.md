# 33. Text under an opaque full-page image is old hidden text too

Date: 2026-12-01 - Status: accepted

## Context

Some scanners hide their OCR text not with render mode 3 but by drawing it first, in an ordinary render
mode, and then painting the scan over it. Nobody sees that text, but viewers search and copy it, so it
survived next to the new layer.

## Decision

On a read page, visible text the page's own content draws before an image that hides the whole page
is removed like render-mode-3 text, through the same removal and fail-safe (ADR 15):
`stripInvisibleText` takes an optional `covers` callback and `cleanPage` an optional page area, which
`graftLayer` passes (the area pdf.js renders, ADR 21). A draw hides the page only when all of these hold:

- it is an image XObject without a soft mask, colour-key or stencil mask (/SMask, /Mask, /ImageMask,
  /SMaskInData) and without optional content (/OC);
- its colour space paints every sample: a device, CIE-based or ICC one, an indexed one on such a base,
  or JPEG 2000's own. Separation and DeviceN images don't count (their /None colorant paints nothing),
  nor do images whose colour space is named in the resources;
- nothing in effect at the draw could make it partly transparent or partly hidden: no `gs` (its alpha,
  soft mask or blend mode aren't followed), no clip (`W`, or text in render modes 4-7, which clips at
  `ET`), no optional-content marked content;
- every corner of the page area lies inside the unit square the image is painted into, through the
  current transformation matrix (so a turned image counts too).

Only text filled or stroked (render modes 0-2) before that draw goes. Text in forms, text drawn after
the image, and clip-mode text are left alone.

## Consequences

- The common "image over text" OCR layout is cleaned without changing how the page looks.
- Some covered text stays: under an image with a mask or a spot colour, after a `gs`, inside a form,
  or under several images that only together cover the page. Each is a case where "covered" can't be proven cheaply.
- Tests: `packages/core/test/strip-covered.test.ts`.
