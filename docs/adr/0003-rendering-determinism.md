# 3. OCR output depends on the browser's rasteriser; pin it for benchmarks

Date: 2026-11-27 - Status: accepted

## Context

The same build and code, run on the same 1,244-page scanned journal, produced different OCR text in
Playwright's headless Chromium (software rasterisation) and in a GPU-backed Chromium: only 2 of 1,244
pages were byte-identical. Old and new code in the _same_ browser were byte-identical (10-page parity
check), so the difference comes from how each browser scales and smooths the scanned images (JPEG 2000 /
JBIG2) when pdf.js draws them, which shifts OCR on noisy regions such as logos and stamps.

Overall quality did not change: well-formed registration numbers 4,991 vs 4,991; emails 8,615 vs 8,590;
12-digit references 5,741 vs 5,746; dictionary-word rate 61.0% vs 61.0%.

## Decision

Accuracy benchmarks (M2) run in one pinned Playwright Chromium build only, and compare against a stored
baseline produced in that same build. Parity checks between code versions always use the same browser.

## Consequences

Users on different browsers can get slightly different text on very noisy regions; this is expected and
does not affect accuracy measurably. A future option is rendering through pdf.js's own image decoding at a
fixed scale (no browser smoothing) if exact cross-browser reproducibility becomes a requirement. (Since
ADR 38, a scan is drawn at its own resolution, pixel for pixel, so most scans are no longer scaled or
smoothed at all.)

The same pinned build also renders differently per operating system: Linux CI scored 0.1-0.6 points
higher CER than macOS on several quick-set categories. The regression gate therefore keeps one baseline
per operating system (`tools/bench/baseline-<set>-<platform>.json`, see BENCHMARK.md).
