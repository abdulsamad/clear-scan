# 72. The comparison is laid out as an inspector

Date: 2026-12-31 - Status: accepted - Changes the look of ADR 36, 49, 66, 67 and 68, and some of ADR 36's limits

## Context

The comparison had grown a find box, zoom and doubtful words, all in one header and one footer line, and said
neither which file it showed nor let one do anything with it. The maintainer supplied a design for it, for wide
screens and for phones.

## Decision

- **One bar over the pages and one under them, on a wide screen** (from 1024 pixels). A first version had three, with
  every control in sight; the maintainer's second design gives that height to the pages, about 85% of the window. On
  top are the file, the find box and "Overlays"; at the bottom paging, up to six pages nearby as
  numbered pictures, the zoom in the middle and the next step (other pages to try, the whole file) at the end. Glossy surfaces (ADR 39) in
  light and dark, by the visitor's theme.
- **"Overlays" is a menu** of switches for what to show over the page, with the page's figures under them. It is a
  `popover`, so Esc or a click outside closes it and not the dialog, and it is tinted while something in it is on. The
  doubtful words' arrows can't be in it, as it covers the page: they float over the foot of the page, as on a phone.
- **Each side's name and matches are on its page,** in the corner, where they take no height. Over a zoomed page they
  fade while the pointer is there, to show the words under them.
- **Close stands apart there:** past a line, without a button's face until pointed at, so it isn't pressed for a tool.
- **How the page read is on the page too,** in the searchable side's other corner. Beside the file's name it looked like
  the whole file's score. Its count of doubtful words is a button that marks them.
- **Ctrl+F (Cmd+F on a Mac) goes to the find box,** as in PDF readers: the browser's own find sees only the page shown.
  Pressed again there, it is the browser's.
- **Any page at once,** by typing its number over the one shown, between the arrows and at every size. It counts the
  file's own pages. It was a phone's only, beside a `<select>` on wider screens: finding page 214 in a menu of 300
  was slow, and two ways to do one thing.
- **The pictures** are numbered, as a try's pages need not follow each other. They are drawn after the page shown and only when on screen, so a file of
  hundreds of pages opens as fast as before (ADR 36 drew only the page shown).
- **Zoom says its size and has a button to undo it.** One button used to do both, and looked like a figure. It
  says "Fit width", which is what it does.
  On a wide screen it is an icon with that as its tooltip, there only while zoomed, as on a phone.
- **Text boxes** outline each run of the text layer. A run is mostly a word, at times two.
- **Text selected with a mouse** gets a small toolbar: copy it, or find it in the file. Not with a finger, as a
  phone shows its own menu there, which can't be turned off.
- **Export searchable PDF,** as on the file's card. A try has none, as it isn't the file.
- **The original is labelled just that.** ADR 42's "no text to select" read as if the image had no text, and a
  claim about someone's own file can be wrong. A tap or drag on a page without text points to the searchable
  side.
- **A try is shown on its card as a converted file is:** the chart, the chosen page and its text (ADR 59), under
  the pages' own numbers. The sample PDF is no longer offered: it could be taken for the result, and the
  comparison shows what it was for.
- **A try leads on from where it is judged.** Its comparison was a dead end: "Page 2 of 6" beside "1 of 3", and
  Close. It now says "1 of 3 tried" and has both next steps, "Try different pages" and, in the export's place,
  "Convert all 6 pages". A phone has the first in the line above the page, where the footer has no room.
- **The card shows the pages to pick or the last try, never both** (`review.ts`). "Try 3 pages" stayed there after
  the try and offered the same one again. "Try different pages" fills in pages not tried yet, from the middle of
  the longest stretches between those that were. The last try is kept until another has a result, so a cancelled
  or failed one loses nothing ("Back to results"); until then two results are open, each a few pages. A change
  of settings still drops it, and leaves the same pages filled in, to see the difference.
- **The whole find box is the field.** A click past the text, on the status or, while it is empty, on its arrows
  puts the caret in it.
- **A page still being drawn shows lines of text to come,** and so does its picture: before, an empty box could be
  taken for an empty page. The words' tints and marks wait for the page.
