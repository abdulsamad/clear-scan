import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { expandPartials, PAGES, pageFile } from './pages';

const web = resolve(import.meta.dirname, '..');
const read = (path: string) => readFileSync(resolve(web, path), 'utf8');

describe('expandPartials', () => {
  const parts: Record<string, string> = {
    nav: '<nav>\n  <a href="/">Home</a>\n  <a href="/fix-bad-ocr-pdf/">Fix bad OCR</a>\n</nav>\n',
    social: '<link rel="canonical" href="https://x.test%PAGE_PATH%" />\n<meta content="%PAGE_TITLE%" />',
  };
  const part = (name: string) => {
    const text = parts[name];
    if (text === undefined) throw new Error(`no part ${name}`);
    return text;
  };

  it('puts each part in place, indented as its comment was', () => {
    const html = '<body>\n    <!-- partial:nav -->\n</body>';
    expect(expandPartials(html, '/x/', part)).toBe(
      '<body>\n    <nav>\n      <a href="/">Home</a>\n      <a href="/fix-bad-ocr-pdf/">Fix bad OCR</a>\n    </nav>\n</body>',
    );
  });

  it('marks the link to the page itself as the current page, and no other', () => {
    const html = expandPartials('<!-- partial:nav -->', '/fix-bad-ocr-pdf/', part);
    expect(html).toContain('<a href="/fix-bad-ocr-pdf/" aria-current="page">Fix bad OCR</a>');
    expect(html).toContain('<a href="/">Home</a>');
  });

  it("fills in the page's own address and title, so its canonical link can't name another page", () => {
    const page =
      '<title>Fix "bad" OCR</title>\n<meta\n  name="description"\n  content="d"\n/>\n<!-- partial:social -->';
    const html = expandPartials(page, '/fix-bad-ocr-pdf/', part);
    expect(html).toContain('<link rel="canonical" href="https://x.test/fix-bad-ocr-pdf/" />');
    expect(html).toContain('<meta content="Fix &quot;bad&quot; OCR" />');
  });

  it('fails for a part that does not exist, or a value the page lacks', () => {
    expect(() => expandPartials('<!-- partial:typo -->', '/', part)).toThrow(/typo/);
    expect(() => expandPartials('<!-- partial:social -->', '/', part)).toThrow(/PAGE_TITLE/);
  });

  it('fails for a part comment written any other way, which would leave the page without it', () => {
    expect(() => expandPartials('<p>see <!-- partial:nav --></p>', '/', part)).toThrow(/alone on its line/);
    expect(() => expandPartials('<!--partial:nav-->', '/', part)).toThrow(/partial:nav/);
    expect(() => expandPartials('<!-- partial:nav --> ', '/', part)).toThrow(/partial:nav/);
  });
});

describe('the pages', () => {
  const benchmark = read('../../BENCHMARK.md');
  const footer = read('partials/footer.html');

  it.each(PAGES)('%s exists, with its own title and description, and the shared parts', (path) => {
    const html = read(pageFile(path));
    expect(html).toMatch(/<title>[^<]+<\/title>/);
    // About what a search result shows: long enough to say something, short enough not to be cut.
    expect(html).toMatch(/<meta\s+name="description"\s+content="(%BRAND_DESCRIPTION%|[^"]{50,160})"/);
    for (const part of ['social', 'head', 'topbar', 'footer'])
      expect(html).toContain(`<!-- partial:${part} -->`);
  });

  it.each(PAGES.filter((path) => path !== '/'))('%s is linked from every page', (path) => {
    expect(footer).toContain(`href="${path}"`);
  });

  // The guides quote the benchmark; a number that isn't in BENCHMARK.md has drifted from it. Whole
  // figures only: 0.70% must not pass inside 10.70%.
  it.each(PAGES)('every measured figure on %s is one BENCHMARK.md has', (path) => {
    const figures = read(pageFile(path)).match(/\d+\.\d\d%/g) ?? [];
    for (const figure of figures)
      expect(benchmark, `${figure} on ${path}`).toMatch(
        new RegExp(`(?<![\\d.])${figure.replace('.', '\\.')}`),
      );
  });
});
