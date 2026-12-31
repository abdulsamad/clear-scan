// The pinned page view script (ADR 76): the loader and the CSP must name the same one, and only it.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { PAGES, pageFile } from './pages';
import { precacheList } from './precache';

const read = (path: string) => readFileSync(resolve(import.meta.dirname, '..', path), 'utf8');

it('the CSP allows exactly the script the loader asks for, and the one address it reports to', () => {
  const [script] = read('public/outside.js').match(/https:\/\/static[^']+/) ?? [];
  expect(script).toMatch(/\/beacon\.min\.js\/v[0-9a-f]+$/); // a version, not whatever is newest
  const directive = (name: string) => new RegExp(` ${name} ([^;]+);`).exec(read('public/_headers'))?.[1];
  const outside = (name: string) => directive(name)?.match(/https:\S+/g);
  expect(outside('script-src')).toEqual([script]);
  expect(outside('connect-src')).toEqual(['https://cloudflareinsights.com/cdn-cgi/rum']);
});

it('every page is counted but the 404 page, whose address can be anything', () => {
  for (const path of PAGES) expect(read(pageFile(path)), path).toContain('<!-- partial:views -->');
  expect(read('404.html')).not.toContain('partial:views');
});

it('the service worker does not need the loader, so blocking it cannot end offline use', () => {
  expect(precacheList(['index.html', 'outside.js'], '/lib/pdfjs-dist@1/')).toEqual(['/']);
});
