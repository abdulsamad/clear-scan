import { defineConfig, type Plugin } from 'vite';
import brand from '../../brand.json' with { type: 'json' };
import { libs, libsPlugin } from './vite/libs.ts';
import { pagesPlugin } from './vite/pages.ts';
import { seoPlugin } from './vite/seo.ts';
import { swPlugin } from './vite/sw.ts';

const escapeHtml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/** Replaces `%BRAND_NAME%`, `%BRAND_DESCRIPTION%` etc. in the HTML pages from brand.json. */
function brandPlugin(): Plugin {
  const values: Record<string, string> = {
    BRAND_NAME: brand.name,
    BRAND_TAGLINE: brand.tagline,
    BRAND_DESCRIPTION: brand.description,
    BRAND_AUTHOR: brand.author,
    BRAND_AUTHOR_INITIALS: brand.authorInitials,
    BRAND_REPO_URL: brand.repoUrl,
    BRAND_SITE_URL: brand.siteUrl.replace(/\/+$/, ''), // pages add the `/`, as seo.ts does
  };
  return {
    name: 'clearscan-brand',
    transformIndexHtml(html) {
      return html.replace(/%(BRAND_[A-Z_]+)%/g, (match, key: string) => {
        // The tagline with its marked word in <mark>: the one value that is markup (ADR 60).
        if (key === 'BRAND_TAGLINE_MARKED') {
          const word = escapeHtml(brand.taglineMark);
          return escapeHtml(brand.tagline).replace(word, () => `<mark>${word}</mark>`);
        }
        const value = values[key];
        if (value === undefined) throw new Error(`Unknown brand placeholder ${match} in an HTML page`);
        return escapeHtml(value);
      });
    },
  };
}

export default defineConfig({
  // The service worker's step comes last: it lists what the others have written (ADR 46).
  plugins: [pagesPlugin(), brandPlugin(), libsPlugin(), seoPlugin(), swPlugin()],
  define: {
    __LIBS__: JSON.stringify(libs),
    __BRAND_NAME__: JSON.stringify(brand.name),
    __SITE_HOST__: JSON.stringify(new URL(brand.siteUrl).hostname),
  },
  build: { target: 'es2022' },
  worker: { format: 'es' },
});
