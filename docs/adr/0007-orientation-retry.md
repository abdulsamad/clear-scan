# 7. Detect sideways and upside-down pages by low-confidence retry - GO

Date: 2026-11-27 - Status: accepted - Spike: `tools/spikes/orientation.spike.ts`

## Measured

- Synthetic pages rotated 0/90/180/270 (6 each): first-pass mean confidence 93-95 upright,
  33-41 when rotated. Retrying at 150 dpi in all four orientations and keeping the best picked the
  right orientation **24 of 24** times.
- 40 real upright pages spread across a 1,244-page scanned journal: confidence 60-93 (median 89).
  With a threshold of 50 (and at least 20 words), **0 of 40** would trigger a retry.
- Cost: about 3.5 s for the four 150 dpi passes (0.9 s for a normal 300 dpi pass).

## Decision

After the first pass, if mean confidence < 50 and the page has at least 20 words, re-run at 150 dpi in
the other orientations, pick the highest confidence, and re-recognise at 300 dpi in that orientation.
Place the resulting text layer rotated to match; never change the page's `/Rotate` or images.
Upright documents pay nothing; each sideways page costs about 4-5 s.

Tesseract's own orientation detection (OSD) was not used: it needs a 10.5 MB model and the larger
non-LSTM engine build.
