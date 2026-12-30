# 42. The original is as selectable as the file

Date: 2026-12-03 - Status: accepted

## Context

The comparison after a try (ADR 36) showed the original page as a picture and only the searchable
result with pdf.js's text layer, under the captions "Original" and "Searchable - select, copy or find
its text". It assumed originals are image-only scans. Many are not: a scanner's own OCR often left a
hidden text layer, usually wrong, and born-digital pages have real text. Shown as a picture, every
original looked as if it had no text at all, and the captions side by side said so. That misstates
the visitor's file, and hides the comparison that matters most: the old text against the new.

## Decision

- **Both sides get pdf.js's text layer.** The original's comes from the preview's own pdf.js copy
  (`renderTextLayer` on the preview, the same `textLayer()` the result uses), so each side is exactly
  as selectable, copyable and findable as that PDF is in a pdf.js reader: nothing on a pure scan, the
  old hidden text on a badly OCR'd one, the real text on a digital page.
- **"Show text" shows both,** so the old and new words can be compared where they sit. A side with
  text fades its scan behind the words; a side without any keeps its scan in view, as there is
  nothing to read over it.
- **A page without text says so:** its caption reads "Original - no text to select", so an
  unselectable side is a fact about the file, not a limit of the view.
- **And says it again where someone tries** (since 2026-12-30). The caption is easy to miss, and dragging
  over an image does nothing, which looks broken. Pressing the mouse on such a page, tapping it or resting
  a finger on it shows "This page is only an image, so there is no text to select here." at that height
  for four seconds. Scrolling with a finger doesn't. It is hidden from screen readers, which have the caption.

## Consequences

- The browser's find matches words on both sides, including an old layer's misreadings: accurate to
  the file, and a reason to convert.
- Each page shown reads and lays out the original's text too: tens of milliseconds on a scan,
  longer on a dense digital page, as pdf.js measures every run of text. The preview's `close()` now
  also clears pdf.js's text-measuring canvases.
- Each side's text is scaled from its own page's size, so neither waits for the other.
- The original's text is what pdf.js extracts, as in Firefox's viewer. Form field values are not
  part of it, as they are not read either (ADR 26).
- `PageImages` is renamed `PageViews`: both the preview and a result offer images and text.
