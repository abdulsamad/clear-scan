# Renaming the project

The product name and links live in one file: [`brand.json`](../brand.json).
The page title, header, footer, meta tags and source links all read from it, so changing
`brand.json` and rebuilding renames everything the site shows.

`taglineMark` is the word of `tagline` that the home page's headline highlights; change the two together.

Colours, radii and motion live in [`apps/web/src/styles/tokens.css`](../apps/web/src/styles/tokens.css).

The sitemap, `robots.txt`, the page's structured data (JSON-LD) and the canonical and `og:` URLs are generated
from `brand.json` at build (`apps/web/vite/seo.ts`, `apps/web/vite/pages.ts`, `apps/web/partials/`), and the
404 page and the guides show the name from it, so a new `siteUrl` or `name` reaches all of them with a
rebuild. The page titles' wording, the Questions section in `apps/web/index.html` and the guides' text
(ADR 54) are plain text: check them if the product's purpose changes.

The favicons, app icons, web manifest and social preview card are generated from `brand.json` and the
logo glyph in [`scripts/brand-assets.ts`](../scripts/brand-assets.ts). After changing either, run
`pnpm brand:assets` and commit the files it writes to `apps/web/public/`. Then upload the new
`apps/web/public/social.png` in the GitHub repository's Settings -> Social preview (GitHub has no API
for it).

The README's app screenshots (`docs/media/app-{light,dark}.jpg`) show the product name too; refresh them
with `pnpm build && pnpm readme:screenshots`, which also keeps them current after UI changes. So do the phone
screenshots in the web manifest (`apps/web/public/screenshot-*.jpg`), made by the same command.

Storage keys (the OCR model cache in the Cache API, and saved page results in IndexedDB) use neutral names
like `tessdata_fast-<commit>` and `ocr-jobs`, never the product name, so a rename never orphans data users already have.

## What a rename can't reach automatically

- The GitHub repository name (Settings -> Rename; GitHub redirects old URLs)
- The Cloudflare Pages project name and its `*.pages.dev` address, or the custom domain
- `README.md` (prose, and the repository's address in its badges), `CONTRIBUTING.md` and this file (prose)
- The workspace package scope `@clearscan/*` in `package.json` files (internal only, safe to keep)
