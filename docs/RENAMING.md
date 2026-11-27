# Renaming the project

The product name and links live in one file: [`brand.json`](../brand.json).
The page title, header, footer, meta tags and source links all read from it, so changing
`brand.json` and rebuilding renames everything the site shows.

Colours, radii and motion live in [`apps/web/src/styles/tokens.css`](../apps/web/src/styles/tokens.css).

Storage keys (the OCR model cache in IndexedDB, and later saved page results) use neutral names
like `tessdata_fast-4.1.0`, never the product name, so a rename never orphans data users already have.

## What a rename can't reach automatically

- The GitHub repository name (Settings -> Rename; GitHub redirects old URLs)
- The Cloudflare Pages project name and its `*.pages.dev` address, or the custom domain
- `README.md`, `CONTRIBUTING.md` and this file (prose)
- The workspace package scope `@clearscan/*` in `package.json` files (internal only, safe to keep)
