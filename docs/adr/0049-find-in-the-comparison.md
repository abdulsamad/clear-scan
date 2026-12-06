# 49. Find text on both sides of the comparison

Date: 2026-12-06 - Status: accepted

## Context

The comparison (ADR 36, 42-44) shows each page as scanned beside the searchable result, both with
pdf.js's text layer. Being found is the point of converting, yet the only way to try it there was the
browser's own find: it covers the page on screen only, counts both sides and the dialog's own words
together, and can't say which side has the word, or which other pages do. A visitor checking whether
"invoice 2041" can be found after converting had to step through the pages one by one.

## Decision

- **One find box for both sides,** in the dialog's header, always there (`type="search"`, labelled
  "Find a word on both sides"). Below 1121 px wide it takes its own row under the title. Beside it,
  the page's score keeps to one line and is cut short if need be (its whole text is its title):
  wrapping, it came and went with each page's score and moved the pages with it. It isn't focused when
  the dialog opens: Next keeps that (ADR 36), as stepping through pages comes first, and with a single
  page Close takes it, as before, rather than the box (which would open a phone's keyboard). Ctrl+F
  and Cmd+F stay the browser's.
- **Each side counts its matches on the page shown,** beside its caption: "3 matches", "No matches",
  or "No text" for a side with no text at all. A pure scan can't be searched, which is not the same as
  not having the word, and that difference is what the comparison is for. The counts and the status
  have space kept for them, with tabular figures, so nothing moves while typing.
- **Matches are marked where they are** with the CSS Custom Highlight API: ranges over the text
  layer's own text nodes, with no element added. pdf.js sizes each run of text to its place on the page,
  and wrapping words in marks would change that and break selection. The layer is transparent, so the
  mark shows over the scan with "Show text" off as well as on. It is a highlighter's yellow
  (`--find-mark`, light enough for the scan's ink to read through) with an amber line under it
  (`--find-line`, 4.6:1 against the paper), the same in both themes as the paper is always light, and
  unlike a selection's blue. In forced colours it is the system's Mark colour. One highlight,
  `compare-find`, is in the page's registry while a comparison is open, and taken out when it closes.
- **Every page is searched.** The status beside the box says "5 pages with a match", or "2 of 5 pages
  with a match" when the page shown is one of them ("tried pages" after a try, as each tried page is a
  step). Two arrow buttons, and Enter and Shift+Enter in the box, go to the next or previous page with
  a match on either side; the first match there is scrolled into view at once, with no smooth
  scrolling, as for any keyboard action (ADR 39). An arrow with nowhere to go is disabled, and a
  focused one that becomes disabled hands focus on, as Previous and Next do: to the other arrow, else
  to the box when pressed from the keyboard, or to the page buttons when tapped, as the box would open
  a phone's keyboard over the page just found.
- **Pages not on screen are read in the background** with core's new `PageViews.readText()`:
  `getTextContent` with the same options as `textLayer()`, joined as the layer's text nodes are, with
  a line break where the layer has a `<br>`. Tests check that the layer's text is exactly that, on a
  converted scan and on a digital page, so a page's count is the same before and after it is shown.
  Reading starts at the first query (a visitor who doesn't search reads nothing), from the page shown
  onwards, one page at a time with both sides together. Each page waits until the pair on screen is
  drawn and its text laid out, and yields between pages, so drawing and typing never wait behind it.
  Each page is folded (find.ts) for the query in that loop too, never in a key's handler: a first
  query with an accent needs every page with accents folded again with them kept, which took about
  100 ms at once for 600 dense pages; the loop does it in 8 ms slices, while the status says
  "Searching...".
  Meanwhile the status says "Searching... 40 of 300 pages". What is read is kept for the life of the
  comparison, so later queries are counted at once; reading stops when the dialog closes or the box
  is emptied, and goes on from there next time.
- **The matching rules are in one pure module,** `find.ts`, used for the page shown (with a map from
  the folded text back to each text node and offset, so a match can span runs of text) and for the
  pages read in the background:
  - Case is ignored and text is compared in NFKC: ligatures, full-width and half-width forms match
    their plain forms. Final sigma and "ss" for "ß" are folded too.
  - Runs of whitespace, line breaks included, count as one space, so a phrase is found across OCR's
    runs (each word and each space between is its own run) and across lines. Format characters (soft
    hyphens, zero-width spaces, direction marks, the byte order mark), variation selectors and the
    Arabic tatweel are ignored.
  - Whitespace beside a Chinese or Japanese character is dropped. pdf.js lists vertical Japanese a
    character per line (checked on this pipeline's output), and OCR may space horizontal characters;
    a reader sees one word either way. Korean keeps its spaces, which separate words.
  - Accents are ignored unless the query has some, as browsers' find does by default: "resume" finds
    "résumé", and "résumé" finds only itself. This covers the general combining marks (Latin, Greek,
    Cyrillic and others), Hebrew points and Arabic vowel signs. The marks that make up Indic, Thai or
    Japanese letters (vowel signs, viramas, nuktas, dakuten) always count: there they are part of the
    letter, and ignoring them would make "कि" find "क" and "が" find "か". A match never ends before a
    mark that continues its last letter.
  - pdf.js lists right-to-left words as they stand on the page, from left to right (ADR 30; checked
    on this pipeline's Hebrew and Arabic output, Arabic with empty line ends between words). A phrase
    with right-to-left letters is also looked for with its words in that order, left-to-right runs
    such as numbers kept as they are.
  - Matches don't overlap, as in a browser's find: "aa" is found once in "aaa".
- **Keyboard:** in the box, the arrow keys move the caret (the dialog's page keys leave it alone).
  Esc in a box with text clears it and keeps the dialog open; in an empty box it closes the dialog as
  before, with its exit. Enter and Esc are left alone while an input method is composing.
- **Read out politely:** the visible status is hidden from screen readers; a `role="status"` region
  says "Page 4: original no text, searchable 2 matches. 2 of 3 pages with a match." once typing has
  paused for half a second, not on every key. While pages are read it says "Searching" for the
  status, and the same text asked for again keeps its wait, so it is still read out half a second
  after typing stops.
- **The query stays** from page to page, and while the same comparison is closed and opened again
  (after a try). After converting, a comparison is let go of when it closes (ADR 44), so it starts
  empty.

## Consequences

- Measured with the production build in headless Chromium on the development Mac (Apple silicon):
  - 30 converted scanned pages (no text on the original side): the first query counted every page in
    115-175 ms.
  - 300 converted pages with text on both sides (299 digital pages of 45 lines each): 630-865 ms for
    all 600 pages' text. No task took 50 ms or more, and a 1 ms timer never waited more than 13 ms
    meanwhile. A second query over the same pages is counted within its key's handler, in about 3 ms.
  - Each key: 1-4 ms to search and mark both sides of the page shown (the higher figures on dense
    digital pages), under 1 ms on a scanned page.
  - Letting a frame be drawn every 10 ms of reading made reading 300 pages take 3.1-3.4 s and made no
    frame shorter (headless frames are dominated by painting), so reading only yields between pages.
- Text is held as strings once read, plus a folded copy per query kind (with or without accents): a
  few MB for hundreds of dense pages, let go of with the comparison.
- A word broken by a hyphen at a line end ("docu-" then "ment") is not found as one word: the hyphen
  is a real character in the text. A reader's find has the same limit.
- Marks follow the text layer's boxes, which OCR places from its word boxes, so over a scan they can
  sit a little off the ink, as a selection does.
- Matching is exact after folding: no stemming, and no allowance for OCR misreadings ("qu1ck" is not
  "quick"); showing those is what the comparison is for. Case folding is the same for every language
  (no Turkish dotted and dotless i).
- Browsers without the Custom Highlight API (Chromium before 105, Safari before 17.2, Firefox
  before 140) still get the counts and the page stepping, without marks.
- `compare.ts` grew from 4.18 to 10.73 KB (1.95 to 4.93 KB gzipped) with `find.ts` and the find box.
  It is loaded with the review code, not at first load.
- Existing e2e tests name the dialog's "Previous" and "Next" buttons exactly now: Playwright's names
  match substrings, and "Next page with a match" contains "Next".
