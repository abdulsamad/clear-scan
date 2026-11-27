# 10. Use Tesseract's automatic page layout (PSM 3), like the command line

Date: 2026-11-27 - Status: accepted - Found by the M2 benchmark

## Context

Tesseract's library API defaults `tessedit_pageseg_mode` to 6 ("a single uniform block of text"). The
`tesseract` command line - and therefore `ocrmypdf` - sets 3 (fully automatic layout analysis).
Tesseract.js never changes the library default, so every page was read as one block.

The first benchmark run exposed it. Same images, same model, quick set:

| Category    | PSM 6 (before) | PSM 3 (after) | Native CLI |
| ----------- | -------------- | ------------- | ---------- |
| scan-200    | 11.25%         | 2.86%         | 2.76%      |
| lowres-150  | 13.92%         | 4.98%         | 4.92%      |
| two-column  | 80.78%         | 2.39%         | 2.49%      |
| small-print | 7.59%          | 1.70%         | 1.72%      |
| rotated     | 9.19%          | 1.94%         | 1.85%      |
| skewed      | 8.68%          | 19.88%        | 16.51%     |

(character error rate; lower is better)

## Decision

Set `tessedit_pageseg_mode` to PSM 3 on every worker. ClearScan now matches the native CLI within
noise on every category except skewed pages.

## Consequences

Multi-column pages are read column by column instead of straight across. Skewed scans got worse:
single-block mode happened to tolerate tilted lines. That makes deskew (ADR 6) worth revisiting.