- **Changing pages with a mouse or a finger fades** from what was on screen (a picture of it, over the new pages),
  and the doubtful words' arrows and count, there only while the words are marked, fade in and out. From the keyboard pages still change at once (ADR 39).
- **What to show over the page is a row of checkboxes the size of buttons,** drawn by us, as the browsers' own
  differ. While the doubtful words are marked, their count and arrows are part of that control. Its room is kept
  while off, so the checkbox stays under the pointer.
- **Everything over the page starts off,** as before: text, boxes and doubtful words.
- **Small screens have everything a wide one has,** in other places. `compare.ts` moves the parts, so the Tab key
  follows what is seen, at the same widths as the style sheet.
  - A tablet held upright (under 1024 pixels) keeps the three bars, with the options as checkboxes, the options and
    the find box on lines of their own and the export on top. The pictures go only under 720.
  - A phone, upright or on its side, keeps in view what is used all the time (the side, paging, the export by the
    thumb) with room around it, and puts the rest one tap away. A first version had every control on screen and
    was crowded. What to show over the page and the zoom are in a sheet that comes up over the page's foot, without
    covering the page, so what it changes shows at once; its button has a dot while something in it is on. It is a
    `popover`, so a tap outside or Esc closes it. The find box waits behind a button and is emptied when that
    closes it, as Close, Esc and the phone's Back do there: with the box open they put it away and leave the
    comparison open. It is glass over the top of the page, so opening it moves nothing, and it grows out of its button
    and goes back into it; from the keyboard at once (ADR 39).
  - There, how the page read comes above the page and scrolls away with it: the same pill as a wide screen has on the
    page, the score and then its doubtful words, which marks them. It has their share too ("23 doubtful (6%)"), as
    the line of figures below it is gone from a phone. That line's height went over the sheet, so more of the page
    behind shows. The switch says how many
    matches each side has, in place of the captions. The doubtful words' arrows and Fit width float over the page,
    only while the words are marked or the page is zoomed. Away from their checkbox the arrows say "Doubtful words"
    over the count: "5 of 23" alone told nobody what it counted.
  - Its page number is in the footer only. Above it stood "Page 2
    of 6" beside "1 of 3" below, two numbers for one page. A page that can't be shown (not tried, or not one of the
    pages to check) is said in a note, with the ones that can.
- **A finger's swipe turns the page** while it fits its width. The page follows the finger and gives less at the
  first and last page. Not from the screen's edge, which is the phone's own gesture, and not while text is selected.
- **Upright on a phone the comparison is a sheet that a finger can pull down to close** (`pull.ts`). It slid up from
  the bottom already, but filled the screen, so nothing said so: now the page shows over its rounded top, with a bar
  to pull. It is pulled by its top or the switch, or by a page scrolled to its own top, as phones' sheets are. It
  follows the finger; let go, it closes from 30% down or with a flick, and otherwise goes back up. Nothing is lost by
  closing: it opens again on the same page. On its side a phone has no height to spare, and keeps the full screen.
  Its sheet of view options closes the same way, and lists them as the home page's settings are (ADR 61).
- **For fingers everything is 44 pixels to press,** here and on the rest of the site. The one exception: on a narrow
  phone the page arrows give up to 8 pixels of their width to a long file's page number, before "of 350" goes.
- **The page behind a dialog can't scroll and has no scrollbar** (`openModal` in `dialog.ts`): beside the dialog's
  own there were two. The room it took is kept, so the page doesn't move sideways.

## Left out of the design

- **Suggested corrections and "Fix".** Tesseract says how sure it is of a word, not what else it could be. A
  suggestion would need a dictionary per language and be wrong for names; changing the text needs the PDF made
  again. The label says what was read and how sure.
- **Translate.** It would send the text to a service (invariant 1).
- **Copy all text.** The text file has it, so it is gone from the file's card too (ADR 59).
- **A slider, and "Text overlay" as a view.** Both pages are the same image, so wiping one over the other shows
  nothing (ADR 66), and "Show text" is the overlay already.
- **Going from match to match.** The arrows go from page to page with a match, as in ADR 49, and all the matches
  on a page are marked at once.

## Consequences

- The dialog's owner passes the file's name and the buttons that end the footer.
- Tests: `e2e/check-and-download.spec.ts`, `apps/web/test/wording.test.ts`.
