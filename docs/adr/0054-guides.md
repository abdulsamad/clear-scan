# 54. Guides for searches people make

Date: 2026-12-10 - Status: accepted (since ADR 76 the guides carry a script that counts page views, and since 2027-01-01 the theme's, ADR 56)

## Context

After ADR 48 the site had one page, and a search engine could match it to little more than its title:
"make scanned PDFs searchable". People with the problems ClearScan solves search for them in their own
words: "fix bad OCR in PDF", "OCR Hindi PDF", a password-protected statement. A page that answers each of
those, and leads to the tool, is how those searches find it.

## Decision

- **Five static pages,** each with its own title, description and canonical link:
  - `/make-scanned-pdf-searchable/`: a how-to (steps, what changes in the file, accuracy). The home
    page's title already targets the same words, so this page answers the question people ask around
    them ("how do I", "what does it change") instead of repeating the home page.
  - `/fix-bad-ocr-pdf/`: the signs of a bad text layer, and how ClearScan replaces it.
  - `/ocr-hindi-pdf/`: the Hindi benchmark result, said to be measured on synthetic pages, and the other
    Indian languages, said to be unmeasured. No Urdu page: it reads one character in five wrong.
  - `/ocr-password-protected-pdf/`: ADR 53 for the person holding a statement, starting with how to tell
    whether it needs OCR at all (one made by software already has text).
  - `/remove-password-from-pdf/` (added 2027-01-02): ADR 82 for someone who knows the password and wants it
    gone, with what the copy loses and what can't be unlocked. It owns "remove" and "unlock", the guide above
    owns "OCR", and each links to the other. It says when the tool works offline and when it doesn't (ADR 46).
- **No script on these pages.** They are text and links, so they load fast, work without JavaScript and
  give the CSP nothing to allow. Each leads to the tool with a link, not a copy of it: the tool's page
  holds the whole app, and the service worker (ADR 46) assumes it is the one page.
- **Plain Vite, not Astro.** Vite already builds more than one page here (the 404 page, ADR 48), with the
  brand placeholders, the sitemap, the CSP and the dist check around it. Astro would add a second build,
  a second dev server and a merged output for one deploy, for what it mainly offers here: shared layouts.
  Those are a few lines in `vite/pages.ts`. Astro is worth another look if the pages grow into dozens
  (one per language) or a blog.
- **Each page's file is its address:** `apps/web/<slug>/index.html`, as Vite builds pages, so no
  rewriting maps one to the other in dev or in the build.
- **One list of pages,** `PAGES` in `apps/web/vite/pages.ts`: the build's inputs, the sitemap (now every
  page, still without `<lastmod>`) and `scripts/check-dist.ts`, which fails if a page is missing, doesn't
  name itself as canonical, or carries a robots tag.
- **Shared parts** in `apps/web/partials/` (`head`, `social`, `topbar`, `footer`), put in place by a
  `<!-- partial:name -->` line before the brand placeholders are filled. The home page and the 404 page use
  them too, which also ends the copy of the wordmark between them. The `social` part takes the page's own
  title, description and address (`%PAGE_TITLE%`, `%PAGE_DESCRIPTION%`, `%PAGE_PATH%`), so a page's
  canonical link and `og:` tags can't name another page, as they could if each page carried a copy.
  `og:type` is `website` throughout.
- **The footer links every page** from every page, the home page included, and marks the current one
  (`aria-current="page"`): that is how search engines find the guides, and how a reader moves between
  them. Its labels are short enough to sit on one line on a laptop.
- **No structured data on the guides.** Google stopped showing HowTo results in 2023, and the pages are
  not news articles; the home page keeps its `WebApplication` (ADR 48).
- **Facts come from the repository.** As for the Questions section (ADR 48), every claim about ClearScan
  matches README.md, BENCHMARK.md or an ADR, and makes no new one. Measured
  figures are filled in from the benchmark's results at build time (ADR 80, which replaced a test that
  compared them with BENCHMARK.md). The pages give the date of the run.
- **`/?lang=hin,eng` opens the tool with those languages** (the Hindi guide's button), for that visit
  only: they aren't saved, and the address drops them once read, so a reload or a later visit gets the
  visitor's own choice back; confirming them in the picker (Done) saves them, as any choice there. Only
  languages the site hosts are taken: any other would be downloaded from jsDelivr as the page loads,
  before the visitor had seen the picker say so. Repeats are removed and at most 4 kept
  (`linkedLanguages`, `apps/web/src/languages.ts`). The canonical link stays `/`, and the service worker
  answers `/?lang=...` offline like `/`.
- **Leaving the tool with a converted file not yet taken asks first.** The footer puts these links below
  the results, and leaving drops the converted files: their pages stay saved for resuming (ADRs 4 and 47), but
  the file has to be added again, and a password-protected one isn't saved at all (ADR 53). So the
  browser's "Leave site?" prompt now also shows while a finished file has had nothing downloaded or saved
  (its own links, the ZIP or a folder save), as it already did while converting or saving.
- **Styles:** `src/styles/guide.css` imports the site's three sheets and sets text for reading (16 px,
  line height 1.6, numbered steps on glass, tables that scroll sideways on a phone rather than squeeze).

## Considered

- **The tool on every page,** under each guide's own introduction: no click to reach it, but each page
  would carry the whole app, and the service worker, the offline page and the queue all assume one page.
- **Astro:** see above.
- **A comparison with named tools** (iLovePDF, Smallpdf, Adobe Acrobat online, PDF24, Sejda, Google Drive,
  OCRmyPDF): drafted on 2026-12-10, every claim from the tool's own pages, then held back. Its claims
  about other companies' terms go stale and would need rechecking, two of those tools already contradict
  themselves across their own pages, and a new site is unlikely to rank for "X alternative" searches
  soon. The guides already say the file stays on your computer. Worth another look once search data
  shows people arriving with comparison searches, or readers keep asking about other tools; recheck
  every claim then.
- **`FAQPage` markup:** earns nothing outside government and health sites since 2023 (ADR 48).

## Consequences

- The pages repeat product facts. The AGENTS.md checklist row for README facts now names the guides too,
  and benchmark figures can't drift (ADR 80).
- The guides work online only: the service worker answers navigations to `/` alone. Their stylesheet is
  under `/assets/`, so it is precached with the rest (7 KB compressed). The installed app, which works
  offline, hides the footer's guide links (`display-mode: standalone`), so it never leads to an error page.
- A reload after converting, without downloading, now asks before leaving.
- The home page grows by the footer's links (about 0.4 KB); its head says what it said before, and its
  wordmark is now marked as the current page.
- Tests: `apps/web/vite/pages.test.ts` (parts, pages, figures), `apps/web/vite/seo.test.ts` (sitemap),
  `apps/web/test/languages.test.ts` (`?lang=`), `e2e/guides.spec.ts` (each page under the production CSP,
  every internal link opens the page it names, the sitemap, the Hindi button).
