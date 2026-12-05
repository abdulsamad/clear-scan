import { defineConfig, type Plugin } from 'vite';
import brand from '../../brand.json' with { type: 'json' };
import { libs, libsPlugin } from './vite/libs.ts';
import { swPlugin } from './vite/sw.ts';

/** Replaces `%BRAND_NAME%`, `%BRAND_DESCRIPTION%` etc. in index.html from brand.json. */
function brandPlugin(): Plugin {
  const values: Record<string, string> = {
    BRAND_NAME: brand.name,
    BRAND_TAGLINE: brand.tagline,
    BRAND_DESCRIPTION: brand.description,
    BRAND_AUTHOR: brand.author,
    BRAND_AUTHOR_INITIALS: brand.authorInitials,
    BRAND_REPO_URL: brand.repoUrl,
    BRAND_SITE_URL: brand.siteUrl,
  };
  return {
    name: 'clearscan-brand',
    transformIndexHtml(html) {
      return html.replace(/%(BRAND_[A-Z_]+)%/g, (match, key: string) => {
        const value = values[key];
        if (value === undefined) throw new Error(`Unknown brand placeholder ${match} in index.html`);
        return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
      });
    },
  };
}

export default defineConfig({
  plugins: [brandPlugin(), libsPlugin(), swPlugin()],
  define: { __LIBS__: JSON.stringify(libs) },
  build: { target: 'es2022' },
  worker: { format: 'es' },
});
