# 6. Automatic deskew (Tesseract rotateAuto) - DEFER, to revisit

Date: 2026-11-27 - Status: deferred - Spike: `tools/spikes/skew.spike.ts`

## Measured

Synthetic 300 dpi pages with light noise, 3 pages per angle. Character error rate:

| Tilt  | Without | With rotateAuto | Detected angle |
| ----- | ------- | --------------- | -------------- |
| 0 deg | 0.55%   | 0.55%           | 0              |
| 1 deg | 0.66%   | 0.73%           | -1.0           |
| 2 deg | 0.80%   | 0.51%           | -2.0           |
| 3 deg | 1.09%   | 0.73%           | -3.0           |
| 5 deg | 2.55%   | 0.51%           | -5.0           |

Angle detection is exact (within 0.05 deg). The accuracy gain only clears 1 point at around 5 deg.

## Decision

Defer. The gain for typical scans (0-3 deg) is under 0.4 points, and using it means re-positioning the
text layer, because Tesseract builds the layer against the straightened image. Revisit once the M2
benchmark has a skewed-scan category; a gated version (only when the detected tilt is 3 deg or more)
is the likely shape.

## Update (same day): revisit

This spike ran while the pipeline used Tesseract's single-block mode (PSM 6). After switching to automatic
layout (PSM 3, ADR 10), the benchmark's \`skewed\` category (up to 3 deg) has a 19.8% character error rate
against 2-5% elsewhere, so deskew is now likely worth its cost. Re-measure with the benchmark before deciding.
