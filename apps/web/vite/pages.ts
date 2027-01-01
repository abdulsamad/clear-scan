// The site's pages (ADR 54) and the parts they share. Each page is `<path>index.html` under apps/web,
// so its file is where its address is. This list is the one source for the build's inputs, the
// sitemap (seo.ts) and the dist check (scripts/check-dist.ts).
//
// Shared parts live in apps/web/partials/ and are put in place by `<!-- partial:name -->`, before the
// brand placeholders are filled in, so a part may use them too.

import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { normalizePath, type Plugin } from 'vite';

/** Every page search engines should know, by address. The 404 page is not one of them. */
export const PAGES = [
  '/',
  '/make-scanned-pdf-searchable/',
  '/fix-bad-ocr-pdf/',
  '/ocr-hindi-pdf/',
  '/ocr-password-protected-pdf/',
  '/remove-password-from-pdf/',
] as const;

export type PagePath = (typeof PAGES)[number];

/** A page's file, relative to apps/web: `/ocr-hindi-pdf/` is `ocr-hindi-pdf/index.html`. */
export const pageFile = (path: string): string => `${path.slice(1)}index.html`;

/** A part's place: alone on its line, which gives its indent. */
const PARTIAL = /^([ \t]*)<!-- partial:([a-z-]+) -->$/gm;

/** What a part may take from its page: `%PAGE_TITLE%`, `%PAGE_DESCRIPTION%` and `%PAGE_PATH%`. */
function pageValues(html: string, path: string): Record<string, string | undefined> {
  return {
    PAGE_TITLE: /<title>([^<]*)<\/title>/.exec(html)?.[1]?.replaceAll('"', '&quot;'),
    PAGE_DESCRIPTION: /<meta\s+name="description"\s+content="([^"]*)"/.exec(html)?.[1],
    PAGE_PATH: path,
  };
}

/**
 * `html` with each `<!-- partial:name -->` replaced by `read(name)`, indented as the comment was. A part
 * may use the page's title, description and address (`path`), so its canonical link and social tags
 * always match the page; a link to the page itself is marked as the current page. A part that doesn't
 * exist (`read` throws), a value the page lacks, or a part's comment written any other way (which would
 * leave the page without that part) fails the build.
 */
export function expandPartials(html: string, path: string, read: (name: string) => string): string {
  const values = pageValues(html, path);
  const expanded = html.replace(PARTIAL, (_match, indent: string, name: string) =>
    read(name)
      .trim()
      .replace(/%(PAGE_[A-Z]+)%/g, (placeholder, key: string) => {
        const value = values[key];
        if (value === undefined)
          throw new Error(`${placeholder} in partials/${name}.html: the page has none`);
        return value;
      })
      .replaceAll(`href="${path}"`, `href="${path}" aria-current="page"`)
      .split('\n')
      .map((line) => (line ? indent + line : line))
      .join('\n'),
  );
  const stray = /<!--\s*partial:.*?-->/.exec(expanded)?.[0];
  if (stray) throw new Error(`${stray}: a part's comment is <!-- partial:name -->, alone on its line`);
  return expanded;
}

const partialsDir = resolve(import.meta.dirname, '../partials');

/** A page's address from the path Vite serves its file at: `/ocr-hindi-pdf/index.html` is `/ocr-hindi-pdf/`. */
const pathOf = (served: string) => served.replace(/index\.html$/, '');

export function pagesPlugin(): Plugin {
  return {
    name: 'clearscan-pages',
    // Every page is a build input, and the 404 page too: without a top-level 404.html Cloudflare Pages
    // serves index.html with status 200 for every unknown path (ADR 48). Build only: in dev the inputs
    // would also narrow the pages Vite scans for dependencies.
    config(config, { command }) {
      if (command !== 'build') return;
      const root = resolve(config.root ?? process.cwd());
      // Named by address (`ocr-hindi-pdf`), the home page `main` as before: the names only name the chunks.
      const name = (path: string) => (path === '/' ? 'main' : path.slice(1, -1));
      const input = Object.fromEntries(PAGES.map((path) => [name(path), resolve(root, pageFile(path))]));
      return { build: { rolldownOptions: { input: { ...input, notFound: resolve(root, '404.html') } } } };
    },
    // Before the other HTML steps (the brand placeholders among them), so what a part holds is treated
    // as the page's own markup.
    transformIndexHtml: {
      order: 'pre',
      handler(html, context) {
        const path = pathOf(context.path);
        return expandPartials(html, path, (name) => readFileSync(join(partialsDir, `${name}.html`), 'utf8'));
      },
    },
    // In dev, a changed part reloads the page: Vite doesn't know the pages use it.
    handleHotUpdate({ file, server }) {
      if (file.startsWith(`${normalizePath(partialsDir)}/`)) server.ws.send({ type: 'full-reload' });
    },
  };
}
