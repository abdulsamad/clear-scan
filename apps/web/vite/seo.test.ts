import { describe, expect, it } from 'vitest';
import { PAGES } from './pages';
import { escapeXml, robotsTxt, sitemapXml, webApplicationJsonLd, type SeoBrand } from './seo';

const site: SeoBrand = {
  name: 'ClearScan',
  description: 'Make scanned PDFs searchable. Runs in your "browser".',
  author: 'Abdul Samad',
  repoUrl: 'https://github.com/example/clear-scan',
  siteUrl: 'https://scan.example.com',
};

describe('sitemapXml', () => {
  const xml = sitemapXml(site.siteUrl, ['/', '/fix-bad-ocr-pdf/']);

  it('is one urlset in the sitemaps.org namespace with a url for each page, in order', () => {
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n')).toBe(true);
    expect(xml).toContain('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
    expect([...xml.matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => m[1])).toEqual([
      'https://scan.example.com/',
      'https://scan.example.com/fix-bad-ocr-pdf/',
    ]);
    expect(xml.trimEnd().endsWith('</urlset>')).toBe(true);
  });

  it('lists every page the site has (pages.ts)', () => {
    const all = sitemapXml(site.siteUrl, PAGES);
    expect(all.match(/<url>/g)).toHaveLength(PAGES.length);
  });

  it('has no lastmod: a build date would change on every deploy', () => {
    expect(xml).not.toContain('lastmod');
  });

  it('does not double a trailing slash in the site url', () => {
    expect(sitemapXml('https://scan.example.com/', ['/'])).toContain('<loc>https://scan.example.com/</loc>');
  });

  it('escapes characters XML reserves, so an & in the url keeps the file well-formed', () => {
    const escaped = sitemapXml('https://scan.example.com/?a=1&b=<2>', ['/']);
    expect(escaped).toContain('<loc>https://scan.example.com/?a=1&amp;b=&lt;2&gt;/</loc>');
    expect(escaped).not.toMatch(/&(?!amp;|lt;|gt;|quot;|apos;)/);
  });
});

describe('escapeXml', () => {
  it('escapes all five reserved characters, and & first so entities are not escaped twice', () => {
    expect(escapeXml(`&<>"'`)).toBe('&amp;&lt;&gt;&quot;&apos;');
    expect(escapeXml('a &amp; b')).toBe('a &amp;amp; b');
  });
});

describe('robotsTxt', () => {
  it('allows everything and points at the sitemap on the site', () => {
    const lines = robotsTxt(site.siteUrl).split('\n');
    expect(lines).toContain('User-agent: *');
    expect(lines).toContain('Allow: /');
    expect(lines).toContain('Sitemap: https://scan.example.com/sitemap.xml');
  });

  it('ends with a newline and has no doubled slash', () => {
    const text = robotsTxt('https://scan.example.com/');
    expect(text.endsWith('\n')).toBe(true);
    expect(text).toContain('Sitemap: https://scan.example.com/sitemap.xml\n');
  });
});

describe('webApplicationJsonLd', () => {
  it('is valid JSON describing a free WebApplication from the brand values', () => {
    const data = JSON.parse(webApplicationJsonLd(site));
    expect(data).toMatchObject({
      '@context': 'https://schema.org',
      '@type': 'WebApplication',
      name: 'ClearScan',
      url: 'https://scan.example.com/',
      description: site.description,
      applicationCategory: 'UtilitiesApplication',
      operatingSystem: 'Any',
      isAccessibleForFree: true,
      offers: { '@type': 'Offer', price: '0' },
      author: { '@type': 'Person', name: 'Abdul Samad' },
      sameAs: ['https://github.com/example/clear-scan'],
    });
    expect(data.browserRequirements).toEqual(expect.any(String));
  });

  it('keeps quotes intact: it is not escaped for HTML attributes', () => {
    expect(JSON.parse(webApplicationJsonLd(site)).description).toBe(site.description);
    expect(webApplicationJsonLd(site)).not.toContain('&quot;');
  });

  it('can never close its script element or open a comment, whatever a brand value holds', () => {
    const hostile = { ...site, name: '</script><script>alert(1)</script>', description: '<!-- x -->' };
    const text = webApplicationJsonLd(hostile);
    expect(text).not.toContain('<');
    expect(text.toLowerCase()).not.toContain('</script');
    // The same text to a JSON parser.
    const data = JSON.parse(text);
    expect(data.name).toBe(hostile.name);
    expect(data.description).toBe(hostile.description);
  });
});
