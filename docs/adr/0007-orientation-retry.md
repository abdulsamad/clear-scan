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

## Implementation (2026-12-01)

Built as decided, in `recognize` (`packages/core/src/engine/tesseract.ts`):

- After the first reading (with deskew, ADR 6 and 16), a page with a mean confidence under 50 and at
  least 20 words is read text-only in all four quarter turns at about 150 dpi (a 300 dpi page is
  halved first). The turn with the highest confidence is read again in full (deskew included), and that
  reading is kept only if Tesseract trusts it more than the first. Upright pages pay nothing.
- The image is turned clockwise in memory (`turnImage` in `render.ts`); the page is never changed.
  Turning the image clockwise by T is exactly what the page renders as with T more `/Rotate`, so the
  layer is placed by the existing `/Rotate` placement with `/Rotate + rotation`, then turned back by
  `skew` as before. Results carry `rotation` (`PIPELINE_VERSION` 5).
- Measured end to end (`e2e/ocr.spec.ts`): pages whose text runs bottom to top or upside down are read
  turned; text running top to bottom Tesseract already reads itself (PSM 3 finds vertical lines), at
  95% confidence, so it is read as is. All three get their text over the words at the right angle.
- The summary counts pages read turned ("Sideways or upside down, read turned"), and a page's readout
  says "read sideways" or "read upside down".
- Pages of fewer than 20 words are tried too ([ADR 57](0057-faint-ink-short-turns.md),
  2026-12-24): a title page or a divider fed upside down kept its junk. Their turned reading is kept
  only if Tesseract trusts it at 50 or more, and a turn in which nothing is read no longer counts.
