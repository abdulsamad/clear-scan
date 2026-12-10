// Search-engine files, generated at build from brand.json so a rename (docs/RENAMING.md) reaches them
// too: sitemap.xml, robots.txt and the home page's JSON-LD (structured data). The text builders are pure
// and exported for unit tests; ADR 48 explains each choice. The pages themselves are listed in pages.ts.

import type { Plugin } from 'vite';
import brand from '../../../brand.json' with { type: 'json' };
import { PAGES } from './pages.ts';

export interface SeoBrand {
  name: string;
  description: string;
  author: string;
  repoUrl: string;
  siteUrl: string;
}

/** The site's address without a trailing slash, so `${base}/path` never doubles it. */
const base = (siteUrl: string) => siteUrl.replace(/\/+$/, '');

/** XML text and attribute values: the five characters XML reserves. */
export function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Each page's URL (`paths` are addresses, `/` first), and no `<lastmod>`: a build date would change on
 * every deploy without the pages changing, which search engines learn to ignore.
 */
export function sitemapXml(siteUrl: string, paths: readonly string[]): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...paths.flatMap((path) => [
      '  <url>',
      `    <loc>${escapeXml(`${base(siteUrl)}${path}`)}</loc>`,
      '  </url>',
    ]),
    '</urlset>',
    '',
  ].join('\n');
}

/** Everything may be crawled (the 404 page too, so its `noindex` is seen); points at the sitemap. */
export function robotsTxt(siteUrl: string): string {
  return ['User-agent: *', 'Allow: /', '', `Sitemap: ${base(siteUrl)}/sitemap.xml`, ''].join('\n');
}

/**
 * The page's schema.org `WebApplication`, as the text of a JSON-LD script. `<` is written as `\u003c`
 * (the same string to a JSON parser), so no value can ever close the script element or open a comment.
 * It is built here and injected as a tag rather than through brandPlugin, whose placeholders escape for
 * HTML attributes (`"` becomes `&quot;`) and would corrupt JSON inside a script.
 */
export function webApplicationJsonLd(site: SeoBrand): string {
  const data = {
    '@context': 'https://schema.org',
    '@type': 'WebApplication',
    name: site.name,
    url: `${base(site.siteUrl)}/`,
    description: site.description,
    // The closest of schema.org's application categories to a file utility; not tied to one trade.
    applicationCategory: 'UtilitiesApplication',
    operatingSystem: 'Any',
    browserRequirements: 'Requires JavaScript and WebAssembly in a current browser',
    isAccessibleForFree: true,
    offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
    author: { '@type': 'Person', name: site.author },
    sameAs: [site.repoUrl],
  };
  return JSON.stringify(data).replace(/</g, '\\u003c');
}

export function seoPlugin(): Plugin {
  return {
    name: 'clearscan-seo',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'sitemap.xml', source: sitemapXml(brand.siteUrl, PAGES) });
      this.emitFile({ type: 'asset', fileName: 'robots.txt', source: robotsTxt(brand.siteUrl) });
    },
    // Only the home page carries the structured data: it is the app. The guides are articles about it
    // (ADR 54), and the 404 page is noindex.
    transformIndexHtml: {
      handler(_html, context) {
        if (context.path !== '/index.html') return;
        return [
          {
            tag: 'script',
            attrs: { type: 'application/ld+json' },
            children: webApplicationJsonLd(brand),
            injectTo: 'head',
          },
        ];
      },
    },
  };
}
